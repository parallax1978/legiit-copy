# Execution plan

Build everything at once: phases below are work packages built in parallel, not release stages, and there is no beta. Gates stay as quality checks the engine must pass before launch. The teaching material, controls and calibration data are sourced by the build, not supplied by the user.

## Phase 0: Foundations (week 1)

Goal: a deployable skeleton with auth, tenancy, CI, and the logging that every later phase depends on.

- [x] 0.1 Scaffold `apps/web` (Next.js 15, TS, Tailwind, shadcn/ui), `supabase/` (CLI init), `tools/engine-cli`, root `package.json` workspaces, `.env.example`
- [x] 0.2 Supabase project: enable `pgvector`, `pgmq`, `pg_cron`, `pg_net`; link CLI; secrets set for `ANTHROPIC_API_KEY`
- [x] 0.3 Migration 001: `workspaces`, `workspace_members`, `profiles`, `app_admins`, RLS helpers, auto-create workspace on signup
- [x] 0.4 Auth: magic link only, `@supabase/ssr` middleware, protected `/app` routes, sign-out
- [x] 0.5 Migration 002: `llm_calls`, `prompt_versions`, `usage_events`
- [x] 0.6 `_shared/engine/llm.ts`: Anthropic wrapper (model, effort, structured output, logging to `llm_calls`, cost from a price table, retries, refusal fallback)
- [x] 0.7 GitHub Actions: lint, typecheck, Vitest, Deno tests, migrations validated against Postgres; deploy functions and migrations on `main` (Vercel previews come from the Vercel GitHub app)
- [ ] 0.8 Sentry wired into web and edge functions (needs the Sentry project; `llm_calls` and `audit_log` carry errors today)
- [x] 0.9 `CLAUDE.md` conventions verified against the scaffold

Gate: a user can sign up, land in a workspace, and an edge function can make one logged Claude call.

## Phase 1: Engine prototype and teaching set (weeks 2–4)

Goal: prove the pipeline beats a good single prompt on unseen offers, using the CLI only. The step contracts, rubric, tell detector, claims rules and format specs come from `docs/04-copy-standard.md`; do not reinvent them in prompts.

- [x] 1.0 Corpus acquisition, done by Claude Code sessions with no input from the user (first pass in `research/corpus/`: 188 controls, 134 split-test pairs, 75 critique pairs, 24 eval briefs; gaps listed in `research/README.md`). Targets: 60 or more documented controls across the v1 formats with recorded results or documented longevity; 150 or more split-test pairs with known winners (the ground truth for judge calibration); 100 or more human DR documents per format for tell calibration, including financial and info-product promotions and emails. Sources are listed in `03-copy-research.md` Section 12: public-domain texts (Hopkins, Caples-era ads), NextAfter's experiment library, Conversion Rate Experts and Copyhackers case studies and teardowns, Unbounce and VWO published tests, swiped.co annotations, Agora-family promotions posted publicly, Hatch's *Million Dollar Mailings* and the Axel Andersson award list, *Who's Mailing What*, publicly posted webinars and VSLs, archived practitioner emails. Every item gets a rights status; full text is stored only for public-domain or licensed items, otherwise structural annotations, brief excerpts and the URL. A counsel review of the storage policy is scheduled before beta

