/**
 * Shared by the brief_*.test.ts files: a brief call's answer, a ledger row, a fake model and step context in the
 * shape steps_a.test.ts uses, the model client's transport replaced in process, and a stand-in database kept in
 * memory. No network, no database.
 */
import type { Db } from "../../supabase.ts";
import { getFormat } from "../formats/index.ts";
import type { callModel } from "../llm.ts";
import type { ClaimRowInput, IntakeBriefOutput, IntakeOutput, OfferBrief } from "../schemas/brief.ts";
import type { StepContext } from "../steps/types.ts";

export const BRIEF: OfferBrief = {
  product_name: "DailyGreens",
  one_line: "A once-a-day greens powder for adults who skip breakfast",
  deliverables: ["30 servings", "a shaker"],
  price: { text: "$79 a month", amount: 79, currency: "USD", plan: "monthly" },
  terms: "cancel any time",
  guarantee: { text: "90-day money back", type: "money_back", days: 90, denominated: false },
  audience: { who: "adults 35-55 who skip breakfast", situation: "tired by 3pm", verbatim_sources: [] },
  positioning: null,
  proof_available: [{ claim: "75 ingredients", evidence: "label", source: "https://dailygreens.example/label" }],
  competitors: [],
  urls: ["https://dailygreens.example"],
  unknowns: ["refund rate"],
  speaker: null,
  lead_offer: null,
};

/** What call 1 answers with: the brief, the config and the questions. */
export const HEAD: IntakeBriefOutput = {
  brief: BRIEF,
  config: { vertical: "supplements", business_opportunity: false, notice_recipient: false, humor_policy: { allowed: false, notes: null }, greeting: null, edge_tolerance: null, refund_window_days: 90, first_week_experience: null },
  questions: [{ question: "What is the refund rate?", why: "sizes the guarantee", blocking: false }],
};

export const CLAIM: ClaimRowInput = {
  claim_text: "75 ingredients per serving",
  claim_type: "statistic",
  role: "feature",
  evidence_grade: "F",
  evidence: { source_ref: "s1", quote: "75 ingredients", endpoint: null, population: null, dose: null, duration: null, effect_size: null, provenance: null },
  precision: "75",
  typical_result: null,
  earnings_context: null,
  material_connection: false,
  guarantee_terms: null,
  former_price: null,
  scarcity: null,
  deadline: null,
  trial_terms: null,
  story_claim: false,
  establishment_signal: false,
  status: "unverified",
  flag: null,
};

/** What the two calls give between them. The fake model returns it whole; each call keeps the keys its shape names. */
export const INTAKE: IntakeOutput = { ...HEAD, claims: [CLAIM] };

type Call = typeof callModel;
type CallOpts = Parameters<Call>[0];
export interface Recorded {
  system: string;
  user: string;
  purpose: string;
  effort: string;
}

/** A model that records each call and answers with what `responder` returns (or throws what it throws). */
export function fakeCall(responder: (rec: Recorded, n: number) => unknown): { call: Call; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const call = (async (opts: CallOpts) => {
    const rec: Recorded = { system: opts.system, user: typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user), purpose: opts.log.purpose, effort: opts.effort };
    calls.push(rec);
    const output = await responder(rec, calls.length);
    return {
      output,
      text: JSON.stringify(output),
      model: "fake-model",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, web_searches: 0 },
      costUsd: 0,
      latencyMs: 1,
      stopReason: "end_turn",
      requestId: null,
      sources: [],
    };
  }) as unknown as Call;
  return { call, calls };
}

export type Ctx = StepContext & { messages: string[] };

