/**
 * Studies that do not start from the standard position (e.g. Lucena): loading, Undo, Reset and
 * "go to the start" must all use the study's OWN starting position.
 *
 * Before this fix: a PGN with a [FEN] header loaded with 0 moves, and Undo / Reset / navigate-to-start
 * always jumped to the standard position. These tests run the real code against an in-memory database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Chess } from 'chess.js';
import { db } from './_fakeDb';

vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/classroom-v2/audit', () => ({ logClassroomAudit: async () => {} }));
vi.mock('@/lib/classroom-v2/timeline', () => ({ logClassroomTimelineEvent: async () => {} }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: async () => true }));

import {
  mutateClassroomLoadGame,
  mutateClassroomLoadPuzzle,
  mutateClassroomLoadCurriculum,
  mutateClassroomMove,
  mutateClassroomUndo,
  mutateClassroomReset,
  mutateClassroomNavigateMove,
  getCanonicalClassroomSnapshot,
} from '@/lib/classroom-v2/server';
import { parsePgnToMoves, resolveStudyStartFen } from '@/lib/classroom-v2/validation';
import { classroomReducer, createDefaultSnapshot } from '@/lib/classroom-v2/reducer';
import { DEFAULT_INITIAL_FEN } from '@/lib/classroom-v2/constants';

const COACH = 'coach-user';
// A position that is NOT the standard start (the shape of a Lucena study).
const LUCENA = '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1';

/** A legal line from `fen`, written as a real PGN by chess.js itself (with or without the SetUp tag). */
function pgnFrom(fen: string, plies: number, withSetUp = true): string {
  const g = new Chess(fen);
  for (let i = 0; i < plies; i++) {
    const m = g.moves();
    if (!m.length) break;
    g.move(m[i % m.length]);
  }
  const pgn = g.pgn();
  return withSetUp ? pgn : pgn.replace(/\[SetUp "1"\]\r?\n/, '');
}

let sid = 0;
let sessionId = '';
let sent: Array<{ topic: string; event: string; payload: any }> = [];

function seedBoard() {
  db.seed('live_session_board_state', [
    {
      session_id: sessionId,
      fen: DEFAULT_INITIAL_FEN,
      moves: [],
      current_move_index: -1,
      board_controller_id: '',
      allow_illegal_moves: false,
      updated_at: '2026-11-28T00:00:00.000Z',
    },
  ]);
}
const row = () => db.tables['live_session_board_state'].find((r) => r.session_id === sessionId)!;
const lastBroadcast = (type: string) => [...sent].reverse().find((m) => m.payload.type === type)?.payload;

