import { createSupabaseAdmin } from '@/lib/supabase/admin';
import type {
  BotLevelConfig,
  StudentBotProfile,
  BotLevelProgress,
  GameResult,
  BotGameRecord,
} from './types';

export const BOT_LEVELS: BotLevelConfig[] = [
  {
    level: 1,
    rating: 400,
    name: 'Beginner',
    description: 'Level 1 — Beginner (400)',
    depth: 1,
    skillLevel: 0,
    avatarIcon: '♟️',
    openingStyle: 'Gentle Basics',
    speciality: 'Piece Movement & Easy Development',
    personality: 'Friendly Novice — makes simple developing moves so you learn with confidence!',
  },
  {
    level: 2,
    rating: 550,
    name: 'Learner',
    description: 'Level 2 — Learner (550)',
    depth: 2,
    skillLevel: 2,
    avatarIcon: '🌱',
    openingStyle: 'Fundamental Openings',
    speciality: 'Center Control & Basic Captures',
    personality: 'Curious Learner — controls the center and tests basic tactical awareness.',
  },
  {
    level: 3,
    rating: 700,
    name: 'Novice',
    description: 'Level 3 — Novice (700)',
    depth: 3,
    skillLevel: 4,
    avatarIcon: '♞',
    openingStyle: 'Classical Development',
    speciality: 'Knight Outposts & Castling Safety',
    personality: 'Knight Scout — plays solid opening principles and looks for simple forks.',
  },
  {
    level: 4,
    rating: 850,
    name: 'Club Starter',
    description: 'Level 4 — Club Starter (850)',
    depth: 4,
    skillLevel: 6,
    avatarIcon: '🛡️',
    openingStyle: 'Italian Game & Four Knights',
    speciality: 'Tactical Defense & Center Pawn Breaks',
    personality: 'Club Starter — actively develops minor pieces and defends against early queen raids.',
  },
  {
    level: 5,
    rating: 1000,
    name: 'Club Player',
    description: 'Level 5 — Club Player (1000)',
    depth: 5,
    skillLevel: 8,
    avatarIcon: '♜',
    openingStyle: 'Ruy Lopez & Queen\'s Gambit',
    speciality: 'Open Files & Positional Play',
    personality: 'Rook Guardian — reliable club player who punishes undeveloped pieces.',
  },
  {
    level: 6,
    rating: 1150,
    name: 'Intermediate',
    description: 'Level 6 — Intermediate (1150)',
    depth: 6,
    skillLevel: 10,
    avatarIcon: '⚡',
    openingStyle: 'Scotch & French Defenses',
    speciality: 'Pawn Chains & Dynamic Activity',
    personality: 'Intermediate Challenger — strikes quickly at weak f7/f2 pawns.',
  },
  {
    level: 7,
    rating: 1300,
    name: 'Tactical Player',
    description: 'Level 7 — Tactical Player (1300)',
    depth: 7,
    skillLevel: 12,
    avatarIcon: '🎯',
    openingStyle: 'Fried Liver & Evans Gambit',
    speciality: 'Pins, Forks, Skewers & Double Attacks',
    personality: 'Tactical Striker — searches aggressively for combinations and tactical oversights.',
  },
  {
    level: 8,
    rating: 1450,
    name: 'Advanced Club',
    description: 'Level 8 — Advanced Club (1450)',
    depth: 8,
    skillLevel: 14,
    avatarIcon: '♝',
    openingStyle: 'Sicilian Defense & King\'s Indian',
    speciality: 'Sharp Counter-Attacks & Outposts',
    personality: 'Advanced Competitor — calculates multiple moves ahead in sharp positions.',
  },
  {
    level: 9,
    rating: 1600,
    name: 'Strong Club',
    description: 'Level 9 — Strong Club (1600)',
    depth: 9,
    skillLevel: 15,
    avatarIcon: '♛',
    openingStyle: 'Modern Tournament Systems',
    speciality: 'King Safety, Sacrifices & Space Advantage',
    personality: 'Strong Club Competitor — relentless pressure and solid piece coordination.',
  },
  {
    level: 10,
    rating: 1750,
    name: 'Expert',
    description: 'Level 10 — Expert (1750)',
    depth: 10,
    skillLevel: 16,
    avatarIcon: '🏅',
    openingStyle: 'Deep Theory Repertoires',
    speciality: 'Endgame Conversion & Pawn Structures',
    personality: 'Tournament Expert — executes theoretical opening lines with clinical precision.',
  },
  {
    level: 11,
    rating: 1900,
    name: 'Candidate',
    description: 'Level 11 — Candidate (1900)',
    depth: 12,
    skillLevel: 17,
    avatarIcon: '🎖️',
    openingStyle: 'Prophylactic Strategy',
    speciality: 'Weak Square Control & Initiative',
    personality: 'Candidate Master — anticipates opponent threats before they happen.',
  },
  {
    level: 12,
    rating: 2050,
    name: 'Master Class',
    description: 'Level 12 — Master Class (2050)',
    depth: 14,
    skillLevel: 18,
    avatarIcon: '🥇',
    openingStyle: 'Complex Dynamic Imbalances',
    speciality: 'Deep Positional Sacrifices',
    personality: 'National Master — masterful conversion of small advantages.',
  },
  {
    level: 13,
    rating: 2200,
    name: 'Master',
    description: 'Level 13 — Master (2200)',
    depth: 16,
    skillLevel: 19,
    avatarIcon: '🏆',
    openingStyle: 'FIDE Master Repertoire',
    speciality: 'Virtuoso Endgame Play',
    personality: 'FIDE Master — punishes every small tactical inaccuracy without mercy.',
  },
  {
    level: 14,
    rating: 2350,
    name: 'Elite Master',
    description: 'Level 14 — Elite Master (2350)',
    depth: 18,
    skillLevel: 20,
    avatarIcon: '🔥',
    openingStyle: 'Grandmaster Theory Lines',
    speciality: 'Flawless Deep Calculation',
    personality: 'International Master — ironclad defense and relentless counter-strikes.',
  },
  {
    level: 15,
    rating: 2500,
    name: 'Grandmaster Challenge',
    description: 'Level 15 — Grandmaster Challenge (2500+)',
    depth: 20,
    skillLevel: 20,
    avatarIcon: '👑',
    openingStyle: 'Super GM Virtuoso Systems',
    speciality: 'Superhuman Precision & Inevitable Mate',
    personality: 'Grandmaster Champion — the ultimate academy training test at 2500+ engine strength.',
  },
];

