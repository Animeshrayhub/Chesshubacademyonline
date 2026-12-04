/**
 * Puzzle rules — the ONE place that decides rating, XP, the daily-goal streak and the
 * mistakes-review list. Pure functions only (no database, no clock unless passed in), so every
 * rule can be unit tested and the server is the single authority.
 *
 * Product decisions (2026-11-29, see memory `puzzle-system-fix-decisions-2026-11-29`):
 *   - Elo, but ONLY the first attempt on a puzzle changes rating. Repeats never do.
 *   - K is bigger for a new student (first 30 rated puzzles), smaller afterwards. Floor 400.
 *   - The reward steps down with mistakes + hints: clean → full, one issue → about half,
 *     two or more → the minimum gain. Out of chances = failed.
 *   - The streak counts consecutive days the student reached the daily goal (5 solved).
 *   - A mistake leaves the review list after 2 correct solves on DIFFERENT days. Review
 *     solves give a small XP and never change the rating. The list is capped at 100.
 */

// ─── Constants ───────────────────────────────────────────────────────────────

/** The academy's calendar for "today": the goal and the streak reset at midnight India time. */
export const ACADEMY_TIME_ZONE = 'Asia/Kolkata';

export const MAX_CHANCES = 6;
export const DAILY_GOAL = 5;
export const DAILY_MASTER_BONUS_XP = 50;
export const MISTAKE_QUEUE_CAP = 100;
export const REVIEW_SOLVES_NEEDED = 2;
export const REVIEW_SOLVE_XP = 3;

export const RATING_START = 1200;
export const RATING_FLOOR = 400;
export const K_NEW_STUDENT = 40;
export const K_ESTABLISHED = 24;
export const NEW_STUDENT_PUZZLES = 30;

/** Largest drop / smallest drop for a failed first attempt. */
export const MAX_RATING_LOSS = 20;
export const MIN_RATING_LOSS = 5;

export type RewardTier = 'clean' | 'partial' | 'minimal';

export const TIER_XP: Record<RewardTier, number> = { clean: 10, partial: 7, minimal: 5 };
export const TIER_MIN_RATING_GAIN: Record<RewardTier, number> = { clean: 3, partial: 2, minimal: 1 };

// ─── Calendar days ───────────────────────────────────────────────────────────

