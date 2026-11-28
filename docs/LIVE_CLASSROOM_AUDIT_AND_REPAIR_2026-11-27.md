# Live Classroom — Audit & Repair Report

**Date:** 2026-11-27 · **Branch:** `fix/live-classroom-sync-chat-access` (off `fix/class-visibility-safety`) · **Status:** code changed, **not committed, not deployed**. Production Supabase, Zoom and `.env` were never touched.

## 1. Architecture (discovered, not assumed)

Next.js 14 App Router + Supabase (Postgres + Realtime) + Zoom Meeting SDK (embedded) / Google Meet (separate window). There is no Django, no custom WebSocket server and no custom WebRTC signalling in use.

| Concern | How it actually works |
| --- | --- |
| Entry / auth | `src/app/classroom/[classId]/page.tsx` — admin, assigned coach, or enrolled student |
| State | `ClassroomStateProvider.tsx` (client) + `src/lib/classroom-v2/server.ts` (server actions, `live_session_board_state` row) |
| Realtime | One Supabase Broadcast channel `live-session:<sessionId>`: optimistic **direct client broadcast** + **server REST broadcast** + presence |
| Chat | `classroom_chat` table + the same channel |
| Video / mic / camera / screen-share | Zoom SDK's own UI (`ZoomClassroomVideo.tsx`, `ClassroomZoom.tsx`) |
| Dead code | `useWebRTC.ts` + ~12 `dashboard/ui/Classroom*` files are imported by nothing (≈2,200 lines) |

## 2. Confirmed bugs, root causes, fixes

"Reproduced" = failed in a real-browser run of the **unmodified** code (see §4). "Code-confirmed" = confirmed by reading, covered by unit tests, not reproducible in the harness.