- [x] 1.1 Format specs: `email_single`, `email_sequence`, `sales_page`, `order_form` (sections, length bands, musts, must-nots from the standard Section 9; zod output schema)
- [x] 1.2 Schemas for every step input/output; `generation_steps` output contracts
- [x] 1.3 Step 0 intake: sources → brief + typed, graded claims ledger + per-offer config + questions (structured output)
- [x] 1.4 Step 1 research with web search/fetch: tagged verbatims with sources, competitor table and logo-swap test, awareness and sophistication per segment, proof inventory graded A–F, objection map, story inventory
- [x] 1.4b Step 2 offer construction: options sheet, chosen variant, denominated guarantee, deadline mechanism, promise/delivery gap; terms become ledger rows pending approval
- [x] 1.5 Step 3 argument: twenty candidates by search, desire and proof gates, anchored rubric C1–C14 (port `research/rubric/magnitude.py` and `agree.py` to TypeScript), three finalists, thesis sentence, two losers kept
- [x] 1.6 Step 4 draft in the standard's order (offer block and order form, bullets and proof, body, three leads, headline last), per-section prompts, inline ledger IDs, pre-draft interrogation; section-by-section drafting for long formats
- [x] 1.7 Steps 5–9: cold read on a different model with skim-path readback; editorial gates A–D with control prediction and the critique format; mechanical tell detector and format hard gates ported from `research/tells/analyze.py`; ten-step factual review with `line → rule → rewrite` output and cross-asset consistency; revise under DO NOT TOUCH; loop control
- [x] 1.8 CLI: `deno task engine run --brief briefs/x.json --format sales_page` writes every step output to a folder; `engine baseline` runs a single-prompt generator for comparison
- [ ] 1.9 Teaching set v0: collect 30–50 examples across v1 formats; Claude Code drafts annotations (lesson, why the argument works, where proof lands, what keeps the reader moving); user validates in batches of 10
- [ ] 1.10 Critique pairs: load the 36 in `research/critique_pairs_v0.json` and grow the set from the acquisition sources toward 150 documented split-test pairs; the library gets a loser flag and separately retrievable sections
- [x] 1.11 Migration 003: `examples`, `critiques`, embeddings via `embed` function; retrieval implemented
- [ ] 1.12 Eval briefs: 15 unseen offers across markets; `eval_runs` tables; CLI `engine eval --prompt-set v1`
- [x] 1.13 Minimal admin page (behind `app_admins`): eval results table and the judge calibration report (accuracy at picking the documented winner on held-out split-test pairs); a blind pairwise screen for optional human spot-checks
- [ ] 1.14 Prompt tuning rounds against the rubric; record each round's win rate
- [ ] 1.15 Cost and latency per step measured; `max_tokens` and effort per step set from data
- [x] 1.16 Tell-threshold calibration (first pass: `research/tells/human_calibration_report.md`, 899 human documents; thresholds applied to the detector). Still to do: count every tell in the library examples against engine drafts; re-run `gen_ai_corpus.py` with at least one non-Claude model; set the Tier weights and the per-format cadence floor from that data
- [ ] 1.17 Reviewer prediction scorecard: every editorial verdict stores a beat/lose/unsure prediction against the control; results are logged as they come in

Gate: the judge first picks the documented winner on at least 70% of held-out split-test pairs; then engine output wins at least 70% of blind pairwise comparisons against the baseline across the eval briefs as adjudicated by that judge. Human spot-checks are optional and never block. Measured cost per sales page is within the budget in `00-requirements.md` § 7 or the budget is revised deliberately.

## Phase 2: Core product (weeks 4–6)

Goal: a customer completes the whole flow without help.

- [x] 2.1 Migration 004: `offers`, `offer_sources`, `offer_claims`, `offer_research`, `offer_questions`, `voice_profiles`
- [x] 2.2 `ingest-source` function: URL fetch, PDF/DOCX/TXT parsing, text stored; Storage bucket and signed uploads
- [x] 2.3 Offer screens: create (URL / upload / describe), extraction review, claims ledger editor (typed rows, evidence grade, approval), offer options sheet with approval, questions, research dossier view with refresh, voice profile (measured parameters, idiom bank, exemplar paragraphs, story inventory)
- [x] 2.4 Migration 005: `generations`, `generation_steps`, `angles`, `drafts`, `draft_flags`, `draft_feedback`; pgmq queue, cron schedule, `run-step` function wired to the engine
- [x] 2.5 Generation wizard (format → purpose → options → confirm with cost estimate)
- [x] 2.6 Progress page with Realtime timeline; resumable after reload; failure states with retry
- [x] 2.7 Draft view: structured blocks rendered per format; side panel (argument, sources, flags, alternatives); "try another angle"
- [x] 2.8 Editor: TipTap on markdown, user versions, compare versions, `rewrite-passage` function for targeted rewrites
- [x] 2.9 Exports: copy, Markdown, HTML, TXT, DOCX (`export` function); sequence export per email; order form and close exported together so the deal is stated identically
- [x] 2.10 Dashboard, offer list, generation list, workspace settings, members and invites, profile
- [ ] 2.11 Transactional email via Resend (auth SMTP, invites, draft-ready notification)
- [x] 2.12 Playwright config and smoke tests (landing, login redirect); the signed-in flow needs a live project

