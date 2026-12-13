import { describe, it, expect, beforeEach } from 'vitest';
import {
  startAttempt,
  submitMove,
  requestHint,
  giveUp,
  resumeAttempt,
  getStatsView,
  type Ctx,
} from '@/lib/puzzles/attempts';
import { parseStudentStats, serializeStudentStats } from '@/lib/students/stats';
import { scoreFirstAttempt, MAX_CHANCES } from '@/lib/puzzles/rules';
import type { ResolverDeps, ResolvedPuzzle } from '@/lib/puzzles/resolver';
import { FakeAdmin, notesWith } from './_fakeAdmin';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const PID = 'profile-1';
const OTHER = 'profile-2';

/** White mates with Re8#. (Ra8# would mate too — used for the "any mating move" rule.) */
const MATE_FEN = '6k1/5ppp/8/8/8/8/5PPP/R3R1K1 w - - 0 1';
/** A 5-ply line: student, opponent, student, opponent, student. */
const COMBO_FEN = 'r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
const COMBO_LINE = ['c4f7', 'e8f7', 'f3e5', 'c6e5', 'd1h5'];

type P = Parameters<ResolverDeps['fallback'][string]['push']>[0];
const mate = (id: string, rating = 1100): P => ({ id, rating, fen: MATE_FEN, solution: ['e1e8'], themes: ['mateIn1'], category: 'TACTICS', sideToMove: 'white' });
const combo: P = { id: 'combo', rating: 1300, fen: COMBO_FEN, solution: COMBO_LINE, themes: ['fork'], category: 'TACTICS', sideToMove: 'white' };
const promo: P = { id: 'promo', rating: 900, fen: '8/4P1k1/8/8/8/8/8/6K1 w - - 0 1', solution: ['e7e8q'], themes: ['promotion'], category: 'TACTICS', sideToMove: 'white' };

function makeDeps(pool: P[], extra: Partial<ResolverDeps> = {}): ResolverDeps {
  return {
    academy: async () => [],
    academyById: async () => null,
    r2Configured: () => false,
    r2ByTheme: async () => [],
    r2ByBand: async () => [],
    r2ById: async () => null,
    lichessById: async () => null,
    lichessDaily: async () => null,
    fallback: { TACTICS: pool, CHECKMATE: pool, ENDGAME: pool, CALCULATION: pool, MIXED: pool },
    random: () => 0,
    ...extra,
  };
}

const db = new FakeAdmin();
let clock = Date.parse('2026-11-10T06:00:00Z'); // 11:30 on 10 Nov, India
const DAY = 24 * 60 * 60 * 1000;

function ctx(pool: P[], over: Partial<Ctx> = {}, profileId = PID): Ctx {
  return { admin: db, profileId, deps: makeDeps(pool), now: () => clock, ...over };
}

const statsOf = (id = PID) => parseStudentStats(db.rows('student_profiles').find((r) => r.id === id)!.notes);
const resultRows = (id = PID) => db.rows('puzzle_results').filter((r) => r.student_id === id);

function seedStudent(id = PID, stats: Record<string, any> = {}) {
  const rows = db.rows('student_profiles');
  const i = rows.findIndex((r) => r.id === id);
  const row = { id, notes: notesWith({ xp: 0, shields: 0, tacticalRating: 1200, ...stats }) };
  if (i >= 0) rows[i] = row;
  else rows.push(row);
}

beforeEach(() => {
  db.reset();
  clock = Date.parse('2026-11-10T06:00:00Z');
  seedStudent(PID);
  seedStudent(OTHER);
});

/** start → returns the attempt id, asserting success. */
async function begin(pool: P[], input: Parameters<typeof startAttempt>[1] = { mode: 'unlimited' }, over: Partial<Ctx> = {}) {
  const r = await startAttempt(ctx(pool, over), input);
  if (!r.ok || !('attempt' in r)) throw new Error(`start failed: ${JSON.stringify(r)}`);
  return r.attempt;
}

// ─── The cheat that motivated all this ───────────────────────────────────────

