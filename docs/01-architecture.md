# Architecture

Supabase is the backend of record: Postgres, Auth, Storage, Edge Functions, Queues, Realtime, and secrets. Next.js on Vercel is the UI. All model calls happen inside Edge Functions so there is exactly one place where keys live, spend is logged, and prompts are versioned.

## 1. Stack

| Layer | Choice | Notes |
|---|---|---|
| Web app | Next.js 15 (App Router), TypeScript, Tailwind, shadcn/ui, TipTap editor | Hosted on Vercel. Server components and server actions talk to Supabase with the user's session (RLS enforced). |
| Auth | Supabase Auth: email magic link only | Session cookies via `@supabase/ssr` |
| Database | Supabase Postgres with `pgvector`, `pgmq`, `pg_cron`, `pg_net` | Migrations in `supabase/migrations`, managed by the Supabase CLI only |
| Files | Supabase Storage, private buckets | Uploaded offer sources; exports are generated on demand |
| Jobs | Supabase Queues (pgmq) + pg_cron + pg_net → Edge Function `run-step` | Same pattern Supabase documents for automatic embeddings; retries come free from visibility timeouts |
| AI | `@anthropic-ai/sdk` (npm specifier) inside Deno Edge Functions | Default model `claude-opus-5-5`, adaptive thinking, effort per step, structured outputs via `output_config.format`, server-side `web_search_20260209` and `web_fetch_20260209` for research. Server-side `fallbacks: "default"` enabled so a safety refusal reroutes instead of failing the job. |
| Embeddings | Supabase built-in `gte-small` in the edge runtime | Zero extra vendor for teaching-library retrieval. Swap to Voyage/OpenAI later if retrieval quality demands it. |
| Realtime | Supabase Realtime on `generations` rows | Progress timeline without polling |
| Email | Resend (also as Supabase Auth SMTP) | |
| Errors / analytics | Sentry; PostHog later | |
| CI | GitHub Actions | lint, typecheck, unit tests, `supabase db lint`, edge function deploy on `main` |

## 2. Repository layout

```
apps/web/                      Next.js app (offers, the copy wizard, /app/rewrite: a page read from its URL, in headless Chromium when it draws itself in the browser, and written again with the original as the control)
supabase/
  config.toml
  migrations/                  SQL migrations (schema, RLS, triggers, cron)
  seed/                        dev seed: sample offer, a few examples, eval briefs
  functions/
    _shared/
      engine/                  THE ENGINE (Deno TS; runs in edge + local CLI)
        formats/               one spec per copy format (structure, schema, rubric notes)
        prompts/               versioned prompt templates per step
        schemas/               zod schemas for every step input/output
        steps/                 research, angle, draft, editorial, factual, revise
        retrieval.ts           teaching-library retrieval
        llm.ts                 Anthropic client wrapper: logging, cost, retries, JSON fallback for schemas past the union limit
      supabase.ts              service-role client factory
    run-step/                  queue consumer: executes one pipeline step
    ingest-source/             URL/file → text → extraction
    rewrite-passage/           targeted rewrite
    embed/                     embeddings for examples and research chunks
    judge/                     LLM-as-judge for eval runs
    export/                    DOCX/HTML/MD/TXT rendering, and the handoff to the page (kind "claude": the rewrite's blocks placed onto the page's current copy by one model call, prompts/placement, engine/handoff.ts; exact REPLACE / ADD / REMOVE instructions to paste to Claude)
  tests/                       Deno tests for engine
tools/
  engine-cli/                  `deno run` harness: run a brief through the pipeline locally
docs/                          these documents
```

The engine is written once in Deno-compatible TypeScript and imported by both the edge functions and the local CLI, so Phase 1 (engine prototype) does not need the web app at all. The web app imports only the zod schemas and format specs (plain TS, no Deno APIs) to render structured drafts.

## 3. Data model