Gate: five test users (not the builder) each produce a usable email and sales page without assistance; median time-to-draft recorded.

## Phase 3: Quality loop and admin (weeks 6–7)

- [x] 3.1 Admin: teaching library CRUD with annotation editor and tag taxonomy
- [x] 3.2 Admin: prompt versions (edit, diff, activate per step with model and effort); generations record the version set used
- [x] 3.3 Admin: eval runs from the UI; `judge` function; human–judge agreement report
- [x] 3.4 Admin: cost and latency dashboards from `llm_calls`; failed jobs with retry; support view with audit log
- [x] 3.5 Draft feedback captured in the editor; "promote to critique" action for admins
- [x] 3.6 Per-workspace instruction memory (learned preferences from edits), shown and editable by the user

Gate: a prompt change can be shipped and measured end to end from the admin UI without touching code.

## Phase 4: Format expansion (weeks 7–10)

For each format: spec, 8–10 examples, 3–5 eval briefs, prompt tuning, gate at the same 70% blind win rate against baseline.

- [x] 4.1 VSL script
- [x] 4.2 Webinar package (registration page, show-up sequence, script and slide outline, pitch)
- [x] 4.3 Paid ads (Meta/IG, Google RSA, YouTube script) with per-platform constraints in the spec
- [x] 4.4 Organic social posts (LinkedIn, X, Facebook, Instagram)
- [x] 4.5 Opt-in page, upsell/OTO, order bump
- [x] 4.6 Product description, SMS, advertorial, cold email
- [x] 4.7 "Campaign" (funnel) object: one argument carried across ad, opt-in, email, page, order form and upsell, with the cross-asset consistency check and a reviewer pass that reads only the first screen of each asset
- [ ] 4.8 Formats still without a spec: downsell, application and call-booking page, quiz funnel, webinar invitation emails, cancellation flow, UGC video script, X thread, replay page

## Phase 5: Hardening and launch

- [x] 5.1 Usage metering per workspace (counters and usage page); soft limits and warnings not yet enforced
- [x] 5.2 Rate limiting on generation creation; abuse controls on uploads and URL fetch (size, SSRF allowlist)
- [ ] 5.3 Job recovery drills: kill a step mid-run, verify retry and no double usage; dead-letter review in admin
- [ ] 5.4 Onboarding flow with a sample offer; empty states; help copy
- [x] 5.5 Legal page placeholders, workspace delete; privacy text and data export still to write
- [ ] 5.6 Security review pass (RLS tests per table, secrets audit, dependency audit)
- [ ] 5.7 Backups verified; point-in-time recovery enabled
- [ ] 5.8 PostHog events for the funnel; weekly eval round on new eval briefs
- [ ] 5.9 First three one-variable A/B tests against real controls (engine lead, email and ad), sample sizes computed in advance; results and 30-day refunds logged against the reviewer's predictions

Gate: beta users reuse output with limited rewriting (self-reported and measured by edit distance between system draft and exported version).

## Later (explicitly out of scope now)
- Stripe subscriptions, plans, overage packs, customer portal
- Team-level approval workflows, API access, integrations (ESPs, page builders)
- Fine-tuning on preference pairs (DPO) once there are several hundred validated comparisons

## Order of work for the first sessions

1. Phase 0 end to end (one or two sessions).
2. Phase 1 items 1.1–1.8 with a single hand-written brief, iterating on the CLI until a sales page and an email read well.
3. Teaching set and eval briefs (1.9–1.12) in parallel with prompt tuning.
4. The blind comparison admin page (1.13) and the first scored eval round.

- [x] The writing steps rebuilt around what the masters did: a short writer's prompt (draft v19, revise v19), the material said plainly once with the facts deduped, whole exemplar pieces per format family, short pieces written whole in one call with the three openings written to the same body; the rulebook stays with the reviewers. The plain-words research merged into the detector and the tell edit (v16).

