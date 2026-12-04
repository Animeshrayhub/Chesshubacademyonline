import { describe, it, expect, beforeEach } from 'vitest';
import { updateStudentStats, readStudentStats, NO_CHANGE } from '@/lib/students/statsStore';
import { parseStudentStats, serializeStudentStats } from '@/lib/students/stats';
import { FakeAdmin, notesWith } from './_fakeAdmin';

const PID = 'profile-1';
const db = new FakeAdmin();
const fast = { retryDelayMs: 0 };

const notesOf = () => db.rows('student_profiles').find((r) => r.id === PID)!.notes as string;
const statsOf = () => parseStudentStats(notesOf());

beforeEach(() => {
  db.reset();
  db.seed('student_profiles', [{ id: PID, notes: notesWith({ xp: 100, shields: 0, rev: 4 }, 'Coach note: shy but sharp.') }]);
});

describe('updateStudentStats — conflict-safe stats writes', () => {
  it('saves the change, bumps the revision, and keeps the coach note above the stats block', async () => {
    const r = await updateStudentStats(db, PID, (s) => {
      s.xp += 10;
      return 'ok';
    }, fast);

    expect(r).toMatchObject({ ok: true, written: true, result: 'ok' });
    expect(statsOf().xp).toBe(110);
    expect(statsOf().rev).toBe(5);
    expect(notesOf().startsWith('Coach note: shy but sharp.')).toBe(true);
  });

  it('LOST-UPDATE FIX: a save that lands between our read and our write is not overwritten', async () => {
    let competitorWrote = false;
    let mutateRuns = 0;

    const r = await updateStudentStats(
      db,
      PID,
      (s) => {
        mutateRuns += 1;
        s.xp += 10;
      },
      {
        ...fast,
        // another tab/instance saves +5 XP after we have read but before we write
        beforeWrite: () => {
          if (competitorWrote) return;
          competitorWrote = true;
          const row = db.rows('student_profiles')[0];
          const theirs = parseStudentStats(row.notes);
          theirs.xp += 5;
          row.notes = serializeStudentStats(row.notes, theirs);
        },
      }
    );

    expect(r.ok).toBe(true);
    expect(mutateRuns).toBe(2); // recomputed on the fresh data
    expect(statsOf().xp).toBe(115); // BOTH updates survive (the old code would have kept 110)
  });

  it('does not mistake revision 10 for revision 1', async () => {
    db.seed('student_profiles', [{ id: PID, notes: notesWith({ xp: 0, shields: 0, rev: 1 }) }]);
    let jumped = false;
    const r = await updateStudentStats(db, PID, (s) => { s.xp += 1; }, {
      ...fast,
      beforeWrite: () => {
        if (jumped) return;
        jumped = true;
        // a competitor leaves the record at rev 10 — `"rev":1,` must NOT match `"rev":10,`
        db.rows('student_profiles')[0].notes = notesWith({ xp: 50, shields: 0, rev: 10 });
      },
    });
    expect(r.ok).toBe(true);
    expect(statsOf().xp).toBe(51);
    expect(statsOf().rev).toBe(11);
  });

  it('works on a legacy record that has no revision yet, and on a null note', async () => {
    db.seed('student_profiles', [{ id: PID, notes: notesWith({ xp: 7, shields: 0 }) }]);
    expect((await updateStudentStats(db, PID, (s) => { s.xp += 1; }, fast)).ok).toBe(true);
    expect(statsOf().xp).toBe(8);
    expect(statsOf().rev).toBe(1);

    db.seed('student_profiles', [{ id: PID, notes: null }]);
    expect((await updateStudentStats(db, PID, (s) => { s.xp += 3; }, fast)).ok).toBe(true);
    expect(statsOf().xp).toBe(3);
  });

  it('gives up honestly (and loses nothing) when a competitor wins every time', async () => {
    const r = await updateStudentStats(db, PID, (s) => { s.xp += 10; }, {
      ...fast,
      maxAttempts: 3,
      beforeWrite: () => {
        const row = db.rows('student_profiles')[0];
        const theirs = parseStudentStats(row.notes);
        theirs.xp += 1;
        row.notes = serializeStudentStats(row.notes, theirs);
      },
    });
    expect(r).toMatchObject({ ok: false, reason: 'contention' });
    expect(statsOf().xp).toBe(103); // only the competitor's three saves; ours never half-applied
  });

  it('NO_CHANGE writes nothing', async () => {
    const before = notesOf();
    const r = await updateStudentStats(db, PID, () => NO_CHANGE, fast);
    expect(r).toMatchObject({ ok: true, written: false });
    expect(notesOf()).toBe(before);
  });

  it('reports a missing profile and an unreadable table instead of throwing', async () => {
    expect(await updateStudentStats(db, 'nope', () => {}, fast)).toMatchObject({ ok: false, reason: 'not_found' });
    db.selectErrors['student_profiles'] = { message: 'permission denied' };
    expect(await updateStudentStats(db, PID, () => {}, fast)).toMatchObject({ ok: false, reason: 'db_error' });
  });

  it('readStudentStats returns the parsed block', async () => {
    const r = await readStudentStats(db, PID);
    expect(r!.stats.xp).toBe(100);
    expect(await readStudentStats(db, 'nope')).toBeNull();
  });

  it('the new puzzle fields survive a save and a re-read', async () => {
    await updateStudentStats(db, PID, (s) => {
      s.reviewQueue = [{ id: 'p1', failedOn: '2026-11-01', solvedDays: ['2026-11-02'] }];
      s.puzzleGoalLastDate = '2026-11-02';
      s.puzzleBestStreak = 4;
      s.activeAttempt = {
        id: 'a1', puzzleId: 'p1', source: 'LICHESS', mode: 'unlimited', puzzleRating: 1300, themes: ['fork'],
        fen: '8/8/8/8/8/8/8/K6k w - - 0 1', solution: ['a1a2'], step: 0, wrongMoves: 0, hintsUsed: 0, startedAt: 1,
      };
    }, fast);
    const s = statsOf();
    expect(s.reviewQueue![0].solvedDays).toEqual(['2026-11-02']);
    expect(s.puzzleGoalLastDate).toBe('2026-11-02');
    expect(s.activeAttempt?.puzzleId).toBe('p1');
  });
});