// Exact Bot Training Points (BTP) economics specified by Master Specification
export const BTP_VALUES = {
  WIN: 20,
  DRAW: 5,
  LOSS: -10,
} as const;

// Dual Unlock Gate: 200 BTP AND 6 wins against current bot to unlock next bot
export const UNLOCK_REQUIREMENTS = {
  REQUIRED_BTP: 200,
  REQUIRED_WINS: 6,
} as const;

// Configurable daily points limit per bot level to prevent farming
export const DEFAULT_DAILY_POINTS_CAP = 100;

export function getBotLevelConfig(levelNumber: number): BotLevelConfig {
  const found = BOT_LEVELS.find((b) => b.level === levelNumber);
  return found || BOT_LEVELS[0];
}

/**
 * Exact BTP points delta for a game outcome.
 * Win: +20, Draw: +5, Loss: -10
 */
export function calculateBtpDelta(result: GameResult): number {
  if (result === 'win') return BTP_VALUES.WIN;
  if (result === 'draw') return BTP_VALUES.DRAW;
  if (result === 'loss') return BTP_VALUES.LOSS;
  return 0;
}

/**
 * Calculates rating delta (playing rating separate from BTP).
 */
export function calculateRatingDelta(result: GameResult): number {
  if (result === 'win') return 20;
  if (result === 'draw') return 5;
  if (result === 'loss') return -15;
  return 0;
}

/**
 * Calculates student's progress and unlock status for a specific bot level.
 */
