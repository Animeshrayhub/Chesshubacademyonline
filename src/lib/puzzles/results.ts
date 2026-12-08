import { createSupabaseAdmin } from '../supabase/admin';
import {
  BaseError,
  DatabaseError,
  InternalServerError,
  type Result,
} from '../errors';
import type { DbPuzzleResult, PuzzleResult, StudentPuzzleStats } from './types';
import { DIFFICULTY_LEVELS, getDifficultyForRating, getThemeLabel } from './config';

// ─── Save Puzzle Result ───────────────────────────────────────────────────────

type AdminLike = ReturnType<typeof createSupabaseAdmin>;

/** [start, end) of the UTC day containing `when` — the day the table's unique index groups by. */
function utcDayRange(when: Date): { start: string; end: string } {
  const start = new Date(Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate()));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Records one result row for (student, puzzle, day).
 *
 * The table has a unique index per (student, puzzle, day). The old code tried to UPSERT on that
 * expression, which PostgREST cannot do, so it always fell back to a plain insert — and a second
 * result for the same puzzle on the same day (fail, then solve) hit the index and the whole
 * request failed, so the student's stats were never updated. Here the day's row is found in code
 * and updated: a solved row is never turned back into a failed one, and the attempts add up.
 */
export async function saveResultRow(
  admin: AdminLike,
  studentProfileId: string,
  result: PuzzleResult,
  now: Date = new Date()
): Promise<Result<{ id: string }>> {
  const { start, end } = utcDayRange(now);

  const findToday = async () => {
    const { data } = await admin
      .from('puzzle_results')
      .select('id, solved, attempts')
      .eq('student_id', studentProfileId)
      .eq('puzzle_id', result.puzzleId)
      .gte('solved_at', start)
      .lt('solved_at', end)
      .limit(1);
    return (data && data[0]) || null;
  };

  const updateExisting = async (existing: { id: string; solved: boolean; attempts: number }) => {
    const patch: Record<string, any> = {
      solved: !!existing.solved || result.solved,
      attempts: Math.max(1, (existing.attempts || 1) + Math.max(1, result.attempts || 1)),
      solved_at: now.toISOString(),
    };
    if (result.solved) {
      patch.time_seconds = result.timeSeconds;
      patch.accuracy = result.accuracy;
    }
    const { error } = await admin.from('puzzle_results').update(patch).eq('id', existing.id);
    if (error) return { success: false as const, error: new DatabaseError('Failed to update puzzle result', error) };
    return { success: true as const, data: { id: existing.id } };
  };

  try {
    const existing = await findToday();
    if (existing) return await updateExisting(existing);

    const { data: inserted, error: insertErr } = await admin
      .from('puzzle_results')
      .insert({
        student_id: studentProfileId,
        puzzle_source: result.puzzleSource,
        puzzle_id: result.puzzleId,
        puzzle_rating: result.puzzleRating ?? null,
        puzzle_themes: result.puzzleThemes ?? [],
        solved: result.solved,
        attempts: Math.max(1, result.attempts || 1),
        time_seconds: result.timeSeconds,
        accuracy: result.accuracy,
        solved_at: now.toISOString(),
      })
      .select('id')
      .single();

    if (insertErr || !inserted) {
      // Lost a race with another request that inserted the same day's row: update that one.
      if (insertErr && (insertErr as any).code === '23505') {
        const again = await findToday();
        if (again) return await updateExisting(again);
      }
      return { success: false, error: new DatabaseError('Failed to save puzzle result', insertErr) };
    }
    return { success: true, data: { id: inserted.id } };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/** Saves a result for a student (kept for existing callers). */
export async function savePuzzleResult(
  studentProfileId: string,
  result: PuzzleResult
): Promise<Result<{ id: string }>> {
  return saveResultRow(createSupabaseAdmin(), studentProfileId, result);
}

// ─── History (first attempt? solved before?) ─────────────────────────────────

export interface PuzzleHistory {
  /** How many result rows exist for this student and puzzle. */
  rows: number;
  everSolved: boolean;
}

export async function readPuzzleHistory(
  admin: AdminLike,
  studentProfileId: string,
  puzzleId: string
): Promise<Result<PuzzleHistory>> {
  try {
    const { data, error } = await admin
      .from('puzzle_results')
      .select('id, solved')
      .eq('student_id', studentProfileId)
      .eq('puzzle_id', puzzleId)
      .limit(100);
    if (error) return { success: false, error: new DatabaseError('Failed to read puzzle history', error) };
    const rows = (data as Array<{ solved: boolean }>) || [];
    return { success: true, data: { rows: rows.length, everSolved: rows.some((r) => r.solved) } };
  } catch (error) {
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/** Ids of puzzles the student has solved (most recent first), so they are never served again. */
export async function readSolvedPuzzleIds(
  admin: AdminLike,
  studentProfileId: string,
  limit = 3000
): Promise<Set<string>> {
  try {
    const { data } = await admin
      .from('puzzle_results')
      .select('puzzle_id')
      .eq('student_id', studentProfileId)
      .eq('solved', true)
      .order('solved_at', { ascending: false })
      .limit(limit);
    return new Set(((data as Array<{ puzzle_id: string }>) || []).map((r) => r.puzzle_id));
  } catch {
    return new Set();
  }
}

// ─── Get Student Puzzle History ───────────────────────────────────────────────

/**
 * Returns recent puzzle results for a student.
 */
export async function getStudentPuzzleHistory(
  studentProfileId: string,
  limit = 20
): Promise<Result<DbPuzzleResult[]>> {
  try {
    const admin = createSupabaseAdmin();

    const { data, error } = await admin
      .from('puzzle_results')
      .select('*')
      .eq('student_id', studentProfileId)
      .order('solved_at', { ascending: false })
      .limit(limit);

    if (error) {
      return {
        success: false,
        error: new DatabaseError('Failed to fetch puzzle history', error),
      };
    }

    return { success: true, data: (data ?? []) as DbPuzzleResult[] };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

// ─── Get Student Puzzle Stats (for coach view) ────────────────────────────────

/**
 * Returns aggregated puzzle statistics for a student.
 * Used by the coach dashboard to monitor student puzzle activity.
 */
export async function getStudentPuzzleStats(
  studentProfileId: string
): Promise<Result<StudentPuzzleStats>> {
  try {
    const admin = createSupabaseAdmin();

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [allRes, todayRes] = await Promise.all([
      admin
        .from('puzzle_results')
        .select('*')
        .eq('student_id', studentProfileId)
        .order('solved_at', { ascending: false })
        .limit(50),
      admin
        .from('puzzle_results')
        .select('id', { count: 'exact', head: true })
        .eq('student_id', studentProfileId)
        .eq('solved', true)
        .gte('solved_at', todayStart.toISOString()),
    ]);

    const rows = (allRes.data ?? []) as DbPuzzleResult[];
    const solvedToday = todayRes.count ?? 0;

    const totalAttempts = rows.length;
    const solved = rows.filter((r) => r.solved);
    const totalSolved = solved.length;
    const solveRate =
      totalAttempts > 0
        ? Math.round((totalSolved / totalAttempts) * 100)
        : 0;

    const timeSamples = rows
      .filter((r) => r.time_seconds != null)
      .map((r) => r.time_seconds as number);
    const averageTime =
      timeSamples.length > 0
        ? Math.round(
            timeSamples.reduce((a, b) => a + b, 0) / timeSamples.length
          )
        : 0;

    const accuracySamples = rows
      .filter((r) => r.accuracy != null)
      .map((r) => r.accuracy as number);
    const averageAccuracy =
      accuracySamples.length > 0
        ? Math.round(
            accuracySamples.reduce((a, b) => a + b, 0) /
              accuracySamples.length
          )
        : 0;

    return {
      success: true,
      data: {
        totalAttempts,
        totalSolved,
        solveRate,
        averageTime,
        averageAccuracy,
        solvedToday,
        recentResults: rows.slice(0, 10),
      },
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

// ─── Toggle Favourite ─────────────────────────────────────────────────────────

export async function togglePuzzleFavourite(
  puzzleResultId: string,
  isFavourite: boolean
): Promise<Result<void>> {
  try {
    const admin = createSupabaseAdmin();
    const { error } = await admin
      .from('puzzle_results')
      .update({ is_favourite: isFavourite })
      .eq('id', puzzleResultId);

    if (error) {
      return {
        success: false,
        error: new DatabaseError('Failed to update favourite', error),
      };
    }
    return { success: true, data: undefined };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

// ─── Student Puzzle Analytics (no schema changes) ─────────────────────────────

export interface ThemePerformanceRow {
  theme: string;
  label: string;
  attempted: number;
  solved: number;
  accuracy: number;
}

export interface DifficultyPerformanceRow {
  tier: string;
  label: string;
  rangeLabel: string;
  attempted: number;
  solved: number;
  accuracy: number;
}

export interface TrainingHistoryItem {
  id: string;
  puzzleId: string;
  puzzleSource: string;
  puzzleRating: number | null;
  themes: string[];
  solved: boolean;
  attempts: number;
  accuracy: number | null;
  timeSeconds: number | null;
  solvedAt: string;
}

export interface StudentPuzzleAnalytics {
  totalAttempted: number;
  correctAnswers: number;
  incorrectAnswers: number;
  accuracyPercentage: number;
  themePerformance: ThemePerformanceRow[];
  difficultyPerformance: DifficultyPerformanceRow[];
  recentHistory: TrainingHistoryItem[];
}

export function buildAnalyticsFromRows(rows: DbPuzzleResult[]): StudentPuzzleAnalytics {
  const totalAttempted = rows.length;
  const correctAnswers = rows.filter((r) => r.solved).length;
  const incorrectAnswers = totalAttempted - correctAnswers;
  const accuracyPercentage = totalAttempted > 0 ? Math.round((correctAnswers / totalAttempted) * 100) : 0;

  const themeMap = new Map<string, { attempted: number; solved: number }>();
  const diffMap = new Map<string, { attempted: number; solved: number }>();
  for (const lvl of DIFFICULTY_LEVELS) {
    diffMap.set(lvl.id, { attempted: 0, solved: 0 });
  }

  for (const r of rows) {
    const rating = typeof r.puzzle_rating === 'number' ? r.puzzle_rating : 1200;
    const lvl = getDifficultyForRating(rating);
    const dEntry = diffMap.get(lvl.id)!;
    dEntry.attempted += 1;
    if (r.solved) dEntry.solved += 1;

    const themes = Array.isArray(r.puzzle_themes) ? r.puzzle_themes : [];
    for (const rawTheme of themes) {
      const th = String(rawTheme).trim();
      if (!th || th === 'master' || th === 'masterVsMaster') continue;
      const cur = themeMap.get(th) || { attempted: 0, solved: 0 };
      cur.attempted += 1;
      if (r.solved) cur.solved += 1;
      themeMap.set(th, cur);
    }
  }

  const themePerformance: ThemePerformanceRow[] = Array.from(themeMap.entries())
    .map(([theme, v]) => ({
      theme,
      label: getThemeLabel(theme),
      attempted: v.attempted,
      solved: v.solved,
      accuracy: v.attempted > 0 ? Math.round((v.solved / v.attempted) * 100) : 0,
    }))
    .sort((a, b) => b.attempted - a.attempted)
    .slice(0, 16);

  const difficultyPerformance: DifficultyPerformanceRow[] = DIFFICULTY_LEVELS.map((lvl) => {
    const v = diffMap.get(lvl.id) || { attempted: 0, solved: 0 };
    return {
      tier: lvl.id,
      label: lvl.label,
      rangeLabel: lvl.rangeLabel,
      attempted: v.attempted,
      solved: v.solved,
      accuracy: v.attempted > 0 ? Math.round((v.solved / v.attempted) * 100) : 0,
    };
  });

  const recentHistory: TrainingHistoryItem[] = rows.slice(0, 15).map((r) => ({
    id: r.id,
    puzzleId: r.puzzle_id,
    puzzleSource: r.puzzle_source,
    puzzleRating: r.puzzle_rating,
    themes: Array.isArray(r.puzzle_themes) ? r.puzzle_themes : [],
    solved: r.solved,
    attempts: r.attempts,
    accuracy: r.accuracy,
    timeSeconds: r.time_seconds,
    solvedAt: r.solved_at,
  }));

  return {
    totalAttempted,
    correctAnswers,
    incorrectAnswers,
    accuracyPercentage,
    themePerformance,
    difficultyPerformance,
    recentHistory,
  };
}

export async function getStudentPuzzleAnalytics(
  admin: AdminLike,
  studentProfileId: string,
  limit = 500
): Promise<Result<StudentPuzzleAnalytics>> {
  try {
    const { data, error } = await admin
      .from('puzzle_results')
      .select('id, puzzle_source, puzzle_id, puzzle_rating, puzzle_themes, solved_at, attempts, solved, time_seconds, accuracy')
      .eq('student_id', studentProfileId)
      .order('solved_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to fetch puzzle analytics', error) };
    }

    return { success: true, data: buildAnalyticsFromRows((data ?? []) as DbPuzzleResult[]) };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}