describe('the browser never sees the solution', () => {
  it('start returns the position but no solution anywhere in the response', async () => {
    const r = await startAttempt(ctx([mate('m1')]), { mode: 'unlimited' });
    expect(r.ok).toBe(true);
    const text = JSON.stringify(r);
    expect(text).not.toContain('solution');
    expect(text).not.toContain('e1e8');
    expect(text).toContain(MATE_FEN);
  });

  it('a move answer for a half-way step does not reveal the rest of the line', async () => {
    const a = await begin([combo]);
    const r = await submitMove(ctx([combo]), { attemptId: a.attemptId, move: 'c4f7' });
    expect(r.ok && r.verdict === 'correct').toBe(true);
    const text = JSON.stringify(r);
    expect(text).not.toContain('f3e5'); // the NEXT student move is never sent
    expect(text).not.toContain('d1h5');
    expect(text).toContain('e8f7'); // only the opponent's reply the board must play
  });

  it('a fake or foreign attempt id earns nothing and changes nothing', async () => {
    const a = await begin([mate('m1')]);
    const before = JSON.stringify(db.rows('student_profiles'));
    const bogus = await submitMove(ctx([mate('m1')]), { attemptId: 'made-up-id', move: 'e1e8' });
    expect(bogus).toMatchObject({ ok: false, code: 'attempt_not_found' });
    expect(JSON.stringify(db.rows('student_profiles'))).toBe(before);

    // another student cannot finish this student's attempt
    const stolen = await submitMove(ctx([mate('m1')], {}, OTHER), { attemptId: a.attemptId, move: 'e1e8' });
    expect(stolen).toMatchObject({ ok: false, code: 'attempt_not_found' });
    expect(statsOf(OTHER).xp).toBe(0);
    expect(statsOf().activeAttempt?.id).toBe(a.attemptId);
  });
});

// ─── Rating, XP and the reward tiers ─────────────────────────────────────────

