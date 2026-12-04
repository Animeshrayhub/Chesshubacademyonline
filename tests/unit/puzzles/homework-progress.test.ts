import { describe, it, expect, beforeEach, vi } from 'vitest';

// The real homework puzzle code, run against an in-memory database and a fixed logged-in student.
vi.mock('@/lib/supabase/admin', async () => {
  const m = await import('./_fakeAdmin');
  return { createSupabaseAdmin: () => m.fakeAdmin };
});
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => ({ id: 'u1', role: 'STUDENT' }) }));
vi.mock('@/lib/permissions', () => ({
  assertAdmin: vi.fn(),
  assertCoach: vi.fn(),
  assertStudent: vi.fn(),
  assertAdminOrCoach: vi.fn(),
  checkRole: vi.fn(),
}));

import { submitPuzzleMove } from '@/lib/homework/puzzles';
import { parseStudentStats } from '@/lib/students/stats';
import { fakeAdmin as db, notesWith } from './_fakeAdmin';

const COMBO_FEN = 'r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
const LINE = ['c4f7', 'e8f7', 'f3e5', 'c6e5', 'd1h5']; // student, opponent, student, opponent, student

const attempt = () => db.rows('student_puzzle_attempts')[0];
const progress = () => parseStudentStats(db.rows('student_profiles')[0].notes).homeworkProgress;

beforeEach(() => {
  db.reset();
  db.seed('student_profiles', [{ id: 'p1', user_id: 'u1', notes: notesWith({ xp: 0, shields: 0 }) }]);
  db.seed('homework_puzzles', [{ id: 'hp1', fen: COMBO_FEN, solution: LINE, title: 'Fork then queen' }]);
  db.seed('homework_assignments', [{ id: 'a1', student_id: 'p1', chapter_id: 'c1' }]);
  db.seed('homework_chapter_puzzles', [{ puzzle_id: 'hp1', chapter_id: 'c1', puzzle_order: 1 }]);
  db.seed('student_puzzle_attempts', []);
});

const move = (uci: string, moveIndex: number) => submitPuzzleMove('a1', 'hp1', uci, 12, moveIndex);

describe('homework puzzles: the server tracks how far the student really got', () => {
  it('playing the combination in order works, with the opponent replying between moves', async () => {
    const r1: any = await move('c4f7', 0);
    expect(r1.success && r1.data).toMatchObject({ correct: true, isComplete: false, replyMove: 'e8f7' });
    const r2: any = await move('f3e5', 2);
    expect(r2.data).toMatchObject({ correct: true, isComplete: false, replyMove: 'c6e5' });
    const r3: any = await move('d1h5', 4);
    expect(r3.data).toMatchObject({ correct: true, isComplete: true });
    expect(attempt().status).toBe('solved');
    expect(progress()).toBeNull(); // cleared once the puzzle is over
  });

  it('CHEAT: sending the final move straight away (skipping the earlier steps) does not solve it', async () => {
    const r: any = await move('d1h5', 4); // the winning last move, claimed as step 3 on a fresh puzzle
    expect(r.success).toBe(true);
    expect(r.data.correct).toBe(false);
    expect(attempt().status).not.toBe('solved');
    expect(attempt().attempts_used).toBe(1);
  });

  it('CHEAT: claiming a late step to collect partial credit for moves never played gets nothing', async () => {
    let last: any;
    for (let i = 0; i < 5; i++) last = await move('a2a3', 4); // always "wrong", always claiming step 3
    expect(last.data.isComplete).toBe(true);
    expect(last.data.scoreEarned).toBe(0);
    expect(last.data.isPartialCredit).toBeFalsy();
    expect(attempt().score).toBe(0);
  });

  it('an honest page that restarts from the first move (a reload) is not punished', async () => {
    await move('c4f7', 0); // server is now at step 2
    const again: any = await move('c4f7', 0); // the reloaded page starts over
    expect(again.data).toMatchObject({ correct: true, isComplete: false, replyMove: 'e8f7' });
    expect(attempt().attempts_used).toBe(0); // intermediate successes are free, as before
  });

  it('real partial credit still works: finding step 1, then failing step 2', async () => {
    await move('c4f7', 0);
    let last: any;
    for (let i = 0; i < 10; i++) {
      last = await move('a2a3', 2);
      if (last.data.isComplete) break; // the attempt that uses up the last chance
    }
    expect(last.data.isComplete).toBe(true);
    expect(last.data.scoreEarned).toBeGreaterThan(0);
    expect(last.data.isPartialCredit).toBe(true);
  });

  it('another student cannot play this assignment', async () => {
    db.seed('homework_assignments', [{ id: 'a1', student_id: 'someone-else', chapter_id: 'c1' }]);
    const r: any = await move('c4f7', 0);
    expect(r.success).toBe(false);
  });
});