All tenant tables carry `workspace_id` and are protected by RLS (`exists (select 1 from workspace_members where workspace_id = row.workspace_id and user_id = auth.uid())`). Admin tables are readable only by `app_admins`.

### Tenant
| Table | Purpose |
|---|---|
| `workspaces`, `workspace_members(role)` | Tenancy |
| `profiles` | Display name, onboarding state |
| `offers` | Name, status, structured brief (jsonb), audience, price, guarantee, positioning |
| `offer_sources` | URL or storage path, extracted text, extraction status |
| `offer_claims` | Claims ledger. Per row: claim text; claim type (the 19 types in the standard, Section 8.1); role in the argument; evidence grade A–F with endpoint, population, dose, duration and effect size; source ref and quote; precision; typical result; earnings context (dates, cohort, percentage achieving, time and effort, expenses); material-connection flag; guarantee terms and approver; former price and bonus value with basis; scarcity number with an enforced flag; deadline with mechanism; trial and continuity terms; story-claim rows; establishment-signal flag; status (verified/unverified/flagged) with the user's decision on each flag (keep/rewrite/drop); created_by |
| `offer_config` | Per-offer: vertical; business-opportunity and FTC Notice-recipient booleans; humor policy per format; greeting and edge tolerance; refund window; first-week experience |
| `offer_variants` | The offer options sheet and the chosen variant with reasons (step 2 output) |
| `offer_research` | Research dossier (jsonb) with sources; versioned, one active |
| `offer_questions` | Missing-info questions from intake and the user's answers. Every step context carries them: answers are shown to intake (re-extraction), research, offer, argument and draft as the user's own facts; open ones as unknowns the copy never fills |
| `voice_profiles` | Samples and derived style guide |
| `generations` | One job: offer_id, format, purpose, options, status, current_step, progress_message, selected_angle_id, cost, token totals, prompt_version_set |
| `generation_steps` | One row per step attempt: step, attempt, status, input_hash, output (jsonb), model, tokens, cost, duration, error |
| `angles` | All candidate arguments per generation with gate results and rubric scores; the three finalists, the winning thesis, and the two kept losers |
| `controls` | Documented controls sourced by the build from public records (split-test libraries, published and annotated promotions, award lists, archived emails and webinars): format, traffic, diagnosed awareness and sophistication, argument sentence, lead type, mechanism, proof placement, offer devices, results with dates and sample sizes, losing variants, rights status. Customers may add their own later; nothing depends on it |
| `generation_predictions` | The reviewer's beat/lose/unsure prediction against the control, and the reported result and refund rate when known |
| `drafts` | Versions of the copy: generation_id, version, origin (system/user/rewrite), blocks (jsonb) with inline ledger IDs, markdown, skim-path extract, created_by |
| `draft_flags` | Factual and editorial flags on a draft version: quote, issue, severity, suggested fix, resolved |
| `draft_feedback` | User thumbs/reason per draft |
| `usage_events` | Per-workspace meter: generation completed, tokens, cost (feeds limits later) |

### Internal / admin
| Table | Purpose |
|---|---|
| `app_admins` | user_ids with admin access |
| `examples` | Teaching library: format, market, selling situation, awareness state, sophistication stage, lead type, argument sentence, hook, mechanism type, proof placement, offer devices, voice profile, funnel position, documented result, loser flag, rights status, full text, annotations (jsonb), source, embedding |
| `example_sections` | Separately retrievable leads, mechanism sections, proof blocks, closes and order forms cut from examples |
| `critiques` | Brief, weak draft, strong revision, the chief's named defect, principle, test result, AI-failure mapping, tags, embedding (seeded from `research/critique_pairs_v0.json`) |
| `prompt_versions` | step, version, template, model, effort, max_tokens, active, notes |
| `eval_briefs` | Unseen offers used only for evaluation |
| `eval_runs`, `eval_outputs` | A prompt-version set run over all eval briefs |
| `eval_comparisons` | Blind pairwise judgments: output_a, output_b, winner, reason, judged_by (human or judge model) |
| `llm_calls` | Every model call: step, generation_id or eval_output_id, model, prompt_version, input/output/cache tokens, cost, latency, stop_reason, request_id |

