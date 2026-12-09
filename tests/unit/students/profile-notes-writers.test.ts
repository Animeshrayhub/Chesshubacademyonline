/**
 * B-10 regression: routine saves used to wipe a student's XP, rating, streak and review list.
 *
 * `student_profiles.notes` holds the profile JSON AND the stats block. The coach "save note", the
 * student settings save and the admin profile / "Edit user" saves each rewrote the column as if it held
 * only their own part, so the stats were lost (reset to rating 1200, XP 0). These tests run the REAL
 * functions against an in-memory database where the student already has stats.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeAdmin } from '../puzzles/_fakeAdmin';

const db = new FakeAdmin();
(db as any).auth = {
  admin: {
    updateUserById: async () => ({ error: null }),
    getUserById: async () => ({ data: { user: { user_metadata: {} } } }),
  },
};
const session: { user: any } = { user: null };

// getCoachCohort asks for the coach's classes with `.or(...)`, which the shared fake does not implement.
// This test file seeds no classes, so a pass-through is enough (kept here, not in the shared fake).
const fromWithOr = db.from.bind(db);
(db as any).from = (table: string) => {
  const q: any = fromWithOr(table);
  if (table === 'classes') q.or = () => q;
  return q;
};

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdmin: () => db }));
vi.mock('@/lib/permissions', () => ({
  assertCoach: async () => session.user,
  assertAdmin: async () => session.user,
  assertStudent: async () => session.user,
  assertAdminOrCoach: async () => session.user,
  checkRole: async () => ({ ok: true, user: session.user }),
}));
vi.mock('@/lib/payment/entitlements', () => ({ deductStudentSessionForAttendance: async () => ({ success: true }) }));

import { saveStudentNoteAction, getCoachCohort } from '@/lib/coaches';
import { updateMyStudentProfile, updateStudentProfile } from '@/lib/students';
import { updateUser } from '@/lib/users';
import { saveSavedGame } from '@/lib/games';
import { updateProfileNotes, saveIncomingProfileNotes } from '@/lib/students/profileNotesStore';
import { updateStudentStats } from '@/lib/students/statsStore';
import { parseStudentStats } from '@/lib/students/stats';
import { parseProfileNotes, STATS_MARKER } from '@/lib/students/notesCodec';

const PID = 'profile-1';
const UID = 'user-1';
const fast = { retryDelayMs: 0 };

const STATS = { rev: 7, xp: 340, shields: 2, tacticalRating: 1455, puzzlesSolved: 21, puzzleStreak: 3, reviewMistakes: ['p9'] };
const PROFILE = { text: 'Loves forks', fideRating: 1450, country: 'IN', emergencyContact: '999', lichess: { username: 'kid1' } };
const seededNotes = `${JSON.stringify(PROFILE)}\n\n${STATS_MARKER}\n${JSON.stringify(STATS)}`;

const row = () => db.rows('student_profiles').find((r) => r.id === PID)!;
const stats = () => parseStudentStats(row().notes);
const profile = () => parseProfileNotes(row().notes);

/** The thing that must never happen again. */
function expectStatsIntact(minRev = 8) {
  const s = stats();
  expect(s.xp).toBe(340);
  expect(s.tacticalRating).toBe(1455); // not reset to the default 1200
  expect(s.puzzlesSolved).toBe(21);
  expect(s.puzzleStreak).toBe(3);
  expect(s.reviewMistakes).toEqual(['p9']);
  expect(s.rev).toBeGreaterThanOrEqual(minRev);
  expect(row().notes).toContain(STATS_MARKER);
}

beforeEach(() => {
  db.reset();
  db.seed('student_profiles', [{ id: PID, user_id: UID, age: 10, level: 'BEGINNER', notes: seededNotes, parent_whatsapp: '111' }]);
  db.seed('users', [{ id: UID, role: 'STUDENT', first_name: 'Kid', last_name: 'One' }]);
  db.seed('coach_profiles', [{ id: 'cp1', user_id: 'coach-user' }]);
  db.seed('coach_student_assignments', [{ id: 'a1', coach_id: 'cp1', student_id: PID, archived_at: null }]);
  session.user = { id: 'coach-user', role: 'COACH' };
});

