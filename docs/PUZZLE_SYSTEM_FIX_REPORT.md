# Student puzzle system — audit, fixes and how to verify

Branch `feat/stitch-ui`, **committed and pushed to the branch only — not merged, deployed or migrated.** Built to the ten answers
recorded in the project memory (`puzzle-system-fix-decisions-2026-11-29`). Nothing was run against
production: the local `.env` points at production, so everything was verified against an in-memory
database and real Chromium.

## 1. What was wrong (all verified in the code)

| # | Problem | Effect |
|---|---|---|
| 1 | `POST /api/puzzles/result` believed the browser: `solved`, `puzzleRating`, `hintsUsed` | Anyone could award themselves XP and rating (fake ids, fake 3000-rated puzzles) |
| 2 | The result save used an upsert on an **expression** (PostgREST can't) → always fell back to a plain insert | A second result for the same puzzle on the same day (fail, then solve) hit the unique index → HTTP 500 and the stats update, which ran *after* the save, never happened |
| 3 | `date_trunc('day', solved_at)` on a `timestamptz` is not IMMUTABLE | The per-day unique index in the migration may never have been created in production (unverified) |
| 4 | Rating, XP, streak and the mistakes list live as JSON text inside `student_profiles.notes`, written by read → change → write | Two tabs (or the daily-login bonus and a puzzle) overwrote each other |
| 5 | Three different streaks (server "5 a day, never resets", browser "resets after a skipped day", login streak) and the screens took the *larger* of server and browser | The student and the coach saw different numbers; a stale browser value could win |
| 6 | Browser stats were stored under one shared `localStorage` key | Student B on a shared computer saw student A's numbers until the server overwrote them |
| 7 | "Coach page → Solved today" never checked the date | Yesterday's count shown as today's |
| 8 | Mistakes: the Academy "search by id" searched title/fen/theme, never the id | A missed Academy puzzle could never be reloaded; the live Lichess daily puzzle couldn't either |
| 9 | The R2 helper silently falls back to *repeats* when its whole shard is excluded; the hard-coded fallback has ~5 puzzles per category | Students saw the same few puzzles over and over |
| 10 | Failing the same puzzle again lost rating again; wrong moves never reduced the reward | Rating could be ground down or farmed |
| 11 | `/api/leaderboard`: public, CDN-cacheable (`s-maxage=30`) **and** marked the caller's own row | Anyone on the internet could read student names; the cache could hand one student's "you" row to the next visitor |
| 12 | Leaderboard mixed **simulated peers**, a made-up "You" row, and showed every classmate's rating, streak, level and username | Violated your privacy ruling (no fake ratings / invented ids / classmates' private data) |
| 13 | `GET /api/puzzles/lichess` served every Academy solution to anyone, signed in or not (and `?index=` walked the whole bank) | The coaches' curated puzzles were publicly scrapable |
| 14 | Homework puzzles: the browser sent `moveIndex` and the server trusted it | A student could send the last move of a combination first, or claim "partial credit" for steps never played |
| 15 | `awardPlaygroundXpAction` accepted any amount from the browser (a `NaN` poisoned the stats) with no daily limit | Unlimited XP |
| 16 | Rush started with an invented high score of 12; Duel defaulted to a student called "Aarav Sharma" | Fake data (both components are currently unused) |

## 2. What it does now

**The server decides.** The browser asks the server to *start* a puzzle, then sends each move.
The server answers right/wrong, plays the opponent's reply, counts the mistakes and hints itself, and
when the puzzle ends applies the rules. The solution is never in any response while a puzzle is open.

Rules (`src/lib/puzzles/rules.ts` is the single source — change a number there, tests show what moves):

