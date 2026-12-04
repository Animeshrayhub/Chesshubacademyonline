import { describe, it, expect } from 'vitest';
import {
  dayKey,
  previousDayKey,
  rewardTier,
  kFactor,
  scoreFirstAttempt,
  normalizeQueue,
  addMistake,
  applyReviewSolve,
  registerCountedSolve,
  effectiveGoalStreak,
  inferGoalLastDate,
  todayCount,
  goalReachedToday,
  attemptAccuracy,
  MISTAKE_QUEUE_CAP,
  DAILY_GOAL,
  DAILY_MASTER_BONUS_XP,
  TIER_XP,
  RATING_FLOOR,
  type GoalSlice,
} from '@/lib/puzzles/rules';

describe('calendar days (India day)', () => {
  it('flips at midnight India time, not at midnight UTC', () => {
    // 18:29:59 UTC = 23:59:59 IST (still the 28th); 18:30:00 UTC = 00:00:00 IST (the 29th)
    expect(dayKey('2026-11-28T18:29:59Z')).toBe('2026-11-28');
    expect(dayKey('2026-11-28T18:30:00Z')).toBe('2026-11-29');
  });
  it('returns an empty key for garbage instead of throwing', () => {
    expect(dayKey('not a date')).toBe('');
  });
  it('previousDayKey crosses month and year boundaries', () => {
    expect(previousDayKey('2026-03-01')).toBe('2026-02-28');
    expect(previousDayKey('2028-03-01')).toBe('2028-02-29');
    expect(previousDayKey('2027-01-01')).toBe('2026-12-31');
  });
});

describe('reward tier (mistakes + hints)', () => {
  it('0 issues is clean, 1 is partial, 2 or more is minimal', () => {
    expect(rewardTier(0, 0)).toBe('clean');
    expect(rewardTier(1, 0)).toBe('partial');
    expect(rewardTier(0, 1)).toBe('partial');
    expect(rewardTier(1, 1)).toBe('minimal');
    expect(rewardTier(5, 0)).toBe('minimal');
    expect(rewardTier(0, 2)).toBe('minimal');
  });
  it('treats junk counts as zero', () => {
    expect(rewardTier(NaN, -3)).toBe('clean');
  });
});

describe('rating (first attempt only)', () => {
  const base = { rating: 1200, puzzleRating: 1200, ratedPuzzles: 100 };

  it('a new student moves faster than an established one', () => {
    expect(kFactor(0)).toBeGreaterThan(kFactor(30));
    const fresh = scoreFirstAttempt({ ...base, ratedPuzzles: 0, solved: true, tier: 'clean' });
    const old = scoreFirstAttempt({ ...base, ratedPuzzles: 100, solved: true, tier: 'clean' });
    expect(fresh.ratingDelta).toBeGreaterThan(old.ratingDelta);
  });

  it('clean solve = full gain, one issue = about half, two issues = the minimum', () => {
    const clean = scoreFirstAttempt({ ...base, solved: true, tier: 'clean' });
    const partial = scoreFirstAttempt({ ...base, solved: true, tier: 'partial' });
    const minimal = scoreFirstAttempt({ ...base, solved: true, tier: 'minimal' });
    expect(clean.ratingDelta).toBe(12); // K 24, equal ratings → 12
    expect(partial.ratingDelta).toBe(6);
    expect(minimal.ratingDelta).toBe(1);
    expect(clean.xp).toBe(10);
    expect(partial.xp).toBe(TIER_XP.partial);
    expect(minimal.xp).toBe(5);
  });

  it('a solve never lowers the rating, even on a trivially easy puzzle', () => {
    const r = scoreFirstAttempt({ rating: 2000, puzzleRating: 600, ratedPuzzles: 200, solved: true, tier: 'minimal' });
    expect(r.ratingDelta).toBeGreaterThan(0);
  });

  it('a failed first attempt loses between 5 and 20 and gives no XP', () => {
    const hard = scoreFirstAttempt({ rating: 1200, puzzleRating: 2200, ratedPuzzles: 100, solved: false, tier: 'minimal' });
    expect(hard.ratingDelta).toBe(-5); // losing to a much harder puzzle costs the least
    const easy = scoreFirstAttempt({ rating: 1200, puzzleRating: 600, ratedPuzzles: 0, solved: false, tier: 'minimal' });
    expect(easy.ratingDelta).toBe(-20); // losing to a much easier one costs the most (capped)
    expect(easy.xp).toBe(0);
  });

  it('never goes below the floor, and reports the loss that really happened', () => {
    const r = scoreFirstAttempt({ rating: 402, puzzleRating: 400, ratedPuzzles: 0, solved: false, tier: 'minimal' });
    expect(r.newRating).toBe(RATING_FLOOR);
    expect(r.ratingDelta).toBe(-2);
  });

  it('uses the student rating when the puzzle has no rating', () => {
    const a = scoreFirstAttempt({ ...base, puzzleRating: undefined, solved: true, tier: 'clean' });
    const b = scoreFirstAttempt({ ...base, puzzleRating: 1200, solved: true, tier: 'clean' });
    expect(a.ratingDelta).toBe(b.ratingDelta);
  });
});