export function fakeCtx(over: Partial<StepContext> = {}): Ctx {
  const messages: string[] = [];
  const ctx = {
    db: {} as StepContext["db"],
    generation: { id: "gen-1", workspace_id: "ws-1", options: {}, format: "sales_letter" } as unknown as StepContext["generation"],
    offer: { id: "offer-1", name: "DailyGreens", brief: {}, audience: null, price: null, guarantee: null, positioning: null } as unknown as StepContext["offer"],
    brief: null,
    claims: [],
    config: null,
    questions: [],
    variant: null,
    dossier: null,
    voice: null,
    format: getFormat("sales_letter"),
    angles: [],
    winningAngle: null,
    drafts: [],
    latestDraft: null,
    stepOutputs: {},
    revisionCycles: 0,
    attempt: 1,
    promptVersions: {},
    progress: (m: string) => {
      messages.push(m);
      return Promise.resolve();
    },
    partial: null,
    savePartial: () => Promise.resolve(),
    timeBudgetMs: 300_000,
    startedAt: Date.now(),
    ...over,
    messages,
  };
  return ctx as unknown as Ctx;
}

// ---------- the model client's transport, replaced in process ----------
// Nothing leaves the test: the stub answers every request itself, the key is a placeholder, and the test run has no
// network permission.

export interface Sent {
  url: string;
  body: {
    model: string;
    system: { text: string }[];
    messages: { role: string; content: { type: string; text?: string }[] }[];
    output_config: { effort: string; format?: unknown };
    [key: string]: unknown;
  };
}
export interface Reply {
  texts: string[];
  stop?: "end_turn" | "max_tokens" | "refusal";
  stopDetails?: { category: string; explanation: string };
}

/** The requests of the current `offline` run, in order. */
export const sent: Sent[] = [];
let respond: (s: Sent, n: number) => Reply = () => ({ texts: [] });

/** One stable function: the client may keep the transport it was built with, so the replies change, not the stub. */
const stub = (async (input: Request | URL | string, init?: RequestInit) => {
  const request = input instanceof Request ? input : null;
  const url = request ? request.url : String(input);
  const raw = request ? await request.text() : String(init?.body ?? "{}");
  const record: Sent = { url, body: JSON.parse(raw) };
  sent.push(record);
  const r = respond(record, sent.length);
  const message = {
    id: `msg_test_${sent.length}`,
    type: "message",
    role: "assistant",
    model: record.body.model,
    stop_reason: r.stop ?? "end_turn",
    stop_sequence: null,
    content: r.texts.map((text) => ({ type: "text", text })),
    usage: { input_tokens: 10, output_tokens: 5 },
    ...(r.stopDetails ? { stop_details: r.stopDetails } : {}),
  };
  return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json", "request-id": `req_test_${sent.length}` } });
}) as typeof fetch;

/** Runs `fn` with the stub as the model client's transport and a placeholder key, then puts both back. */
export async function offline<T>(reply: (s: Sent, n: number) => Reply, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realKey = Deno.env.get("ANTHROPIC_API_KEY");
  globalThis.fetch = stub;
  Deno.env.set("ANTHROPIC_API_KEY", "placeholder-key-for-tests");
  sent.length = 0;
  respond = reply;
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) Deno.env.delete("ANTHROPIC_API_KEY");
    else Deno.env.set("ANTHROPIC_API_KEY", realKey);
  }
}

/** The text of a request's user message, its blocks joined. */
export const userText = (s: Sent) => s.body.messages[0].content.map((b) => b.text ?? "").join("\n");

/** Collects what `fn` writes with console.error. */
export async function consoleErrors<T>(fn: () => Promise<T>): Promise<{ lines: string[]; result: T }> {
  const lines: string[] = [];
  const real = console.error;
  console.error = (...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  };
  try {
    return { lines, result: await fn() };
  } finally {
    console.error = real;
  }
}

// ---------- a stand-in database ----------

export type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string; code?: string } | null; count?: number | null };

/**
 * Tables kept in memory behind the query calls these functions make: select, insert, upsert, update and delete with
 * eq, neq, in, is, lt, order, limit, single and maybeSingle. A statement runs whole, in the order it was awaited, as
 * one statement does in the database; an update stamps updated_at the way the tables' triggers do.
 */
export class FakeDb {
  private tables = new Map<string, Row[]>();
  /** every write, in order: "update offers", "insert llm_calls" */
  writes: string[] = [];
  /** return a message to make a statement fail */
  failWith: (op: string, table: string) => string | null = () => null;
  clock: () => number = () => Date.now();