describe('coach "save note"', () => {
  it('saves the note and keeps the student\'s stats and other profile fields', async () => {
    const r = await saveStudentNoteAction(PID, 'Great progress this week');
    expect(r.success).toBe(true);

    expect(profile().text).toBe('Great progress this week');
    expect(profile().fideRating).toBe(1450);
    expect(profile().lichess).toEqual({ username: 'kid1' });
    expectStatsIntact();
  });

  it('a coach still cannot write a note for a student that is not assigned to them', async () => {
    db.seed('coach_student_assignments', []);
    const r = await saveStudentNoteAction(PID, 'sneaky');
    expect(r.success).toBe(false);
    expect(row().notes).toBe(seededNotes);
  });

  it('reports "not found" instead of pretending to save a note for a missing student', async () => {
    session.user = { id: 'admin-1', role: 'ADMIN' };
    const r = await saveStudentNoteAction('no-such-profile', 'hello');
    expect(r.success).toBe(false);
  });

  it('works for a student who has no stats yet (plain-text note)', async () => {
    db.seed('student_profiles', [{ id: PID, user_id: UID, notes: 'old plain note' }]);
    const r = await saveStudentNoteAction(PID, 'fresh');
    expect(r.success).toBe(true);
    expect(profile().text).toBe('fresh');
    expect(row().notes).not.toContain(STATS_MARKER);
  });
});

describe('coach "Lesson Study Notes" screen', () => {
  it('shows the readable note — not the raw column with the JSON and the stats block', async () => {
    const r = await getCoachCohort();
    expect(r.success).toBe(true);
    const mine = (r as any).data.find((s: any) => s.profileId === PID);
    expect(mine.notes).toBe('Loves forks');
    expect(mine.notes).not.toContain(STATS_MARKER);
    expect(mine.notes).not.toContain('fideRating');
  });

  it('saving the shown text back does not nest JSON inside the note', async () => {
    const shown = (await getCoachCohort() as any).data.find((s: any) => s.profileId === PID).notes;
    await saveStudentNoteAction(PID, `${shown} — updated`);
    expect(profile().text).toBe('Loves forks — updated');
    expectStatsIntact();
  });
});

describe('student settings save (phone)', () => {
  it('changes the phone and keeps stats, FIDE rating, country and the Lichess link', async () => {
    session.user = { id: UID, role: 'STUDENT' };
    const r = await updateMyStudentProfile({ phone: '9876543210' });
    expect(r.success).toBe(true);

    expect(row().parent_whatsapp).toBe('9876543210');
    expect(profile().phone).toBe('9876543210');
    expect(profile().fideRating).toBe(1450);
    expect(profile().country).toBe('IN');
    expect(profile().lichess).toEqual({ username: 'kid1' });
    expectStatsIntact();
  });

  it('changing only the photo does not rewrite the notes at all', async () => {
    session.user = { id: UID, role: 'STUDENT' };
    const r = await updateMyStudentProfile({ photoUrl: 'https://img/x.png' });
    expect(r.success).toBe(true);
    expect(row().notes).toBe(seededNotes);
  });
});

describe('admin saves from the browser (the form only knows the profile part)', () => {
  beforeEach(() => {
    session.user = { id: 'admin-1', role: 'ADMIN' };
  });

  it('"Student profile" save: applies the profile fields, never the stats the browser sent back', async () => {
    // the browser is showing an OLD copy and also sends the raw stats text back inside the note
    const stale = JSON.stringify({
      text: `Admin edit\n\n${STATS_MARKER}\n{"xp":999999,"tacticalRating":3000}`,
      fideRating: 1500,
      country: 'IN',
      emergencyContact: '111',
      lichess: { username: 'kid1' },
    });

    const r = await updateStudentProfile(UID, { age: 11, level: 'INTERMEDIATE', notes: stale });
    expect(r.success).toBe(true);

    expect(profile().text).toBe('Admin edit');
    expect(profile().fideRating).toBe(1500);
    expect(row().age).toBe(11);
    expectStatsIntact(); // 340 / 1455, NOT 999999 / 3000
  });

  it('"Edit user" form save: keeps the Lichess data that form does not send, and the stats', async () => {
    // UserFormModal sends these keys only — no `lichess`
    const formNotes = JSON.stringify({
      text: 'Edited in the user form',
      fideRating: 1460,
      country: 'IN',
      emergencyContact: '222',
      phone: '555',
      lichessUsername: 'kid1',
    });

    const r = await updateUser(UID, { notes: formNotes, age: 12 });
    expect(r.success).toBe(true);

    expect(profile().text).toBe('Edited in the user form');
    expect(profile().phone).toBe('555');
    expect(profile().lichess).toEqual({ username: 'kid1' }); // not dropped
    expect(row().age).toBe(12);
    expectStatsIntact();
    // no duplicate profile row was created
    expect(db.rows('student_profiles')).toHaveLength(1);
  });

  it('clearing the note clears the text only', async () => {
    const r = await updateStudentProfile(UID, { notes: null });
    expect(r.success).toBe(true);
    expect(profile().text).toBe('');
    expectStatsIntact();
  });
});

