import { splitStudentNotes, joinStudentNotes } from './notesCodec';

export interface StudentStats {
  xp: number;
  shields: number;
  equippedPet?: string;
  equippedGear?: string;
  unlockedGear?: string[];
  lastLoginDate?: string;
  loginDates?: string[];
  loginStreak?: number;
  milestonesClaimed?: number[];
  tacticalRating?: number;
  puzzlesSolved?: number;
  puzzlesAttempted?: number;
  puzzleStreak?: number;
  reviewMistakes?: string[];
  todayPuzzlesSolved?: number;
  lastPuzzleDate?: string;
  dailyGoalAchieved?: boolean;
  dailyMasterCount?: number;
  dailyChallengeSolvedDate?: string;
  dailyChallengeSolvedPuzzleId?: string;
  /** Best streak of consecutive daily-goal days. */
  puzzleBestStreak?: number;
  /** The last day (academy calendar) the daily goal was reached. */
  puzzleGoalLastDate?: string;
  /** How many first attempts have been rated (decides how fast the rating moves). */
  puzzleRatedCount?: number;
  /** Mistakes-review list, newest first, with each puzzle's two-day proof. `reviewMistakes` mirrors its ids. */
  reviewQueue?: Array<{ id: string; failedOn: string; solvedDays: string[] }>;
  /** The puzzle the student is solving right now. The SERVER keeps the solution and counts mistakes. */
  activeAttempt?: ActiveAttemptState | null;
  /** The last finished attempt's outcome, so a retried request gets the same answer (no double reward). */
  lastAttemptResult?: { attemptId: string; finishedAt: number; view: any; reveal: any } | null;
  /** How far the student really got in the homework combination they have open (server-tracked). */
  homeworkProgress?: { key: string; step: number } | null;
  /** Playground XP awarded today (capped per day). */
  playgroundXpDate?: string;
  playgroundXpToday?: number;
  /** Bumped on every write; lets a writer detect that someone else saved first (compare-and-swap). */
  rev?: number;
}

/** Server-side state of the puzzle a student is solving. Never sent to the browser as-is. */
export interface ActiveAttemptState {
  id: string;
  puzzleId: string;
  source: 'ACADEMY' | 'LICHESS';
  /** Where the puzzle came from, so a mistake can be reloaded later. */
  mode: 'daily' | 'unlimited' | 'theme' | 'rating' | 'mistakes';
  puzzleRating: number;
  themes: string[];
  fen: string;
  /** The whole line as UCI, student move first. Only the server holds it. */
  solution: string[];
  /** Next ply the student has to play (even index). */
  step: number;
  wrongMoves: number;
  hintsUsed: number;
  startedAt: number;
  hint1?: string;
  explanation?: string;
  title?: string;
  /** Day of the daily challenge, when this attempt is the daily puzzle. */
  dailyFor?: string;
  category?: string;
  /** The opponent's setup move (highlighted on the board when the puzzle starts). */
  setupMove?: { from: string; to: string; san?: string };
  /** Hint levels revealed so far (each one counts as an issue for the reward tier). */
  hintLevel?: number;
  /** Set once the puzzle is over; the rewards are applied in the next step (retry-safe). */
  finished?: 'solved' | 'failed';
  forfeit?: boolean;
  /** The student's history with this puzzle, fixed once so a retry decides the same way. */
  cls?: { firstAttempt: boolean; everSolved: boolean };
  /** The result row for this attempt has been written (do not add it twice on a retry). */
  rowSaved?: boolean;
}

