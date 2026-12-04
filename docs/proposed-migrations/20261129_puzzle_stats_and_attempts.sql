-- ════════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED — NOT APPLIED. Do not run until you have approved it.
--
-- Puzzle stats, attempts and review list as real tables, plus a repaired per-day result index.
-- The puzzle code in this branch does NOT need any of this: it keeps working on the existing
-- `student_profiles.notes` JSON with conflict-safe writes (src/lib/students/statsStore.ts). This
-- migration is the proper long-term home for the same data, so that
--   • a stats update is one atomic row write instead of "re-read and retry",
--   • the leaderboard and coach pages can use indexed columns instead of parsing JSON for every student,
--   • there is a durable, queryable history of every attempt (rating change, XP, tier).
--
-- ── STEP 0 — look first (read-only; run in the Supabase SQL editor) ───────────────────────────
--   -- does the per-day index exist? (date_trunc on timestamptz is NOT immutable, so Postgres may have
--   -- refused to create it when 20260712000002_add_puzzle_results.sql ran)
--   select indexname, indexdef from pg_indexes
--    where schemaname = 'public' and tablename = 'puzzle_results';
--
--   -- are there already two rows for the same student + puzzle + UTC day? (would block the new index)
--   select student_id, puzzle_id, (solved_at at time zone 'UTC')::date as day, count(*)
--     from public.puzzle_results
--    group by 1, 2, 3 having count(*) > 1;
--
-- ── IMPACT ────────────────────────────────────────────────────────────────────────────────────
--   • Adds 3 new tables (empty) and 1 generated column on puzzle_results (a table rewrite is NOT
--     needed for a STORED generated column on small tables, but it does rewrite — puzzle_results is
--     small today; run it off-peak).
--   • Replaces the unique index on puzzle_results. If STEP 0 shows duplicate days, resolve them first.
--   • No existing row is changed or deleted. No existing column is dropped.
--   • Back up first:  pg_dump -t public.puzzle_results -t public.student_profiles  (or a dashboard backup).
--
-- ── ROLLBACK ──────────────────────────────────────────────────────────────────────────────────
--   drop table if exists public.puzzle_review_queue, public.puzzle_attempts, public.student_puzzle_stats;
--   drop index if exists public.puzzle_results_student_puzzle_utcday_idx;
--   alter table public.puzzle_results drop column if exists solved_on;
-- ════════════════════════════════════════════════════════════════════════════════════════════

begin;

-- 1. The per-day uniqueness on results, expressed with a column Postgres accepts.
alter table public.puzzle_results
  add column if not exists solved_on date
  generated always as ((solved_at at time zone 'UTC')::date) stored;

drop index if exists public.puzzle_results_student_puzzle_day_idx;

create unique index if not exists puzzle_results_student_puzzle_utcday_idx
  on public.puzzle_results (student_id, puzzle_id, solved_on);

-- 2. One row of numbers per student (replaces the JSON block for puzzle data).
create table if not exists public.student_puzzle_stats (
  student_id          uuid primary key references public.student_profiles(id) on delete cascade,
  tactical_rating     integer not null default 1200 check (tactical_rating >= 400),
  rated_puzzles       integer not null default 0 check (rated_puzzles >= 0),  -- first attempts that moved the rating
  puzzles_attempted   integer not null default 0 check (puzzles_attempted >= 0),
  puzzles_solved      integer not null default 0 check (puzzles_solved >= 0),
  today_date          date,                                                   -- academy (India) calendar day
  today_solved        integer not null default 0 check (today_solved >= 0),
  goal_streak         integer not null default 0 check (goal_streak >= 0),    -- consecutive days the daily goal was reached
  best_goal_streak    integer not null default 0 check (best_goal_streak >= 0),
  goal_last_date      date,
  daily_master_count  integer not null default 0 check (daily_master_count >= 0),
  updated_at          timestamptz not null default now()
);

-- 3. Mistakes review list: a puzzle leaves it after 2 correct solves on different days.
create table if not exists public.puzzle_review_queue (
  student_id   uuid not null references public.student_profiles(id) on delete cascade,
  puzzle_id    text not null,
  failed_on    date,
  solved_days  date[] not null default '{}',
  created_at   timestamptz not null default now(),
  primary key (student_id, puzzle_id)
);
create index if not exists puzzle_review_queue_student_idx on public.puzzle_review_queue (student_id, created_at desc);

-- 4. Every attempt: the server-held state while it is open, and the outcome once it ends.
create table if not exists public.puzzle_attempts (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.student_profiles(id) on delete cascade,
  puzzle_id      text not null,
  puzzle_source  text not null check (puzzle_source in ('ACADEMY', 'LICHESS')),
  mode           text not null check (mode in ('daily', 'unlimited', 'theme', 'rating', 'mistakes')),
  puzzle_rating  integer,
  fen            text not null,
  solution       text[] not null,                 -- UCI, student move first. Never sent to the browser while open.
  step           integer not null default 0,
  wrong_moves    integer not null default 0,
  hints_used     integer not null default 0,
  status         text not null default 'active' check (status in ('active', 'solved', 'failed')),
  kind           text check (kind in ('first', 'review', 'repeat')),
  rating_delta   integer,
  xp_awarded     integer,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz
);
-- A student has at most one open puzzle.
create unique index if not exists puzzle_attempts_one_active_idx on public.puzzle_attempts (student_id) where status = 'active';
create index if not exists puzzle_attempts_student_idx on public.puzzle_attempts (student_id, started_at desc);

-- 5. Row level security: students read their OWN rows; only the server (service role) writes.
alter table public.student_puzzle_stats enable row level security;
alter table public.puzzle_review_queue  enable row level security;
alter table public.puzzle_attempts      enable row level security;

create policy "Students read own puzzle stats" on public.student_puzzle_stats for select to authenticated
  using (student_id in (select id from public.student_profiles where user_id = auth.uid()));
create policy "Students read own review list" on public.puzzle_review_queue for select to authenticated
  using (student_id in (select id from public.student_profiles where user_id = auth.uid()));
-- puzzle_attempts holds the open solution, so students get NO direct read access at all.

create policy "Coaches read assigned students' puzzle stats" on public.student_puzzle_stats for select to authenticated
  using (
    public.get_auth_role() = 'coach' and
    student_id in (
      select student_id from public.coach_student_assignments
      where coach_id in (select id from public.coach_profiles where user_id = auth.uid())
    )
  );
create policy "Admin full control on puzzle stats" on public.student_puzzle_stats for all to authenticated
  using (public.get_auth_role() = 'admin');
create policy "Admin full control on review list" on public.puzzle_review_queue for all to authenticated
  using (public.get_auth_role() = 'admin');
create policy "Admin full control on attempts" on public.puzzle_attempts for all to authenticated
  using (public.get_auth_role() = 'admin');

commit;

-- ── OPTIONAL, AFTER YOU HAVE APPROVED AND RUN THE ABOVE ──────────────────────────────────────
-- Backfill the new stats table from the existing JSON (read the JSON block in student_profiles.notes):
-- this is a one-time script better run from application code (it needs the JSON parser), not SQL.
-- The application would then be switched to the tables in a SEPARATE change, behind a flag, so the
-- JSON path stays as the fallback until the numbers are proven identical.