describe('mistakes review (2 solves on different days)', () => {
  it('upgrades the legacy id list, newest first', () => {
    const q = normalizeQueue({ reviewMistakes: ['old', 'mid', 'new'] });
    expect(q.map((i) => i.id)).toEqual(['new', 'mid', 'old']);
    expect(q[0].solvedDays).toEqual([]);
  });

  it('a failed puzzle goes to the front and a repeat failure restarts its proof', () => {
    let q = addMistake([], 'a', '2026-11-01');
    q = addMistake(q, 'b', '2026-11-02');
    q = applyReviewSolve(q, 'a', '2026-11-03').queue;
    expect(q.find((i) => i.id === 'a')!.solvedDays).toEqual(['2026-11-03']);
    q = addMistake(q, 'a', '2026-11-04');
    expect(q.map((i) => i.id)).toEqual(['a', 'b']);
    expect(q[0].solvedDays).toEqual([]);
  });

  it('is capped at 100 and drops the oldest', () => {
    let q: ReturnType<typeof addMistake> = [];
    for (let i = 0; i < MISTAKE_QUEUE_CAP + 15; i++) q = addMistake(q, `p${i}`, '2026-11-01');
    expect(q).toHaveLength(MISTAKE_QUEUE_CAP);
    expect(q[0].id).toBe(`p${MISTAKE_QUEUE_CAP + 14}`);
    expect(q.some((i) => i.id === 'p0')).toBe(false);
  });

  it('one solve keeps it, a second solve on the SAME day does not count, a second DAY clears it', () => {
    let q = addMistake([], 'a', '2026-11-01');
    let r = applyReviewSolve(q, 'a', '2026-11-02');
    expect(r).toMatchObject({ counted: true, cleared: false });
    expect(r.queue).toHaveLength(1);

    r = applyReviewSolve(r.queue, 'a', '2026-11-02');
    expect(r).toMatchObject({ counted: false, cleared: false });
    expect(r.queue).toHaveLength(1);

    r = applyReviewSolve(r.queue, 'a', '2026-11-05');
    expect(r).toMatchObject({ counted: true, cleared: true });
    expect(r.queue).toHaveLength(0);
  });

  it('a puzzle that is not in the list is ignored', () => {
    const r = applyReviewSolve([], 'zzz', '2026-11-02');
    expect(r).toMatchObject({ counted: false, cleared: false });
  });
});