  rows(table: string): Row[] {
    let t = this.tables.get(table);
    if (!t) this.tables.set(table, (t = []));
    return t;
  }
  seed(table: string, ...rows: Row[]): this {
    this.rows(table).push(...rows.map((r) => ({ ...r })));
    return this;
  }
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
  rpc(name: string, _args?: unknown): Promise<Result> {
    this.writes.push(`rpc ${name}`);
    return Promise.resolve({ data: null, error: null });
  }
  get client(): Db {
    return this as unknown as Db;
  }
}

class FakeQuery implements PromiseLike<Result> {
  private op: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private filters: ((r: Row) => boolean)[] = [];
  private payload: Row[] = [];
  private patch: Row = {};
  private conflict = "id";
  private returning = false;
  private countOnly = false;
  private one: "single" | "maybe" | null = null;
  private sort: { col: string; asc: boolean }[] = [];
  private max: number | null = null;
  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }): this {
    if (this.op === "select") this.countOnly = !!opts?.head;
    else this.returning = true;
    return this;
  }
  insert(rows: Row | Row[]): this {
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[], opts?: { onConflict?: string }): this {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.conflict = opts?.onConflict ?? "id";
    return this;
  }
  update(patch: Row): this {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  eq(col: string, v: unknown): this {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: unknown): this {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  in(col: string, vs: unknown[]): this {
    this.filters.push((r) => vs.includes(r[col]));
    return this;
  }
  is(col: string, v: unknown): this {
    this.filters.push((r) => (r[col] ?? null) === v);
    return this;
  }
  lt(col: string, v: unknown): this {
    this.filters.push((r) => r[col] != null && Date.parse(String(r[col])) < Date.parse(String(v)));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }): this {
    this.sort.push({ col, asc: opts?.ascending !== false });
    return this;
  }
  limit(n: number): this {
    this.max = n;
    return this;
  }
  maybeSingle(): this {
    this.one = "maybe";
    return this;
  }
  single(): this {
    this.one = "single";
    return this;
  }
  then<A = Result, B = never>(resolve?: ((value: Result) => A | PromiseLike<A>) | null, reject?: ((reason: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve().then(() => this.run()).then(resolve, reject);
  }

  private run(): Result {
    const failure = this.db.failWith(this.op, this.table);
    if (failure) return { data: null, error: { message: failure } };
    const table = this.db.rows(this.table);
    const now = new Date(this.db.clock()).toISOString();
    const match = (r: Row) => this.filters.every((f) => f(r));
    const shaped = (rows: Row[]): Result => {
      const copies = rows.map((r) => ({ ...r }));
      if (this.one === "maybe") return { data: copies[0] ?? null, error: null };
      if (this.one === "single") return copies.length === 1 ? { data: copies[0], error: null } : { data: null, error: { message: `expected one row, found ${copies.length}` } };
      return { data: copies, error: null };
    };
    if (this.op === "select") {
      let rows = table.filter(match);
      for (const { col, asc } of [...this.sort].reverse()) rows = [...rows].sort((a, b) => String(a[col] ?? "").localeCompare(String(b[col] ?? "")) * (asc ? 1 : -1));
      if (this.max !== null) rows = rows.slice(0, this.max);
      return this.countOnly ? { data: null, error: null, count: rows.length } : shaped(rows);
    }
    this.db.writes.push(`${this.op} ${this.table}`);
    if (this.op === "insert" || this.op === "upsert") {
      const written: Row[] = [];
      for (const row of this.payload) {
        const existing = this.op === "upsert" ? table.find((r) => r[this.conflict] === row[this.conflict]) : undefined;
        if (existing) {
          Object.assign(existing, row, { updated_at: now });
          written.push(existing);
        } else {
          const fresh = { id: crypto.randomUUID(), created_at: now, updated_at: now, ...row };
          table.push(fresh);
          written.push(fresh);
        }
      }
      return this.returning ? shaped(written) : { data: null, error: null };
    }
    const hit = table.filter(match);
    if (this.op === "update") {
      for (const r of hit) Object.assign(r, this.patch, { updated_at: now });
    } else {
      for (const r of hit) table.splice(table.indexOf(r), 1);
    }
    return this.returning ? shaped(hit) : { data: null, error: null };
  }
}