| # | Problem | Root cause | Evidence | Fix (file) |
|---|---|---|---|---|
| 1 | **Any logged-in user could act in any class** — move, chat, lock, undo, end class, read the board | Only `getClassroomChatHistoryAction` checked class membership; every other classroom action only checked "logged in" | **Reproduced** (outsider and another class's coach succeeded) | New `lib/classroom-v2/access.ts`; every action in `actions/classroom.ts` now verifies membership, derives the class from the session, rejects a mismatched class id; idempotency cache is consulted after auth |
| 2 | **A student's quick reply is silently reverted** | Server rejected any student move within 600 ms of a coach move (in-memory timer) | **Reproduced** (DB and both browsers ended with 1 move) | Stale-position check instead: student move is refused only if the stored position is no longer the one they moved from (`expectedFen`) (`server.ts`) |
| 3 | Chat messages shown **twice** (sender and receiver) | Optimistic id ≠ stored id ≠ server-broadcast id; dedupe was by id | **Reproduced** | One UUID per message on every path; stored under that id; merge by id (`chat.ts`, `server.ts`, provider) |
| 4 | **Student → coach message not visible** on the coach's default tab | Whispers were filtered out of the default "Broadcast" tab, no unread cue | **Reproduced** | Coach default tab **All**; unread dots; whisper needs a named recipient (`ClassroomChat.tsx`) |
| 5 | Private chat reached **every student's browser** | Whispers were broadcast on the shared topic and hidden client-side | **Reproduced** (other student's browser held it) | Private messages go only to recipient + sender on per-user topics; students can only whisper their own coach; recipient validated server-side |
| 6 | History chat shows **"Invalid Date"**, raw `[PRIVATE:…]` text, whispers look public | History rows mapped to `timestamp` not `createdAt`; prefix never parsed | Code-confirmed + unit test | `parseChatRow` |
| 7 | Coach actions (undo/reset/navigate/lock/puzzles) can be **dropped by every client** | Per-instance version counter can be lower than clients' version after a cold start/other instance; reducer drops lower versions | Code-confirmed + unit test | `bumpOverlayVersion`: new version always exceeds what the acting client has seen (15 sites) |
| 8 | Two serverless instances can both "win" the same position | Read-then-write, only an in-process queue | Code-confirmed + unit test | Compare-and-swap write on `fen` + `current_move_index`; loser is told and everyone resynced |
| 9 | A move the server refuses stays on peers' boards | Peers apply direct broadcasts before the server judges them; no correction sent | Code-confirmed. **Masked in practice** today: the coach's page re-publishes the board after every change, which happens to heal peers. Kept as defence-in-depth | Server rebroadcasts the stored position on every refusal |
| 10 | Peers trust any `MOVE_PLAYED` blindly (illegal / out-of-turn) | No validation on receipt | Unit + browser tests | `realtimeLogic.evaluateIncomingMove` — must be the next legal move from the displayed position, else ignored/resync |
| 11 | Missed moves after a drop sit unseen until the next move | No catch-up on (re)subscribe | **Reproduced path** (catch-up verified) | Board + chat catch-up on every SUBSCRIBED; unconfirmed local moves are protected |
| 12 | Server-origin events fail **silently** (missing service key, HTTP errors) | `fetch` result never checked | Code-confirmed + unit test | `broadcastToLiveSession` checks status, retries once on 5xx, logs reason (never keys) |
| 13 | Connection indicator lies (`connecting` shown as "Offline"; `handleOnline` marks connected early; hidden on phones) | State machine gaps | Code-confirmed + browser check | Truthful states; offline listener; status dot on all sizes; chat shows a banner |
| 14 | **Zoom client is never left** on unmount/navigation | Code calls `client.leave()`; the SDK has `leaveMeeting()` and `destroyClient()` (typed `any`, so the compiler missed it; error swallowed) | SDK typings checked | Proper leave + destroy, cleanup if unmounted mid-join, `leaveOnPageUnload`, retry destroys first, signed meeting number used, resize via `updateVideoOptions`, **visible** Reconnecting / Ended / Failed states (`ZoomClassroomVideo.tsx`) |
| 15 | Any coach can end **any** class's Zoom meeting / control recording | `endZoomMeetingAction` trusted a browser-supplied meeting number and checked only role | Code-confirmed + unit test | Ownership check; meeting id comes from the class record (`actions/zoom.ts`) |
| 16 | **Board clipped** on short/mid screens | Board sized by width only; the measured size was dead code | **Reproduced** (1366×650 coach: bottom corners unreachable; 1024×768 coach: all four) | Height-aware size on desktop grid (`ClassroomShell/Board`) |
| 17 | **Status badges sit on the board / player bars** at laptop, tablet, phone widths | Anchored to wrapper corners, not the board | **Reproduced** (all non-wide viewports) | In-flow status row above the board |
| 18 | Theater-mode video **covers the chat input** | Fixed PiP in the same corner as the side panel | **Reproduced** (input not clickable) | PiP parks left of the open panel |
| 19 | Production logs print user ids and the full join URL | Ungated `console.log` | Code-confirmed | Dev-only, no URL (`page.tsx`, `actions/classes.ts`) |

Hypotheses I checked and **ruled out**: truncated anon key (key shape is correct locally); fake meeting ids (previous session). I could not determine which of the items above is behind the production symptoms — production data/infra were deliberately not touched.

## 3. Files

Modified: `src/actions/classroom.ts`, `src/actions/zoom.ts`, `src/actions/classes.ts`, `src/app/classroom/[classId]/page.tsx`, `src/lib/classroom-v2/server.ts`, `src/lib/classroom-v2/types.ts`, `src/components/classroom-v2/{ClassroomStateProvider,ClassroomChat,ClassroomShell,ClassroomBoard}.tsx`, `src/components/classroom/ZoomClassroomVideo.tsx`, `package.json` (one script).
New: `src/lib/classroom-v2/{access,chat,realtimeLogic}.ts`, `tests/unit/classroom/*` (5 files), `tests/harness/classroom/*`.
No migrations, no new dependencies, no schema assumptions beyond today's base columns (chat uses the existing `[PRIVATE:id]` prefix; the new write uses only `fen`/`current_move_index`).

## 4. Tests and results

| Check | Result |
| --- | --- |
| `tsc --noEmit` | **PASS** (0 errors) |
| Unit tests (`npm run test:unit`) | **PASS — 155** (43 existing + 112 new: access across all 26 actions × student/coach/anonymous, move sync, CAS race, version monotonicity, chat paths, broadcast failures, Zoom ownership) |
| Mutation check | 8 re-introduced bugs; 7 caught immediately, the 8th was an equivalent mutant (two overlapping guards) — caught when both were removed |
| **Two-session browser harness** (`npm run test:classroom`) — real Chromium, separate contexts, real provider/shell/chat/board, real server code | **PASS — 99/99** |
| Same harness on the **unmodified code** | **FAIL — 13 behavioural + 13 layout** (items marked "Reproduced" above) |

