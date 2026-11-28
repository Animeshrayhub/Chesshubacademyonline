/**
 * What a browser does with a move another participant broadcast, and a two-participant
 * simulation proving both boards end on the same position — including after a refused move
 * and after a reconnect.
 *
 * NOTE: this exercises the real decision function (realtimeLogic), the real reducer and the real
 * server move code. The React provider is not rendered here; the simulation mirrors the
 * provider's apply steps.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { db } from './_fakeDb';

vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/classroom-v2/audit', () => ({ logClassroomAudit: async () => {} }));
vi.mock('@/lib/classroom-v2/timeline', () => ({ logClassroomTimelineEvent: async () => {} }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: async () => true }));

import { evaluateIncomingMove } from '@/lib/classroom-v2/realtimeLogic';
import { classroomReducer, createDefaultSnapshot } from '@/lib/classroom-v2/reducer';
import { validateChessMove } from '@/lib/classroom-v2/validation';
import { DEFAULT_INITIAL_FEN } from '@/lib/classroom-v2/constants';
import { mutateClassroomMove, getCanonicalClassroomSnapshot } from '@/lib/classroom-v2/server';
import type { ClassroomSnapshot, MoveData } from '@/lib/classroom-v2/types';

const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

describe('evaluateIncomingMove', () => {
  const e4 = { move: { from: 'e2', to: 'e4' }, fen: E4, currentMoveIndex: 0 };

  it('applies the next legal move', () => {
    expect(evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, e4)).toEqual({ action: 'apply', needsReconcile: false });
  });

  it('refuses an illegal move (peer cannot corrupt this board)', () => {
    const d = evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, { move: { from: 'e2', to: 'e5' }, fen: E4, currentMoveIndex: 0 });
    expect(d.action).toBe('reject');
  });

  it('refuses an out-of-turn move (White moving twice)', () => {
    const d = evaluateIncomingMove({ fen: E4, currentMoveIndex: 0 }, { move: { from: 'd2', to: 'd4' }, fen: 'rnbqkbnr/pppppppp/8/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2', currentMoveIndex: 1 });
    expect(d.action).toBe('reject');
  });

  it('refuses a move whose announced position does not match what the move produces', () => {
    const d = evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, { move: { from: 'e2', to: 'e4' }, fen: 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1', currentMoveIndex: 0 });
    expect(d.action).toBe('reject');
  });

  it('ignores older moves and exact duplicates', () => {
    expect(evaluateIncomingMove({ fen: E4, currentMoveIndex: 3 }, e4)).toEqual({ action: 'ignore', reason: 'older' });
    expect(evaluateIncomingMove({ fen: E4, currentMoveIndex: 0 }, e4)).toEqual({ action: 'ignore', reason: 'duplicate' });
  });

  it('treats a different move at an index we already filled as a conflict to resolve from the server', () => {
    const d = evaluateIncomingMove({ fen: 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1', currentMoveIndex: 0 }, e4);
    expect(d.action).toBe('reject');
  });

  it('shows a move after a gap but asks for the canonical state to fill the hole', () => {
    const d = evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, { move: { from: 'g1', to: 'f3' }, fen: 'x y z w 0 2', currentMoveIndex: 2 });
    expect(d).toEqual({ action: 'apply', needsReconcile: true });
  });

  it('rejects malformed events', () => {
    expect(evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, {}).action).toBe('reject');
  });

  it('in free-move (teaching) mode an otherwise illegal move is accepted', () => {
    const free = validateChessMove(DEFAULT_INITIAL_FEN, { from: 'e2', to: 'e5' }, true);
    expect(free.valid).toBe(true);
    const d = evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, { move: { from: 'e2', to: 'e5' }, fen: free.newFen, currentMoveIndex: 0 }, true);
    expect(d.action).toBe('apply');
  });
});

// ── Two participants, one shared channel, the real server ────────────────────────────────────
type Peer = { name: string; snap: ClassroomSnapshot; fen: string; idx: number };
const SESSION = 'sess-sim';
let bus: any[] = [];
let peers: Peer[] = [];

function newPeer(name: string): Peer {
  const snap = createDefaultSnapshot('class', SESSION);
  return { name, snap, fen: snap.board.fen, idx: -1 };
}

/** Mirrors the provider: judge the event, then reducer. */
function deliver(peer: Peer, payload: any) {
  if (payload.type === 'MOVE_PLAYED') {
    const d = evaluateIncomingMove({ fen: peer.fen, currentMoveIndex: peer.idx }, payload, false);
    if (d.action === 'ignore') return;
    if (d.action === 'reject') return; // provider would reconcile; the test does it explicitly
  }
  if (payload.fen) peer.fen = payload.fen;
  if (payload.currentMoveIndex !== undefined) peer.idx = payload.currentMoveIndex;
  peer.snap = classroomReducer(peer.snap, payload);
}

