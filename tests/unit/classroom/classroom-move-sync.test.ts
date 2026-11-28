/**
 * Server-side move handling: what keeps the coach's and the student's board identical.
 *
 * Runs the REAL mutation code in src/lib/classroom-v2/server.ts against an in-memory database
 * and captures what would be broadcast to the class.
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

import {
  mutateClassroomMove,
  mutateClassroomUndo,
  broadcastToLiveSession,
  bumpOverlayVersion,
  sameBoardPosition,
} from '@/lib/classroom-v2/server';
import { DEFAULT_INITIAL_FEN } from '@/lib/classroom-v2/constants';

const COACH = 'coach-user';
const STUDENT = 'student-user';
let sid = 0;
let sessionId = '';
let sent: Array<{ topic: string; event: string; payload: any }> = [];

function seedBoard(extra: Record<string, any> = {}) {
  db.seed('live_session_board_state', [
    {
      session_id: sessionId,
      fen: DEFAULT_INITIAL_FEN,
      moves: [],
      current_move_index: -1,
      board_controller_id: '',
      allow_illegal_moves: false,
      updated_at: '2026-11-27T00:00:00.000Z',
      ...extra,
    },
  ]);
}
const board = () => db.tables['live_session_board_state'].find((r) => r.session_id === sessionId)!;
const broadcasts = (type?: string) => sent.filter((m) => !type || m.payload.type === type);

beforeEach(() => {
  db.reset();
  sid += 1;
  sessionId = `sess-${sid}`;
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: any) => {
      for (const m of JSON.parse(init.body).messages) sent.push(m);
      return { ok: true, status: 200 };
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('coach and student moves reach the same position', () => {
  it('coach e4, student e5 — database and broadcasts agree, in order', async () => {
    seedBoard();
    const c = await mutateClassroomMove(sessionId, COACH, 'coach', { from: 'e2', to: 'e4' }, 1, 'm1', DEFAULT_INITIAL_FEN);
    expect(c.success).toBe(true);
    const afterE4 = board().fen;

    // The student saw e4 and replied immediately — NO waiting period (this used to be refused for 600 ms).
    const s = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'e7', to: 'e5' }, 2, 'm2', afterE4);
    expect(s.success).toBe(true);

    expect(board().moves).toHaveLength(2);
    expect(board().current_move_index).toBe(1);
    expect(board().moves.map((m: any) => m.san)).toEqual(['e4', 'e5']);
    expect(broadcasts('MOVE_PLAYED').map((m) => m.payload.currentMoveIndex)).toEqual([0, 1]);
    // every broadcast goes to the one topic the clients subscribe to
    expect(new Set(sent.map((m) => m.topic))).toEqual(new Set([`live-session:${sessionId}`]));
  });

  it('uses the stored position, never the sender\'s claim, to decide legality', async () => {
    seedBoard();
    const r = await mutateClassroomMove(sessionId, COACH, 'coach', { from: 'e2', to: 'e5' }, 1, 'x', DEFAULT_INITIAL_FEN);
    expect(r.success).toBe(false); // pawn cannot jump three squares
    expect(board().moves).toHaveLength(0);
  });
});

describe('a refused move rolls everybody back (no split boards)', () => {
  it('stale student move: refused, and the stored position is rebroadcast with a version above the rejected move', async () => {
    seedBoard();
    await mutateClassroomMove(sessionId, COACH, 'coach', { from: 'e2', to: 'e4' }, 1, 'c1', DEFAULT_INITIAL_FEN);
    sent = [];

    // Student still thinks it is the starting position (missed the coach's move) and plays d2-d4.
    const r = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'd7', to: 'd5' }, 1, 's1', DEFAULT_INITIAL_FEN);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/State conflict/);
    expect(board().moves).toHaveLength(1); // untouched

    const resync = broadcasts('BOARD_STATE_UPDATED');
    expect(resync).toHaveLength(1);
    expect(resync[0].payload.moves).toHaveLength(1);
    expect(sameBoardPosition(resync[0].payload.fen, board().fen)).toBe(true);
    // peers adopted version (expected + 1) when they showed the rejected move; the correction must beat it
    expect(resync[0].payload.version).toBeGreaterThan(1 + 1);
  });

  it('illegal move is refused and peers are corrected', async () => {
    seedBoard();
    const r = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'e7', to: 'e5' }, 1, 'bad', DEFAULT_INITIAL_FEN);
    // black to move is not allowed first: e7-e5 on the starting position is illegal for White to move
    expect(r.success).toBe(false);
    expect(broadcasts('BOARD_STATE_UPDATED')).toHaveLength(1);
    expect(board().moves).toHaveLength(0);
  });

  it('a student without board permission is refused and peers are corrected', async () => {
    seedBoard({ board_controller_id: 'LOCKED' });
    const r = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'e2', to: 'e4' }, 1, 'locked', DEFAULT_INITIAL_FEN);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Permission Denied/);
    expect(broadcasts('BOARD_STATE_UPDATED')).toHaveLength(1);
    expect(board().moves).toHaveLength(0);
  });

  it('a student limited to White cannot play Black', async () => {
    seedBoard({
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      moves: [{ san: 'e4' }],
      current_move_index: 0,
      board_controller_id: `${STUDENT}:white`,
    });
    const r = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'e7', to: 'e5' }, 2, 'c', board().fen);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/only permitted to play White/);
  });
});

describe('two writers racing on the same position cannot both win (serverless instances)', () => {
  it('the compare-and-swap write loses cleanly when the row changed after it was read', async () => {
    seedBoard();
    // Another instance persists a coach move after we read the row but before we write ours.
    db.beforeUpdate = () => {
      const row = board();
      row.fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      row.moves = [{ san: 'e4', color: 'w' }];
      row.current_move_index = 0;
      db.beforeUpdate = undefined;
    };
    const r = await mutateClassroomMove(sessionId, STUDENT, 'student', { from: 'd2', to: 'd4' }, 1, 'race', DEFAULT_INITIAL_FEN);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/State conflict/);
    // the winner's move is intact and was re-announced as the truth
    expect(board().moves).toHaveLength(1);
    expect(board().moves[0].san).toBe('e4');
    const resync = broadcasts('BOARD_STATE_UPDATED');
    expect(resync).toHaveLength(1);
    expect(resync[0].payload.moves).toHaveLength(1);
    expect(broadcasts('MOVE_PLAYED')).toHaveLength(0);
  });
});

describe('version numbers stay monotonic across serverless instances', () => {
  it('bumpOverlayVersion always exceeds what the acting client has seen', () => {
    const cold = { version: 1 }; // a freshly started instance
    expect(bumpOverlayVersion(cold, 40)).toBe(41);
    expect(cold.version).toBe(41);
    expect(bumpOverlayVersion(cold, 10)).toBe(42); // never goes backwards
    expect(bumpOverlayVersion(cold)).toBe(43);
    expect(bumpOverlayVersion({ version: 5 }, Number.NaN)).toBe(6);
    expect(bumpOverlayVersion({ version: 5 }, 9e15)).toBeLessThanOrEqual(1_000_000_001); // cannot be pumped sky-high
  });

  it('undo on a cold instance broadcasts a version clients will accept', async () => {
    seedBoard({
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      moves: [{ san: 'e4', color: 'w', fenAfter: 'x', from: 'e2', to: 'e4' }],
      current_move_index: 0,
    });
    // The coach's browser is at version 40 (many events already happened on other instances).
    const r = await mutateClassroomUndo(sessionId, COACH, 'coach', 40);
    expect(r.success).toBe(true);
    const ev = broadcasts('BOARD_STATE_UPDATED')[0];
    expect(ev.payload.version).toBeGreaterThan(40);
  });
});

describe('broadcastToLiveSession reports problems instead of hiding them', () => {
  it('returns true on success and targets the right topic (incl. a single-recipient topic)', async () => {
    const ok = await broadcastToLiveSession(sessionId, { sessionId, eventId: 'e', type: 'REACTION', userId: 'u', userName: 'n', emoji: '👍', version: 0, timestamp: '' } as any, 'u:abc');
    expect(ok).toBe(true);
    expect(sent[0].topic).toBe(`live-session:${sessionId}:u:abc`);
  });

  it('logs and returns false on an auth error, without retrying', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ok = await broadcastToLiveSession(sessionId, { sessionId, eventId: 'e', type: 'REACTION' } as any);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('HTTP 401');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('service-key'); // never leaks the key
  });

  it('retries once on a server error', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await broadcastToLiveSession(sessionId, { sessionId, eventId: 'e', type: 'REACTION' } as any);
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a network failure is reported, not thrown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('socket hang up'); }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(broadcastToLiveSession(sessionId, { sessionId, eventId: 'e', type: 'REACTION' } as any)).resolves.toBe(false);
  });
});