describe('finishing a puzzle', () => {
  it('a clean first-try solve earns full rating and 10 XP, saves a result row, and clears the attempt', async () => {
    const a = await begin([mate('m1', 1100)]);
    const r = await submitMove(ctx([mate('m1', 1100)]), { attemptId: a.attemptId, move: 'e1e8' });

    expect(r.ok && r.verdict === 'correct' && r.solved).toBe(true);
    const fin = (r as any).finish;
    const expected = scoreFirstAttempt({ rating: 1200, puzzleRating: 1100, ratedPuzzles: 0, solved: true, tier: 'clean' });
    expect(fin.view).toMatchObject({ kind: 'first', tier: 'clean', ratingDelta: expected.ratingDelta, xpGain: 10 });

    const s = statsOf();
    expect(s.tacticalRating).toBe(1200 + expected.ratingDelta);
    expect(s.xp).toBe(10);
    expect(s.puzzlesSolved).toBe(1);
    expect(s.puzzlesAttempted).toBe(1);
    expect(s.activeAttempt).toBeNull();
    expect(resultRows()).toHaveLength(1);
    expect(resultRows()[0]).toMatchObject({ puzzle_id: 'm1', solved: true, attempts: 1 });
    // once it is over the browser is shown the line for review
    expect(fin.reveal.solution).toEqual(['e1e8']);
  });

  it('one wrong move first makes the reward partial (about half)', async () => {
    const pool = [mate('m1', 1100)];
    const a = await begin(pool);
    const wrong = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    expect(wrong).toMatchObject({ ok: true, verdict: 'wrong', chancesLeft: MAX_CHANCES - 1 });
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });

    const clean = scoreFirstAttempt({ rating: 1200, puzzleRating: 1100, ratedPuzzles: 0, solved: true, tier: 'clean' });
    expect(r.finish.view.tier).toBe('partial');
    expect(r.finish.view.ratingDelta).toBeLessThan(clean.ratingDelta);
    expect(r.finish.view.ratingDelta).toBeGreaterThan(0);
    expect(statsOf().xp).toBe(7);
    expect(resultRows()[0].attempts).toBe(2);
  });

  it('two or more issues (wrong moves + hints) give the minimum gain and 5 XP', async () => {
    const pool = [mate('m1', 1100)];
    const a = await begin(pool);
    await requestHint(ctx(pool), { attemptId: a.attemptId });
    await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(r.finish.view).toMatchObject({ tier: 'minimal', ratingDelta: 1, xpGain: 5 });
  });

  it('running out of chances fails the puzzle: rating drops, it goes on the review list, the answer is shown', async () => {
    const pool = [mate('m1', 1100)];
    const a = await begin(pool);
    let last: any;
    for (let i = 0; i < MAX_CHANCES; i++) {
      last = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    }
    expect(last.verdict).toBe('wrong');
    expect(last.finish.result).toBe('failed');
    expect(last.finish.view.ratingDelta).toBeLessThan(0);
    expect(last.finish.reveal.solution).toEqual(['e1e8']);

    const s = statsOf();
    expect(s.tacticalRating).toBeLessThan(1200);
    expect(s.reviewMistakes).toEqual(['m1']);
    expect(s.reviewQueue![0]).toMatchObject({ id: 'm1', solvedDays: [] });
    expect(s.xp).toBe(0);
    expect(resultRows()[0]).toMatchObject({ solved: false, attempts: MAX_CHANCES + 1 });
  });

  it('give up counts as a failed first attempt and shows the solution', async () => {
    const pool = [combo];
    const a = await begin(pool);
    const r: any = await giveUp(ctx(pool), { attemptId: a.attemptId });
    expect(r.ok).toBe(true);
    expect(r.finish).toMatchObject({ result: 'failed', forfeit: true });
    expect(r.finish.reveal.solution).toEqual(COMBO_LINE);
    expect(statsOf().reviewMistakes).toEqual(['combo']);
  });

  it('plays a multi-step line one verified move at a time', async () => {
    const pool = [combo];
    const a = await begin(pool);
    const m1: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'c4f7' });
    expect(m1).toMatchObject({ verdict: 'correct', solved: false });
    expect(m1.reply.uci).toBe('e8f7');
    const m2: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'f3e5' });
    expect(m2.reply.uci).toBe('c6e5');
    const m3: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'd1h5' });
    expect(m3).toMatchObject({ verdict: 'correct', solved: true, reply: null });
    expect(m3.finish.result).toBe('solved');
  });

  it('accepts SAN as well as UCI, with the promotion piece named', async () => {
    const pool = [promo];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e8=Q' });
    expect(r).toMatchObject({ verdict: 'correct', solved: true });
  });

  it('a promotion with no piece named is asked for again — it is not guessed and costs nothing', async () => {
    const pool = [promo];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e7e8' });
    expect(r).toEqual({ ok: true, verdict: 'promotion_needed' });
    expect(statsOf().activeAttempt?.wrongMoves).toBe(0);
    expect(statsOf().activeAttempt?.step).toBe(0);
  });

  it('accepts ANY move that checkmates on the final move (Lichess rule)', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'a1a8' }); // also mate
    expect(r).toMatchObject({ verdict: 'correct', solved: true });
    expect(r.finish.view.tier).toBe('clean');
  });

  it('an illegal move is not counted as a mistake', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    const r = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e1' });
    expect(r).toEqual({ ok: true, verdict: 'illegal' });
    expect(statsOf().activeAttempt?.wrongMoves).toBe(0);
  });
});

// ─── The check itself: early mates, promotion piece, SAN solutions ───────────

describe('checkmate ends the puzzle at any step, not only the last', () => {
  // Re8# mates at once, but the author's line is longer (a quiet move first).
  const slowMate = (line: string[]): P => ({ id: 'slow', rating: 1300, fen: MATE_FEN, solution: line, themes: ['mate'], category: 'TACTICS', sideToMove: 'white' });

  it('a mate on the FIRST step solves a 3-move line', async () => {
    const pool = [slowMate(['a1a2', 'g8h8', 'e1e8'])];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(r).toMatchObject({ verdict: 'correct', solved: true, reply: null });
    expect(r.finish.result).toBe('solved');
    expect(statsOf().activeAttempt).toBeFalsy();
  });

  it('a mate on a MIDDLE step solves a 5-move line, after the earlier steps were played as written', async () => {
    const pool = [slowMate(['a1a2', 'g8h8', 'a2a3', 'h8g8', 'e1e8'])];
    const a = await begin(pool);
    const m1: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'a1a2' });
    expect(m1).toMatchObject({ verdict: 'correct', solved: false });
    expect(m1.reply.uci).toBe('g8h8');
    const m2: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'a2a8' }); // not the planned a2a3, but mate
    expect(m2).toMatchObject({ verdict: 'correct', solved: true });
  });

  it('a move that only gives check, or does nothing, is still wrong at that step', async () => {
    const pool = [slowMate(['a1a2', 'g8h8', 'e1e8'])];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'a1b1' });
    expect(r).toMatchObject({ verdict: 'wrong' });
    expect(statsOf().activeAttempt?.wrongMoves).toBe(1);
  });
});