export function parseStudentStats(notes: string | null): StudentStats {
  const defaultStats: StudentStats = {
    xp: 0,
    shields: 0,
    equippedPet: 'dragon',
    equippedGear: 'none',
    unlockedGear: ['none'],
    lastLoginDate: undefined,
    loginDates: [],
    loginStreak: 0,
    milestonesClaimed: [],
    tacticalRating: 1200,
    puzzlesSolved: 0,
    puzzlesAttempted: 0,
    puzzleStreak: 0,
    reviewMistakes: [],
    todayPuzzlesSolved: 0,
    lastPuzzleDate: undefined,
    dailyGoalAchieved: false,
    dailyMasterCount: 0,
  };
  if (!notes) return defaultStats;

  const { statsJson } = splitStudentNotes(notes);
  if (statsJson == null) return defaultStats;

  try {
    const parsed = JSON.parse(statsJson);
    return {
      xp: typeof parsed.xp === 'number' ? parsed.xp : 0,
      shields: typeof parsed.shields === 'number' ? parsed.shields : 0,
      equippedPet: typeof parsed.equippedPet === 'string' ? parsed.equippedPet : 'dragon',
      equippedGear: typeof parsed.equippedGear === 'string' ? parsed.equippedGear : 'none',
      unlockedGear: Array.isArray(parsed.unlockedGear) ? parsed.unlockedGear : ['none'],
      lastLoginDate: typeof parsed.lastLoginDate === 'string' ? parsed.lastLoginDate : undefined,
      loginDates: Array.isArray(parsed.loginDates) ? parsed.loginDates : [],
      loginStreak: typeof parsed.loginStreak === 'number' ? parsed.loginStreak : 0,
      milestonesClaimed: Array.isArray(parsed.milestonesClaimed) ? parsed.milestonesClaimed : [],
      tacticalRating: typeof parsed.tacticalRating === 'number' ? parsed.tacticalRating : 1200,
      puzzlesSolved: typeof parsed.puzzlesSolved === 'number' ? parsed.puzzlesSolved : 0,
      puzzlesAttempted: typeof parsed.puzzlesAttempted === 'number' ? parsed.puzzlesAttempted : 0,
      puzzleStreak: typeof parsed.puzzleStreak === 'number' ? parsed.puzzleStreak : 0,
      reviewMistakes: Array.isArray(parsed.reviewMistakes) ? parsed.reviewMistakes : [],
      todayPuzzlesSolved: typeof parsed.todayPuzzlesSolved === 'number' ? parsed.todayPuzzlesSolved : 0,
      lastPuzzleDate: typeof parsed.lastPuzzleDate === 'string' ? parsed.lastPuzzleDate : undefined,
      dailyGoalAchieved: typeof parsed.dailyGoalAchieved === 'boolean' ? parsed.dailyGoalAchieved : false,
      dailyMasterCount: typeof parsed.dailyMasterCount === 'number' ? parsed.dailyMasterCount : 0,
      dailyChallengeSolvedDate: typeof parsed.dailyChallengeSolvedDate === 'string' ? parsed.dailyChallengeSolvedDate : undefined,
      dailyChallengeSolvedPuzzleId: typeof parsed.dailyChallengeSolvedPuzzleId === 'string' ? parsed.dailyChallengeSolvedPuzzleId : undefined,
      puzzleBestStreak: typeof parsed.puzzleBestStreak === 'number' ? parsed.puzzleBestStreak : undefined,
      puzzleGoalLastDate: typeof parsed.puzzleGoalLastDate === 'string' ? parsed.puzzleGoalLastDate : undefined,
      puzzleRatedCount: typeof parsed.puzzleRatedCount === 'number' ? parsed.puzzleRatedCount : undefined,
      reviewQueue: Array.isArray(parsed.reviewQueue) ? parsed.reviewQueue : undefined,
      activeAttempt:
        parsed.activeAttempt && typeof parsed.activeAttempt === 'object' && typeof parsed.activeAttempt.id === 'string'
          ? parsed.activeAttempt
          : null,
      lastAttemptResult:
        parsed.lastAttemptResult && typeof parsed.lastAttemptResult === 'object' && typeof parsed.lastAttemptResult.attemptId === 'string'
          ? parsed.lastAttemptResult
          : null,
      homeworkProgress:
        parsed.homeworkProgress && typeof parsed.homeworkProgress.key === 'string' && typeof parsed.homeworkProgress.step === 'number'
          ? parsed.homeworkProgress
          : null,
      playgroundXpDate: typeof parsed.playgroundXpDate === 'string' ? parsed.playgroundXpDate : undefined,
      playgroundXpToday: typeof parsed.playgroundXpToday === 'number' ? parsed.playgroundXpToday : undefined,
      rev: typeof parsed.rev === 'number' ? parsed.rev : 0,
    };
  } catch {
    return defaultStats;
  }
}

export function serializeStudentStats(notes: string | null, stats: StudentStats): string {
  // Keep the profile and any saved games exactly as they are; only the stats block is replaced.
  const { profile, games } = splitStudentNotes(notes);
  // Every serialisation is a new revision. `rev` is written FIRST so a writer can compare-and-swap
  // on the text `"rev":N,` (see statsStore) — any writer that goes through here is therefore seen.
  const { rev, ...rest } = stats;
  const jsonStr = JSON.stringify({ rev: (rev || 0) + 1, ...rest });
  return joinStudentNotes({ profile, games, statsJson: jsonStr });
}

