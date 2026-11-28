# Live-classroom two-session browser harness

Runs the **real** classroom code in **real Chromium**, with a coach and students in separate browser
contexts, without touching any Supabase project, Zoom account or `.env` value.

```
npm run test:classroom
```

## What is real, what is faked

| Real | Faked / stubbed |
| --- | --- |
| `ClassroomStateProvider`, `ClassroomShell`, `ClassroomBoard`, `ClassroomChat` (bundled with esbuild, styled with the project's Tailwind config) | Supabase Realtime (broadcast + presence) → Server-Sent Events in `server.ts`, incl. the REST broadcast endpoint the server code POSTs to |
| `src/actions/classroom.ts`, `src/lib/classroom-v2/*`, `src/lib/classes/membership.ts` (run in Node by `vite-node`) | Database → in-memory `tests/unit/classroom/_fakeDb.ts`; login → `x-user` header |
| Chess rules, reducer, access guard, chat merge logic | **Zoom** (a placeholder panel), the Stockfish worker, curriculum/puzzle/homework actions |

So it proves board sync, chat, access control, reconnect and layout of the app code. It does **not** prove
Zoom audio/video, real Supabase Realtime behaviour/latency, RLS policies, or multi-instance serverless behaviour.

## Scenarios (`run.mjs`)

1. coach ⇄ student moves (UI click-to-move), FEN/PGN/move list identical in both browsers and in the database
2. chat both ways, exactly-once delivery, private whispers never reach another student, history after reload
3. access control (outsider, other coach)
4. two people moving at the same instant
5. server refuses a move other browsers already showed → everyone is taken back
6. connection dropped (socket cut + browser offline) and restored
7. layout at 1440×900, 1366×650, 1024×768, 820×1180, 390×844 (board not clipped, video/board/status badges don't overlap, no sideways scroll, chat input reachable)

## Proving a fix is real (run the same checks on older code)

```
git worktree add --detach /tmp/wt-before <commit>
# give the worktree a node_modules (junction/symlink to this repo's)
SRC_ROOT=/tmp/wt-before OUT=tests/harness/classroom/dist-old PREFIX=/old node tests/harness/classroom/build.mjs
HARNESS_PORT=4311 SRC_ROOT=/tmp/wt-before npx vite-node --config tests/harness/classroom/vite.config.ts tests/harness/classroom/server.ts &
HARNESS_URL=http://127.0.0.1:4311 BUILD_BASE=/old node tests/harness/classroom/run.mjs      # behaviour
HARNESS_URL=http://127.0.0.1:4310 LAYOUT_BASE=/old node tests/harness/classroom/run.mjs      # layout only
```
(On Git Bash for Windows set `MSYS_NO_PATHCONV=1` so `/old` is not rewritten into a Windows path.)

## Notes
* `react-chessboard` v5 calls React's `use()`; the Next App Router vendors a React that has it, plain React 18.3
  does not, so `build.mjs` polyfills it for the harness bundle only.
* Screenshots land in `shots/` (git-ignored).