describe('saved-games fallback (used when the saved_games table is missing)', () => {
  beforeEach(() => {
    db.checks['saved_games'] = () => ({ message: 'relation "saved_games" does not exist' });
  });

  it('keeps the stats readable: the games block goes BEFORE the stats block', async () => {
    const r = await saveSavedGame(PID, 'My first win', null, null);
    expect(r.success).toBe(true);

    const notes = row().notes as string;
    expect(notes).toContain('__SAVED_GAMES__=');
    expect(notes.indexOf('__END_SAVED_GAMES__')).toBeLessThan(notes.indexOf(STATS_MARKER));
    expectStatsIntact();
    expect(profile().fideRating).toBe(1450);

    // and a second save still keeps everything
    await saveSavedGame(PID, 'Second win', null, null);
    expectStatsIntact(9);
    expect((row().notes.match(/__SAVED_GAMES__=/g) || []).length).toBe(1);
  });
});

describe('conflict safety (a puzzle result lands while a profile save is in flight)', () => {
  it('re-reads and retries, so neither the XP gain nor the new note is lost', async () => {
    let builds = 0;
    const r = await updateProfileNotes(
      db,
      { column: 'id', value: PID },
      (current) => {
        builds += 1;
        return { ...current, text: 'coach note' };
      },
      {
        ...fast,
        beforeWrite: async () => {
          if (builds === 1) await updateStudentStats(db, PID, (s) => { s.xp += 5; }, fast); // competitor saves first
        },
      }
    );

    expect(r.ok).toBe(true);
    expect(builds).toBe(2); // first attempt was discarded, second ran on fresh data
    expect(stats().xp).toBe(345); // the competitor's +5 survived
    expect(profile().text).toBe('coach note');
  });

  it('gives up with a clear "contention" error instead of overwriting', async () => {
    const r = await updateProfileNotes(
      db,
      { column: 'id', value: PID },
      (current) => ({ ...current, text: 'x' }),
      { ...fast, maxAttempts: 2, beforeWrite: async () => { await updateStudentStats(db, PID, (s) => { s.xp += 1; }, fast); } }
    );
    expect(r).toMatchObject({ ok: false, reason: 'contention' });
    expect(profile().text).toBe('Loves forks'); // our change was NOT forced through
  });

  it('a stats save after a profile save is also detected (the profile save moves the revision)', async () => {
    let competitorDone = false;
    const r = await updateStudentStats(db, PID, (s) => { s.xp += 10; }, {
      ...fast,
      beforeWrite: async () => {
        if (!competitorDone) {
          competitorDone = true;
          await saveIncomingProfileNotes(db, UID, JSON.stringify({ text: 'coach wrote this', fideRating: 1450 }), fast);
        }
      },
    });
    expect(r.ok).toBe(true);
    expect(stats().xp).toBe(350);
    expect(profile().text).toBe('coach wrote this'); // the note survived the stats save too
  });
});

describe('rows an old writer already damaged', () => {
  it('stats can still be saved (no permanent "contention") and the recovered stats are kept', async () => {
    const damaged = JSON.stringify({ text: `Old note\n\n${STATS_MARKER}\n${JSON.stringify(STATS)}`, fideRating: null, country: '' });
    db.seed('student_profiles', [{ id: PID, user_id: UID, notes: damaged }]);

    const r = await updateStudentStats(db, PID, (s) => { s.xp += 10; }, fast);
    expect(r.ok).toBe(true);

    expect(stats().xp).toBe(350); // 340 recovered from inside the damaged text, +10
    expect(stats().tacticalRating).toBe(1455);
    expect(profile().text).toBe('Old note'); // and the row is back in the normal layout
    expect(() => JSON.parse((row().notes as string).split(STATS_MARKER)[0].trim())).not.toThrow();
  });
});
