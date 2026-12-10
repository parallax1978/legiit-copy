/**
 * Prints one SQL script that publishes the prompt version each step's code imports: the rows supabase/seed/seed.ts
 * writes, for a project where prompt_versions is changed by hand in the SQL editor or psql instead of by the seed.
 *
 *   deno run -c supabase/functions/deno.json --allow-read --allow-env tools/prompt-publish-sql.ts > publish_prompts.sql
 *   (--root <dir> reads another checkout; the config flag gives the prompt modules their import map)
 *
 * For each step in seed.ts's list it finds the prompt file steps/<step>.ts imports (seed.ts's rule), imports it, and
 * takes the module's system text as the template, with model, effort and max_tokens from the module or STEP_DEFAULTS as
 * seed.ts computes them (so the ENGINE_* model variables of this shell count, as they do for the seed). The script
 * inserts the row when no row has that step and version, then makes it the step's only active row when no row is
 * active or the active one has a lower version. All of it runs in one transaction, and a second run changes nothing.
 * The tool reads files only: no network, no database.
 */

interface PromptModuleLike {
  step: string;
  version?: number;
  system: string;
  model?: string;
  effort?: string;
  maxTokens?: number;
}

/** The efforts prompt_versions accepts (its check constraint). */
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

function rootUrl(args: string[]): URL {
  const i = args.indexOf("--root");
  if (i < 0) return new URL("../", import.meta.url);
  const dir = args[i + 1];
  if (!dir) throw new Error("--root needs a directory");
  return new URL(`file://${Deno.realPathSync(dir).replace(/\/?$/, "/")}`);
}

/** The step list of seed.ts's prompt block, read from the file so the two never disagree. */
function seedSteps(seedSource: string): string[] {
  const list = /const steps = \[([^\]]*)\]/.exec(seedSource)?.[1];
  const steps = list ? [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]) : [];
  if (!steps.length) throw new Error("no step list found in supabase/seed/seed.ts (const steps = [...])");
  return steps;
}

function isPromptModule(m: unknown): m is PromptModuleLike {
  return !!m && typeof m === "object" && typeof (m as PromptModuleLike).system === "string" && !!(m as PromptModuleLike).step;
}

/** A plain SQL string literal; only short printable values (names, notes) go through it. */
function literal(value: string): string {
  if (!/^[\x20-\x7e]*$/.test(value) || value.includes("\\")) throw new Error(`unexpected characters in ${JSON.stringify(value)}`);
  return `'${value.replaceAll("'", "''")}'`;
}

/** A dollar-quote tag that occurs nowhere in the text, so the text can never close the quote early. */
function dollarTag(text: string, base: string): string {
  let tag = base;
  for (let n = 2; text.includes(tag); n++) tag = `${base}_${n}`;
  return tag;
}

const root = rootUrl(Deno.args);
const engine = new URL("supabase/functions/_shared/engine/", root);
const { STEP_DEFAULTS } = await import(new URL("config.ts", engine).href) as { STEP_DEFAULTS: Record<string, { model: string; effort: string; maxTokens: number }> };
const steps = seedSteps(await Deno.readTextFile(new URL("supabase/seed/seed.ts", root)));

const rows: { step: string; file: string; version: number; template: string; model: string; effort: string; maxTokens: number }[] = [];
for (const step of steps) {
  const src = await Deno.readTextFile(new URL(`steps/${step}.ts`, engine));
  const file = new RegExp(`from "\\.\\./prompts/(${step}\\.v\\d+)\\.ts"`).exec(src)?.[1] ?? `${step}.v1`;
  const mod = await import(new URL(`prompts/${file}.ts`, engine).href);
  const p = [mod.default, ...Object.values(mod)].find(isPromptModule);
  if (!p) throw new Error(`no prompt module export in prompts/${file}.ts`);
  const version = p.version ?? 1;
  // checks the seed does not make: the export is the step's own, its version is the file's, and the row is valid
  if (p.step !== step) throw new Error(`prompts/${file}.ts exports the prompt of step "${p.step}", not "${step}"`);
  if (version !== Number(file.slice(file.lastIndexOf(".v") + 2))) throw new Error(`prompts/${file}.ts says version ${version}`);
  const d = STEP_DEFAULTS[step];
  if (!d) throw new Error(`no STEP_DEFAULTS entry for ${step}`);
  const row = { step, file, version, template: p.system, model: p.model ?? d.model, effort: p.effort ?? d.effort, maxTokens: p.maxTokens ?? d.maxTokens };
  if (!row.template.trim() || row.template.includes("\u0000")) throw new Error(`prompts/${file}.ts has an empty system text or a NUL character`);
  if (!row.model || !EFFORTS.has(row.effort) || !Number.isInteger(row.maxTokens) || row.maxTokens <= 0) throw new Error(`prompts/${file}.ts: model, effort or max_tokens is not valid for prompt_versions`);
  rows.push(row);
}

const out: string[] = [
  "-- Prompt versions from the engine's prompt modules, written by tools/prompt-publish-sql.ts.",
  "-- For each step: the version its step file imports is inserted when no row has that step and version, then made the",
  "-- step's only active row when no row is active or the active one has a lower version. One transaction; a second run",
  "-- changes nothing. The template is the module's system text; model, effort and max_tokens are the module's or the",
  "-- step defaults, as supabase/seed/seed.ts writes them.",
  ...rows.map((r) => `--   ${r.step.padEnd(10)} prompts/${r.file}.ts`),
  "",
  "set client_encoding = 'UTF8';",
  "begin;",
];
for (const r of rows) {
  const step = literal(r.step);
  const tag = dollarTag(r.template, `prompt_${r.step}_v${r.version}`);
  out.push(
    "",
    `-- ${r.step} version ${r.version}`,
    "insert into public.prompt_versions (step, version, template, model, effort, max_tokens, active, notes)",
    `select ${step}, ${r.version}, $${tag}$${r.template}$${tag}$, ${literal(r.model)}, ${literal(r.effort)}, ${r.maxTokens}, false, ${literal(`published from engine prompt module prompts/${r.file}.ts`)}`,
    `where not exists (select 1 from public.prompt_versions where step = ${step} and version = ${r.version});`,
    `update public.prompt_versions set active = false where step = ${step} and active and version < ${r.version};`,
    `update public.prompt_versions set active = true where step = ${step} and version = ${r.version} and not active`,
    `  and not exists (select 1 from public.prompt_versions where step = ${step} and active);`,
  );
}
out.push(
  "",
  "commit;",
  "",
  "-- The active row of each step after the change (read only).",
  `select step, version, model, effort, max_tokens, notes from public.prompt_versions where active and step in (${rows.map((r) => literal(r.step)).join(", ")}) order by step;`,
  "",
);
await Deno.stdout.write(new TextEncoder().encode(out.join("\n")));
console.error(rows.map((r) => `${r.step}: prompts/${r.file}.ts (version ${r.version}, effort ${r.effort}, max_tokens ${r.maxTokens})`).join("\n"));
