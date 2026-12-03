# HLD Arena (Milestone 1)

Local system-design practice: random question title, timer, Excalidraw canvas.

```
npm install
npm run typecheck && npm test
npm run arena      # builds if needed, serves http://127.0.0.1:4317 (ARENA_NO_OPEN=1 skips browser)
```

## Compatibility notes (UNVERIFIED: never installed or built in the authoring environment)
- Pinned: @excalidraw/excalidraw 0.18.1, react/react-dom 18.3.1.
- Ranges not yet resolved together: vite ^7, @vitejs/plugin-react ^5, vitest ^3.2, fastify ^5, @fastify/static ^8, typescript ~5.9, tsx ^4.
- Excalidraw fonts/assets may load from a CDN at runtime (no local `EXCALIDRAW_ASSET_PATH`); offline behavior is unverified.
- Excalidraw API is cast to a minimal local interface; `resetScene` behavior is unverified at runtime.

## AI review (Milestone 3)

Submit & Review saves, creates/retrieves the immutable submission, asks for confirmation, then runs the
Claude Code CLI once: `--model sonnet --effort high`, no tools, no MCP, image + context via stdin (stream-json),
reply validated against `review.v1`. Score and verdict are computed in code (`src/review/rubric.ts`).

- Config (optional) `data/config.json`: `{ "reviewBudgetUsd": 0.3, "reviewTimeoutMs": 600000, "claudeBin": "claude" }`.
  The budget is passed as `--max-budget-usd` and is a provider-requested limit, not a guaranteed cap. Model/effort are not configurable and there is no fallback.
- Cancelling kills the Claude process but cannot reverse usage already incurred. Interrupted/failed/cancelled reviews are never retried automatically.
- Cost is shown only when the CLI reports it; it is never estimated.
- Real-model check (paid, manual): `npm run canary -- --confirm-paid` (requested budget $0.10).

## AI Trainer (optional, on demand)

Header button **Show Trainer** opens a right-hand sidebar (hidden by default; opening, closing, refreshing or browsing history never calls Claude).
Three explicit actions: **Get a Hint** (depth 1), **Deeper Hint** (same topic, depth 2 then 3), **Check My Direction** (bounded assessment, no score).
Uses Claude Sonnet at **Medium** effort (config can lower it to **Low**; High is reserved for final reviews) with the same fail-closed, tool-free CLI setup.
You must press *Allow trainer for this interview* once before the first request; it can be revoked. Optional `data/config.json` keys:
`trainerBudgetUsd` (0.03, a request not a hard cap), `trainerTimeoutMs` (120000), `trainerEffort` ("medium"|"low"),
`trainerMaxSuccessful` (10) and `trainerMaxAttempts` (15, counts failures too).
Submit & Review stops any running trainer request (and confirms the process ended) before the final review starts.
Each submission records an independent/assisted snapshot in `metadata.json`; it never affects the score.

## Question tracks

Each question in `content/questions.ts` has `tracks` (`big-tech`, `hft`, `ai-labs`, `india`; a question may have several) and an optional hand-curated `companies` list (not verified by the app).
The header **Track** dropdown limits which questions *New Question* draws from; the choice is remembered in the browser. `GET /api/tracks` lists tracks with counts.
The trainer's model output is now content-only (`trainer.v2`: topic, title, text, topicAddressed, optional componentRefs/direction); the server adds type, depth and `deeperAvailable`.
