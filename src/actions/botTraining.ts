'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import {
  BOT_LEVELS,
  getBotLevelConfig,
  calculateRatingDelta,
  calculateBtpDelta,
  getUnlockedBotLevels,
  enforceDailyPointsCap,
  getOrCreateStudentBotProfile,
  UNLOCK_REQUIREMENTS,
} from '@/lib/bot-training/botService';
import { saveSavedGame } from '@/lib/games';
import { analyzeGamePositions } from '@/lib/bot-training/analysisEngine';
import { processGameMistakesAndPuzzles, updateWeaknessOnPuzzleAttempt } from '@/lib/bot-training/puzzleGenerator';
import { getCuratedPuzzlesForTheme } from '@/lib/bot-training/weaknessPuzzleBank';
import { checkAndAwardBadges } from '@/lib/bot-training/badgeEngine';
import { recordStudentActivity } from '@/lib/activity';
import type {
  GameResult,
  GameTermination,
  TimeControlOption,
  StudentColor,
  StudentBotProfile,
  BotGameRecord,
  RatingHistoryEntry,
  StudentWeakness,
  PersonalizedPuzzle,
  StudentBadge,
} from '@/lib/bot-training/types';

/**
 * Fetches full Bot Training Profile, Rating History, Weaknesses, Puzzles, Badges & Recent Games.
 */
export async function getStudentBotProfileAction(targetStudentUserId?: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const isCoachOrAdmin = user.role === 'COACH' || user.role === 'ADMIN';
    const effectiveUserId = (isCoachOrAdmin && targetStudentUserId) ? targetStudentUserId : user.id;

    // 1. Profile
    const profile = await getOrCreateStudentBotProfile(effectiveUserId);

    // 2. Rating History
    let ratingHistory: RatingHistoryEntry[] = [];
    try {
      const { data } = await admin
        .from('student_bot_rating_history')
        .select('*')
        .eq('student_id', effectiveUserId)
        .order('created_at', { ascending: true })
        .limit(50);
      if (data) ratingHistory = data;
    } catch (e) {}

    // 3. Weaknesses
    let weaknesses: StudentWeakness[] = [];
    try {
      const { data } = await admin
        .from('student_weaknesses')
        .select('*')
        .eq('student_id', effectiveUserId)
        .order('occurrences', { ascending: false });
      if (data) weaknesses = data;
    } catch (e) {}

    // 4. Personalized Puzzles
    let puzzles: PersonalizedPuzzle[] = [];
    try {
      const { data } = await admin
        .from('personalized_puzzles')
        .select('*')
        .eq('student_id', effectiveUserId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (data) puzzles = data;
    } catch (e) {}

    // 5. Badges
    let badges: StudentBadge[] = [];
    try {
      const { data } = await admin
        .from('student_bot_badges')
        .select('*')
        .eq('student_id', effectiveUserId)
        .order('awarded_at', { ascending: false });
      if (data) badges = data;
    } catch (e) {}

    // 6. Recent Games
    let recentGames: BotGameRecord[] = [];
    try {
      const { data } = await admin
        .from('student_bot_games')
        .select('*')
        .eq('student_id', effectiveUserId)
        .order('created_at', { ascending: false })
        .limit(20);
      if (data) recentGames = data;
    } catch (e) {}

    return {
      success: true,
      data: {
        profile,
        ratingHistory,
        weaknesses,
        puzzles,
        badges,
        recentGames,
        botLevels: BOT_LEVELS,
      },
    };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to fetch bot profile.' } };
  }
}

/**
 * Initializes a new Bot Game on server with validation.
 */