beforeEach(() => {
  db.reset();
  sid += 1;
  sessionId = `study-sess-${sid}`;
  sent = [];
  seedBoard();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: any) => {
      for (const m of JSON.parse(init.body).messages) sent.push(m);
      return { ok: true, status: 200 };
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('parsePgnToMoves with a custom starting position', () => {
  it('loads every move of a PGN that has [SetUp "1"] + [FEN]', () => {
    const r = parsePgnToMoves(pgnFrom(LUCENA, 6), COACH);
    expect(r.moves).toHaveLength(6);
    expect(r.initialFen).toBe(LUCENA);
    expect(r.moves[5].fenAfter).toBe(r.finalFen);
  });

  it('also loads a PGN that has [FEN] but no [SetUp] tag (common in exported studies)', () => {
    const r = parsePgnToMoves(pgnFrom(LUCENA, 6, false), COACH);
    expect(r.moves).toHaveLength(6);
    expect(r.initialFen).toBe(LUCENA);
  });

  it('first move is played FROM the custom position (not from the standard board)', () => {
    const r = parsePgnToMoves(pgnFrom(LUCENA, 2), COACH);
    expect(r.moves[0].color).toBe('w');
    expect(r.moves[0].piece).toBe('r'); // the white rook move, impossible from the standard start
  });

  it('a standard PGN still starts from the standard position', () => {
    const r = parsePgnToMoves('[Event "x"]\n\n1. e4 e5 2. Nf3 Nc6 *', COACH);
    expect(r.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(r.initialFen).toBe(DEFAULT_INITIAL_FEN);
  });

  it('unreadable text still yields no moves and the standard start (never throws)', () => {
    const r = parsePgnToMoves('this is not a pgn at all', COACH);
    expect(r.moves).toHaveLength(0);
    expect(r.initialFen).toBe(DEFAULT_INITIAL_FEN);
  });
});

describe('resolveStudyStartFen', () => {
  it('standard start when nothing is loaded', () => {
    expect(resolveStudyStartFen(null)).toBe(DEFAULT_INITIAL_FEN);
    expect(resolveStudyStartFen({ puzzle: null, game: null, curriculum: null })).toBe(DEFAULT_INITIAL_FEN);
  });
  it('uses the loaded puzzle, curriculum position or game start', () => {
    expect(resolveStudyStartFen({ puzzle: { fen: LUCENA } })).toBe(LUCENA);
    expect(resolveStudyStartFen({ curriculum: { currentFen: LUCENA } })).toBe(LUCENA);
    expect(resolveStudyStartFen({ game: { initialFen: LUCENA } })).toBe(LUCENA);
  });
  it('ignores a stored FEN that is not valid instead of trusting it', () => {
    expect(resolveStudyStartFen({ puzzle: { fen: 'garbage' }, game: { initialFen: LUCENA } })).toBe(LUCENA);
    expect(resolveStudyStartFen({ game: { initialFen: 'garbage' } })).toBe(DEFAULT_INITIAL_FEN);
  });
});

describe('loading a custom-position game on the server', () => {
  it('stores its moves and its starting position, and tells the class both', async () => {
    const res = await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 6), 'Lucena');
    expect(res.success).toBe(true);
    expect(row().moves).toHaveLength(6);
    const ev = lastBroadcast('GAME_LOADED');
    expect(ev.moves).toHaveLength(6);
    expect(ev.game.initialFen).toBe(LUCENA);

    const snap = await getCanonicalClassroomSnapshot('class-1', sessionId, COACH, 'coach');
    expect(snap.board.initialFen).toBe(LUCENA);
  });
});

describe('Undo returns to the study start, not the standard position', () => {
  it('undoing every move of a custom-position game ends on its start position', async () => {
    await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 3), 'Lucena');
    for (let i = 0; i < 3; i++) {
      const r = await mutateClassroomUndo(sessionId, COACH, 'coach');
      expect(r.success).toBe(true);
    }
    expect(row().moves).toHaveLength(0);
    expect(row().fen).toBe(LUCENA); // used to be the standard start position
    expect(lastBroadcast('BOARD_STATE_UPDATED').fen).toBe(LUCENA);
  });

  it('a move played after Reset can be undone back to the study start', async () => {
    await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 3), 'Lucena');
    await mutateClassroomReset(sessionId, COACH, 'coach');
    const first = new Chess(LUCENA).moves({ verbose: true })[0];
    const mv = await mutateClassroomMove(sessionId, COACH, 'coach', { from: first.from, to: first.to }, undefined, 'm1', LUCENA);
    expect(mv.success).toBe(true);
    await mutateClassroomUndo(sessionId, COACH, 'coach');
    expect(row().fen).toBe(LUCENA);
  });

  it('with nothing loaded Undo still returns to the standard position', async () => {
    await mutateClassroomMove(sessionId, COACH, 'coach', { from: 'e2', to: 'e4' }, undefined, 'm1', DEFAULT_INITIAL_FEN);
    await mutateClassroomUndo(sessionId, COACH, 'coach');
    expect(row().fen).toBe(DEFAULT_INITIAL_FEN);
  });
});

describe('navigating to "before the first move"', () => {
  it('goes to the study start', async () => {
    await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 4), 'Lucena');
    const r = await mutateClassroomNavigateMove(sessionId, COACH, 'coach', -1);
    expect(r.success).toBe(true);
    expect(row().fen).toBe(LUCENA);
    expect(row().moves).toHaveLength(4); // moves kept, only the position moves
  });
});