- [x] The engine writes the product sentence itself (argument v21 returns it once per run; the setup's sentence overrides it) and the intake (v17) writes the one line as a friend would say it and one row per decision an example report shows, so a user who fills nothing in still gets the product said plainly and a proof told as one decision.

- [x] Manner: a piece is written in one master's manner (docs/04 Section 12, `prompts/manners.ts`), chosen on the piece ("Written like" in the wizard) or picked by the engine per format family; the writer (draft v24, revise v24) reads it as a WRITTEN LIKE line with that master's exemplar first, and the three openings are three masters' ways in for the cold read to pick.
- [x] Eight more manners from the format research (`research/format-masters/`, 23 formats, fact-checked): Makepeace, Palmer, Fladlien, Brunson, Aagaard, Harmon Brothers, Dubin, Settle, each with an original exemplar, and the engine's default now per format where the research ranked one of them first (sales letter, long VSL, webinar, upsell, order bump, opt-in, short VSL, YouTube ad).
- [x] Shape: every piece drawn its own rhythm from the human ranges (docs/04 Section 13, `draft/shape.ts`), seeded by the generation id; the writer reads counts, the revision keeps them, the tell edit's cadence note points at them (draft v25, revise v25, tell edit v18, editorial v23); five new tells for the patterns the owner read as sanitized (even rhythm, repeated paragraph openers, the imagined reader scene, reassurance adjectives, the "and why" tail).
- [x] The promise's place (rule 8): at the turn, with the product's first mention, after the trouble is told whole; the mechanical pass flags a promise dropped early between two paragraphs of trouble (`promise_early`) and the revision moves it (draft v26, revise v26; argument v23, editorial v24, offer v20, intake v19 carry the rule). Tightened the same day: the promise comes with the product's name or right after, never the sentence before it ("This time you show him..." was the result), and the announced turn is a tell (`announced_turn`; draft v27, revise v27, argument v24, editorial v25, offer v21, intake v20).
- [x] Each sentence follows (rule 40): "The page goes up. Nobody read the ten pages it had to beat." gave a cause where the result belonged and could be read two ways; the writer says what happens before why, tells a two-way failure whole in absolutes (nobody reads it, no one buys) and says each sentence one way (draft v28, revise v28); the cold read reports a line it had to supply a step to or pick a meaning for as read twice (cold read v6; argument v25, editorial v26, offer v22, intake v21 carry the rule).
- [x] Every sentence earns its place (rule 40): no truism ("Every keyword a client wants to rank for already has ten pages on page one"), no setup sentence whose only job is to introduce a noun; the thing is named inside the sentence that does work with it (draft v29, revise v29; cold read v7 reports a line it hunted for the point of; argument v26, editorial v27, offer v23, intake v22 carry the rule).
- [x] Rewrite a page from its URL (`/app/rewrite`): the page is read into an offer of its own (ingest-source, intake), the user confirms the page type from a plain-words guess (`lib/page-format.ts`), and the piece is written in that format with the page's own copy as the control the copy chief predicts against (`control_text`, `skip_offer`); no engine change. A page the fetch sees only the shell of (an app that draws itself in the browser, a claude.ai artifact) is opened in headless Chromium on the web tier (`lib/render-page.ts`, puppeteer-core with the minimal serverless Chromium package on Vercel, its binary fetched into /tmp once per instance; `CHROMIUM_PACK_URL` overrides the pack, `CHROMIUM_PATH` points at a local browser) and every frame's copy is read into a text source. Both reads keep the page's layout as marks (`# ` headings, `[Button]`, `[Field]`, `- ` lists, `[Nav]` and `[Footer]` folded to a line): `_shared/html_text.ts` over fetched markup, `lib/page-outline.ts` over the live DOM. A page under 80 words after both is reported as unread, and its copy can be pasted.
- [x] A short piece in a quarter of the time: the overrun retries become the first attempt (twelve candidates at two rungs less thinking, one-sentence scoring rationales at one, the one-call draft and the three leads one rung lower, research synthesis one rung lower; the 7-day log showed the first attempts running past the output budget on 70 to 100% of runs and being redone exactly so), the desk recognizes the product by its short name (`productNameForms`: "Command Center by Legiit" is "Command Center" in the copy, so cutting the preheadline no longer reads as cutting the introduction and gets restored every round), and a stalled review loop ships instead of repeating itself (`reviewsStalled`: the same gate on the same quoted line two reviews running). Argument prompt 27 carries the twelve-candidate standard.
- [x] Hand the rewrite back to the page: the Export menu's "For Claude" item copies one message (what to do, the new copy with its marks explained, the page's copy as it is now for matching) to paste into the Claude conversation that holds the page. For a rewrite the engine first places every block of the draft onto the page's current copy (`export` kind `claude`: one call of `prompts/placement.v1.ts` on the cold read's model, checked by `engine/handoff.ts` so every block lands once and every quoted line is a real line) and writes exact REPLACE / ADD / REMOVE instructions, page order, old line quoted, new text verbatim from the draft; blocks the placement could not put anywhere are listed at the end to place. Without a page (not a rewrite) the message is the marked copy (`claudeHandoff` in `components/editor/markdown-blocks.ts`).
- [x] An offer whose page draws itself is read, and a brief call that comes back malformed is not lost: adding a URL to an offer (New offer, Add sources) opens it in the headless browser first (`browserReads` in `actions/offers.ts`, 45 s for the call's addresses, the rest to the plain fetch), since a Legiit gig page fetched plain read as its hidden popups only; the model wrapper checks an answer before it logs the call and records a format failure on the call's row (`InvalidOutputError`); intake reruns a brief or ledger call once with the fields named (intake v23); and a run whose offer has no brief builds it before retrying (run-step), where it used to retry research three times against an empty brief; an offer left "extracting" for four minutes with every source read (a brief build whose background task died) counts as not being built (`STALE_EXTRACTING_MS`), since that is what kept the recovery from running for the Keith Hawkins offer on 17 November.
- [x] Organic YouTube scripts with no offer (`/app/video/new`; docs/04 Section 14 from research/organic-video): a topic, what the viewer walks away with, who it is for, the length (a Short, 5-8, 8-12, 15-20 minutes), the kind of video or the research's pick, who is on camera, one optional ask, notes and up to five reference links. The topic becomes a record of its own (`offers.setup.video`, left out of every offer list) holding the references and the research's sourced facts; the run researches the topic (what viewers ask, what the videos already on it promise and leave out, the facts with sources, search or browse), writes six packaging angles and picks the one the research can pay off best, then the video writer, a viewer cold read, the video copy chief (gates A promise, B opening and route, C facts, D voice) and the video reviser. Formats `youtube_video` (the body splits into a second drafting call only for 15-20 minutes) and `youtube_short`. The run view shows the chosen title, thumbnail text, first line and promise; Write another reopens the video form.
- [x] The lead offer's terms survive every revision: a Black Friday page lost its 100,000-credit bonus when a Gate B note said cut the credits from the opening and keep the bonus lower, quoted only the line it left, and the reviser (which may change only quoted lines) cut it with nowhere to put it; the final pass flagged the loss and shipped. The desk now keeps a block whose lead-offer term (money, big numbers, percentages, dates, spans from the brief's lead offer and price, minus figures the user dropped) would otherwise vanish from the piece (`offerTerms`, `statesTerm`, `offerKept`, with a retry note that says where to say it), the copy chief quotes both lines when a note moves a thing (editorial v29), and the reviser moves an offer term rather than losing it (revise v31).\n- [x] The page announces its own sale: a rewrite whose page opens on Black Friday, a discount, a promo code or a limited-time offer (`awarenessFromPage`, the first 800 characters of the page's own copy, the menu and footer folds aside) puts the reader at most aware without the user saying so, after the user's own setting and the purpose; and a short piece's review loop is one round shorter (`SHORT_PIECE_REVISION_CYCLES` = 2, `maxRevisionCycles` in the pipeline state from `shortPiece`), since the 17:02 run on the new engine spent 23 of its 29 minutes in four review rounds on a page of a few hundred words.\n- [x] What the user asks the piece to do binds the reviews: the copy chief and the reviser see the purpose and instructions in their material (editorial v28, revise v30; docs/04 Section 6) and may sharpen a thing the user asked the piece to stress, never cut it; a purpose that names a sale, a deal or a launch price puts the reader at most aware (`awarenessFromPurpose`, the standard's offer lead), and both the wizard and the Rewrite form carry a "who lands on it" choice (`lib/awareness.ts`, `options.awareness`) the engine already honoured. A Black Friday page lost its "not the normal price" crosshead to a secondary note because the chief never saw what the user had asked for.
- [x] One path to read a page: Read it opens the page in the headless browser inside the same server action (`readPageIntoOffer`, 38 s of the action's minute) and stores what it read as the offer's text source, so an app shell, a page that fades its sections in and a plain page all go the same way with nothing waiting on the user's tab; the plain fetch is the fallback when the browser could not open the page, and the form's own browser read remains for a page picked up later.
- [x] A page being rewritten is never lost: the offer carries a `rewrite` marker in its setup (`markRewrite`, `lib/rewrite-marker.ts`; a setup save keeps it), the Rewrite page lists the pages started (being read, read with the word count, could not be read, written with a link to the piece) and picks one up from `?offer=<id>` with the polling and the browser read resuming, the form writes that address as soon as a read starts, the offer page shows a Rewrite the page button, and the copy list's Rewrite a page button counts the pages read and not yet written. The page reads count only the page's own copy (`pageBody`, `pageWords`: the nav and footer folds and the marks are not words, so a shell with a long menu stays under the floor and a nav's Pricing link does not make a pricing page), the walker reads headings, buttons, folds and cells through its own skip and hide rules (no glued words across line breaks, no script or hidden text), opacity no longer counts as hidden and the browser scrolls the page before reading it so sections that reveal on scroll are there; the regex read folds headings whole, stops bodies at the next tag of their name, keeps a list item's dash and an image's alt.
- [x] A cold email opens on the reader (the owner's rule of 2026-12-10, docs/04 Section 9): two runs shipped emails that opened on the sender (his name and what he does), and the second quoted strangers from a forum. Line one is about the reader and states the fact that puts him on the list as the user gave it; nothing about the sender stands before the sign-off, which is his first name; no stranger is quoted or cited. The format carries three machine gates (`cold_email.sender_first==0`, `cold_email.stranger_quotes==0`, `cold_email.signoff_extra==0`) that the copy chief and the reviser read as plain sentences; the sender gate reads the sender's trade with "like yours" added as his trade, counts his credentials, his company and his last name anywhere before the sign-off, and reads a line one that names the reader's business as about the reader; the reader's own state as the user gave it ("no website yet") is a fact, never a weakening admission, even with the sender in the sentence, while the seller's own lack ("we have no website yet") still is one; a line that states the offer's own price is not an invented scene about him; the tell edit keeps the first line of the email and of each follow-up about the reader; the writer studies three cold emails that open on the reader and takes a master's manner as a voice only; the yearly price keeps its row in the writer's facts, and the desk puts a ledger tag a revision took off back beside the figure it kept. The approved email is a test fixture only, never an exemplar or prompt text (draft v30, editorial v30, factual v17, revise v32, tell edit v19; the cold read stays at v7).

## Open decisions (user)

| Decision | Default if not decided |
|---|---|
| Product name and domain | Decided: Legiit Copy; branding shared with Legiit Leads and Legiit Keywords |
| First market for the beta (e.g. course creators, agencies, ecommerce, info products) | Info products and online courses |
| Sign-in methods | Decided: magic link only |
| Storage policy for copyrighted examples | Full text only for public-domain or licensed items; otherwise structural annotations, brief excerpts and the URL; study only, never reproduce; counsel review before beta |
| Claims policy | Decided: nothing prohibited; risky claims flagged for the user's decision with rule and rewrite; engine fabrications are the only hard stop |
| Who judges evals | A judge model calibrated on documented split-test pairs; human spot-checks optional |
| Default model set | Opus 5.5 for every step; Sonnet 5.5 trial on research synthesis, extraction, and factual review after Phase 1 |