| Rule | Value |
|---|---|
| Chances per puzzle | 6 |
| Reward tier | 0 mistakes+hints = **clean**; 1 = **partial**; 2 or more = **minimal** |
| Rating on a first-ever attempt | Elo, **K = 40** for a student's first 30 rated puzzles, **24** after; floor 400; start 1200 |
| Solve | clean: full gain (≥ 3); partial: about half (≥ 2); minimal: +1. A solve never lowers rating |
| Fail / give up | −5 … −20 |
| XP | clean 10, partial 7, minimal 5; review solve 3; daily-goal bonus +50 |
| Repeats | Re-solving something already solved: **no** rating, XP or goal progress |
| Daily goal | 5 counted solves per day (India day, `Asia/Kolkata`) |
| Streak | consecutive days the daily goal was reached; shown as 0 once a whole day is missed; best streak kept |
| Mistakes list | newest first, cap 100; a puzzle leaves it after **2 correct solves on different days**; review solves never change rating |
| Any mating move | accepted on the final move (Lichess rule) |
| Abandoning | leaving a puzzle **with mistakes/hints** counts as failing it when the next one starts (no free probing); leaving a clean one costs nothing |
| Refresh | resumes the same attempt with its mistakes — it cannot be used to reset them |

**Safe against races and failures** (no migration needed): every stats change goes through
`updateStudentStats` — it re-reads and retries if anyone saved in between, so XP from a puzzle, the daily
login and a shop purchase can no longer overwrite each other. Ending a puzzle is a retry-safe pipeline
(read history → save result row → award once). A dropped connection can neither double-reward nor lose a
result; if the history can't be read the result is *not* awarded blindly, and finishes on the next try.

**Puzzle supply:** Academy bank → R2 → built-in list, skipping anything solved or on the review list;
every candidate's whole line is replayed move by move first, so a broken puzzle is never served. When a
set is used up the student is told so — it never repeats and never says "you solved everything" because
of a recent-views list. Mistakes reload from any source (exact Academy id, R2, built-in, Lichess by id).

**Privacy:** the leaderboard shows only name (first name + last initial), avatar, rank and the board's
points; an unearned rating is left off the rating board and shown as "—", never 1200. Own row always
shown with the true rank. Coaches keep full puzzle stats for their students (one source, same numbers).

## 3. API

| Endpoint | Change |
|---|---|
| `POST /api/puzzles/attempt` | **New.** `action`: `start` · `move` · `hint` · `giveup` · `resume` · `stats`. Login + student profile required, never cached |
| `GET /api/puzzles/health` | **New.** Admin/coach only. Counts of Academy puzzles, whether R2 is configured, plain warnings |
| `POST /api/puzzles/result` | **Contract kept, behaviour changed:** saves nothing and rewards nothing; answers in the old shape with the student's real numbers, `verified: false` and a "refresh this page" message |
| `GET /api/puzzles/result` | Same keys as before + `ratingEarned`, `bestStreak`, `reviewCount`, `dailyGoal`, `xp`; day-aware, real streak |
| `GET /api/puzzles/lichess` | Academy puzzles now need a login and are sent **without** their solution (`solutionWithheld: true`). Lichess/R2 puzzles are public data and unchanged |
| `GET /api/leaderboard` | Login required, `private, no-store`, privacy-safe shape |
| `recordStudentActivityAction` | Refuses `PUZZLE` / `DAILY_PUZZLE` — the server records those itself, once per result |

## 4. Files

New: `src/lib/puzzles/{rules,moves,outcome,resolver,attempts,fallbackPool}.ts`, `src/lib/students/statsStore.ts`,
`src/app/api/puzzles/{attempt,health}/route.ts`, `tests/unit/puzzles/*`, `tests/harness/puzzles/*`,
`docs/proposed-migrations/20261129_puzzle_stats_and_attempts.sql` (**not applied**).
Changed: `src/lib/students/{stats,leaderboard}.ts`, `src/lib/puzzles/{results,properties,puzzleBankService}.ts`,
`src/lib/homework/puzzles.ts`, `src/actions/{students,activity}.ts`, `src/app/api/{leaderboard,puzzles/result,puzzles/lichess}/route.ts`,
`src/features/student/{StudentPuzzleTrainer,StudentLeaderboardHub,KidsChessPlayground}.tsx`,
`src/components/dashboard/ui/{DailyPuzzleCard,DailyStreakWidget,StudentXpBadge,PuzzleRushSurvival,PuzzleDuelArenaModal}.tsx`,
`src/app/dashboard/student/leaderboard/page.tsx`, `src/app/dashboard/coach/students/[profileId]/page.tsx`, `package.json`.