/** What the provider does when a user drags a piece: apply locally, direct-broadcast to the others. */
function playLocal(from: Peer, uci: { from: string; to: string }, userId: string, version: number) {
  const v = validateChessMove(from.fen, uci);
  expect(v.valid).toBe(true);
  const idx = from.idx + 1;
  const move: MoveData = { moveNumber: Math.floor(idx / 2) + 1, san: v.san!, from: uci.from, to: uci.to, color: v.color!, fenAfter: v.newFen!, uci: v.uci, playedBy: userId, timestamp: new Date().toISOString() } as any;
  const payload = { type: 'MOVE_PLAYED', sessionId: SESSION, eventId: `m_${idx}`, move, fen: v.newFen!, currentMoveIndex: idx, version, timestamp: move.timestamp };
  deliver(from, payload);
  for (const p of peers) if (p !== from) deliver(p, payload);
  return payload;
}

/** Reconcile = fetch the stored state and adopt it (what getCanonicalClassroomSnapshotAction returns). */
async function reconcile(peer: Peer) {
  const s = await getCanonicalClassroomSnapshot('class', SESSION, 'u', 'student');
  peer.snap = { ...s, version: Math.max(peer.snap.version, s.version) };
  peer.fen = s.board.fen;
  peer.idx = s.board.currentMoveIndex;
}

let coach: Peer;
let student: Peer;
beforeEach(() => {
  db.reset();
  bus = [];
  db.seed('live_session_board_state', [{ session_id: SESSION, fen: DEFAULT_INITIAL_FEN, moves: [], current_move_index: -1, board_controller_id: '', allow_illegal_moves: false, updated_at: 't0' }]);
  db.seed('classes', [{ id: 'class', coach_id: null }]);
  coach = newPeer('coach');
  student = newPeer('student');
  peers = [coach, student];
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
    for (const m of JSON.parse(init.body).messages) {
      bus.push(m.payload);
      // the server's broadcast reaches everyone subscribed to the class topic
      if (m.topic === `live-session:${SESSION}`) for (const p of peers) deliver(p, m.payload);
    }
    return { ok: true, status: 200 };
  }));
});
afterEach(() => vi.unstubAllGlobals());

const same = (a: Peer, b: Peer) => a.snap.board.fen === b.snap.board.fen && a.snap.board.moves.length === b.snap.board.moves.length;