export async function startBotGameAction(data: {
  botLevel: number;
  color: StudentColor;
  timeControl: TimeControlOption;
}) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const profile = await getOrCreateStudentBotProfile(user.id);
    const botCfg = getBotLevelConfig(data.botLevel);

    // Verify unlocked status (Level 1 is always unlocked)
    const unlocked = profile.unlocked_levels || [1];
    if (!unlocked.includes(data.botLevel)) {
      return {
        success: false,
        error: { message: `Level ${data.botLevel} (${botCfg.name}) is locked. Reach 200 BTP and 6 wins on previous bot to unlock.` },
      };
    }

    // Resolve color if random
    let resolvedColor: 'white' | 'black' = 'white';
    if (data.color === 'random') {
      resolvedColor = Math.random() < 0.5 ? 'white' : 'black';
    } else {
      resolvedColor = data.color;
    }

    const initialFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const nowISO = new Date().toISOString();
    const deadlineISO = new Date(Date.now() + 120 * 1000).toISOString();
    const gameId = crypto.randomUUID();

    const gamePayload: Partial<BotGameRecord> = {
      id: gameId,
      student_id: user.id,
      bot_level: data.botLevel,
      bot_rating: botCfg.rating,
      student_color: resolvedColor,
      time_control: data.timeControl,
      status: 'in_progress',
      result: 'in_progress',
      termination: 'in_progress',
      started_at: nowISO,
      reconnect_deadline: deadlineISO,
      initial_fen: initialFen,
      student_rating_before: profile.rating,
      student_rating_after: profile.rating,
      rating_change: 0,
      analysis_status: 'pending',
    };

    const { data: inserted, error: insertErr } = await admin
      .from('student_bot_games')
      .insert(gamePayload)
      .select()
      .single();

    if (insertErr) {
      console.error('[startBotGameAction] DB insert failed:', insertErr.message, insertErr.code);
      return {
        success: false,
        error: { message: `Could not create game record: ${insertErr.message}` },
      };
    }

    return {
      success: true,
      data: {
        gameId,
        botLevel: data.botLevel,
        botRating: botCfg.rating,
        color: resolvedColor,
        timeControl: data.timeControl,
        initialFen,
        studentRatingBefore: profile.rating,
      },
    };
  } catch (err: any) {
    console.error('[startBotGameAction] exception:', err);
    return { success: false, error: { message: err?.message || 'Failed to start game.' } };
  }
}

/**
 * Server-side completion of a bot game:
 * Exact BTP: Win = +20, Draw = +5, Loss = -10.
 * Dual Unlock Gate: 200 BTP AND 6 wins against current bot to unlock next bot.
 * Daily Limit Enforced, Idempotent, Monotonic permanence, and Auto-saves to My Games.
 */