## 5. Verification

| Check | Result |
|---|---|
| `tsc --noEmit` | 0 errors |
| Unit tests (`npx vitest run`) | **317 pass** (was 202); 115 new, in `tests/unit/puzzles/` |
| Puzzle browser harness (`npm run test:puzzles:browser`) | **34 / 34** — the real trainer in Chromium against the real routes and engine |
| Classroom harness (`npm run test:classroom`) | **118 / 118** (no regression) |
| ESLint | 0 errors (5 warnings, all in files from the earlier classroom/attendance work) |

The tests were checked to be able to fail: I broke the code on purpose in five ways — solution leaked to the
browser, every attempt treated as a first attempt, abandoning not penalised, mistakes not reducing the
reward, homework step skipping allowed — and each was caught by at least one test (code restored byte-for-byte).

The browser harness covers: no solution in any response before the puzzle ends; wrong move taken back and a
chance used; rating/XP shown are the server's; refresh resumes with the same mistakes; hints; give up + review
tab; two-day review clearing; "no more puzzles" message; a database failure while saving (nothing lost, nothing
double-counted); 390 px phone width; no page errors. The old "I solved it" request is shown to earn nothing.

## 6. Things I decided, that you may want different

1. **Attempt state is stored in the student's stats record, not in server memory** — the app runs on several serverless instances that don't share memory, so memory would randomly fail. Costs one small write per move. A table (the proposed migration) would be cleaner.
2. **India day** (`Asia/Kolkata`) for "today" and the streak. One constant (`ACADEMY_TIME_ZONE`).
3. **Numbers you didn't specify:** K 40/24, XP 10/7/5, review XP 3, minimum rating gain 1, mistakes cap 100, hint = one issue each (the screen offers one hint; the server supports two).
4. **Legacy students:** an old streak is kept only if their last puzzle day also reached the goal (otherwise it can't be verified and starts again from 1); an old mistakes list is upgraded in place; a rating counts as earned once they have attempted at least one puzzle.
5. **Old open browser tabs** can still display Lichess puzzles but earn nothing (they are told to refresh), and cannot solve Academy puzzles at all until refreshed — their solutions are no longer sent.
6. The leaderboard **rating board uses the puzzle rating** (not the bot-training rating it used before) — consistent with "an unearned rating shows —".
7. The dashboard "Daily puzzle" card now shows the **puzzle goal streak and today's goal** (it used the login streak and a weekly count). The login streak and its bonuses are untouched and still recorded.

## 7. Not done / still open

- **Migration not applied.** The proposal's STEP 0 queries tell you whether the per-day index exists in production — I could not check (no read access, and I did not probe production). The code works either way.
- **Screens are functional, not redesigned.** Per your answer 2 the visual redesign of the puzzle screens belongs in the `ui-preview` worktree. I did not touch it; when it merges, `StudentPuzzleTrainer.tsx`, `StudentLeaderboardHub.tsx` and `DailyPuzzleCard.tsx` will conflict and must adopt the new API (the harness shows how).
- **Battle Arena** (the 60-second speed run) is local only: it saves nothing, pays nothing, and checks moves in the browser against public Lichess data. Rush and Duel are not mounted anywhere. `PuzzleBoard.tsx`, `/api/puzzles/next`, `StudentLeaderboardClient.tsx` and `lib/puzzles/progress.ts` are unused leftovers I left alone.
- **Other client-claimable activity types** (not puzzles) can still be posted through `recordStudentActivityAction`, and the login streak counts activity days — a separate, smaller hole.
- `next build` can't run offline here (`next/font/google`), so the production build was not exercised; run it in CI/Vercel before deploying.
- No admin screen shows the health warnings yet — only the API exists.