describe('two participants stay on the same position', () => {
  it('coach moves, student sees it; student replies, coach sees it (moves, FEN and PGN match)', async () => {
    // coach plays e4: local apply + direct broadcast, then the server persists/broadcasts the same event id
    playLocal(coach, { from: 'e2', to: 'e4' }, 'coach-1', 2);
    expect(student.snap.board.fen).toBe(coach.snap.board.fen);
    expect((await mutateClassroomMove(SESSION, 'coach-1', 'coach', { from: 'e2', to: 'e4' }, 1, 'm_0', DEFAULT_INITIAL_FEN)).success).toBe(true);

    playLocal(student, { from: 'e7', to: 'e5' }, 'stu-1', 3);
    expect(coach.snap.board.fen).toBe(student.snap.board.fen);
    expect((await mutateClassroomMove(SESSION, 'stu-1', 'student', { from: 'e7', to: 'e5' }, 2, 'm_1', E4)).success).toBe(true);

    expect(same(coach, student)).toBe(true);
    expect(coach.snap.board.moves.map((m) => m.san)).toEqual(['e4', 'e5']);
    expect(student.snap.board.pgn).toBe(coach.snap.board.pgn);
    expect(coach.snap.board.pgn).toContain('e4');
    // the stored position is the same one both browsers show
    const stored = await getCanonicalClassroomSnapshot('class', SESSION, 'u', 'student');
    expect(stored.board.fen).toBe(coach.snap.board.fen);
  });

  it('duplicate deliveries of the same move (direct + server) change nothing', async () => {
    const payload = playLocal(coach, { from: 'e2', to: 'e4' }, 'coach-1', 2);
    deliver(student, payload);
    deliver(student, payload);
    expect(student.snap.board.moves).toHaveLength(1);
    await mutateClassroomMove(SESSION, 'coach-1', 'coach', { from: 'e2', to: 'e4' }, 1, 'm_0', DEFAULT_INITIAL_FEN);
    expect(student.snap.board.moves).toHaveLength(1);
  });

  it('a student move the server refuses is taken back from the coach\'s board too', async () => {
    // Coach moves first, but the student (stale) plays at the same moment from the start position.
    await mutateClassroomMove(SESSION, 'coach-1', 'coach', { from: 'e2', to: 'e4' }, 1, 'c0', DEFAULT_INITIAL_FEN);
    // (the coach and the student both had the coach move applied via the server broadcast above)
    expect(same(coach, student)).toBe(true);
    const before = coach.snap.board.fen;

    // The student plays a move from a STALE position (does not know about e4) — the direct
    // broadcast reaches the coach, which refuses it because it is not legal on e4's position...
    const stale = { type: 'MOVE_PLAYED', sessionId: SESSION, eventId: 'stale', move: { from: 'd2', to: 'd4', san: 'd4', color: 'w', playedBy: 'stu-1' }, fen: 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1', currentMoveIndex: 0, version: 2, timestamp: 't' };
    deliver(coach, stale);
    expect(coach.snap.board.fen).toBe(before);

    // ...and the server refuses it too, rebroadcasting the truth to both.
    const r = await mutateClassroomMove(SESSION, 'stu-1', 'student', { from: 'd2', to: 'd4' }, 1, 'stale', DEFAULT_INITIAL_FEN);
    expect(r.success).toBe(false);
    expect(same(coach, student)).toBe(true);
    expect(coach.snap.board.moves).toHaveLength(1);
  });

  it('an unauthorised sender\'s move that happens to look plausible is undone for the peers once the server says no', async () => {
    db.tables['live_session_board_state'][0].board_controller_id = 'LOCKED'; // coach locked the board
    // A student forges a direct broadcast of a perfectly legal move anyway.
    const forged = playLocal(student, { from: 'e2', to: 'e4' }, 'stu-1', 2);
    expect(coach.snap.board.fen).toBe(forged.fen); // peers showed it optimistically...
    const r = await mutateClassroomMove(SESSION, 'stu-1', 'student', { from: 'e2', to: 'e4' }, 1, forged.eventId, DEFAULT_INITIAL_FEN);
    expect(r.success).toBe(false); // ...the server refuses...
    expect(coach.snap.board.fen).toBe(DEFAULT_INITIAL_FEN); // ...and the correction rolls everyone back
    expect(student.snap.board.fen).toBe(DEFAULT_INITIAL_FEN);
    expect(coach.snap.board.moves).toHaveLength(0);
  });
});

describe('reconnecting without losing the position', () => {
  it('a student who missed moves while offline catches up from the stored position', async () => {
    // student goes offline: only the coach receives the next moves
    peers = [coach];
    playLocal(coach, { from: 'e2', to: 'e4' }, 'coach-1', 2);
    await mutateClassroomMove(SESSION, 'coach-1', 'coach', { from: 'e2', to: 'e4' }, 1, 'm_0', DEFAULT_INITIAL_FEN);
    playLocal(coach, { from: 'e7', to: 'e5' }, 'coach-1', 3);
    await mutateClassroomMove(SESSION, 'coach-1', 'coach', { from: 'e7', to: 'e5' }, 2, 'm_1', E4);
    expect(student.snap.board.moves).toHaveLength(0);

    // reconnect: the provider reconciles on every (re)subscription
    peers = [coach, student];
    await reconcile(student);
    expect(same(coach, student)).toBe(true);
    expect(student.snap.board.moves.map((m) => m.san)).toEqual(['e4', 'e5']);

    // and play simply continues
    playLocal(coach, { from: 'g1', to: 'f3' }, 'coach-1', 4);
    expect(student.snap.board.moves).toHaveLength(3);
    expect(student.fen).toBe(coach.fen);
  });

  it('a move that arrives after a gap is shown and flags a catch-up instead of freezing the board', () => {
    const d = evaluateIncomingMove({ fen: DEFAULT_INITIAL_FEN, currentMoveIndex: -1 }, { move: { from: 'g1', to: 'f3' }, fen: 'whatever w KQkq - 0 3', currentMoveIndex: 2 });
    expect(d).toMatchObject({ action: 'apply', needsReconcile: true });
  });
});