describe('the student chooses the promotion piece', () => {
  const knightPromo: P = { id: 'knight-promo', rating: 1500, fen: '8/4P1k1/8/8/8/8/8/6K1 w - - 0 1', solution: ['e7e8n'], themes: ['underPromotion'], category: 'TACTICS', sideToMove: 'white' };

  it('the right piece solves it; any other piece is a wrong move that costs a chance', async () => {
    const pool = [knightPromo];
    const a = await begin(pool);
    const q: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e7e8q' });
    expect(q).toMatchObject({ verdict: 'wrong', chancesLeft: MAX_CHANCES - 1 });
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e7e8r' });
    expect(r).toMatchObject({ verdict: 'wrong', chancesLeft: MAX_CHANCES - 2 });
    const n: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e7e8n' });
    expect(n).toMatchObject({ verdict: 'correct', solved: true });
  });

  it('sending no piece never reveals or picks the knight', async () => {
    const pool = [knightPromo];
    const a = await begin(pool);
    const r: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e7e8' });
    expect(r).toEqual({ ok: true, verdict: 'promotion_needed' });
    expect(JSON.stringify(r)).not.toMatch(/n\b|knight/i);
    expect(statsOf().activeAttempt).toMatchObject({ wrongMoves: 0, step: 0 });
  });

  it('written as SAN, the piece counts the same way', async () => {
    const pool = [knightPromo];
    const a = await begin(pool);
    expect(await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e8=Q' })).toMatchObject({ verdict: 'wrong' });
    expect(await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e8=N+' })).toMatchObject({ verdict: 'correct', solved: true });
  });
});

describe('two captures onto one square are not mixed up (Bxc3 / bxc3)', () => {
  const FEN = '4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1';
  const caps = (line: string[]): P => ({ id: 'caps', rating: 1200, fen: FEN, solution: line, themes: ['advantage'], category: 'TACTICS', sideToMove: 'white' });

  it('a bishop-capture solution is not satisfied by the pawn capture, and the reverse', async () => {
    const bishopPool = [caps(['Bxc3'])]; // authored as SAN
    const a = await begin(bishopPool);
    expect(await submitMove(ctx(bishopPool), { attemptId: a.attemptId, move: 'b2c3' })).toMatchObject({ verdict: 'wrong' });
    expect(await submitMove(ctx(bishopPool), { attemptId: a.attemptId, move: 'Bxc3' })).toMatchObject({ verdict: 'correct', solved: true });
  });

  it('a pawn-capture solution is not satisfied by the bishop capture', async () => {
    const pawnPool = [caps(['bxc3'])];
    const a = await begin(pawnPool);
    expect(await submitMove(ctx(pawnPool), { attemptId: a.attemptId, move: 'Bxc3' })).toMatchObject({ verdict: 'wrong' });
    expect(await submitMove(ctx(pawnPool), { attemptId: a.attemptId, move: 'b2c3' })).toMatchObject({ verdict: 'correct', solved: true });
  });

  it('a sloppy spelling that fits both captures is refused, not counted against the student', async () => {
    const pool = [caps(['Bxc3'])];
    const a = await begin(pool);
    expect(await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'bc3' })).toEqual({ ok: true, verdict: 'illegal' });
    expect(statsOf().activeAttempt?.wrongMoves).toBe(0);
  });
});

describe('hints', () => {
  it('the first hint is a clue (never the move), the second names the piece; both count as issues', async () => {
    const pool = [combo];
    const a = await begin(pool);
    const h1: any = await requestHint(ctx(pool), { attemptId: a.attemptId });
    expect(h1).toMatchObject({ ok: true, level: 1 });
    expect(h1.hint).not.toMatch(/c4f7|Bxf7/i);
    const h2: any = await requestHint(ctx(pool), { attemptId: a.attemptId });
    expect(h2.level).toBe(2);
    expect(h2.hint).toContain('Bishop');
    expect(statsOf().activeAttempt?.hintsUsed).toBe(2);
    // a third request repeats the last hint without charging again
    const h3: any = await requestHint(ctx(pool), { attemptId: a.attemptId });
    expect(h3.level).toBe(2);
    expect(statsOf().activeAttempt?.hintsUsed).toBe(2);
  });
});

