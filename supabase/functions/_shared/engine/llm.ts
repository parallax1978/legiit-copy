/**
 * The only place the engine talks to Anthropic. Every call is logged to llm_calls with tokens and cost.
 * - adaptive thinking (default on current models), effort per step
 * - structured outputs through output_config.format (zod), validated again client-side
 * - server-side refusal fallbacks ("default" mode)
 * - optional server tools: web_search / web_fetch
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Db } from "../supabase.ts";
import { costUsd } from "./cost.ts";
import { MAX_TOKENS_PER_CALL, REQUEST_TIMEOUT_MS, WEB_FETCH_MAX_USES, WEB_SEARCH_MAX_USES, type Effort } from "./config.ts";
import { splitCached } from "./prompts/types.ts";

export interface CallLog {
  db?: Db;
  workspaceId?: string | null;
  generationId?: string | null;
  evalOutputId?: string | null;
  step?: string;
  attempt?: number;
  purpose: string;
  promptVersionId?: string | null;
}

export interface CallOptions<T extends z.ZodTypeAny | undefined> {
  model: string;
  effort: Effort;
  maxTokens?: number;
  system: string;
  user: string | Anthropic.Beta.BetaContentBlockParam[];
  schema?: T;
  webTools?: boolean;
  allowedDomains?: string[];
  cacheSystem?: boolean;
  /** Hard deadline for this call. Set it from the invocation's remaining budget; the SDK then makes no retries. */
  timeoutMs?: number;
  log: CallLog;
}

export interface CallResult<T> {
  output: T;
  text: string;
  model: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; web_searches: number };
  costUsd: number;
  latencyMs: number;
  stopReason: string | null;
  requestId: string | null;
  sources: { url: string; title?: string }[];
}

export class RefusalError extends Error {
  constructor(public category: string | null, public explanation: string | null) {
    super(`model refused: ${category ?? "unknown"} ${explanation ?? ""}`.trim());
  }
}
export class TruncatedError extends Error {
  constructor(public partialText: string) {
    super("output hit max_tokens");
  }
}
/**
 * The answer arrived whole but does not fit the schema: a step can rerun it with the issues named. `shape` says what
 * the answer held (how many JSON values, the top-level keys of each); it is logged with the call, never in the message.
 */
export class InvalidOutputError extends Error {
  constructor(public issues: string[], public text: string, public shape: string | null = null) {
    super(`structured output failed validation: ${issues.slice(0, 5).join("; ")}`);
  }
}

let _client: Anthropic | null = null;
export function anthropic(): Anthropic {
  if (_client) return _client;
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY missing");
  _client = new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS, maxRetries: 2 });
  return _client;
}

type Infer<T> = T extends z.ZodTypeAny ? z.infer<T> : string;