/** `YYYY-MM-DD` for an instant, on the academy calendar. */
export function dayKey(when: Date | string | number = Date.now(), timeZone: string = ACADEMY_TIME_ZONE): string {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return '';
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDayKey(v: unknown): v is string {
  return typeof v === 'string' && DAY_RE.test(v);
}

/** The calendar day before a `YYYY-MM-DD` key (pure date arithmetic, no time zone involved). */
export function previousDayKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

// ─── Reward tier ─────────────────────────────────────────────────────────────

/**
 * Wrong moves and hints both count as "issues". 0 → clean, 1 → partial, 2+ → minimal.
 * The server counts both itself — the browser cannot lower them.
 */
export function rewardTier(wrongMoves: number, hintsUsed: number): RewardTier {
  const issues = Math.max(0, Math.floor(wrongMoves) || 0) + Math.max(0, Math.floor(hintsUsed) || 0);
  if (issues === 0) return 'clean';
  if (issues === 1) return 'partial';
  return 'minimal';
}

// ─── Rating ──────────────────────────────────────────────────────────────────

export function kFactor(ratedPuzzles: number): number {
  return ratedPuzzles < NEW_STUDENT_PUZZLES ? K_NEW_STUDENT : K_ESTABLISHED;
}

export function expectedScore(rating: number, puzzleRating: number): number {
  return 1 / (1 + Math.pow(10, (puzzleRating - rating) / 400));
}

export interface FirstAttemptInput {
  /** The student's current tactical rating. */
  rating: number;
  /** The SERVER's rating of the puzzle (never the browser's). Missing/invalid → treated as equal. */
  puzzleRating: number | null | undefined;
  /** How many first attempts have already been rated for this student. */
  ratedPuzzles: number;
  solved: boolean;
  tier: RewardTier;
}

export interface FirstAttemptScore {
  ratingDelta: number;
  newRating: number;
  xp: number;
  k: number;
}

export function scoreFirstAttempt(input: FirstAttemptInput): FirstAttemptScore {
  const rating = Number.isFinite(input.rating) ? Math.max(RATING_FLOOR, Math.round(input.rating)) : RATING_START;
  const pr =
    typeof input.puzzleRating === 'number' && Number.isFinite(input.puzzleRating) && input.puzzleRating > 0
      ? input.puzzleRating
      : rating;
  const k = kFactor(input.ratedPuzzles);
  const e = expectedScore(rating, pr);

  let delta: number;
  let xp = 0;

  if (input.solved) {
    const full = Math.max(TIER_MIN_RATING_GAIN.clean, Math.round(k * (1 - e)));
    if (input.tier === 'clean') delta = full;
    else if (input.tier === 'partial') delta = Math.max(TIER_MIN_RATING_GAIN.partial, Math.round(full / 2));
    else delta = TIER_MIN_RATING_GAIN.minimal;
    xp = TIER_XP[input.tier];
  } else {
    delta = Math.round(k * (0 - e));
    delta = Math.min(-MIN_RATING_LOSS, Math.max(-MAX_RATING_LOSS, delta));
  }

  // The floor can shrink a loss; report what really happened.
  const newRating = Math.max(RATING_FLOOR, rating + delta);
  return { ratingDelta: newRating - rating, newRating, xp, k };
}

// ─── Mistakes review ─────────────────────────────────────────────────────────

export interface ReviewItem {
  id: string;
  /** Day the puzzle was failed (`YYYY-MM-DD`), or '' when unknown (legacy data). */
  failedOn: string;
  /** Distinct days on which the student has solved it again. */
  solvedDays: string[];
}

function cleanItem(raw: any): ReviewItem | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  return {
    id: raw.id,
    failedOn: typeof raw.failedOn === 'string' ? raw.failedOn : '',
    solvedDays: Array.isArray(raw.solvedDays) ? raw.solvedDays.filter(isDayKey) : [],
  };
}

/**
 * The review list, newest first, capped. Legacy stats only had a plain `reviewMistakes: string[]`
 * (oldest first) — those ids are upgraded in place so nothing a student already missed is lost.
 */
export function normalizeQueue(slice: { reviewQueue?: unknown; reviewMistakes?: unknown }): ReviewItem[] {
  const out: ReviewItem[] = [];
  const seen = new Set<string>();
  const push = (it: ReviewItem | null) => {
    if (it && !seen.has(it.id)) {
      seen.add(it.id);
      out.push(it);
    }
  };
  if (Array.isArray(slice.reviewQueue)) {
    for (const raw of slice.reviewQueue) push(cleanItem(raw));
  }
  if (Array.isArray(slice.reviewMistakes)) {
    // legacy: oldest first → newest first, appended after the structured items
    for (const id of [...slice.reviewMistakes].reverse()) {
      if (typeof id === 'string' && id) push({ id, failedOn: '', solvedDays: [] });
    }
  }
  return out.slice(0, MISTAKE_QUEUE_CAP);
}

/** A failed puzzle goes to the front (and starts its two-day proof over). */
export function addMistake(queue: ReviewItem[], id: string, today: string): ReviewItem[] {
  const rest = queue.filter((q) => q.id !== id);
  return [{ id, failedOn: today, solvedDays: [] }, ...rest].slice(0, MISTAKE_QUEUE_CAP);
}

export interface ReviewSolveResult {
  queue: ReviewItem[];
  /** True when this solve counted (a new day for this puzzle). */
  counted: boolean;
  /** True when the puzzle just left the list. */
  cleared: boolean;
}

export function applyReviewSolve(queue: ReviewItem[], id: string, today: string): ReviewSolveResult {
  const item = queue.find((q) => q.id === id);
  if (!item) return { queue, counted: false, cleared: false };
  if (item.solvedDays.includes(today)) return { queue, counted: false, cleared: false };

  const solvedDays = [...item.solvedDays, today];
  if (solvedDays.length >= REVIEW_SOLVES_NEEDED) {
    return { queue: queue.filter((q) => q.id !== id), counted: true, cleared: true };
  }
  return { queue: queue.map((q) => (q.id === id ? { ...q, solvedDays } : q)), counted: true, cleared: false };
}