// ─── Retry safety ────────────────────────────────────────────────────────────

describe('retries and races never double-reward or lose a result', () => {
  it('sending the winning move twice returns the same result and rewards once', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    const first: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    const xpAfter = statsOf().xp;
    const second: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(second).toMatchObject({ ok: true, verdict: 'finished' });
    expect(second.finish.view.ratingDelta).toBe(first.finish.view.ratingDelta);
    expect(statsOf().xp).toBe(xpAfter);
    expect(statsOf().puzzlesSolved).toBe(1);
    expect(resultRows()).toHaveLength(1);
  });

  it("fails closed when the student's puzzle history cannot be read, then completes on retry — once", async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    db.selectErrors['puzzle_results'] = { message: 'connection reset' };
    const first: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(first).toMatchObject({ ok: false, code: 'history_unavailable', status: 503 });
    expect(statsOf().xp).toBe(0); // nothing was awarded blindly
    expect(statsOf().activeAttempt?.finished).toBe('solved'); // the solve is remembered

    delete db.selectErrors['puzzle_results'];
    const retry: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(retry).toMatchObject({ ok: true, verdict: 'finished' });
    expect(statsOf().xp).toBe(10);
    expect(statsOf().puzzlesSolved).toBe(1);
  });

  it('keeps the result when saving the row fails, and does not award until it is saved', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    db.checks['puzzle_results'] = () => ({ code: '57014', message: 'canceling statement due to statement timeout' });
    const first: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(first).toMatchObject({ ok: false, code: 'save_failed' });
    expect(statsOf().xp).toBe(0);

    delete db.checks['puzzle_results'];
    const retry: any = await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    expect(retry.ok).toBe(true);
    expect(statsOf().xp).toBe(10);
    expect(resultRows()).toHaveLength(1);
  });

  it('a save by another tab in the middle of a move is not overwritten (XP from elsewhere survives)', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    let injected = false;
    const r: any = await submitMove(
      ctx(pool, {
        beforeWrite: () => {
          if (injected) return;
          injected = true;
          const row = db.rows('student_profiles').find((x) => x.id === PID)!;
          const theirs = parseStudentStats(row.notes);
          theirs.xp += 5; // e.g. the daily-login bonus, or a shop refund
          row.notes = serializeStudentStats(row.notes, theirs);
        },
      }),
      { attemptId: a.attemptId, move: 'e1e8' }
    );
    expect(r.ok).toBe(true);
    expect(statsOf().xp).toBe(15); // 5 from the other tab + 10 from the puzzle
  });

  it('refreshing the page resumes the SAME attempt with its mistakes — it cannot reset them', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    const r: any = await resumeAttempt(ctx(pool));
    expect(r.attempt.attemptId).toBe(a.attemptId);
    expect(r.attempt.chancesLeft).toBe(MAX_CHANCES - 1);
    expect(JSON.stringify(r)).not.toContain('solution');
  });

  it('abandoning a puzzle after mistakes counts as failing it (no free probing), but abandoning a clean one costs nothing', async () => {
    const pool = [mate('m1', 1100), mate('m2', 1100)];

    // clean abandon: nothing happens
    const clean = await begin(pool);
    await begin(pool, { mode: 'unlimited', exclude: [] });
    expect(statsOf().puzzlesAttempted).toBe(0);
    expect(statsOf().tacticalRating).toBe(1200);
    expect(clean.attemptId).not.toBe(statsOf().activeAttempt?.id);

    // abandon after a wrong move: the old puzzle is failed when the next one starts
    const a = await begin(pool);
    const abandonedId = a.puzzle.id;
    await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    await begin(pool, { mode: 'unlimited' });
    const s = statsOf();
    expect(s.puzzlesAttempted).toBe(1);
    expect(s.tacticalRating).toBeLessThan(1200);
    expect(s.reviewMistakes).toContain(abandonedId);
  });
});

// ─── History rules: first attempt, review, repeat ────────────────────────────

