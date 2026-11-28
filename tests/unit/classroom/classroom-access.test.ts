/**
 * Classroom access control: being logged in is not enough — the caller must belong to the class
 * that owns the session. Every exported classroom action must refuse a non-member BEFORE it
 * reads or changes anything.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from './_fakeDb';

const session: { user: any } = { user: null };
const membership = vi.fn(async (..._a: any[]) => true);

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => session.user }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: (...a: any[]) => membership(...a) }));
vi.mock('@/lib/classroom-v2/idempotency', () => ({
  checkProcessedMutation: vi.fn(async () => null),
  recordProcessedMutation: vi.fn(async () => {}),
}));

// Every server function the actions can reach: if any of them runs for a non-member, the test fails.
const serverFns = vi.hoisted(() => ({} as Record<string, any>));
vi.mock('@/lib/classroom-v2/server', () => {
  const names = [
    'getCanonicalClassroomSnapshot', 'mutateClassroomMove', 'mutateClassroomUndo', 'mutateClassroomReset',
    'mutateClassroomLock', 'mutateClassroomFreeMove', 'mutateClassroomPermission', 'mutateClassroomLoadPuzzle',
    'mutateClassroomRevealPuzzleSolution', 'mutateClassroomNextPuzzle', 'mutateClassroomSubmitPuzzleResult',
    'mutateClassroomLoadGame', 'mutateClassroomLoadCurriculum', 'mutateClassroomNavigateMove',
    'mutateClassroomSetDrawing', 'mutateClassroomStartQuiz', 'mutateClassroomCloseQuiz',
    'mutateClassroomRevealQuiz', 'mutateClassroomSubmitQuizAnswer', 'mutateClassroomSubmitResponse',
    'mutateClassroomSendChat', 'mutateClassroomCreateBookmark', 'mutateClassroomRaiseHand', 'endClassroomSession',
  ];
  for (const n of names) serverFns[n] = vi.fn(async () => ({ success: true, data: {} }));
  return { ...serverFns };
});

import * as actions from '@/actions/classroom';
import { __resetClassroomAccessCache, assertClassroomAccess } from '@/lib/classroom-v2/access';

const CLASS_A = 'class-a';
const CLASS_B = 'class-b';
const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

function setUser(id: string, role: 'STUDENT' | 'COACH' | 'ADMIN') {
  session.user = { id, role, firstName: 'T', lastName: 'U' };
}

beforeEach(() => {
  db.reset();
  __resetClassroomAccessCache();
  membership.mockReset();
  membership.mockImplementation(async (userId: string, _role: string, classId: string) => userId === 'member-of-A' && classId === CLASS_A);
  for (const fn of Object.values(serverFns)) fn.mockClear();
  db.seed('live_sessions', [
    { id: SESSION_A, class_id: CLASS_A, status: 'active' },
    { id: SESSION_B, class_id: CLASS_B, status: 'active' },
  ]);
  db.seed('classes', [{ id: CLASS_A }, { id: CLASS_B }]);
});

// Each action with plausible arguments (session/class of class A — the one the intruder is NOT in).
const calls: Array<[string, () => Promise<any>]> = [
  ['getCanonicalClassroomSnapshotAction', () => actions.getCanonicalClassroomSnapshotAction(CLASS_A, SESSION_A)],
  ['mutateClassroomMoveAction', () => actions.mutateClassroomMoveAction(SESSION_A, { from: 'e2', to: 'e4' }, 1, 'mid')],
  ['mutateClassroomUndoAction', () => actions.mutateClassroomUndoAction(SESSION_A)],
  ['mutateClassroomResetAction', () => actions.mutateClassroomResetAction(SESSION_A)],
  ['mutateClassroomLockAction', () => actions.mutateClassroomLockAction(SESSION_A, true)],
  ['mutateClassroomFreeMoveAction', () => actions.mutateClassroomFreeMoveAction(SESSION_A, true)],
  ['mutateClassroomPermissionAction', () => actions.mutateClassroomPermissionAction(SESSION_A, 's', true)],
  ['mutateClassroomLoadPuzzleAction', () => actions.mutateClassroomLoadPuzzleAction(SESSION_A, {} as any)],
  ['mutateClassroomRevealPuzzleSolutionAction', () => actions.mutateClassroomRevealPuzzleSolutionAction(SESSION_A)],
  ['mutateClassroomNextPuzzleAction', () => actions.mutateClassroomNextPuzzleAction(SESSION_A, {} as any)],
  ['mutateClassroomSubmitPuzzleResultAction', () => actions.mutateClassroomSubmitPuzzleResultAction(SESSION_A, 'p', true, 1)],
  ['mutateClassroomLoadGameAction', () => actions.mutateClassroomLoadGameAction(SESSION_A, '1. e4')],
  ['mutateClassroomLoadCurriculumAction', () => actions.mutateClassroomLoadCurriculumAction(SESSION_A, {} as any)],
  ['mutateClassroomNavigateMoveAction', () => actions.mutateClassroomNavigateMoveAction(SESSION_A, 0)],
  ['mutateClassroomSetDrawingAction', () => actions.mutateClassroomSetDrawingAction(SESSION_A, [], [])],
  ['mutateClassroomStartQuizAction', () => actions.mutateClassroomStartQuizAction(SESSION_A, 'q', ['a', 'b'], 0, '')],
  ['mutateClassroomCloseQuizAction', () => actions.mutateClassroomCloseQuizAction(SESSION_A)],
  ['mutateClassroomRevealQuizAction', () => actions.mutateClassroomRevealQuizAction(SESSION_A)],
  ['mutateClassroomSubmitQuizAnswerAction', () => actions.mutateClassroomSubmitQuizAnswerAction(SESSION_A, 'q', 0)],
  ['mutateClassroomSubmitResponseAction', () => actions.mutateClassroomSubmitResponseAction(SESSION_A, CLASS_A, 'p', 'r')],
  ['mutateClassroomSendChatAction', () => actions.mutateClassroomSendChatAction(CLASS_A, SESSION_A, 'hello')],
  ['mutateClassroomCreateBookmarkAction', () => actions.mutateClassroomCreateBookmarkAction(CLASS_A, SESSION_A, 'f', 0, 'n')],
  ['mutateClassroomRaiseHandAction', () => actions.mutateClassroomRaiseHandAction(SESSION_A, true)],
  ['mutateClassroomLowerStudentHandAction', () => actions.mutateClassroomLowerStudentHandAction(SESSION_A, 's')],
  ['endClassroomSessionAction', () => actions.endClassroomSessionAction(CLASS_A, SESSION_A)],
  ['getClassroomChatHistoryAction', () => actions.getClassroomChatHistoryAction(CLASS_A)],
];

describe('every classroom action refuses a logged-in user from another class', () => {
  it('covers every exported action', () => {
    const exported = Object.keys(actions).sort();
    expect(calls.map(([n]) => n).sort()).toEqual(exported);
  });

  for (const role of ['STUDENT', 'COACH'] as const) {
    for (const [name, call] of calls) {
      it(`${name} — ${role.toLowerCase()} outside the class`, async () => {
        setUser('intruder', role);
        const res = await call();
        expect(res.success).toBe(false);
        expect(res.error).toBeTruthy();
        for (const [fnName, fn] of Object.entries(serverFns)) {
          expect(fn, `${fnName} must not run for a non-member`).not.toHaveBeenCalled();
        }
      });
    }
  }

  it('an unauthenticated caller is refused too', async () => {
    session.user = null;
    for (const [, call] of calls) {
      const res = await call();
      expect(res.success).toBe(false);
    }
    for (const fn of Object.values(serverFns)) expect(fn).not.toHaveBeenCalled();
  });
});

describe('members can still use the classroom', () => {
  it('a member of class A can move and chat in class A', async () => {
    setUser('member-of-A', 'STUDENT');
    expect((await actions.mutateClassroomMoveAction(SESSION_A, { from: 'e2', to: 'e4' }, 1, 'm1', 'fen')).success).toBe(true);
    expect(serverFns.mutateClassroomMove).toHaveBeenCalledTimes(1);
    // the session id passed on is the verified one, and the extra expectedFen argument is forwarded
    expect(serverFns.mutateClassroomMove.mock.calls[0][0]).toBe(SESSION_A);
    expect(serverFns.mutateClassroomMove.mock.calls[0][6]).toBe('fen');

    expect((await actions.mutateClassroomSendChatAction(CLASS_A, SESSION_A, 'hi')).success).toBe(true);
    expect(serverFns.mutateClassroomSendChat.mock.calls[0][0]).toBe(CLASS_A);
  });

  it('the same member cannot reach class B through its session or class id', async () => {
    setUser('member-of-A', 'STUDENT');
    expect((await actions.mutateClassroomMoveAction(SESSION_B, { from: 'e2', to: 'e4' })).success).toBe(false);
    expect((await actions.getCanonicalClassroomSnapshotAction(CLASS_B, SESSION_B)).success).toBe(false);
    expect((await actions.getClassroomChatHistoryAction(CLASS_B)).success).toBe(false);
  });

  it('a class id that does not match the session\'s real class is refused (cannot post into another class\'s chat)', async () => {
    setUser('member-of-A', 'STUDENT');
    // legitimate session of class A, but the caller claims class B
    const res = await actions.mutateClassroomSendChatAction(CLASS_B, SESSION_A, 'sneaky');
    expect(res.success).toBe(false);
    expect(serverFns.mutateClassroomSendChat).not.toHaveBeenCalled();
  });

  it('a session that has not started yet (session id = class id) is accepted for members', async () => {
    setUser('member-of-A', 'STUDENT');
    const res = await actions.getCanonicalClassroomSnapshotAction(CLASS_A, CLASS_A);
    expect(res.success).toBe(true);
  });
});

describe('assertClassroomAccess', () => {
  it('rejects malformed ids and unknown sessions', async () => {
    const auth = { userId: 'member-of-A', userRole: 'student' as const };
    expect((await assertClassroomAccess(auth, { sessionId: '../../etc' })).ok).toBe(false);
    expect((await assertClassroomAccess(auth, { sessionId: '' })).ok).toBe(false);
    expect((await assertClassroomAccess(auth, { sessionId: 'does-not-exist' })).ok).toBe(false);
  });

  it('fails closed if the membership check itself errors', async () => {
    membership.mockImplementation(async () => { throw new Error('db down'); });
    const r = await assertClassroomAccess({ userId: 'member-of-A', userRole: 'student' }, { sessionId: SESSION_A });
    expect(r.ok).toBe(false);
  });

  it('caches only positive answers, so access is re-checked after a refusal', async () => {
    const auth = { userId: 'member-of-A', userRole: 'student' as const };
    await assertClassroomAccess(auth, { sessionId: SESSION_A });
    await assertClassroomAccess(auth, { sessionId: SESSION_A });
    expect(membership).toHaveBeenCalledTimes(1); // second call served from the cache (no extra DB work per move)

    __resetClassroomAccessCache();
    membership.mockClear();
    membership.mockImplementation(async () => false);
    await assertClassroomAccess(auth, { sessionId: SESSION_A });
    await assertClassroomAccess(auth, { sessionId: SESSION_A });
    expect(membership).toHaveBeenCalledTimes(2); // refusals are never cached
  });
});