export function getBotLevelProgress(
  level: number,
  stats?: { btp?: number; wins?: number; draws?: number; losses?: number },
  isUnlocked = false
): BotLevelProgress {
  const btp = stats?.btp ?? 0;
  const wins = stats?.wins ?? 0;
  const draws = stats?.draws ?? 0;
  const losses = stats?.losses ?? 0;

  const btpNeeded = Math.max(0, UNLOCK_REQUIREMENTS.REQUIRED_BTP - btp);
  const winsNeeded = Math.max(0, UNLOCK_REQUIREMENTS.REQUIRED_WINS - wins);
  const canUnlockNext = btp >= UNLOCK_REQUIREMENTS.REQUIRED_BTP && wins >= UNLOCK_REQUIREMENTS.REQUIRED_WINS;

  return {
    botLevel: level,
    btp,
    wins,
    draws,
    losses,
    unlocked: isUnlocked,
    btpNeeded,
    winsNeeded,
    canUnlockNext,
  };
}

/**
 * Computes all unlocked bot levels based on monotonic dual-condition unlock records.
 * Level 1 is always unlocked. Level L+1 is unlocked if Level L has >= 200 BTP and >= 6 wins.
 * Replaying older bots NEVER revokes already unlocked levels.
 */
export function getUnlockedBotLevels(
  highestUnlockedLevel: number = 1,
  levelStats?: Record<number, { btp: number; wins: number }>,
  coachUnlocked: number[] = []
): number[] {
  const unlocked = new Set<number>([1]);

  // Monotonic persistence: all levels up to highestUnlockedLevel remain permanently unlocked
  for (let l = 1; l <= Math.min(15, Math.max(1, highestUnlockedLevel)); l++) {
    unlocked.add(l);
  }

  // Check progression sequentially from Level 1 up to Level 14
  for (let l = 1; l < 15; l++) {
    if (unlocked.has(l)) {
      const stats = levelStats?.[l];
      if (
        stats &&
        stats.btp >= UNLOCK_REQUIREMENTS.REQUIRED_BTP &&
        stats.wins >= UNLOCK_REQUIREMENTS.REQUIRED_WINS
      ) {
        unlocked.add(l + 1);
      }
    }
  }

  // Coach Master Key overrides
  coachUnlocked.forEach((l) => {
    if (l >= 1 && l <= 15) unlocked.add(l);
  });

  return Array.from(unlocked).sort((a, b) => a - b);
}

/**
 * Checks and caps daily points for a student against a specific bot.
 */
export async function enforceDailyPointsCap(
  studentId: string,
  botLevel: number,
  intendedDelta: number,
  isWin: boolean,
  dailyCap = DEFAULT_DAILY_POINTS_CAP
): Promise<{ allowedDelta: number; pointsToday: number; capReached: boolean }> {
  if (intendedDelta <= 0) {
    // Losses and negative deltas are not capped
    return { allowedDelta: intendedDelta, pointsToday: 0, capReached: false };
  }

  try {
    const admin = createSupabaseAdmin();
    const today = new Date().toISOString().slice(0, 10);

    const { data: record } = await admin
      .from('student_bot_daily_points')
      .select('points_earned, wins_count')
      .eq('student_id', studentId)
      .eq('bot_level', botLevel)
      .eq('date', today)
      .maybeSingle();

    const currentToday = record?.points_earned ?? 0;
    const winsToday = record?.wins_count ?? 0;

    if (currentToday >= dailyCap) {
      return { allowedDelta: 0, pointsToday: currentToday, capReached: true };
    }

    const available = dailyCap - currentToday;
    const allowedDelta = Math.min(intendedDelta, available);
    const updatedToday = currentToday + allowedDelta;

    await admin
      .from('student_bot_daily_points')
      .upsert(
        {
          student_id: studentId,
          bot_level: botLevel,
          date: today,
          points_earned: updatedToday,
          wins_count: winsToday + (isWin ? 1 : 0),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'student_id,bot_level,date' }
      );

    return {
      allowedDelta,
      pointsToday: updatedToday,
      capReached: updatedToday >= dailyCap,
    };
  } catch (err) {
    // If table not yet migrated, safely allow the delta
    return { allowedDelta: intendedDelta, pointsToday: 0, capReached: false };
  }
}