// ─── Daily goal + streak ─────────────────────────────────────────────────────

/** The fields of a student's stats that the goal and streak read and write. */
export interface GoalSlice {
  todayPuzzlesSolved?: number;
  lastPuzzleDate?: string;
  dailyGoalAchieved?: boolean;
  dailyMasterCount?: number;
  puzzleStreak?: number;
  puzzleBestStreak?: number;
  /** The last day the daily goal was reached. */
  puzzleGoalLastDate?: string;
}

/**
 * Legacy stats had a streak but no "last goal day". If the last puzzle day also reached the goal,
 * that day is the last goal day; otherwise the old number cannot be verified and starts over.
 */
export function inferGoalLastDate(s: GoalSlice): string | undefined {
  if (isDayKey(s.puzzleGoalLastDate)) return s.puzzleGoalLastDate;
  if ((s.puzzleStreak || 0) > 0 && s.dailyGoalAchieved && isDayKey(s.lastPuzzleDate)) return s.lastPuzzleDate;
  return undefined;
}

/** Start a new day: the day's count resets. (The streak itself is judged by `effectiveGoalStreak`.) */
export function rolloverDay<T extends GoalSlice>(s: T, today: string): T {
  if (s.lastPuzzleDate !== today) {
    s.todayPuzzlesSolved = 0;
    s.dailyGoalAchieved = false;
    s.lastPuzzleDate = today;
  }
  return s;
}

/**
 * The streak to SHOW: it is alive if the goal was reached today or yesterday, otherwise it has
 * been broken and is 0 — a student who stopped last week must not still read "7".
 */
export function effectiveGoalStreak(s: GoalSlice, today: string): number {
  const last = inferGoalLastDate(s);
  if (!last) return 0;
  if (last === today || last === previousDayKey(today)) return Math.max(0, s.puzzleStreak || 0);
  return 0;
}

export interface CountedSolveResult {
  goalJustReached: boolean;
  bonusXp: number;
}

/**
 * Count one solve towards today's goal. On the solve that reaches the goal the streak moves:
 * +1 if the goal was also reached yesterday, otherwise it starts again at 1.
 */
export function registerCountedSolve<T extends GoalSlice>(s: T, today: string): CountedSolveResult {
  // Migrate a legacy streak BEFORE rollover overwrites lastPuzzleDate.
  const last = inferGoalLastDate(s);
  if (last && !isDayKey(s.puzzleGoalLastDate)) s.puzzleGoalLastDate = last;
  rolloverDay(s, today);

  s.todayPuzzlesSolved = (s.todayPuzzlesSolved || 0) + 1;

  if (s.todayPuzzlesSolved >= DAILY_GOAL && !s.dailyGoalAchieved) {
    s.dailyGoalAchieved = true;
    s.dailyMasterCount = (s.dailyMasterCount || 0) + 1;

    const lastGoal = s.puzzleGoalLastDate;
    const continues = lastGoal === previousDayKey(today);
    s.puzzleStreak = continues ? Math.max(0, s.puzzleStreak || 0) + 1 : 1;
    s.puzzleBestStreak = Math.max(s.puzzleBestStreak || 0, s.puzzleStreak);
    s.puzzleGoalLastDate = today;
    return { goalJustReached: true, bonusXp: DAILY_MASTER_BONUS_XP };
  }
  return { goalJustReached: false, bonusXp: 0 };
}

/** Today's count for DISPLAY (does not mutate). */
export function todayCount(s: GoalSlice, today: string): number {
  return s.lastPuzzleDate === today ? s.todayPuzzlesSolved || 0 : 0;
}

export function goalReachedToday(s: GoalSlice, today: string): boolean {
  return s.lastPuzzleDate === today ? !!s.dailyGoalAchieved : false;
}

// ─── Attempt accounting ──────────────────────────────────────────────────────

/** What the saved result row records for an attempt. */
export function attemptAccuracy(solved: boolean, wrongMoves: number): number {
  if (!solved) return 0;
  const attempts = Math.max(1, wrongMoves + 1);
  return attempts === 1 ? 100 : Math.max(50, Math.round(100 / attempts));
}