export async function callModel<T extends z.ZodTypeAny | undefined = undefined>(opts: CallOptions<T>): Promise<CallResult<Infer<T>>> {
  const client = anthropic();
  const started = Date.now();
  const maxTokens = Math.min(opts.maxTokens ?? MAX_TOKENS_PER_CALL, MAX_TOKENS_PER_CALL);

  const tools = opts.webTools
    ? [
        { type: "web_search_20260209" as const, name: "web_search" as const, max_uses: WEB_SEARCH_MAX_USES, ...(opts.allowedDomains ? { allowed_domains: opts.allowedDomains } : {}) },
        { type: "web_fetch_20260209" as const, name: "web_fetch" as const, max_uses: WEB_FETCH_MAX_USES },
      ]
    : undefined;

  // Cache TTL: the pipeline's calls on one generation are minutes apart (a queue redelivery is 7.5 minutes), so
  // the default 5-minute cache would rarely be hit; an hour covers a whole generation at 2x write, 0.1x read.
  const cacheControl = { type: "ephemeral" as const, ttl: "1h" as const };
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: opts.system, ...(opts.cacheSystem !== false ? { cache_control: cacheControl } : {}) },
  ];
  // User message: [stable material, cached][this call's task]; see CACHE_BREAK in prompts/types.ts.
  const userContent: Anthropic.Beta.BetaContentBlockParam[] = typeof opts.user === "string"
    ? (() => {
      const { cached, task } = splitCached(opts.user);
      return cached ? [{ type: "text", text: cached, cache_control: cacheControl }, { type: "text", text: task }] : [{ type: "text", text: task }];
    })()
    : opts.user;

  // Structured outputs: the API compiles the schema into a grammar and rejects schemas with more than
  // MAX_UNION_PARAMS nullable/union-typed fields. Large schemas fall back to prompt-described JSON that we
  // validate client-side with the same zod schema (the model sees the JSON Schema in the system prompt).
  const fmt = opts.schema ? zodOutputFormat(opts.schema) : undefined;
  const fmtSchema = fmt ? (fmt as unknown as { schema?: unknown }).schema ?? fmt : undefined;
  let nativeFormat = !!fmt && countUnionParams(fmtSchema) <= MAX_UNION_PARAMS;
  const promptSchema = opts.schema && !nativeFormat ? promptJsonSchema(opts.schema) : undefined;

  const buildParams = (useNative: boolean) => {
    // The JSON-format instruction (schema included) goes at the end of the user message, never in the system
    // block: two calls of one step with different schemas then share the cached system and material blocks.
    const systemBlocks: Anthropic.Beta.BetaTextBlockParam[] = system;
    const content: Anthropic.Beta.BetaContentBlockParam[] = useNative || !opts.schema
      ? userContent
      : [...userContent, { type: "text", text: jsonOnlyInstruction(promptSchema ?? promptJsonSchema(opts.schema!)) }];
    // deno-lint-ignore no-explicit-any
    const p: any = {
      model: opts.model,
      max_tokens: maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: systemBlocks,
      messages: [{ role: "user", content }],
      output_config: { effort: opts.effort, ...(useNative && fmt ? { format: fmt } : {}) },
      ...(tools ? { tools } : {}),
    };
    return p;
  };

  const reqOpts = opts.timeoutMs ? { timeout: opts.timeoutMs, maxRetries: 0 } : undefined;
  let response: Anthropic.Beta.BetaMessage;
  let error: string | null = null;
  try {
    try {
      response = await client.beta.messages.create(buildParams(nativeFormat), reqOpts);
    } catch (e) {
      // The union-count heuristic can be off; if the API rejects the schema, retry once with the prompt-described form.
      if (nativeFormat && e instanceof Anthropic.BadRequestError && /union types|output_config|format/i.test(e.message)) {
        nativeFormat = false;
        response = await client.beta.messages.create(buildParams(false), reqOpts);
      } else {
        throw e;
      }
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    await logCall(opts, { model: opts.model, usage: null, costUsd: 0, latencyMs: Date.now() - started, stopReason: null, requestId: null, error });
    throw e;
  }

  const blocks = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text);
  const text = blocks.join("\n");
  const sources: { url: string; title?: string }[] = [];
  let webSearches = 0;
  for (const b of response.content) {
    // deno-lint-ignore no-explicit-any
    const anyB = b as any;
    if (anyB.type === "server_tool_use" && anyB.name === "web_search") webSearches += 1;
    if (anyB.type === "web_search_tool_result" && Array.isArray(anyB.content)) {
      for (const r of anyB.content) if (r?.url) sources.push({ url: r.url, title: r.title });
    }
    if (anyB.type === "web_fetch_tool_result" && anyB.content?.url) sources.push({ url: anyB.content.url });
  }
  const usage = {
    input_tokens: response.usage.input_tokens,
    output_tokens: response.usage.output_tokens,
    cache_read_input_tokens: response.usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? 0,
    web_searches: webSearches,
  };
  const cost = costUsd(response.model, usage);
  const latencyMs = Date.now() - started;
  const requestId = (response as unknown as { _request_id?: string })._request_id ?? null;

  // the answer is checked before the call is logged, so a format failure is on the call's row, not lost in a console
  let output: unknown = text;
  let invalid: InvalidOutputError | null = null;
  if (opts.schema && response.stop_reason !== "refusal" && response.stop_reason !== "max_tokens") {
    // an answer can hold the object twice (written, then rewritten after more thinking, in separate blocks), wrapped
    // (in a list of one, under one key) or split over several objects: the first reading that fits the schema is the
    // answer. Nothing that fits is a wrong-shape answer, logged with what it held and retried like one, never an
    // exception thrown past the log.
    const read = readStructured(opts.schema, blocks);
    if (read.ok) output = read.data;
    else {
      invalid = new InvalidOutputError(read.issues, text, read.shape);
      reportWrongShape(opts.log.purpose, read.shape, text, read.stoppedAt);
    }
  }

  await logCall(opts, { model: response.model, usage, costUsd: cost, latencyMs, stopReason: response.stop_reason, requestId, error: invalid ? loggedShapeError(invalid) : null });

  if (response.stop_reason === "refusal") {
    const sd = (response as unknown as { stop_details?: { category?: string | null; explanation?: string | null } }).stop_details;
    throw new RefusalError(sd?.category ?? null, sd?.explanation ?? null);
  }
  if (response.stop_reason === "max_tokens") throw new TruncatedError(text);
  if (invalid) throw invalid;
  return { output: output as Infer<T>, text, model: response.model, usage, costUsd: cost, latencyMs, stopReason: response.stop_reason, requestId, sources: dedupeSources(sources) };
}