export async function finishBotGameAction(data: {
  gameId: string;
  botLevel: number;
  result: GameResult;
  termination: GameTermination;
  pgn: string;
  finalFen: string;
  moveCount: number;
  studentColor: 'white' | 'black';
  timeControl: TimeControlOption;
}) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const profile = await getOrCreateStudentBotProfile(user.id);
    const botCfg = getBotLevelConfig(data.botLevel);

    // 0. Idempotency Check: If game already completed, return existing summary without duplicating points
    const { data: existingGame } = await admin
      .from('student_bot_games')
      .select('*')
      .eq('id', data.gameId)
      .maybeSingle();

    if (existingGame && existingGame.status === 'completed') {
      return {
        success: true,
        data: {
          gameId: existingGame.id,
          result: existingGame.result,
          ratingBefore: existingGame.student_rating_before,
          ratingChange: existingGame.rating_change,
          ratingAfter: existingGame.student_rating_after,
          unlockedLevels: profile.unlocked_levels || [1],
          analysisSummary: existingGame.analysis_summary || {},
          newWeaknesses: [],
          generatedPuzzles: [],
          awardedBadges: [],
        },
      };
    }

    // 1. Calculate Exact BTP Delta (+20 / +5 / -10)
    const rawBtpDelta = calculateBtpDelta(data.result);

    // Enforce daily points cap per bot level (default 100 BTP/day)
    const capResult = await enforceDailyPointsCap(
      user.id,
      data.botLevel,
      rawBtpDelta,
      data.result === 'win'
    );
    const effectiveBtpDelta = capResult.allowedDelta;

    // Rating delta (separate from BTP)
    const ratingDelta = calculateRatingDelta(data.result);
    const beforeRating = profile.rating;
    const afterRating = beforeRating + ratingDelta;

    // 2. Update level-specific stats for dual unlock gate
    const levelStats = profile.bot_level_stats || {};
    const currentBotStats = levelStats[data.botLevel] || {
      btp: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      unlocked: true,
    };

    const updatedBotStats = {
      ...currentBotStats,
      btp: currentBotStats.btp + effectiveBtpDelta, // preserves negative accurately
      wins: currentBotStats.wins + (data.result === 'win' ? 1 : 0),
      draws: currentBotStats.draws + (data.result === 'draw' ? 1 : 0),
      losses: currentBotStats.losses + (data.result === 'loss' ? 1 : 0),
      unlocked: true,
    };

    const updatedAllLevelStats = {
      ...levelStats,
      [data.botLevel]: updatedBotStats,
    };

    // Global win/loss/streak counts
    const newStreak = data.result === 'win' ? profile.win_streak + 1 : 0;
    const highestStreak = Math.max(profile.highest_win_streak || 0, newStreak);
    const highestRating = Math.max(profile.highest_rating || 400, afterRating);
    const newWins = profile.wins + (data.result === 'win' ? 1 : 0);
    const newLosses = profile.losses + (data.result === 'loss' ? 1 : 0);
    const newDraws = profile.draws + (data.result === 'draw' ? 1 : 0);
    const newGamesCount = profile.games_played + 1;
    const newTotalBtp = (profile.training_points || 0) + effectiveBtpDelta;

    // Check newly unlocked levels via monotonic dual-condition unlock records
    const highestUnlocked = Math.max(profile.highest_unlocked_level || 1, 1);
    const unlockedLevels = getUnlockedBotLevels(highestUnlocked, updatedAllLevelStats, profile.coach_unlocked_levels || []);
    const newHighestUnlocked = Math.max(...unlockedLevels, highestUnlocked);

    const nowISO = new Date().toISOString();

    // 3. Stockfish Game Analysis
    const analysisSummary = analyzeGamePositions(data.pgn, data.studentColor, user.id, data.gameId);

    // 4. Process Mistakes & Generate Puzzles
    const { newWeaknesses, generatedPuzzles } = await processGameMistakesAndPuzzles(
      user.id,
      data.gameId,
      analysisSummary.keyMoments
    );
    analysisSummary.recommendedPuzzles = generatedPuzzles;

    // 5. Update Game Record in DB
    const gameUpdatePayload = {
      status: 'completed',
      result: data.result,
      termination: data.termination,
      ended_at: nowISO,
      final_fen: data.finalFen,
      pgn: data.pgn,
      move_count: data.moveCount,
      student_rating_before: beforeRating,
      rating_change: ratingDelta,
      student_rating_after: afterRating,
      analysis_status: 'completed',
      analysis_summary: JSON.parse(JSON.stringify(analysisSummary)),
    };

    await admin.from('student_bot_games').update(gameUpdatePayload).eq('id', data.gameId);

    // 6. Log Rating History
    await admin.from('student_bot_rating_history').insert({
      student_id: user.id,
      game_id: data.gameId,
      before_rating: beforeRating,
      result: data.result,
      rating_change: ratingDelta,
      after_rating: afterRating,
      bot_level: data.botLevel,
      bot_rating: botCfg.rating,
    }).catch(() => {});

    // 7. Update Student Bot Profile with atomic stats and monotonic unlocked levels
    const profileUpdatePayload = {
      rating: afterRating,
      highest_rating: highestRating,
      current_level: newHighestUnlocked,
      unlocked_levels: unlockedLevels,
      highest_unlocked_level: newHighestUnlocked,
      training_points: newTotalBtp,
      bot_level_stats: updatedAllLevelStats,
      games_played: newGamesCount,
      wins: newWins,
      losses: newLosses,
      draws: newDraws,
      win_streak: newStreak,
      highest_win_streak: highestStreak,
      updated_at: nowISO,
    };

    let updatedProfile: StudentBotProfile = {
      ...profile,
      ...profileUpdatePayload,
    };

    await admin
      .from('student_bot_profiles')
      .update(profileUpdatePayload)
      .eq('student_id', user.id);

    // 8. Auto-save completed game to student's Saved Games repository
    try {
      const { data: sp } = await admin
        .from('student_profiles')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle();

      const studentProfileId = sp?.id || user.id;
      const gameTitle = `Bot Level ${data.botLevel} (${botCfg.name}) vs Student`;
      await saveSavedGame(
        studentProfileId,
        gameTitle,
        data.pgn,
        null,
        {
          white_player: data.studentColor === 'white' ? 'Student' : `${botCfg.name} (Bot)`,
          black_player: data.studentColor === 'black' ? 'Student' : `${botCfg.name} (Bot)`,
          result: data.result === 'win' ? (data.studentColor === 'white' ? '1-0' : '0-1') : data.result === 'loss' ? (data.studentColor === 'white' ? '0-1' : '1-0') : '1/2-1/2',
          status: 'completed',
          time_control: data.timeControl,
          fen: data.finalFen,
        }
      );
    } catch (saveErr) {
      console.warn('[finishBotGameAction] Auto-save to saved_games warning:', saveErr);
    }

    // 7. Check Badges
    const latestRes = data.result === 'in_progress' ? undefined : data.result;
    const awardedBadges = await checkAndAwardBadges(user.id, updatedProfile, latestRes);

    // 8. Record real student activity in database
    try {
      const durationSeconds = existingGame?.started_at
        ? Math.max(1, Math.round((new Date(nowISO).getTime() - new Date(existingGame.started_at).getTime()) / 1000))
        : Math.max(60, data.moveCount * 5);

      await recordStudentActivity({
        studentId: user.id,
        activityType: 'BOT_GAME',
        activityId: data.gameId,
        startedAt: existingGame?.started_at || nowISO,
        completedAt: nowISO,
        durationSeconds,
        result: data.result,
        score: ratingDelta,
        metadata: {
          botLevel: data.botLevel,
          moves: data.moveCount,
          ratingAfter: afterRating,
          termination: data.termination,
        },
      });
    } catch (actErr) {
      console.warn('[finishBotGameAction] Activity recording warning:', actErr);
    }

    try {
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return {
      success: true,
      data: {
        gameId: data.gameId,
        result: data.result,
        ratingBefore: beforeRating,
        ratingChange: ratingDelta,
        ratingAfter: afterRating,
        btpDelta: effectiveBtpDelta,
        levelBtp: updatedBotStats.btp,
        levelWins: updatedBotStats.wins,
        canUnlockNext: updatedBotStats.btp >= UNLOCK_REQUIREMENTS.REQUIRED_BTP && updatedBotStats.wins >= UNLOCK_REQUIREMENTS.REQUIRED_WINS,
        unlockedLevels,
        analysisSummary,
        newWeaknesses,
        generatedPuzzles,
        awardedBadges,
      },
    };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to finish game.' } };
  }
}

