/**
 * Safe read-modify-write for a student's stats.
 *
 * A student's XP, rating, streak, review list and companion all live as one JSON block inside
 * `student_profiles.notes`. Several things write it (puzzles, the daily login, shop purchases),
 * and two tabs — or two server instances — can write at the same moment. A plain
 * read → change → write loses one of the two updates.
 *
 * This store makes the write conditional: it only lands if nobody saved in between. Every
 * serialisation bumps `rev` and writes it first in the JSON, so "nobody saved" is checked with
 * a short `LIKE '%"rev":N,%'` instead of sending the whole (large) text back. If somebody did
 * save first, the change is re-computed on the fresh data and tried again.
 *
 * No migration needed: it uses the existing column.
 */
import { parseStudentStats, serializeStudentStats, type StudentStats } from './stats';

export type StatsUpdateFailure = 'not_found' | 'contention' | 'db_error';

export type StatsUpdateResult<T> =
  | { ok: true; stats: StudentStats; result: T; written: boolean }
  | { ok: false; reason: StatsUpdateFailure; message: string };

/** Return this from a mutator to say "nothing changed, do not write". */
export const NO_CHANGE = Symbol('stats-no-change');

export interface UpdateOptions {
  maxAttempts?: number;
  /** Test hook: runs between reading and writing (lets a test simulate a competing writer). */
  beforeWrite?: () => void | Promise<void>;
  /** Pause between retries in ms (0 in tests). */
  retryDelayMs?: number;
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Make an UPDATE of `notes` conditional on "nobody saved since I read revision `rev`". A short
 * `LIKE` is used instead of sending the whole (large) text back as an equality filter.
 */
export function guardOnRev<Q extends { like: Function; is: Function; not: Function }>(
  query: Q,
  rev: number,
  currentNotes: string | null | undefined
): Q {
  if (rev > 0) return query.like('notes', `*"rev":${rev},*`);
  if (currentNotes == null) return query.is('notes', null);
  return query.not('notes', 'like', '*"rev":*');
}

/**
 * Apply `mutate` to the student's current stats and save, retrying if someone else saved first.
 * `mutate` may run more than once, so it must work only from the stats it is given.
 */
export async function updateStudentStats<T>(
  admin: any,
  studentProfileId: string,
  mutate: (stats: StudentStats) => T | typeof NO_CHANGE | Promise<T | typeof NO_CHANGE>,
  options: UpdateOptions = {}
): Promise<StatsUpdateResult<T>> {
  const maxAttempts = options.maxAttempts ?? 6;
  const delay = options.retryDelayMs ?? 30;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { data: row, error: readErr } = await admin
      .from('student_profiles')
      .select('id, notes')
      .eq('id', studentProfileId)
      .maybeSingle();

    if (readErr) return { ok: false, reason: 'db_error', message: readErr.message || 'Could not read the student profile.' };
    if (!row) return { ok: false, reason: 'not_found', message: 'Student profile not found.' };

    const stats = parseStudentStats(row.notes ?? null);
    const rev = typeof stats.rev === 'number' ? stats.rev : 0;

    const outcome = await mutate(stats);
    if (outcome === NO_CHANGE) {
      return { ok: true, stats, result: undefined as T, written: false };
    }

    await options.beforeWrite?.();

    const newNotes = serializeStudentStats(row.notes ?? null, stats);

    const q = guardOnRev(
      admin.from('student_profiles').update({ notes: newNotes }).eq('id', studentProfileId),
      rev,
      row.notes
    );

    const { data: updated, error: writeErr } = await q.select('id');
    if (writeErr) return { ok: false, reason: 'db_error', message: writeErr.message || 'Could not save the student stats.' };

    if (Array.isArray(updated) && updated.length === 1) {
      stats.rev = rev + 1;
      return { ok: true, stats, result: outcome as T, written: true };
    }

    // Someone saved between our read and our write — go round again on the fresh data.
    if (attempt < maxAttempts) await sleep(delay * attempt);
  }

  return {
    ok: false,
    reason: 'contention',
    message: 'Your progress is being saved from another place right now. Please try again.',
  };
}

/** Read-only convenience for screens/APIs that only display the stats. */
export async function readStudentStats(
  admin: any,
  studentProfileId: string
): Promise<{ stats: StudentStats; notes: string | null } | null> {
  const { data: row, error } = await admin
    .from('student_profiles')
    .select('id, notes')
    .eq('id', studentProfileId)
    .maybeSingle();
  if (error || !row) return null;
  return { stats: parseStudentStats(row.notes ?? null), notes: row.notes ?? null };
}