describe('Reset', () => {
  it('restores the loaded game\'s starting position, clears its moves, and keeps the study loaded', async () => {
    await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 4), 'Lucena');
    const r = await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(r.success).toBe(true);
    expect(row().fen).toBe(LUCENA);
    expect(row().moves).toHaveLength(0);
    const ev = lastBroadcast('BOARD_STATE_UPDATED');
    expect(ev.fen).toBe(LUCENA);
    expect(ev.initialFen).toBe(LUCENA);
    expect(ev.studyExited).toBeUndefined();

    // Reset twice: still the study start (the study was not thrown away)
    await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(row().fen).toBe(LUCENA);
  });

  it('with nothing loaded resets to the standard position', async () => {
    await mutateClassroomMove(sessionId, COACH, 'coach', { from: 'e2', to: 'e4' }, undefined, 'm1', DEFAULT_INITIAL_FEN);
    await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(row().fen).toBe(DEFAULT_INITIAL_FEN);
    expect(row().moves).toHaveLength(0);
  });

  it('exitStudy leaves the study and returns to the standard position', async () => {
    await mutateClassroomLoadGame(sessionId, COACH, 'coach', pgnFrom(LUCENA, 4), 'Lucena');
    await mutateClassroomReset(sessionId, COACH, 'coach', undefined, { exitStudy: true });
    expect(row().fen).toBe(DEFAULT_INITIAL_FEN);
    const ev = lastBroadcast('BOARD_STATE_UPDATED');
    expect(ev.studyExited).toBe(true);
    expect(ev.initialFen).toBe(DEFAULT_INITIAL_FEN);
    const snap = await getCanonicalClassroomSnapshot('class-1', sessionId, COACH, 'coach');
    expect(snap.board.initialFen).toBe(DEFAULT_INITIAL_FEN);

    // …and the study really is gone: Undo/Reset no longer go back to it
    await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(row().fen).toBe(DEFAULT_INITIAL_FEN);
  });

  it('a loaded puzzle restarts at its own position and is re-sent without its solution', async () => {
    const puzzle: any = {
      puzzleId: 'p1', title: 'Lucena', fen: LUCENA, solution: ['c1c4'], moveIndex: 2,
      sideToMove: 'w', status: 'solving',
    };
    await mutateClassroomLoadPuzzle(sessionId, COACH, 'coach', puzzle);
    await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(row().fen).toBe(LUCENA);
    const ev = lastBroadcast('PUZZLE_UPDATED');
    expect(ev.fen).toBe(LUCENA);
    expect(ev.puzzle.status).toBe('unsolved');
    expect(ev.puzzle.moveIndex).toBe(0);
    expect(ev.puzzle.solution).toEqual([]); // students never receive the solution
  });

  it('Exit Puzzle (exitStudy) leaves the puzzle for the standard position', async () => {
    const puzzle: any = { puzzleId: 'p1', title: 'x', fen: LUCENA, solution: [], moveIndex: 0, sideToMove: 'w', status: 'unsolved' };
    await mutateClassroomLoadPuzzle(sessionId, COACH, 'coach', puzzle);
    await mutateClassroomReset(sessionId, COACH, 'coach', undefined, { exitStudy: true });
    expect(row().fen).toBe(DEFAULT_INITIAL_FEN);
    expect(lastBroadcast('BOARD_STATE_UPDATED').mode).toBe('NORMAL_GAME');
  });

  it('a curriculum position resets to its own position', async () => {
    await mutateClassroomLoadCurriculum(sessionId, COACH, 'coach', {
      chapterId: 'c1', chapterTitle: 'Rook endings', topic: 'Lucena', currentFen: LUCENA, moves: [],
    } as any);
    await mutateClassroomReset(sessionId, COACH, 'coach');
    expect(row().fen).toBe(LUCENA);
    expect(lastBroadcast('BOARD_STATE_UPDATED').mode).toBe('CURRICULUM');
  });

  it('only a coach or admin can reset', async () => {
    const r = await mutateClassroomReset(sessionId, 'student-user', 'student');
    expect(r.success).toBe(false);
  });
});

describe('client reducer follows the same rules', () => {
  const base = () => createDefaultSnapshot('class-1', 'sess-1');

  it('GAME_LOADED records the game\'s starting position', () => {
    const next = classroomReducer(base(), {
      type: 'GAME_LOADED', sessionId: 'sess-1', eventId: 'e1', version: 5, timestamp: new Date().toISOString(),
      game: { gameId: 'g', whiteName: 'W', blackName: 'B', result: '*', pgn: '', initialFen: LUCENA, moves: [], currentMoveIndex: -1 },
      fen: LUCENA, moves: [],
    } as any);
    expect(next.board.initialFen).toBe(LUCENA);
  });

  it('a reset that exits the study drops the study and restores the standard start', () => {
    let s = classroomReducer(base(), {
      type: 'GAME_LOADED', sessionId: 'sess-1', eventId: 'e1', version: 5, timestamp: new Date().toISOString(),
      game: { gameId: 'g', whiteName: 'W', blackName: 'B', result: '*', pgn: '', initialFen: LUCENA, moves: [], currentMoveIndex: -1 },
      fen: LUCENA, moves: [],
    } as any);
    expect(s.game).not.toBeNull();
    s = classroomReducer(s, {
      type: 'BOARD_STATE_UPDATED', sessionId: 'sess-1', eventId: 'e2', version: 6, timestamp: new Date().toISOString(),
      fen: DEFAULT_INITIAL_FEN, initialFen: DEFAULT_INITIAL_FEN, studyExited: true,
      currentMoveIndex: -1, moves: [], mode: 'NORMAL_GAME', arrows: [], highlights: [],
    } as any);
    expect(s.game).toBeNull();
    expect(s.board.initialFen).toBe(DEFAULT_INITIAL_FEN);
  });

  it('a plain reset keeps the loaded game', () => {
    let s = classroomReducer(base(), {
      type: 'GAME_LOADED', sessionId: 'sess-1', eventId: 'e1', version: 5, timestamp: new Date().toISOString(),
      game: { gameId: 'g', whiteName: 'W', blackName: 'B', result: '*', pgn: '', initialFen: LUCENA, moves: [], currentMoveIndex: -1 },
      fen: LUCENA, moves: [],
    } as any);
    s = classroomReducer(s, {
      type: 'BOARD_STATE_UPDATED', sessionId: 'sess-1', eventId: 'e2', version: 6, timestamp: new Date().toISOString(),
      fen: LUCENA, initialFen: LUCENA, currentMoveIndex: -1, moves: [], mode: 'NORMAL_GAME', arrows: [], highlights: [],
    } as any);
    expect(s.game).not.toBeNull();
    expect(s.board.initialFen).toBe(LUCENA);
  });
});