describe('only the first attempt changes rating; mistakes need two days', () => {
  it('failing then solving the same puzzle THE SAME DAY works (it used to return 500 and lose the stats)', async () => {
    // the production unique index: one row per (student, puzzle, UTC day)
    db.checks['puzzle_results'] = (row, all) =>
      all.some((r) => r.student_id === row.student_id && r.puzzle_id === row.puzzle_id && String(r.solved_at).slice(0, 10) === String(row.solved_at).slice(0, 10))
        ? { code: '23505', message: 'duplicate key value violates unique constraint "puzzle_results_student_puzzle_day_idx"' }
        : null;

    const pool = [mate('m1', 1100)];
    const a = await begin(pool);
    for (let i = 0; i < MAX_CHANCES; i++) await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });
    expect(statsOf().reviewMistakes).toEqual(['m1']);
    const ratingAfterFail = statsOf().tacticalRating!;

    const b = await begin(pool, { mode: 'mistakes' });
    const r: any = await submitMove(ctx(pool), { attemptId: b.attemptId, move: 'e1e8' });
    expect(r.ok).toBe(true);
    expect(r.finish.view).toMatchObject({ kind: 'review', ratingDelta: 0, xpGain: 3 });
    expect(statsOf().tacticalRating).toBe(ratingAfterFail); // rating untouched by the review
    expect(resultRows()).toHaveLength(1);
    expect(resultRows()[0]).toMatchObject({ solved: true, attempts: MAX_CHANCES + 1 + 1 });
    expect(statsOf().reviewQueue![0].solvedDays).toEqual(['2026-11-10']);
    expect(statsOf().puzzlesSolved).toBe(1);
  });

  it('a mistake leaves the list after a second correct solve on a different day', async () => {
    const pool = [mate('m1', 1100)];
    const a = await begin(pool);
    for (let i = 0; i < MAX_CHANCES; i++) await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e7' });

    const day1 = await begin(pool, { mode: 'mistakes' });
    await submitMove(ctx(pool), { attemptId: day1.attemptId, move: 'e1e8' });
    expect(statsOf().reviewMistakes).toEqual(['m1']); // one solve is not enough

    // the same day again does not count
    const again = await begin(pool, { mode: 'mistakes' });
    const same: any = await submitMove(ctx(pool), { attemptId: again.attemptId, move: 'e1e8' });
    expect(same.finish.view.xpGain).toBe(0);
    expect(statsOf().reviewMistakes).toEqual(['m1']);

    clock += DAY;
    const day2 = await begin(pool, { mode: 'mistakes' });
    const done: any = await submitMove(ctx(pool), { attemptId: day2.attemptId, move: 'e1e8' });
    expect(done.finish.view.reviewCleared).toBe(true);
    expect(statsOf().reviewMistakes).toEqual([]);
    expect(done.finish.view.xpGain).toBe(3);
  });

  it('re-solving something already solved gives nothing (no rating, no XP, no goal progress)', async () => {
    const pool = [mate('m1', 1100)];
    // m1 was solved in the past
    db.seed('puzzle_results', [{ id: 'old', student_id: PID, puzzle_id: 'm1', solved: true, attempts: 1, solved_at: '2026-10-01T00:00:00.000Z' }]);
    seedStudent(PID, { tacticalRating: 1300, puzzlesSolved: 1, puzzlesAttempted: 1, xp: 10 });

    const dailyDeps = makeDeps(pool, { lichessDaily: async () => ({ ...(poolToResolved(mate('m1', 1100))) }) });
    const a = await begin(pool, { mode: 'daily' }, { deps: dailyDeps });
    const r: any = await submitMove(ctx(pool, { deps: dailyDeps }), { attemptId: a.attemptId, move: 'e1e8' });
    expect(r.finish.view).toMatchObject({ kind: 'repeat', ratingDelta: 0, xpGain: 0, alreadySolved: true });
    expect(statsOf()).toMatchObject({ tacticalRating: 1300, xp: 10, puzzlesSolved: 1 });
    // but the daily challenge itself is marked done
    expect(statsOf().dailyChallengeSolvedDate).toBe('2026-11-10');
  });

  it('a puzzle the student solved is never served again; an exhausted set gives a clear message', async () => {
    const pool = [mate('m1')];
    const a = await begin(pool);
    await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' });
    const next = await startAttempt(ctx(pool), { mode: 'unlimited' });
    expect(next).toMatchObject({ ok: false, code: 'exhausted' });
    expect((next as any).message).toMatch(/solved every puzzle/i);
  });

  it('a puzzle that was only SEEN recently is offered again when nothing else is left — it is never reported as "all solved"', async () => {
    const r: any = await startAttempt(ctx([mate('m1')]), { mode: 'unlimited', exclude: ['m1'] });
    expect(r.ok).toBe(true);
    expect(r.attempt.puzzle.id).toBe('m1');
  });

  it('abandoning a clean puzzle (switching tabs) does not remove it from what can be offered', async () => {
    const pool = [mate('m1')];
    await begin(pool, { mode: 'daily' });
    const again: any = await startAttempt(ctx(pool), { mode: 'unlimited' });
    expect(again.ok).toBe(true);
  });

  it('an empty pool says so (and is not mistaken for "all solved")', async () => {
    const next = await startAttempt(ctx([]), { mode: 'unlimited' });
    expect(next).toMatchObject({ ok: false, code: 'empty' });
  });

  it('Mistakes mode with nothing to review is a friendly message, not an error', async () => {
    const r = await startAttempt(ctx([mate('m1')]), { mode: 'mistakes' });
    expect(r).toMatchObject({ ok: false, code: 'no_mistakes', status: 404 });
  });
});