describe('daily-goal streak', () => {
  const solveN = (s: GoalSlice, day: string, n: number) => {
    let last = { goalJustReached: false, bonusXp: 0 };
    for (let i = 0; i < n; i++) last = registerCountedSolve(s, day);
    return last;
  };

  it('four solves do nothing; the fifth reaches the goal once, with the bonus, and starts the streak at 1', () => {
    const s: GoalSlice = {};
    expect(solveN(s, '2026-11-10', DAILY_GOAL - 1).goalJustReached).toBe(false);
    expect(s.puzzleStreak ?? 0).toBe(0);
    const fifth = registerCountedSolve(s, '2026-11-10');
    expect(fifth).toEqual({ goalJustReached: true, bonusXp: DAILY_MASTER_BONUS_XP });
    expect(s.puzzleStreak).toBe(1);
    // a sixth and seventh the same day change nothing
    expect(registerCountedSolve(s, '2026-11-10').goalJustReached).toBe(false);
    expect(s.puzzleStreak).toBe(1);
    expect(s.dailyMasterCount).toBe(1);
  });

  it('consecutive goal days add up; the best streak is remembered', () => {
    const s: GoalSlice = {};
    solveN(s, '2026-11-10', 5);
    solveN(s, '2026-11-11', 5);
    solveN(s, '2026-11-12', 5);
    expect(s.puzzleStreak).toBe(3);
    expect(s.puzzleBestStreak).toBe(3);
  });

  it('a day below the goal does not count, and a skipped day restarts the streak at 1', () => {
    const s: GoalSlice = {};
    solveN(s, '2026-11-10', 5);
    solveN(s, '2026-11-11', 4); // not enough
    expect(effectiveGoalStreak(s, '2026-11-11')).toBe(1); // yesterday's goal still keeps it alive today
    solveN(s, '2026-11-12', 5); // skipped the 11th's goal
    expect(s.puzzleStreak).toBe(1);
    expect(s.puzzleBestStreak).toBe(1);
  });

  it('the displayed streak is 0 once a whole day has passed without the goal', () => {
    const s: GoalSlice = {};
    solveN(s, '2026-11-10', 5);
    expect(effectiveGoalStreak(s, '2026-11-10')).toBe(1);
    expect(effectiveGoalStreak(s, '2026-11-11')).toBe(1); // today not finished yet, still alive
    expect(effectiveGoalStreak(s, '2026-11-12')).toBe(0); // broken
  });

  it('reads today only when the counters belong to today', () => {
    const s: GoalSlice = {};
    solveN(s, '2026-11-10', 5);
    expect(todayCount(s, '2026-11-10')).toBe(5);
    expect(goalReachedToday(s, '2026-11-10')).toBe(true);
    expect(todayCount(s, '2026-11-11')).toBe(0);
    expect(goalReachedToday(s, '2026-11-11')).toBe(false);
  });

  it('migrates a legacy streak only when the last puzzle day really reached the goal', () => {
    const verified: GoalSlice = { puzzleStreak: 4, dailyGoalAchieved: true, lastPuzzleDate: '2026-11-10' };
    expect(inferGoalLastDate(verified)).toBe('2026-11-10');
    registerCountedSolve(verified, '2026-11-11');
    // 4 solves needed more today; five in total continues the verified streak
    for (let i = 0; i < 4; i++) registerCountedSolve(verified, '2026-11-11');
    expect(verified.puzzleStreak).toBe(5);

    const unverifiable: GoalSlice = { puzzleStreak: 9, dailyGoalAchieved: false, lastPuzzleDate: '2026-11-10' };
    expect(inferGoalLastDate(unverifiable)).toBeUndefined();
    expect(effectiveGoalStreak(unverifiable, '2026-11-10')).toBe(0);
    for (let i = 0; i < 5; i++) registerCountedSolve(unverifiable, '2026-11-11');
    expect(unverifiable.puzzleStreak).toBe(1); // starts again honestly
  });
});

describe('accuracy recorded with a result', () => {
  it('is 100 for a clean solve, falls with wrong moves, and is 0 for a failure', () => {
    expect(attemptAccuracy(true, 0)).toBe(100);
    expect(attemptAccuracy(true, 1)).toBe(50);
    expect(attemptAccuracy(true, 5)).toBe(50);
    expect(attemptAccuracy(false, 6)).toBe(0);
  });
});
