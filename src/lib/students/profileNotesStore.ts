/**
 * Safe writes of the PROFILE part of `student_profiles.notes` (the coach's note, FIDE rating,
 * country, phone, Lichess link...). See notesCodec for the layout of that column.
 *
 * Two guarantees the old writers did not give:
 *   - the student's stats (XP, rating, streak, review list) and saved games are carried over untouched;
 *   - the write is conditional, exactly like statsStore: if a puzzle result or a shop purchase saved
 *     the stats between our read and our write, we re-read and try again instead of putting the old
 *     stats back.
 *
 * No migration needed: it uses the existing column.
 */
import { parseStudentStats } from './stats';
import { guardOnRev, NO_CHANGE } from './statsStore';
import { parseProfileNotes, replaceProfilePart, type ProfileNotes } from './notesCodec';

export type ProfileNotesFailure = 'not_found' | 'contention' | 'db_error';

export type ProfileNotesResult =
  | { ok: true; notes: string; written: boolean }
  | { ok: false; reason: ProfileNotesFailure; message: string };

export interface ProfileNotesOptions {
  maxAttempts?: number;
  /** Test hook: runs between reading and writing (lets a test simulate a competing writer). */
  beforeWrite?: () => void | Promise<void>;
  /** Pause between retries in ms (0 in tests). */
  retryDelayMs?: number;
}

/** Which row to change: the profile's own id, or the student's user id. */
export type ProfileRowKey = { column: 'id' | 'user_id'; value: string };

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Change the profile part of a student's notes. `build` gets the current profile and returns the new
 * one (or NO_CHANGE). It may run more than once, so it must work only from what it is given.
 */
export async function updateProfileNotes(
  admin: any,
  key: ProfileRowKey,
  build: (current: ProfileNotes) => ProfileNotes | typeof NO_CHANGE,
  options: ProfileNotesOptions = {}
): Promise<ProfileNotesResult> {
  const maxAttempts = options.maxAttempts ?? 6;
  const delay = options.retryDelayMs ?? 30;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { data: row, error: readErr } = await admin
      .from('student_profiles')
      .select('id, notes')
      .eq(key.column, key.value)
      .maybeSingle();

    if (readErr) return { ok: false, reason: 'db_error', message: readErr.message || 'Could not read the student profile.' };
    if (!row) return { ok: false, reason: 'not_found', message: 'Student profile not found.' };

    const next = build(parseProfileNotes(row.notes ?? null));
    if (next === NO_CHANGE) return { ok: true, notes: row.notes ?? '', written: false };

    await options.beforeWrite?.();

    const rev = parseStudentStats(row.notes ?? null).rev ?? 0;
    const newNotes = replaceProfilePart(row.notes ?? null, next);

    const q = guardOnRev(
      admin
        .from('student_profiles')
        .update({ notes: newNotes, updated_at: new Date().toISOString() })
        .eq(key.column, key.value),
      rev,
      row.notes
    );

    const { data: updated, error: writeErr } = await q.select('id');
    if (writeErr) return { ok: false, reason: 'db_error', message: writeErr.message || 'Could not save the student profile.' };

    if (Array.isArray(updated) && updated.length >= 1) return { ok: true, notes: newNotes, written: true };

    // Someone saved the stats between our read and our write — go round again on the fresh data.
    if (attempt < maxAttempts) await sleep(delay * attempt);
  }

  return {
    ok: false,
    reason: 'contention',
    message: 'The student profile is being saved from another place right now. Please try again.',
  };
}

/**
 * Save a `notes` value that came from a form (admin "Edit user" / "Student profile"). The form only
 * knows the profile part, and may be showing an old copy — so only the profile fields it sends are
 * applied; stats and saved games in the stored row are never replaced by what the browser sent.
 */
export function saveIncomingProfileNotes(
  admin: any,
  userId: string,
  incoming: string | null,
  options?: ProfileNotesOptions
): Promise<ProfileNotesResult> {
  const next = parseProfileNotes(incoming);
  return updateProfileNotes(admin, { column: 'user_id', value: userId }, (current) => ({ ...current, ...next }), options);
}