// ─── Daily goal + streak ─────────────────────────────────────────────────────

describe('daily goal and streak', () => {
  const six = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10', 'g11'].map((id) => mate(id));

  async function solveOne(pool: P[]) {
    const a = await begin(pool);
    return (await submitMove(ctx(pool), { attemptId: a.attemptId, move: 'e1e8' })) as any;
  }

  it('the fifth solve of the day reaches the goal once (+50 XP) and starts a streak; the next day continues it', async () => {
    let last: any;
    for (let i = 0; i < 5; i++) last = await solveOne(six);
    expect(last.finish.view).toMatchObject({ goalJustReached: true, bonusXp: 50, streak: 1, todaySolved: 5, dailyGoalAchieved: true });
    expect(statsOf().xp).toBe(5 * 10 + 50);

    const sixth = await solveOne(six);
    expect(sixth.finish.view.goalJustReached).toBe(false);

    clock += DAY;
    for (let i = 0; i < 5; i++) last = await solveOne(six);
    expect(last.finish.view).toMatchObject({ goalJustReached: true, streak: 2 });
    expect((await getStatsView(ctx(six)) as any).stats.currentStreak).toBe(2);
  });

  it('missing a day breaks the streak and the screen says 0, not the old number', async () => {
    for (let i = 0; i < 5; i++) await solveOne(six);
    clock += 2 * DAY;
    expect(((await getStatsView(ctx(six))) as any).stats.currentStreak).toBe(0);
  });

  it('the day changes at midnight India time (18:30 UTC)', async () => {
    clock = Date.parse('2026-11-10T18:29:00Z'); // 23:59 IST on the 10th
    for (let i = 0; i < 4; i++) await solveOne(six);
    clock = Date.parse('2026-11-10T18:31:00Z'); // 00:01 IST on the 11th
    expect(((await getStatsView(ctx(six))) as any).stats.todaySolved).toBe(0);
  });
});

// ─── Daily puzzle ────────────────────────────────────────────────────────────

describe('the daily puzzle', () => {
  it('once solved today it is not started again', async () => {
    const pool = [mate('m1')];
    const dailyDeps = makeDeps(pool, { lichessDaily: async () => poolToResolved(mate('d1')) });
    const a = await begin(pool, { mode: 'daily' }, { deps: dailyDeps });
    await submitMove(ctx(pool, { deps: dailyDeps }), { attemptId: a.attemptId, move: 'e1e8' });
    const again: any = await startAttempt(ctx(pool, { deps: dailyDeps }), { mode: 'daily' });
    expect(again).toMatchObject({ ok: true, alreadySolvedToday: true });
    expect(statsOf().activeAttempt).toBeNull();
  });

  it('falls back to a built-in puzzle for the day when Lichess is unreachable', async () => {
    const r: any = await startAttempt(ctx([mate('m1')]), { mode: 'daily' });
    expect(r.ok).toBe(true);
    expect(r.attempt.puzzle.id).toBe('m1');
  });
});

function poolToResolved(p: P): ResolvedPuzzle {
  return {
    id: p.id,
    source: 'LICHESS',
    rating: p.rating,
    themes: p.themes,
    fen: p.fen,
    sideToMove: p.sideToMove,
    solution: p.solution,
    category: 'DAILY_PUZZLE',
  };
}
