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

// ─── The coach's line is proven, and promotion is the student's choice ───────

import { Chess } from 'chess.js';
import { createPuzzle, updatePuzzle } from '@/lib/homework/puzzles';

const sanOf = (fen: string, uci: string[]): string[] => {
  const g = new Chess(fen);
  return uci.map((u) => g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] } as any).san);
};
const seedPuzzle = (fen: string, solution: unknown) =>
  db.seed('homework_puzzles', [{ id: 'hp1', fen, solution, title: 'Test puzzle' }]);

describe('homework puzzles: a solution written in SAN or with an illegal move', () => {
  it('a line typed as SAN ("Bxf7+", "Kxf7"…) is solvable with the UCI the board sends', async () => {
    seedPuzzle(COMBO_FEN, sanOf(COMBO_FEN, LINE));
    const r1: any = await move('c4f7', 0);
    expect(r1.data).toMatchObject({ correct: true, isComplete: false, replyMove: 'e8f7' }); // reply is plain UCI
    const r2: any = await move('f3e5', 2);
    expect(r2.data).toMatchObject({ correct: true, replyMove: 'c6e5' });
    const r3: any = await move('d1h5', 4);
    expect(r3.data).toMatchObject({ correct: true, isComplete: true });
  });

  it('a line with a move that cannot be played is refused up front and costs the student nothing', async () => {
    seedPuzzle(COMBO_FEN, ['c4f7', 'e8f7', 'f3e5', 'c6e5', 'd1d8']); // last move is not legal
    const r: any = await move('c4f7', 0);
    expect(r.success).toBe(false);
    expect(r.error.message).toMatch(/No attempt was used/);
    expect(attempt()?.attempts_used ?? 0).toBe(0);
  });

  it('a puzzle with no solution at all says so, instead of marking every move wrong', async () => {
    seedPuzzle(COMBO_FEN, []);
    const r: any = await move('c4f7', 0);
    expect(r.success).toBe(false);
    expect(attempt()?.attempts_used ?? 0).toBe(0);
  });
});

describe('homework puzzles: the student picks the promotion piece', () => {
  const PROMO = '8/4P1k1/8/8/8/8/8/6K1 w - - 0 1';
  beforeEach(() => seedPuzzle(PROMO, ['e7e8n']));

  it('no piece named: asked again, nothing counted', async () => {
    const r: any = await move('e7e8', 0);
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ correct: false, needsPromotion: true, isComplete: false });
    expect(attempt().attempts_used).toBe(0);
  });

  it('a queen is wrong when the line needs a knight, and the knight solves it', async () => {
    const q: any = await move('e7e8q', 0);
    expect(q.data).toMatchObject({ correct: false });
    expect(attempt().attempts_used).toBe(1);
    const n: any = await move('e7e8n', 0);
    expect(n.data).toMatchObject({ correct: true, isComplete: true });
  });
});

describe('homework puzzles: Bxc3 and bxc3 are different moves', () => {
  const FEN = '4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1';
  it('a bishop-capture line is not solved by the pawn capture', async () => {
    seedPuzzle(FEN, ['Bxc3']);
    const wrong: any = await move('b2c3', 0);
    expect(wrong.data.correct).toBe(false);
    const right: any = await move('d2c3', 0);
    expect(right.data).toMatchObject({ correct: true, isComplete: true });
  });
});

describe('homework puzzles: a coach cannot save a line that cannot be played', () => {
  const body = { title: 'T', fen: COMBO_FEN, theme: 'tactics', difficulty: 'intermediate' } as any;
  beforeEach(() => db.seed('homework_puzzles', [])); // start these with an empty library

  it('refuses an illegal line and says which move', async () => {
    const r: any = await createPuzzle({ ...body, solution: ['c4f7', 'e8f7', 'a1a8'] });
    expect(r.success).toBe(false);
    expect(r.error.message).toMatch(/Ply 3/);
    expect(db.rows('homework_puzzles')).toHaveLength(0);
  });

  it('saves a SAN line as plain UCI', async () => {
    const r: any = await createPuzzle({ ...body, solution: ['Bxf7+', 'Kxf7'] });
    expect(r.success).toBe(true);
    expect(db.rows('homework_puzzles')[0].solution).toEqual(['c4f7', 'e8f7']);
  });

  it('re-checks the line when the position or the solution is edited, but not for a rename', async () => {
    seedPuzzle(COMBO_FEN, ['c4f7', 'e8f7']);
    const bad: any = await updatePuzzle('hp1', { solution: ['c4f7', 'e8f7', 'a1a8'] });
    expect(bad.success).toBe(false);
    const rename: any = await updatePuzzle('hp1', { title: 'New title' });
    expect(rename.success).toBe(true);
    const moved: any = await updatePuzzle('hp1', { fen: START_FEN }); // the old line is not legal from the start position
    expect(moved.success).toBe(false);
    const ok: any = await updatePuzzle('hp1', { solution: ['Bxf7+'] });
    expect(ok.success).toBe(true);
    expect(db.rows('homework_puzzles')[0].solution).toEqual(['c4f7']);
  });
});

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ─── The read-only audit used to find puzzles that are already broken ────────

import { auditHomeworkSolutions } from '@/lib/homework/solutionAudit';

describe('finding homework puzzles that cannot be solved', () => {
  it('separates solvable, solvable-but-not-plain-UCI, and broken ones — and names the bad move', () => {
    const r = auditHomeworkSolutions([
      { id: 'good', title: 'Good', fen: COMBO_FEN, solution: LINE },
      { id: 'san', title: 'Written in SAN', fen: COMBO_FEN, solution: ['Bxf7+', 'Kxf7'] },
      { id: 'bad', title: 'Illegal last move', fen: COMBO_FEN, solution: ['c4f7', 'e8f7', 'a1a8'] },
      { id: 'empty', title: null, fen: COMBO_FEN, solution: [] },
      { id: 'text', title: 'Not a list', fen: COMBO_FEN, solution: 'c4f7' },
    ]);
    expect(r).toMatchObject({ checked: 5, ok: 2, notPlainUci: 1 });
    expect(r.broken.map((b) => b.id)).toEqual(['bad', 'empty', 'text']);
    expect(r.broken[0].reason).toMatch(/Ply 3/);
    expect(r.broken[1].title).toBe('(untitled)');
  });
  it('treats an empty list of puzzles as fine', () => {
    expect(auditHomeworkSolutions([])).toEqual({ checked: 0, ok: 0, notPlainUci: 0, broken: [] });
  });
});