/** The API's limit on nullable/union-typed parameters in a structured-output schema. */
export const MAX_UNION_PARAMS = 16;

/** Counts schema properties typed as a union (anyOf, oneOf, or a type array such as ["string","null"]). */
export function countUnionParams(schema: unknown): number {
  let n = 0;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    if (Array.isArray(o.type) && o.type.length > 1) n += 1;
    if (Array.isArray(o.anyOf) || Array.isArray(o.oneOf)) n += 1;
    for (const [k, v] of Object.entries(o)) {
      if (k === "type") continue;
      walk(v);
    }
  };
  walk(schema);
  return n;
}

/**
 * The JSON Schema a model is shown when a schema cannot use native structured outputs. Built from the zod
 * input side, so fields with defaults are optional in `required` and carry their `default`: the model can
 * omit them, and zod fills them in on parse. (The SDK's output-format schema marks every field required.)
 */
export function promptJsonSchema(schema: z.ZodTypeAny): unknown {
  const js = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

export function jsonOnlyInstruction(schema: unknown): string {
  return [
    "OUTPUT FORMAT: respond with exactly one JSON object and nothing else: no prose before or after it, no code fences, no comments.",
    "Write compact JSON: no indentation and no line breaks between tokens. Strings must be valid JSON strings.",
    "Every key named in an object's `required` list must be present; use null where the schema allows null and you have nothing to put. A key not named in `required` has a `default`: leave it out entirely when its value would be that default (null, false or an empty object) and write it only when you have a real value.",
    "The object must validate against this JSON Schema:",
    JSON.stringify(schema),
  ].join("\n");
}

/**
 * Every reading of an answer that could be its JSON object, the likeliest first. The readings found in the text as
 * written come first: the whole answer, then each text block, then each top-level value found in the text (an
 * object, or a list of two or more), later ones before earlier ones (a rewritten object follows the first try).
 * After them come the readings made from those: the only element of a list of one, the object under the only key of
 * an object, and several objects put together (see mergeObjects): the top-level ones of the text, and the items of
 * a list of two or more when no key is written in two of them. An item of such a list is never a reading by itself,
 * wherever the list stands: a list is one structure, not a first try and a rewrite. A reading appears once. The
 * caller checks each against its schema and uses the first that fits. Never throws; an answer with no readable JSON
 * gives an empty list.
 */
export function jsonCandidates(blocks: string[]): unknown[] {
  try {
    return readAnswer(blocks).candidates.filter((c) => !c.reportOnly).map((c) => c.value);
  } catch {
    return [];
  }
}

interface Candidate {
  value: unknown;
  /** the value serialized: what makes two readings the same one, and how large a reading is */
  json: string;
  /** made from a reading as written (a wrapper taken off, several objects put together), not found in the text */
  made: boolean;
  /** an item of a list of several: read to say what is wrong inside the list, never used as the answer */
  reportOnly: boolean;
}

/** Text that holds a { or a [ and could not be read as JSON: where that starts and where reading it stops, counted in the answer's text. */
interface Unread {
  chars: number;
  from: number;
  stoppedAt: number | null;
}

interface AnswerReading {
  candidates: Candidate[];
  /** the answer's top-level JSON values in document order: what its shape is told from */
  values: unknown[];
  /** a fault of the answer as a whole that no candidate's own check names; reported first */
  problem: string | null;
  unread: Unread | null;
}

/** A wrapper is taken off at most this many times (a list of one holding an object under one key is two). */
const MAX_UNWRAP_DEPTH = 3;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Several objects as one: their keys in document order. For objects written one after another in the text, a key
 * that appears in more than one takes the value of the later object, as a later object is read before an earlier
 * one everywhere else here (the model's later word replaces its earlier one). The items of a list are only put
 * together when no key repeats (see readAnswer), so nothing is replaced there.
 */
function mergeObjects(objects: Record<string, unknown>[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const o of objects) {
    for (const [k, v] of Object.entries(o)) {
      if (k === "__proto__") continue;
      merged[k] = v;
    }
  }
  return merged;
}

/** The plain objects among a list's items, each once: the same object written twice is one object. */
function distinctObjects(items: unknown[]): Record<string, unknown>[] {
  const once = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const json = JSON.stringify(item);
    if (!once.has(json)) once.set(json, item);
  }
  return [...once.values()];
}

/** The keys written in more than one of several objects, in the order first seen. */
function repeatedKeys(objects: Record<string, unknown>[]): string[] {
  const count = new Map<string, number>();
  for (const o of objects) for (const k of Object.keys(o)) count.set(k, (count.get(k) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).map(([k]) => k);
}

const PROBLEM_MAX_KEYS = 4;

/** The fault reported for a list whose objects cannot be one answer: which keys they write twice. Key names only, capped. */
function repeatedKeyProblem(objects: number, keys: string[]): string {
  const shown = keys.slice(0, PROBLEM_MAX_KEYS).map(shownKey).join(", ");
  const more = keys.length > PROBLEM_MAX_KEYS ? `, and ${keys.length - PROBLEM_MAX_KEYS} more` : "";
  return wellFormed(`(root): expected one object, received a list of ${objects} objects that repeat the key${keys.length === 1 ? "" : "s"} ${shown}${more}`);
}

/** A text read as JSON, or null when it is not JSON. */
function parseJson(t: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(t) };
  } catch {
    return null;
  }
}