/**
 * Retrieves or auto-provisions a student bot profile with 15-level progression.
 */
export async function getOrCreateStudentBotProfile(studentUserId: string): Promise<StudentBotProfile> {
  const admin = createSupabaseAdmin();

  try {
    const { data: existing, error } = await admin
      .from('student_bot_profiles')
      .select('*')
      .eq('student_id', studentUserId)
      .maybeSingle();

    if (!error && existing) {
      const highestUnlocked = Math.max(existing.highest_unlocked_level || 1, 1);
      const levelStats = existing.bot_level_stats || {};
      const unlocked = getUnlockedBotLevels(highestUnlocked, levelStats, existing.coach_unlocked_levels || []);

      return {
        ...existing,
        unlocked_levels: unlocked,
        highest_unlocked_level: Math.max(...unlocked, highestUnlocked),
        current_level: Math.max(...unlocked),
      };
    }
  } catch (err) {}

  // Create initial profile
  const initialProfile: Partial<StudentBotProfile> = {
    student_id: studentUserId,
    rating: 400,
    highest_rating: 400,
    current_level: 1,
    unlocked_levels: [1],
    coach_unlocked_levels: [],
    games_played: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    win_streak: 0,
    highest_win_streak: 0,
    puzzles_solved: 0,
    training_points: 0,
    highest_unlocked_level: 1,
    bot_level_stats: {
      1: { btp: 0, wins: 0, draws: 0, losses: 0, unlocked: true },
    },
    solved_quiz_ids: [],
  };

  try {
    const { data: inserted, error: insertErr } = await admin
      .from('student_bot_profiles')
      .insert(initialProfile)
      .select()
      .single();

    if (!insertErr && inserted) {
      return inserted;
    }
  } catch (err) {}

  return {
    id: `fallback-${studentUserId}`,
    student_id: studentUserId,
    rating: 400,
    highest_rating: 400,
    current_level: 1,
    unlocked_levels: [1],
    coach_unlocked_levels: [],
    games_played: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    win_streak: 0,
    highest_win_streak: 0,
    puzzles_solved: 0,
    training_points: 0,
    highest_unlocked_level: 1,
    bot_level_stats: {
      1: { btp: 0, wins: 0, draws: 0, losses: 0, unlocked: true },
    },
    solved_quiz_ids: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

/**
 * Backwards compatibility exports for legacy views & student service.
 */
export const BOT_UNLOCK_THRESHOLDS: Record<number, number> = {
  1: 0,
  2: 200,
  3: 400,
  4: 600,
  5: 800,
  6: 1000,
  7: 1200,
  8: 1400,
  9: 1600,
  10: 1800,
  11: 2000,
  12: 2200,
  13: 2400,
  14: 2600,
  15: 2800,
};

export function getRequiredPointsForLevel(level: number): number {
  return BOT_UNLOCK_THRESHOLDS[level] ?? (level - 1) * 200;
}

export function getUnlockedLevelsByPoints(points: number, coachUnlocked: number[] = []): number[] {
  const unlocked = new Set<number>([1]);
  for (const [lvlStr, req] of Object.entries(BOT_UNLOCK_THRESHOLDS)) {
    const lvl = Number(lvlStr);
    if (points >= req) unlocked.add(lvl);
  }
  coachUnlocked.forEach((l) => unlocked.add(l));
  return Array.from(unlocked).sort((a, b) => a - b);
}

export function calculateTrainingPoints(
  arg1?: any,
  draws?: number,
  losses?: number,
  puzzles?: number
): number {
  if (typeof arg1 === 'string') {
    return calculateBtpDelta(arg1 as any);
  }
  const wins = typeof arg1 === 'number' ? arg1 : 0;
  const d = typeof draws === 'number' ? draws : 0;
  const l = typeof losses === 'number' ? losses : 0;
  const p = typeof puzzles === 'number' ? puzzles : 0;
  return wins * 20 + d * 5 - l * 10 + p * 5;
}

export function getUnlockedLevels(ratingOrPoints: number, coachUnlocked: number[] = []): number[] {
  return getUnlockedLevelsByPoints(ratingOrPoints, coachUnlocked);
}