/**
 * Solves or fails a personalized puzzle and updates student weakness score.
 */
export async function solvePersonalizedPuzzleAction(data: {
  puzzleId: string;
  isCorrect: boolean;
}) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const result = await updateWeaknessOnPuzzleAttempt(user.id, data.puzzleId, data.isCorrect);

    if (data.isCorrect) {
      try {
        const { data: prof } = await admin
          .from('student_bot_profiles')
          .select('puzzles_solved')
          .eq('student_id', user.id)
          .single();
        const pSolved = (prof?.puzzles_solved || 0) + 1;
        await admin
          .from('student_bot_profiles')
          .update({ puzzles_solved: pSolved })
          .eq('student_id', user.id);
      } catch (e) {}
    }

    try {
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return { success: true, data: { isCorrect: data.isCorrect, newStatus: result.newStatus } };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to update puzzle attempt.' } };
  }
}

/**
 * Coach action: Manually unlocks a level for a student.
 */
export async function coachUnlockLevelAction(data: {
  studentUserId: string;
  levelToUnlock: number;
}) {
  try {
    const user = await getCurrentUser();
    if (!user || (user.role !== 'COACH' && user.role !== 'ADMIN')) {
      return { success: false, error: { message: 'Unauthorized. Coach access required.' } };
    }

    const admin = createSupabaseAdmin();
    const profile = await getOrCreateStudentBotProfile(data.studentUserId);

    const coachUnlocked = new Set<number>(profile.coach_unlocked_levels || []);
    coachUnlocked.add(data.levelToUnlock);
    const updatedCoachUnlocked = Array.from(coachUnlocked).sort((a, b) => a - b);

    const allUnlocked = getUnlockedBotLevels(
      profile.highest_unlocked_level || 1,
      profile.bot_level_stats || {},
      updatedCoachUnlocked
    );

    await admin
      .from('student_bot_profiles')
      .update({
        coach_unlocked_levels: updatedCoachUnlocked,
        unlocked_levels: allUnlocked,
        updated_at: new Date().toISOString(),
      })
      .eq('student_id', data.studentUserId);

    try {
      revalidatePath(`/dashboard/coach/students`);
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return { success: true, data: { unlockedLevels: allUnlocked } };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to unlock level.' } };
  }
}

/**
 * Retries Stockfish analysis on a completed game if analysis previously failed or was incomplete.
 */
export async function retryGameAnalysisAction(gameId: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const { data: game } = await admin
      .from('student_bot_games')
      .select('*')
      .eq('id', gameId)
      .single();

    if (!game || !game.pgn) {
      return { success: false, error: { message: 'Game record or PGN not found.' } };
    }
    // SECURITY: only the game's owner (or staff) may re-run its analysis.
    if (game.student_id !== user.id && user.role !== 'ADMIN' && user.role !== 'COACH') {
      return { success: false, error: { message: 'Game record or PGN not found.' } };
    }

    await admin.from('student_bot_games').update({ analysis_status: 'running' }).eq('id', gameId);

    const analysisSummary = analyzeGamePositions(game.pgn, game.student_color);
    const { newWeaknesses, generatedPuzzles } = await processGameMistakesAndPuzzles(
      user.id,
      gameId,
      analysisSummary.keyMoments
    );
    analysisSummary.recommendedPuzzles = generatedPuzzles;

    await admin
      .from('student_bot_games')
      .update({
        analysis_status: 'completed',
        analysis_summary: JSON.parse(JSON.stringify(analysisSummary)),
      })
      .eq('id', gameId);

    try {
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return { success: true, data: { analysisSummary, newWeaknesses, generatedPuzzles } };
  } catch (err: any) {
    const admin = createSupabaseAdmin();
    try {
      await admin.from('student_bot_games').update({ analysis_status: 'failed' }).eq('id', gameId);
    } catch (e) {}
    return { success: false, error: { message: err?.message || 'Analysis retry failed.' } };
  }
}

/**
 * Generates or retrieves weakness puzzles for a student when they click "Practice Puzzles".
 */
export async function generateWeaknessPuzzlesAction(weaknessType: string, targetStudentUserId?: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const isCoachOrAdmin = user.role === 'COACH' || user.role === 'ADMIN';
    const studentUserId = (isCoachOrAdmin && targetStudentUserId) ? targetStudentUserId : user.id;

    // Check existing puzzles for this weakness theme
    const { data: existingPuzzles } = await admin
      .from('personalized_puzzles')
      .select('*')
      .eq('student_id', studentUserId)
      .eq('weakness_type', weaknessType)
      .order('created_at', { ascending: false });

    if (existingPuzzles && existingPuzzles.length >= 2) {
      return { success: true, data: { puzzles: existingPuzzles } };
    }

    // Insert curated puzzles for this theme
    const curatedList = getCuratedPuzzlesForTheme(weaknessType);
    const insertedPuzzles: PersonalizedPuzzle[] = [];

    for (const item of curatedList) {
      const payload: Partial<PersonalizedPuzzle> = {
        student_id: studentUserId,
        weakness_type: weaknessType,
        fen: item.fen,
        side_to_move: item.sideToMove,
        solution: item.solution,
        explanation: item.explanation,
        title: item.title,
        difficulty: item.difficulty,
        status: 'active',
        attempts: 0,
        correct_attempts: 0,
      };

      try {
        const { data: created, error: err } = await admin
          .from('personalized_puzzles')
          .insert(payload)
          .select()
          .single();

        if (!err && created) {
          insertedPuzzles.push(created);
        }
      } catch (e) {}
    }

    // Ensure weakness record exists and update puzzles_generated count
    try {
      const { data: existingWeak } = await admin
        .from('student_weaknesses')
        .select('*')
        .eq('student_id', studentUserId)
        .eq('weakness_type', weaknessType)
        .maybeSingle();

      const now = new Date().toISOString();
      const currentGen = existingWeak ? (existingWeak.puzzles_generated || 0) : 0;

      await admin.from('student_weaknesses').upsert(
        {
          student_id: studentUserId,
          weakness_type: weaknessType,
          occurrences: existingWeak ? existingWeak.occurrences : 3,
          recent_occurrences: existingWeak ? existingWeak.recent_occurrences : 3,
          status: existingWeak ? existingWeak.status : 'NEEDS_PRACTICE',
          puzzles_generated: currentGen + insertedPuzzles.length,
          last_seen: now,
          updated_at: now,
        },
        { onConflict: 'student_id,weakness_type' }
      );
    } catch (e) {}

    const allPuzzles = [...(existingPuzzles || []), ...insertedPuzzles];

    try {
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return { success: true, data: { puzzles: allPuzzles } };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to generate puzzles.' } };
  }
}

/**
 * Submits a puzzle attempt, updates ratings (+10 pts per solved puzzle), and upgrades weakness status.
 */
export async function submitPuzzleAttemptAction(puzzleId: string, isCorrect: boolean, targetStudentUserId?: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const isCoachOrAdmin = user.role === 'COACH' || user.role === 'ADMIN';
    const studentUserId = (isCoachOrAdmin && targetStudentUserId) ? targetStudentUserId : user.id;

    // Delegate to puzzleGenerator update function
    const result = await updateWeaknessOnPuzzleAttempt(studentUserId, puzzleId, isCorrect);

    // If correct, award +10 Rating Points to Student Bot Profile!
    if (isCorrect) {
      try {
        const { data: prof } = await admin
          .from('student_bot_profiles')
          .select('rating, puzzles_solved')
          .eq('student_id', studentUserId)
          .single();

        if (prof) {
          const newRating = prof.rating + 10;
          const newSolved = (prof.puzzles_solved || 0) + 1;
          await admin
            .from('student_bot_profiles')
            .update({ rating: newRating, puzzles_solved: newSolved, updated_at: new Date().toISOString() })
            .eq('student_id', studentUserId);
        }
      } catch (e) {}
    }

    try {
      revalidatePath('/dashboard/student/bot-training');
    } catch (e) {}

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: { message: err?.message || 'Failed to submit puzzle attempt.' } };
  }
}