## 4. The engine: pipeline steps

The pipeline follows `docs/04-copy-standard.md` (the operational standard) and `docs/03-copy-research.md` (the evidence). The order matters: a failure higher in the hierarchy cannot be repaired lower down, so the offer is designed before the argument, the argument before any prose, and claims are matched to the ledger before anyone judges the prose.

Each step is a pure function `(input) → output` with zod-validated JSON on both sides, persisted in `generation_steps`. A step reads the stored structured output of earlier steps, never the prompt history, so every step is re-runnable and "try another angle" restarts from step 3.

| # | Step | Output (stored) | Model / tools |
|---|---|---|---|
| 0 | Intake | Offer brief, initial claims ledger rows (typed, graded), open questions, per-offer config. The offer's `name` is the app's label for it (the user's own title, or one the app made from the first words typed, a site's address or a file's name); from intake v24 the user message of both calls names it as a label and carries the rule for `brief.product_name`: the name buyers see as the notes, the setup answers or a source give it, the label only when it reads as such a name and nothing else names the product, and otherwise the plain thing sold in two to five words with no article in front ("24-hour website", so the checks that look for the name in the copy find "a 24-hour website" and "your 24-hour website"), with `brief.unknowns` saying the product has no name on file. A text source is the user's own words only when it has no url (what was typed, the setup answers, the answers to open questions); a page the app read in its own browser is stored as text with its url and is classed, and shown to the model, as a fetched page is | Opus 5.5, effort medium (extraction, not reasoning; thinking and the ledger share `max_tokens`). The schema exceeds the structured-output limit of 16 union-typed fields, so the model writes compact prompt-described JSON that zod validates; empty ledger fields are omitted and defaulted on parse. Two calls: the brief, config and questions as one JSON object with exactly those three keys, then the ledger with the whole output budget to itself at one rung less effort. A call that overruns is retried once with less (less thinking for the brief, a 50-row cap for the ledger). An answer that does not fit its shape is rerun with the problems named: once always, a second time when the invocation's time budget has room. The answer reader (`readStructured` in `llm.ts`) uses the first reading that passes the schema: the text as written, then the only element of a list of one, the object under a single wrapper key, or several objects put together: those written one after another in the text (a repeated key takes the later value), or the items of a list of two or more when no key is written in two of them. An item of such a list is never the answer by itself, wherever the list stands: the last item that fits would stand for the whole list (a ledger written as one object per source would keep one source), so the call is rerun with the fault named. A list of several objects that is not valid JSON is still that list when each of its objects reads and only a comma or the last bracket is off, and is not read at all when one of them does not read. A schema that accepts an empty object (every key has a default) is given only the readings as written, because any piece of an answer would pass it. When none passes, the problems reported are those of the reading closest to the shape, not of the first one tried, and an answer that is not valid JSON is reported as that, with the character where reading stopped. A wrong-shape answer is recorded on its `llm_calls` row with what it held (how many JSON values and their top-level keys, or where reading stopped; never a value) |
| 1 | Research | Dossier: tagged verbatim table with sources; ranked themes with three verbatims each; competitor table with the logo-swap result; awareness and sophistication per traffic segment; proof inventory graded A–F; objection map from VOC only; resident emotion; story inventory; first-week experience and refund history | Opus 5.5, three calls in three invocations: **collect pass 1** (post-purchase voice: review sites, competitor and client pages) and **collect pass 2** (pre-purchase voice: forums, Q&A, comments, social; continues the ids and reuses the cluster vocabulary), each with web search and fetch (at most 8 of each), effort two rungs below the step's `high`, at most 30 verbatims plus findings and sources, checkpointed in `generation_steps.output.partial`; then **synthesize** (no tools, one rung below the step's effort: it organizes what was collected, and thinking shares the budget with the dossier; every other section from the merged checkpoint). A truncated output checkpoints a retry flag and the next invocation reruns the pass or phase with tighter caps (synthesis one rung lower again); a second truncation fails the attempt. Every call carries a timeout equal to the invocation's remaining budget |
| 2 | Offer construction | Options sheet (hard, bill-me, trial, money-back, charter, premium-led, continuity, multi-unit), chosen variant with reasons, denominated guarantee, deadline with mechanism, promise/delivery gap note; every term becomes a ledger row pending user approval | Opus 5.5, effort xhigh; user confirms before drafting |
| 3 | Argument selection | Twelve candidates generated by search (the unused fact, the opposite idea, the mechanism in the process); desire gate and proof gate; anchored rubric C1–C14 with one-sentence rationales; three finalists with lead verbatim, belief to displace, mechanism mapped to ledger rows, proof asset; winning thesis sentence; two losers kept as body reasons and next lead tests | Opus 5.5, step effort xhigh; candidates at two rungs below it, scoring at one (the counts and rungs the overrun retries had settled on: twenty candidates at one rung and full rationales at xhigh ran past the output budget on most runs and were redone this way). A truncated output still retries once more: eight candidates, or scoring one rung lower |
| 4 | Draft | A short piece with three openings (a social post, a short video script: every part's band summed to 700 words or fewer, `draft/plan.ts` `wholePiece`) is written whole in one call, start to finish in reading order, with the two other openings written to the same body. A long format goes in this order: offer block rendered as order form and close; bullets and proof blocks; body; three leads of different type cut from the top; headline and deck last. The writer's prompt (`prompts/draft.v19.ts`) is short and in the register of the copy: how the masters wrote and what the writer does the same way, what sends a draft back, the owner's tells, the output shape; the material comes in the user message said plainly once (`draft/brief_text.ts`: speaker, reader, purpose, idea, product, his words, the facts deduped, the deal, the piece) with whole exemplar pieces for the format family (`prompts/exemplars/`). Each piece is written in one master's manner (`prompts/manners.ts`, docs/04 Section 12): the user's choice (`options.manner`, the wizard's "Written like") or the engine's default, the master the format research ranked first for that format (`DEFAULT_MANNER_BY_FORMAT`), else the family's; seventeen manners, each with an original exemplar in some family; the prompt (`prompts/draft.v29.ts`) names it, puts that master's exemplar first and writes the three openings as three masters' ways in, each a different lead type, for the cold read to pick. Each piece is also written to a shape of its own (`draft/shape.ts`, docs/04 Section 13): its sentence-length spread, short and long sentence counts, questions, one-line paragraphs, contractions, product position and close, drawn at random from the human ranges and fixed by the generation's id; the revision and the tell edit read the same shape. Every claim carries an inline ledger ID. Drafting is blocked until missing mechanism, missing proof and unclear awareness are answered or marked unknown | Opus 5.5, effort high; long formats drafted section by section; the one-call pieces (a whole short piece, the three leads) start one rung lower, since every whole-piece call at high ran past the output budget and was redone at medium |
| 4b | Tell edit | The owner's editor (`docs/04-copy-standard.md` §7.1) on every draft and every revision, before the cold read: line edits that remove the owner's tells and words while keeping meaning, voice, structure, length and every fact; code applies them behind guards (ledger tags, numbers, quotes, links and NEEDS SOURCE marks unchanged), refuses the rest and asks once more for refused edits, then removes any em dash, emoji or hashtag left; "what changed" in three to six lines; a new draft version only when the copy changed. Long pieces are edited in parts of about 1,800 words with a checkpoint after each | Opus 5.5, effort medium |
| 5 | Cold read | On a **different model** with no brief, memo or ledger: skim-path readback (headline, deck, crossheads, bold, P.S., order form) of what is sold, to whom, for how much, and why believe it; then one fast full read reporting where attention dropped and the one claim it disbelieves. Also used to pick among the three leads | Sonnet 5.5 when the drafter is Opus 5.5; when three openings exist it picks only among those at or under the piece's reading grade (`draft/leads.ts` `leadsWithinGrade`), since the chosen opening tops the piece the machine grades |
| 6 | Editorial review | Gates A–D in order, stop at first failure (argument readback; belief and lead; claims against ledger; voice), sentence-job audit, verdict REJECT/REVISE/APPROVE, prediction beat/lose/unsure against the control, one fatal note and at most five secondary, DO NOT TOUCH list, testable disputes. No additive score. The piece's job in the user's words (purpose, instructions) is in the material and binds the review: a note sharpens what the user asked the piece to stress, never removes it; the revision carries the same words and rule (prompts/editorial.v28, revise.v30). A note that moves a thing quotes the line it leaves and the line it joins, and a term of the lead offer is never cut from the piece (editorial.v29, revise.v31); the desk (`reconcileRevision`, `offerTerms`) restores a block whose term would otherwise vanish, the way it restores the promise and the product's introduction | Opus 5.5, effort high (xhigh spent the whole output budget thinking on live runs) |
| 7 | Mechanical passes | Tiered AI-tell detector (Tier 0 hard rejects, weighted tiers scored per 300 words), FK grade flag with audience band, sentence-length cadence floor, "and then" beat test, format hard gates (SMS characters, cold-email words, first-125-characters standalone, first-5-seconds spoken) | Code, not a model; ported from `research/tells/analyze.py` |
| 8 | Factual and compliance review | Ten tests in order (ledger match, strength match to evidence grade, disease screen, testimonial pack, earnings screen, track-record screen, net impression on headline/lead/offer, cross-asset consistency with the offer block as source of truth, channel pass, fabrication guard). Output per flag: `line → rule (cited) → rewritten line`, severity, and the decision left to the user (keep, apply rewrite, drop). The reviewer never removes or softens a claim on its own and may not add "may", "results vary" or generic disclaimers. Only engine fabrications (a name, number, study or testimonial not in the ledger) are hard failures | Opus 5.5 (Sonnet 5.5 candidate) |
| 9 | Revise | Changes only referenced lines, honors DO NOT TOUCH; passes run separately (strategy, style, clarity, fewest words) | Opus 5.5, effort high |
| 10 | Ship and log | Control plus one challenger lead with the single variable named; the reviewer's prediction logged; result and refunds at 30 days logged when the user reports them | |