/**
 * Where reading a text as JSON stops: the position the parser reports, the end of the text when it ran out, null
 * when the parser names no place. Only the position is taken from the parser's message, which quotes the text.
 */
function jsonStopsAt(t: string): number | null {
  try {
    JSON.parse(t);
    return null;
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    const at = /\bposition (\d+)/.exec(message);
    if (at) return Math.min(Number(at[1]), t.length);
    return /end of JSON input/i.test(message) ? t.length : null;
  }
}

/** The candidates of an answer, its top-level JSON values, and what is wrong with it as a whole when something is. */
function readAnswer(blocks: string[]): AnswerReading {
  const seen = new Set<string>();
  const add = (list: Candidate[], value: unknown, kind: "written" | "made" | "report" = "written") => {
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch {
      return;
    }
    if (json === undefined || seen.has(json)) return;
    seen.add(json);
    list.push({ value, json, made: kind !== "written", reportOnly: kind === "report" });
  };

  // as written
  const singles: Candidate[] = [];
  let values: unknown[] = [];
  const text = blocks.join("\n");
  const whole = text.trim();
  const all = whole ? parseJson(whole) : null;
  if (all) {
    add(singles, all.value);
    values = [all.value];
  } else {
    const fromBlocks = blocks.flatMap((b) => {
      const p = b.trim() ? parseJson(b.trim()) : null;
      return p ? [p.value] : [];
    });
    for (const v of [...fromBlocks].reverse()) add(singles, v);
    const found = topLevelValues(whole);
    for (const v of [...found].reverse()) add(singles, v);
    // a block that read as a bare value, with no object and no list of several in it, is still what the answer held
    values = found.length ? found : fromBlocks;
  }

  // made from those: a wrapper taken off, then several objects put together
  const derived: Candidate[] = [];
  const unwrap = (v: unknown, depth: number) => {
    if (depth > MAX_UNWRAP_DEPTH) return;
    let inner: unknown;
    if (Array.isArray(v)) {
      if (v.length !== 1) return;
      inner = v[0];
    } else if (isPlainObject(v)) {
      const keys = Object.keys(v);
      if (keys.length !== 1 || !isPlainObject(v[keys[0]])) return;
      inner = v[keys[0]];
    } else return;
    add(derived, inner, "made");
    unwrap(inner, depth + 1);
  };
  for (const c of singles) unwrap(c.value, 1);
  // Each top-level value as one object. An object is itself. A list of two or more is one structure, never a first
  // try and a rewrite, so no item of it is the answer by itself: taking the last item that fits would drop the
  // others without a word (one object per source, say). Its objects are one object only when they can be put
  // together with nothing lost: no key written in two of them, and no list with something in it standing beside
  // them. Each object of a list is still read, so that what gets reported is what is wrong inside the list and not
  // only that it is a list.
  let problem: string | null = null;
  const units: Record<string, unknown>[] = [];
  const fromLists: Record<string, unknown>[] = [];
  const items: Record<string, unknown>[] = [];
  for (const v of values) {
    if (isPlainObject(v)) units.push(v);
    if (!Array.isArray(v) || v.length < 2) continue;
    const objects = distinctObjects(v);
    const repeated = repeatedKeys(objects);
    if (repeated.length) {
      // named only when the list is all the answer held: beside other values, the best reading's own issues say more
      if (values.length === 1) problem = repeatedKeyProblem(objects.length, repeated);
    } else if (objects.length && !v.some((x) => Array.isArray(x) && x.length > 0)) {
      const one = mergeObjects(objects);
      fromLists.push(one);
      units.push(one);
    }
    for (const o of objects) items.push(o);
  }
  for (const one of [...fromLists].reverse()) add(derived, one, "made");
  // the values written one after another in the text, as one
  if (units.length >= 2) add(derived, mergeObjects(units), "made");
  for (const item of items) add(derived, item, "report");

  // nothing could be read, yet the text holds a { or a [: where reading it as JSON stops (a position, never the text)
  let unread: Unread | null = null;
  if (!singles.length) {
    const from = whole.search(/[{[]/);
    if (from >= 0) {
      const lead = text.length - text.trimStart().length;
      const at = jsonStopsAt(whole.slice(from));
      unread = { chars: text.length, from: lead + from, stoppedAt: at === null ? null : lead + from + at };
    }
  }

  return { candidates: [...singles, ...derived], values, problem, unread };
}

export type StructuredReading<T> = { ok: true; data: T } | { ok: false; issues: string[]; shape: string; stoppedAt: number | null };

/**
 * An answer read against the caller's schema: the first candidate that fits, the readings as written before the
 * ones made from them. A schema that accepts an empty object cannot tell an answer from a piece of one (every
 * object fits it), so it is given the readings as written and nothing made from them. When none fits, the issues
 * reported are the best candidate's, not the first one tried. Best is decided in this order: no issue at the root
 * (a list where an object belongs says nothing about what is inside it; the object taken out of the list does),
 * then the fewest issues on a top-level key (a stray fragment misses the keys; the real answer has them and is
 * wrong further down), then the fewest issues, then the larger object. A fault of the answer as a whole (a list
 * whose objects repeat a key) is reported first; text that could not be read as JSON at all is reported as that,
 * with where reading stopped. Never throws.
 */
export function readStructured<T extends z.ZodTypeAny>(schema: T, blocks: string[]): StructuredReading<z.infer<T>> {
  let reading: AnswerReading = { candidates: [], values: [], problem: null, unread: null };
  try {
    reading = readAnswer(blocks);
  } catch {
    // an answer that cannot be read is an answer with no JSON in it
  }
  let takesAnyObject = false;
  try {
    takesAnyObject = schema.safeParse({}).success;
  } catch {
    // a schema check that throws on an empty object does not accept one
  }
  // lower is better, compared left to right: issues at the root, issues on a top-level key, issues, then size (larger first)
  let best: { issues: string[]; rank: [number, number, number, number] } | null = null;
  for (const c of reading.candidates) {
    if (c.made && takesAnyObject) continue;
    try {
      const result = schema.safeParse(c.value);
      if (result.success) {
        if (!c.reportOnly) return { ok: true, data: result.data as z.infer<T> };
        continue; // it fits and is still one item of a list of several: never the answer, and nothing of its own to report
      }
      const found = result.error.issues;
      const rank: [number, number, number, number] = [found.filter((i) => i.path.length === 0).length, found.filter((i) => i.path.length === 1).length, found.length, -c.json.length];
      const firstDifference = best ? rank.map((n, i) => n - best!.rank[i]).find((d) => d !== 0) ?? 0 : -1;
      if (firstDifference < 0) best = { issues: found.slice(0, 12).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`), rank };
    } catch {
      // a schema check that throws on one candidate does not hide the others
    }
  }
  const own = best?.issues ?? [];
  // the fault named for a list says more than the list's own "expected object", so it takes that line's place
  const issues = reading.problem ? [reading.problem, ...own.filter((i) => !i.startsWith("(root): "))] : own;
  return {
    ok: false,
    issues: issues.length ? issues : [unreadIssue(reading.unread)],
    shape: answerShape(reading.values, reading.unread),
    stoppedAt: reading.unread?.stoppedAt ?? null,
  };
}

/** The issue reported when no reading could be checked at all: text that is broken JSON is said to be that, with where reading stopped. */
function unreadIssue(unread: Unread | null): string {
  if (!unread) return "(root): the answer held no JSON object";
  if (unread.stoppedAt === null) return "(root): the answer is not valid JSON";
  return `(root): the answer is not valid JSON: it could not be read past character ${unread.stoppedAt} of ${unread.chars}`;
}

const SHAPE_MAX_VALUES = 6;
const SHAPE_MAX_KEYS = 12;
const SHAPE_MAX_KEY_CHARS = 40;
const SHAPE_MAX_CHARS = 400;

/** A key name as the log and a rerun's note show it: control characters out, cut short. */
// deno-lint-ignore no-control-regex
const shownKey = (k: string) => k.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, SHAPE_MAX_KEY_CHARS);

/**
 * A string that can be stored and sent: half of a surrogate pair (left by a cut through an emoji, or written by a
 * model) becomes U+FFFD. A lone half is refused when a row is written, and the row would be lost.
 */
export function wellFormed(s: string): string {
  return s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
}

/**
 * What an answer held, for the log: how many top-level JSON values and the top-level keys of each; or, when nothing
 * could be read as JSON, how long the text is, where its first { or [ stands and where reading it stopped. Key names
 * and positions only, never a value, and capped throughout. Never throws.
 */
export function answerShape(values: unknown[], unread: { chars: number; from: number; stoppedAt: number | null } | null = null): string {
  try {
    if (!values.length) {
      if (!unread) return "no JSON value found";
      return `no JSON value could be read: ${unread.chars} characters, the first { or [ at character ${unread.from}${unread.stoppedAt === null ? "" : `, reading stopped at character ${unread.stoppedAt}`}`;
    }
    const keyList = (o: Record<string, unknown>) => {
      const keys = Object.keys(o);
      const shown = keys.slice(0, SHAPE_MAX_KEYS).map(shownKey);
      return `{${shown.join(", ")}${keys.length > shown.length ? `, and ${keys.length - shown.length} more` : ""}}`;
    };
    const one = (v: unknown): string => {
      if (Array.isArray(v)) return `list of ${v.length}${v.length && isPlainObject(v[0]) ? `, first item object ${keyList(v[0])}` : ""}`;
      if (isPlainObject(v)) return `object ${keyList(v)}`;
      return v === null ? "null" : typeof v;
    };
    const shown = values.slice(0, SHAPE_MAX_VALUES).map((v, i) => (values.length > 1 ? `${i + 1}) ${one(v)}` : one(v)));
    const more = values.length > shown.length ? `; and ${values.length - shown.length} more` : "";
    return wellFormed(`${values.length} top-level JSON value${values.length === 1 ? "" : "s"}: ${shown.join("; ")}${more}`.slice(0, SHAPE_MAX_CHARS));
  } catch {
    return "shape could not be read";
  }
}

/** The longest error llm_calls.error keeps. */
export const LOGGED_ERROR_MAX_CHARS = 1000;

/** What llm_calls.error records for a wrong-shape answer: the issues, then the answer's shape, cut at the limit with the shape kept whole. */
export function loggedShapeError(e: InvalidOutputError): string {
  const tail = e.shape ? ` | answer shape: ${e.shape}` : "";
  return wellFormed(`${e.message.slice(0, Math.max(0, LOGGED_ERROR_MAX_CHARS - tail.length))}${tail}`.slice(0, LOGGED_ERROR_MAX_CHARS));
}

export const EXCERPT_HEAD_CHARS = 600;
export const EXCERPT_TAIL_CHARS = 300;
/** Characters shown on each side of the place where reading the answer as JSON stopped. */
export const EXCERPT_NEAR_CHARS = 80;

/**
 * The console line for a wrong-shape answer: the call's purpose, the shape, and a bounded excerpt of the raw text
 * (its first EXCERPT_HEAD_CHARS and last EXCERPT_TAIL_CHARS characters) on one line. When the text could not be read
 * as JSON and is longer than the excerpt, the characters around the place where reading stopped are shown too.
 */
export function wrongShapeLine(purpose: string, shape: string, text: string, stoppedAt: number | null = null): string {
  const oneLine = (t: string) => t.replace(/\s+/g, " ");
  const short = text.length <= EXCERPT_HEAD_CHARS + EXCERPT_TAIL_CHARS;
  const excerpt = short ? oneLine(text) : `${oneLine(text.slice(0, EXCERPT_HEAD_CHARS))} [...] ${oneLine(text.slice(-EXCERPT_TAIL_CHARS))}`;
  const near = !short && stoppedAt !== null ? ` near=[${oneLine(text.slice(Math.max(0, stoppedAt - EXCERPT_NEAR_CHARS), stoppedAt + EXCERPT_NEAR_CHARS))}]` : "";
  return `llm wrong-shape answer purpose=${purpose} chars=${text.length} shape=[${shape}]${near} text=${excerpt}`;
}

/** Writes that line. Never throws: diagnostics never fail the call. */
function reportWrongShape(purpose: string, shape: string, text: string, stoppedAt: number | null): void {
  try {
    console.error(wrongShapeLine(purpose, shape, text, stoppedAt));
  } catch {
    // nothing to do: the call's own error still reaches the caller
  }
}

/** How many times the text's length the search for the end of a list may walk and find no list. */
const LIST_SEARCH_BUDGET = 8;

/**
 * The top-level JSON values of a text that is not one JSON value, in order: each {...} that reads as JSON, and each
 * [...] that reads as a list of two or more. What stands inside such a list belongs to the list, so its objects are
 * not objects of the text. A [ that opens a list of several objects whose text is not valid JSON is still that list
 * (see listOfObjects): read whole when its objects can be, and not read at all when they cannot. Its objects are
 * never taken one by one, which would use the last that fits and drop the rest. Any other [ is ordinary text, and
 * what follows it is read as if the [ were not there. A { that never closes ends the reading: nothing after it can
 * be told from its inside.
 */
function topLevelValues(t: string): unknown[] {
  const values: unknown[] = [];
  let budget = t.length * LIST_SEARCH_BUDGET;
  let i = 0;
  while (i < t.length) {
    const ch = t[i];
    if (ch === "{") {
      const end = closingAt(t, i, "{", "}");
      if (end < 0) break;
      const p = parseJson(t.slice(i, end + 1));
      if (p) values.push(p.value);
      i = end + 1;
    } else if (ch === "[" && budget > 0) {
      const end = closingAt(t, i, "[", "]");
      const p = end < 0 ? null : parseJson(t.slice(i, end + 1));
      if (p && Array.isArray(p.value) && p.value.length >= 2) {
        values.push(p.value);
        i = end + 1;
      } else {
        const stop = end < 0 ? t.length : end + 1;
        budget -= stop - i;
        const list = p ? undefined : listOfObjects(t, i, stop);
        if (list) values.push(list);
        i = list === undefined ? i + 1 : stop;
      }
    } else i += 1;
  }
  return values;
}

/**
 * What a [ whose text is not valid JSON holds, from `open` up to `stop` (past its ], or the end of the text when it
 * never closes). undefined: not a list of several objects (something other than a { comes first, or it holds one
 * {...} at most), so the [ is ordinary text. The objects, as a list: each of them reads and only commas stand
 * between them (a comma too many or too few, a ] that never comes). null: a list of several objects that cannot be
 * read (a mistake inside one of them, or something else between them).
 */
function listOfObjects(t: string, open: number, stop: number): unknown[] | null | undefined {
  const objects: unknown[] = [];
  let started = 0;
  let readable = true;
  let i = open + 1;
  while (i < stop) {
    const ch = t[i];
    if (ch === "{") {
      started += 1;
      const end = closingAt(t, i, "{", "}");
      if (end < 0 || end >= stop) {
        readable = false;
        break;
      }
      const p = parseJson(t.slice(i, end + 1));
      if (p) objects.push(p.value);
      else readable = false;
      i = end + 1;
    } else {
      if (ch.trim()) {
        if (started === 0) return undefined;
        if (ch !== "," && !(ch === "]" && i === stop - 1)) readable = false;
      }
      i += 1;
    }
  }
  if (started < 2) return undefined;
  return readable ? objects : null;
}

/** Where the bracket that opens at `from` closes, skipping brackets inside JSON strings; -1 when it never does. */
function closingAt(t: string, from: number, open: string, close: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < t.length; i++) {
    const ch = t[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function dedupeSources(s: { url: string; title?: string }[]) {
  const seen = new Set<string>();
  return s.filter((x) => (seen.has(x.url) ? false : (seen.add(x.url), true)));
}

async function logCall(
  opts: CallOptions<z.ZodTypeAny | undefined>,
  r: { model: string; usage: CallResult<unknown>["usage"] | null; costUsd: number; latencyMs: number; stopReason: string | null; requestId: string | null; error: string | null },
) {
  const db = opts.log.db;
  if (!db) return;
  try {
    const res = await db.from("llm_calls").insert({
      workspace_id: opts.log.workspaceId ?? null,
      generation_id: opts.log.generationId ?? null,
      eval_output_id: opts.log.evalOutputId ?? null,
      step: opts.log.step ?? null,
      attempt: opts.log.attempt ?? null,
      purpose: opts.log.purpose,
      model: r.model,
      prompt_version_id: opts.log.promptVersionId ?? null,
      input_tokens: r.usage?.input_tokens ?? 0,
      output_tokens: r.usage?.output_tokens ?? 0,
      cache_read_tokens: r.usage?.cache_read_input_tokens ?? 0,
      cache_write_tokens: r.usage?.cache_creation_input_tokens ?? 0,
      web_searches: r.usage?.web_searches ?? 0,
      cost_usd: r.costUsd,
      latency_ms: r.latencyMs,
      stop_reason: r.stopReason,
      request_id: r.requestId,
      // an error text cut through an emoji, by this file or by whoever raised it, would have the row refused
      error: r.error === null ? null : wellFormed(r.error),
    });
    // the client answers a refused row with an error and does not throw: unread, the row would be lost without a trace
    if (res?.error) console.error("llm_calls insert failed", res.error.message);
  } catch (e) {
    console.error("llm_calls insert failed", e);
  }
}

/** Embeddings through the Supabase edge runtime's built-in model (384 dims). Falls back to null outside the runtime. */
export async function embed(text: string): Promise<number[] | null> {
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  if (!g.Supabase?.ai?.Session) return null;
  const session = new g.Supabase.ai.Session("gte-small");
  const out = await session.run(text.slice(0, 8000), { mean_pool: true, normalize: true });
  return Array.from(out as number[]);
}
