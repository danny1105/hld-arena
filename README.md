# HLD Arena

A local, single-user practice room for **high-level system design (HLD) interviews**.
You get a random question, a timer and an Excalidraw whiteboard. When you are done, the Claude Code CLI reviews your diagram against a fixed Staff-level rubric. You can also ask an optional on-demand "trainer" for hints while you work.

Everything runs on your machine: a Fastify server bound to `127.0.0.1`, a React single-page app, and a local SQLite database (Node's built-in `node:sqlite`) plus submission files under `data/`. The only network use is the Claude Code CLI you already have installed, and only when you explicitly ask for a review or a hint.

> **Status:** early (v0.1.0), private-use tool. See [Known limitations](#known-limitations) for what has not been verified.

---

## Features

- **Random question draw** from a curated bank (38 questions, with category and difficulty), filterable by **track**: Big Tech, HFT / Trading, AI Labs, Indian Companies. Tracks are topical tags, not claims about any company's actual interviews.
- **Interview workspace**: timer, Excalidraw canvas, a context/notes field, and persistence of the active interview, so a refresh does not lose your work.
- **Drawing exports**: each submission stores `design.excalidraw`, `design.png`, `context.json` and `metadata.json`.
- **AI review** (Claude Sonnet, high effort): produces a structured report with category scores, strengths, gaps and a verdict. The **score and verdict are computed in code**, never by the model.
- **AI trainer** (optional, hidden by default): *Get a Hint*, *Deeper Hint* (depth 2, then 3) and *Check My Direction* (an unscored assessment). Needs a one-time per-interview opt-in.
- **Evaluation dashboard**: dark-themed, interactive report view with history.

## Requirements

- **Node.js >= 22.12**
- **npm**
- **[Claude Code CLI](https://docs.claude.com/en/docs/claude-code)** on your `PATH` (or set `claudeBin`), logged in. Required only for reviews and the trainer; the rest of the app works without it.

## Quick start

```bash
git clone https://github.com/danny1105/hld-arena.git
cd hld-arena
npm install
npm run arena
```

`npm run arena` builds the web app if sources changed, starts the server at **http://127.0.0.1:4317** and opens your browser.

- Set `ARENA_NO_OPEN=1` to skip opening the browser.
- Port `4317` and host `127.0.0.1` are fixed in `scripts/arena.ts`. If the port is busy the command exits with a clear message.

## Using it

1. **Start a question**: click **New Question**. *Choose question* (default) lets you search and filter the whole bank by track, difficulty and category, then press **Start Practice**. *Random question* draws a mock-interview question from the selected track (or All Tracks) without repeats. You can also press **Start** / **Practice again** on any question in the Progress tab. Your track choice is remembered in the browser.
2. **Read the problem statement** Arena draws in a locked block at the top-left of every new canvas (a curated interviewer-style scenario that says what to solve, not how). Then **design on the canvas** and write your own requirements and assumptions: the block is context only and earns no credit. Unlock it with Excalidraw's lock toggle if you want to edit or delete it; it is never recreated. A canvas holding only the block is not an attempt. Work is persisted as you go.
3. *(Optional)* Click **Show Trainer**, press *Allow trainer for this interview*, then ask for a hint. Opening, closing or browsing trainer history never calls Claude.
4. **Submit & Review**: your work is saved as an immutable submission, you confirm, then Claude reviews it once. You can cancel a running review.
5. Read the report: per-category scores, evidence, gaps and the computed verdict.

### How review scoring works

The model returns per-category scores and findings validated against the `review.v1` JSON schema. `src/review/rubric.ts` (rubric `staff.v1`, target level *Staff Software Engineer*) then computes the total and verdict deterministically. Out-of-range scores are rejected, not clamped. Categories marked not-applicable are excluded and the rest normalised to 0-100.

| Category | Max |
|---|---|
| Requirements | 10 |
| High-level architecture | 15 |
| Scalability and capacity estimation | 15 |
| Database design and consistency | 15 |
| Reliability and fault tolerance | 15 |
| Technical decisions and trade-offs | 15 |
| Security | 5 |
| Observability and operations | 5 |
| Diagram and written communication | 5 |

Verdicts: Strong Hire, Hire, Lean Hire, Borderline, Lean No Hire, No Hire.

### Progress tab

The **Progress** tab in the header summarises your preparation. It is derived on every request from the saved sessions, submissions, reviews and trainer records (nothing extra is stored, nothing is modified, and it never calls Claude).

- **Attempt**: one design session with a drawing or a submission. Opening a question does not count. Several submissions in one session are revisions of the same attempt. The date shown is when the question was drawn.
- **Completed**: at least one review that finished with a valid score (a finite number from 0 to 100). It means covered, not mastered. Failed, cancelled and interrupted reviews never count, and neither does a stored score that is missing or out of range; those records are listed in the question's history and a notice explains the exclusion.
- **Independent vs assisted**: an attempt is *assisted* if a trainer hint or direction check completed, or a submission snapshot says so. It is *independent* only when the records show no assistance (a submission snapshot, or a drawing-only session created after assistance tracking began). Otherwise it is *not recorded*.
- **Latest / Best (all)**: overall history on one rubric version, assisted attempts included. **Indep. change** is the last independent attempt's score minus the first, on one rubric version, and needs two independent attempts. **Independent only** average: the latest independent score per question, current rubric only. Unavailable values show as an em dash, never as zero.
- Scores from different rubric versions are never compared.

Deferred limitations: last activity also moves when a session is saved again; a drawing identical to an already-reviewed one reuses that review, so the later attempt shows no evaluation of its own; comparability considers the rubric version only (not prompt, schema or model); the trend x axis is one step per evaluation, not proportional to time.

### Trainer behaviour

- Model: Claude Sonnet at **Medium** effort (config can lower to **Low**; High is reserved for final reviews).
- Output is content-only (`trainer.v2`); the server adds type, depth and whether a deeper hint is available.
- Capped per interview (default 10 successful, 15 total attempts including failures, so retries cannot bypass the limit).
- Submitting for review stops any running trainer request first.
- Each submission records an *independent* vs *assisted* snapshot in `metadata.json`. It **never affects the score**.

## Configuration

Optional file `data/config.json` (strict schema, unknown keys are rejected):

| Key | Default | Notes |
|---|---|---|
| `reviewBudgetUsd` | `0.3` | Passed as `--max-budget-usd`. A request to the provider, **not a guaranteed cap**. Max 10. |
| `reviewTimeoutMs` | `600000` | 1 s to 30 min. |
| `claudeBin` | `"claude"` | Path or name of the Claude Code CLI. |
| `trainerBudgetUsd` | `0.03` | Per request, same caveat. Max 2. |
| `trainerTimeoutMs` | `120000` | 1 s to 10 min. |
| `trainerEffort` | `"medium"` | `"medium"` or `"low"` only. |
| `trainerMaxSuccessful` | `10` | Successful requests per interview. |
| `trainerMaxAttempts` | `15` | All requests that reached Claude. Must be >= `trainerMaxSuccessful`. |

Review and trainer **model and effort are fixed by policy** and are not configurable. There is no fallback model.

Example:

```json
{ "reviewBudgetUsd": 0.5, "trainerEffort": "low" }
```

## Privacy and safety

- The server listens on `127.0.0.1` only.
- Claude is invoked as a **fail-closed CLI subprocess with no tools and no MCP**; the diagram image and context are passed via stdin (stream-json) and the reply is schema-validated.
- Cancelling kills the Claude process but cannot reverse usage already incurred. Failed, interrupted or cancelled reviews are never retried automatically.
- Cost is shown only when the CLI reports it; it is never estimated.
- All your data lives in `data/` (database, submissions, config). It is **gitignored**; do not commit it.

## Development

```bash
npm run typecheck     # tsc --noEmit
npm test              # vitest run
npm run build         # vite build -> dist/web
npm run arena         # build-if-needed + serve
npm run canary -- --confirm-paid   # real-model check (PAID, manual, requested budget $0.10)
```

The canary calls the real model and costs money; it refuses to run without `--confirm-paid`.

### Project layout

```
content/            question bank (questions.ts) and prompt files (reviewer.v2.md, trainer.v3.md)
scripts/            arena.ts (launcher), canary.ts (paid real-model check)
src/server/         Fastify app, config, SQLite persistence, submissions, review + trainer services
src/review/         Claude CLI provider, rubric/scoring, review.v1 schema and JSON-schema validator
src/trainer/        trainer policy, provider and trainer.v2 schema
src/shared/         shared helpers
src/web/            React app: workspace, timer, report view, trainer sidebar, theme
tests/              vitest suites (API, lifecycle, persistence, review, trainer, UI)
docs/ui/            static reference for the report UI
```

## Known limitations

- Dependency ranges (Vite 7, Vitest 3.2, Fastify 5, TypeScript 5.9, `@vitejs/plugin-react` 5) were not all resolved and exercised together in the original authoring environment. Run `npm run typecheck && npm test` after install and report breakage.
- Excalidraw fonts and assets may load from a CDN at runtime; fully offline behaviour is unverified.
- The Excalidraw API is cast to a minimal local interface, and `resetScene` behaviour is unverified at runtime.
- Review quality depends on the model and on how legible your diagram is; treat scores as feedback, not a prediction of any real interview outcome.

## License

No license file is included yet. All rights reserved by the repository owner until one is added.
