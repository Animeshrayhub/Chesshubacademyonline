/**
 * What a FINISHED puzzle attempt does to a student's stats. Pure: it takes the stats object and
 * mutates it, and returns the numbers the screen shows. The server is the only caller.
 *
 * Three kinds of attempt, decided from the student's history of that puzzle (`Classification`):
 *   first   — the first time this student ever tries it: the only one that changes RATING.
 *             solved → rating up + tier XP + counts for the daily goal
 *             failed → rating down + the puzzle goes on the review list
 *   review  — a puzzle they failed before, now solved: small XP, counts towards the two-day
 *             proof that clears it from the list, never changes rating
 *   repeat  — anything else (re-solving something already solved, failing again): no reward
 */
import type { StudentStats } from '../students/stats';
import {
  addMistake,
  applyReviewSolve,
  effectiveGoalStreak,
  goalReachedToday,
  normalizeQueue,
  registerCountedSolve,
  rewardTier,
  rolloverDay,
  scoreFirstAttempt,
  todayCount,
  DAILY_GOAL,
  RATING_START,
  REVIEW_SOLVE_XP,
  type RewardTier,
} from './rules';

export interface AttemptSummary {
  puzzleId: string;
  /** The SERVER's rating for the puzzle. */
  puzzleRating: number;
  wrongMoves: number;
  hintsUsed: number;
  /** Set when this attempt is the day's daily puzzle. */
  dailyFor?: string;
}

export interface Classification {
  /** The student has never attempted this puzzle before. */
  firstAttempt: boolean;
  /** The student has solved this puzzle at some point before. */
  everSolved: boolean;
}

export type OutcomeKind = 'first' | 'review' | 'repeat';

export interface OutcomeView {
  solved: boolean;
  kind: OutcomeKind;
  tier: RewardTier;
  ratingDelta: number;
  tacticalRating: number;
  /** XP for the solve itself (without the daily-goal bonus). */
  xpGain: number;
  bonusXp: number;
  goalJustReached: boolean;
  streak: number;
  bestStreak: number;
  todaySolved: number;
  dailyGoal: number;
  dailyGoalAchieved: boolean;
  puzzlesSolved: number;
  puzzlesAttempted: number;
  reviewMistakes: string[];
  reviewCleared: boolean;
  /** Solved before — no reward this time. */
  alreadySolved: boolean;
}

function setQueue(stats: StudentStats, queue: ReturnType<typeof normalizeQueue>) {
  stats.reviewQueue = queue;
  stats.reviewMistakes = queue.map((q) => q.id);
}