Harness coverage = your scenarios 1–10, 12–15: coach/student join, moves both ways with FEN/PGN/database identical, chat both ways exactly once, reply, drop-and-reconnect (socket cut + offline) with board and chat catch-up, outsider refused, simultaneous moves, refused-move rollback, layout at 1440×900 / 1366×650 / 1024×768 / 820×1180 / 390×844, no uncaught page errors.

## 5. What I could NOT verify (be aware)

* **Scenario 11 — camera and microphone.** Zoom cannot run in a harness; the video panel is a placeholder. The Zoom lifecycle fixes are checked against the SDK typings and compile, not against a live meeting. **This needs a manual test with two real devices.**
* **Real Supabase Realtime** (latency, the REST broadcast topic naming, RLS) and **real multi-instance serverless** behaviour. The harness emulates Realtime; the CAS and version fixes are proven by unit tests, not on Vercel. The PostgREST filtered `update().eq().eq().select()` is standard but unproven against your project.
* Production symptom cause. Earlier in this project the live database was found far behind the migrations (60 tables missing). None of this work applies migrations; that blocker remains your decision.
* Findings from the video/layout sub-agent that I did **not** independently verify are in §6 and marked.

## 6. Remaining known issues (not changed)

1. **Realtime channel is public.** The browser has no authenticated session, so anyone holding the anon key and a session id can listen and forge direct broadcasts (receivers now reject illegal/out-of-turn moves, but a forged *legal* move from a non-member is still displayed until the next resync). Proper fix = Supabase private channels + RLS + passing the user's token to the browser (needs a migration and your approval; was already planned in the Nov-17 decisions).
2. `postgres_changes` safety net never delivers (same missing browser session).
3. Puzzle / quiz / arrow overlay state lives only in server memory → can be lost when a different instance answers. Needs the overlay columns (migration).
4. **Zoom passcode `chesshub` is hard-coded, shown to students, and meetings allow join-before-host with no waiting room** — weak for children's classes (verified in code). Recommend per-meeting passcodes + waiting room.
5. On join the app auto-unmutes and starts the camera, including for students, and re-does it on every reconnect (reported by the agent; not verified).
6. Zoom panel is small by default (~140 px tall on desktop) and the SDK sizes are forced larger (reported; not verified visually). On a 650 px-tall laptop the coach's board is ~300 px because the three-row toolbar needs ~120 px — consider collapsing the toolbar.
7. Tablets use the stacked layout; the Board/Discussion presets do nothing below 1024 px.
8. Provisioning a Zoom meeting happens inside the page render and rewrites status to `SCHEDULED`; waiting-room link comes from a public broadcast without URL validation; Google-Meet link opened without `noopener`; the "Jitsi" branch has no implementation (reported; not verified).
9. `src/lib/supabase/mockClient.ts` contains hard-coded demo accounts and passwords, including what appears to be a real email address. Remove it from the repo and rotate that password if it is in use.
10. ~2,200 lines of unused classroom/WebRTC code (list in §1) can be deleted.

## 7. Decisions that are yours

* Coach chat now opens on **All** (everything in one stream). * Status badges moved into a **row above the board** (small visual change; costs ~30 px of board height). * The 600 ms "coach priority" rule was **replaced** by the stale-position rule (the coach still wins a true race because the first persisted move wins and a coach's move is validated against the stored position). * Theater-mode video position.

## 8. How to run and verify

```
npx tsc --noEmit                    # types
npm run test:unit                   # 155 unit tests
npm run test:classroom              # builds, starts a local fake backend, runs 99 two-browser checks, stops it
```
Harness details, what is real vs stubbed, and how to run it against older code: `tests/harness/classroom/README.md`.

Manual checklist for staging (what the harness cannot cover): (1) coach + student on two devices — both cameras/mics, screen share; (2) leave and rejoin Zoom, confirm no ghost participant; (3) play a few moves and chat across two real networks; (4) toggle airplane mode on the student for 20 s and confirm board + chat catch up; (5) phone and tablet; (6) check Vercel logs for `[Classroom Broadcast]` warnings — they now say why server-originated events fail.