An organic video (docs/04 Section 14) runs the same pipeline with no offer: its topic is an offers row marked `setup.video` (engine `video/brief.ts`; never listed as an offer), research and argument take their video branch (`steps/video.ts`: one search-and-read call whose sourced facts become ledger rows, then six packaging angles with one winner), and the draft, cold read, editorial and revise steps use video prompts published under their own step names (`video_draft`, `video_cold_read`, `video_editorial`, `video_revise`, plus `video_research` and `video_angle`) so a stored sales prompt never overrides them; formats `youtube_video` and `youtube_short`; the web form is `/app/video/new`. Every draft and revision passes step 4b before step 5. Steps 6, 7 and 8 run in parallel after the cold read. Steps 6–9 loop until the copy chief approves and no hard fail or fabrication remains, for at most three reviewed revisions (two for a short piece, `shortPiece` in `draft/plan.ts`: bands summing to 1,500 words or fewer, `SHORT_PIECE_REVISION_CYCLES`); one more revision then applies the last review's notes and passes the tell edit and the mechanical and factual checks without another review before it ships, so the copy chief's last objection is never shipped unaddressed. A loop that stalls ends sooner: when the copy chief's last two reviews failed the same gate on the same quoted line (`reviewsStalled` in `pipeline.ts`), the revision between them could not apply the fix, and a third round would repeat it, so the piece ships with the objection listed for the user; a fabrication or a hard tell fail still gets its revision. Steps 0–2 run once per offer and are cached; a generation reuses the active dossier and offer block. Step 2 needs the user's approval because it changes what is sold, not just how.