export function applyAttemptOutcome(
  stats: StudentStats,
  attempt: AttemptSummary,
  solved: boolean,
  cls: Classification,
  today: string
): OutcomeView {
  rolloverDay(stats, today);

  const tier = rewardTier(attempt.wrongMoves, attempt.hintsUsed);
  let queue = normalizeQueue(stats);
  const inQueue = queue.some((q) => q.id === attempt.puzzleId);

  const startRating = typeof stats.tacticalRating === 'number' && stats.tacticalRating >= 400 ? stats.tacticalRating : RATING_START;

  let kind: OutcomeKind = 'repeat';
  let ratingDelta = 0;
  let xpGain = 0;
  let bonusXp = 0;
  let goalJustReached = false;
  let reviewCleared = false;
  let countsForGoal = false;

  if (cls.firstAttempt) {
    kind = 'first';
    const score = scoreFirstAttempt({
      rating: startRating,
      puzzleRating: attempt.puzzleRating,
      ratedPuzzles: stats.puzzleRatedCount ?? stats.puzzlesAttempted ?? 0,
      solved,
      tier,
    });
    ratingDelta = score.ratingDelta;
    stats.tacticalRating = score.newRating;
    stats.puzzleRatedCount = (stats.puzzleRatedCount ?? stats.puzzlesAttempted ?? 0) + 1;
    stats.puzzlesAttempted = (stats.puzzlesAttempted || 0) + 1;
    if (solved) {
      xpGain = score.xp;
      stats.puzzlesSolved = (stats.puzzlesSolved || 0) + 1;
      countsForGoal = true;
      // a puzzle that was failed in the old system and is still listed is now simply solved
      if (inQueue) queue = queue.filter((q) => q.id !== attempt.puzzleId);
    } else {
      queue = addMistake(queue, attempt.puzzleId, today);
    }
  } else if (solved && (!cls.everSolved || inQueue)) {
    // Review: a mistake solved again. Rating never changes.
    kind = 'review';
    if (!cls.everSolved) stats.puzzlesSolved = (stats.puzzlesSolved || 0) + 1;
    if (inQueue) {
      const r = applyReviewSolve(queue, attempt.puzzleId, today);
      queue = r.queue;
      reviewCleared = r.cleared;
      if (r.counted) {
        xpGain = REVIEW_SOLVE_XP;
        countsForGoal = true;
      }
    } else if (!cls.everSolved) {
      // failed earlier but no longer listed (the list is capped): count the solve once
      xpGain = REVIEW_SOLVE_XP;
      countsForGoal = true;
    }
  } else if (!solved && !cls.everSolved) {
    // failed again something never solved: keep it on the list
    queue = addMistake(queue, attempt.puzzleId, today);
  }

  setQueue(stats, queue);

  if (countsForGoal) {
    const g = registerCountedSolve(stats, today);
    goalJustReached = g.goalJustReached;
    bonusXp = g.bonusXp;
  }
  stats.xp = (stats.xp || 0) + xpGain + bonusXp;

  if (solved && attempt.dailyFor) {
    stats.dailyChallengeSolvedDate = attempt.dailyFor;
    stats.dailyChallengeSolvedPuzzleId = attempt.puzzleId;
  }

  return {
    solved,
    kind,
    tier,
    ratingDelta,
    tacticalRating: typeof stats.tacticalRating === 'number' ? stats.tacticalRating : RATING_START,
    xpGain,
    bonusXp,
    goalJustReached,
    streak: effectiveGoalStreak(stats, today),
    bestStreak: Math.max(stats.puzzleBestStreak || 0, effectiveGoalStreak(stats, today)),
    todaySolved: todayCount(stats, today),
    dailyGoal: DAILY_GOAL,
    dailyGoalAchieved: goalReachedToday(stats, today),
    puzzlesSolved: stats.puzzlesSolved || 0,
    puzzlesAttempted: stats.puzzlesAttempted || 0,
    reviewMistakes: stats.reviewMistakes || [],
    reviewCleared,
    alreadySolved: solved && kind === 'repeat',
  };
}

/** The numbers the practice hub shows. One source for the student screen AND the coach page. */
export interface PublicPuzzleStats {
  tacticalRating: number;
  /** False until the student has been rated on at least one puzzle (then show "—", not 1200). */
  ratingEarned: boolean;
  totalSolved: number;
  totalAttempted: number;
  currentStreak: number;
  bestStreak: number;
  reviewMistakes: string[];
  reviewCount: number;
  todaySolved: number;
  dailyGoal: number;
  dailyGoalAchieved: boolean;
  dailyMasterCount: number;
  dailyChallengeSolvedDate: string;
  dailyChallengeSolvedPuzzleId: string;
  xp: number;
}

export function publicPuzzleStats(stats: StudentStats, today: string): PublicPuzzleStats {
  const queue = normalizeQueue(stats);
  const attempted = stats.puzzlesAttempted || 0;
  return {
    tacticalRating: typeof stats.tacticalRating === 'number' && stats.tacticalRating >= 400 ? stats.tacticalRating : RATING_START,
    ratingEarned: attempted > 0,
    totalSolved: stats.puzzlesSolved || 0,
    totalAttempted: attempted,
    currentStreak: effectiveGoalStreak(stats, today),
    bestStreak: Math.max(stats.puzzleBestStreak || 0, effectiveGoalStreak(stats, today)),
    reviewMistakes: queue.map((q) => q.id),
    reviewCount: queue.length,
    todaySolved: todayCount(stats, today),
    dailyGoal: DAILY_GOAL,
    dailyGoalAchieved: goalReachedToday(stats, today),
    dailyMasterCount: stats.dailyMasterCount || 0,
    dailyChallengeSolvedDate: stats.dailyChallengeSolvedDate || '',
    dailyChallengeSolvedPuzzleId: stats.dailyChallengeSolvedPuzzleId || '',
    xp: stats.xp || 0,
  };
}