### The copy chief rubric
The rubric is `docs/04-copy-standard.md` Section 6, used verbatim as the editorial reviewer's instruction: gates in order, stop at the first failure, predict against a control, never average. The seven observed dimensions (argument, proof, pacing, offer, specificity, reader focus, rhythm) are logged for calibration only and never decide the verdict.

### Teaching library and retrieval
- `examples` are tagged structurally: awareness state, sophistication stage, lead type, the one-sentence argument, hook, mechanism type, proof elements with placement, offer devices, voice profile, format, funnel position, documented result, and a **loser** flag. Leads, mechanism sections, proof blocks, closes and order forms are stored as separately retrievable sections.
- `critiques` hold (brief, weak draft, strong revision, the chief's named defect, the principle, test result). `research/critique_pairs_v0.json` seeds the first 36.
- Retrieval for a step: filter by format and selling situation, then rank by embedding similarity to the brief and argument; return the top 3 examples and top 3 critiques as annotated excerpts with the lesson stated. Examples are studied, never pasted as something to imitate verbatim.
- Only curated rows influence generation. Customer feedback adjusts that workspace's instructions, never the global library.

### Prompt principles
The numbered standard in `docs/04-copy-standard.md` Section 1 is the reviewers' rulebook (editorial, factual, tell edit, offer, argument prompts); the writer and the reviser (`draft.v19`, `revise.v19`) read a short writer's prompt and whole exemplars instead, because a model writes in the register of what it reads and a rulebook produced rulebook copy. The rules the engine enforces mechanically rather than by instruction: speaker identified by word 150; one claim a skeptic would doubt in the lead; every claim's carrier within two sentences; objections only from the research map; one damaging admission from the brief; one CTA path; the turn written as a reason-why sentence; no tone adjectives in prompts (voice is parameters and exemplar paragraphs); no Word-Substitute rewriting; reasoning stays in structured fields, never in the customer-facing text.

## 5. Job orchestration on Supabase

Edge Function limits that shape this: 2s CPU time per request (async I/O excluded), 150s wall clock on free / 400s on paid, 256MB memory. One model call per invocation fits; a whole pipeline does not.

```
insert generations (status=queued)
  └─ trigger: pgmq.send('pipeline', {generation_id, step: 'research'|'argument'})
pg_cron every 5s: read batch from 'pipeline' with visibility timeout 450s
  └─ pg_net POST → edge fn run-step (service key)
run-step:
  1. ack immediately; continue in EdgeRuntime.waitUntil
  2. load generation + prior step outputs; if this step attempt already completed, exit (idempotent)
  3. insert generation_steps(attempt), update generations.current_step/progress_message (Realtime pushes to UI)
  4. call the engine step (one or two model calls, each logged to llm_calls)
  5. store output, mark step complete, pgmq.delete(msg), pgmq.send(next step(s))
  6. on error: mark attempt failed with reason; message becomes visible again after timeout; attempts > 3 → generation failed
  beforeunload handler: mark the attempt interrupted so the retry is explainable
```

Rules: usage is recorded only when a step completes, keyed by `(generation_id, step, attempt)`, so retries never double count. `max_tokens` per call is capped at 12K; formats longer than that are drafted section by section, grouped into call groups by word band.

Resumable steps: a step that makes several model calls (the draft step: up to seven for a sales letter) saves its partial state to the running attempt row after every call group (`ctx.savePartial`) and, when the invocation's time budget is spent, returns `continueLater`; the runner marks the attempt `continued`, re-enqueues the same step, and the next invocation resumes from the partial. A wall-clock kill therefore loses at most one call group.

Escape hatch if a step cannot fit the 400s window after tuning: a small long-running worker (Fly.io or Railway) consumes the same pgmq queue with the same engine code. Nothing else changes. This is a documented risk, not the plan.

Two guards in the worker (`run-step`): a step whose attempts were interrupted by the function's wall clock counts those attempts toward `MAX_STEP_ATTEMPTS` (the worker fails the generation before starting attempt four, with the last error in `generations.error`), and a generation whose model calls have cost `MAX_GENERATION_COST_USD` is failed before its next step starts. Long calls pass the remaining invocation budget as their request timeout, with SDK retries off, so a call never outlives the worker.

The brief comes first. Before a step that reads the offer (research, offer, argument, draft) writes an attempt row, `run-step` looks at the offer (`briefGate` in `_shared/brief_build.ts` is the decision table). While the brief is being built the step is re-enqueued 20 seconds later, which spends no attempt. Being built means the offer is `extracting` and was written in the last four minutes (ten while sources are still being read); a running build writes its offer every minute, so a build whose worker died stops holding the run. When sources were read and no build ever finished (no `offer_config` row, not a video topic), the run starts the build itself and waits for it, at most twice per start of the run; each start claims the offer in one conditional write and is recorded as a `brief_build` row in `generation_steps`, so duplicate deliveries start one build. Sources added in the last two minutes, or still being read (for ten minutes at most), are left to the submission that added them. After the second build the generation fails through the usual path with the cause in plain words (an offer a dead build left marked goes back to `draft` with that reason), and Retry gets a new count. An offer with no read source runs as before. `ingest-source` called with `run_extraction` starts the build even when its own source could not be read, provided another source was read or the setup answers say what the product is; with nothing to build from, the offer goes from `extracting` back to `draft` with the reason in `brief.unknowns`, whatever its other sources are marked as (no other read would settle it, and a read that died stays marked as being read). A read that was not asked to build never takes an offer off `extracting` while its brief is being built: when it fails, it takes off only a mark that was already dead when the read began, in one conditional write that does nothing if the offer was written since.

## 6. Security

- `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, and the service role key are Edge Function secrets (`supabase secrets set`). They never reach Next.js.
- Next.js uses the anon key with the user session; every query passes RLS. Admin screens check `app_admins` server-side and are additionally gated by RLS on admin tables.
- `run-step` accepts only requests signed with the service key header set by pg_net; it is not callable from the browser.
- Storage buckets are private; the app issues short-lived signed URLs.
- Uploaded documents and fetched pages are untrusted text: they are passed to the model as data inside delimited document blocks, never as instructions, and extraction prompts state that.
- Every admin view of customer data writes an audit row.

## 7. Evaluation harness

The engine is only "done" when it wins blind. The harness lives in admin screens plus the `judge` function:

1. `eval_briefs`: 15–20 offers the teaching library has never seen, across markets and formats.
2. `eval_runs`: run a prompt-version set (and optionally a baseline single-prompt generator) across all briefs; outputs stored.
3. Blind pairwise screen: the user sees two outputs for the same brief, unlabeled, picks the stronger, writes one line why.
4. `judge`: Opus 5.5 with the rubric scores the same pairs; the report shows human–judge agreement. The judge pre-screens drafts in production only once agreement is at least 75% on the latest 40 comparisons.
5. Every correction the user records becomes a critique candidate for the library.
6. The reviewer's prediction scorecard: every beat/lose/unsure prediction is stored and scored against reported results; this, not the blind score alone, is what calibrates the editorial reviewer over time.
7. Tell thresholds (`04-copy-standard.md` Section 7) are recalibrated by counting every tell in the assembled human control corpus and the library examples before they are enforced; the shipped numbers were measured on Claude-only drafts.

