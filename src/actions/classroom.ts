'use server';

import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import {
  getCanonicalClassroomSnapshot,
  mutateClassroomMove,
  mutateClassroomUndo,
  mutateClassroomReset,
  mutateClassroomLock,
  mutateClassroomFreeMove,
  mutateClassroomPermission,
  mutateClassroomLoadPuzzle,
  mutateClassroomRevealPuzzleSolution,
  mutateClassroomNextPuzzle,
  mutateClassroomSubmitPuzzleResult,
  mutateClassroomLoadGame,
  mutateClassroomLoadCurriculum,
  mutateClassroomNavigateMove,
  mutateClassroomSetDrawing,
  mutateClassroomStartQuiz,
  mutateClassroomCloseQuiz,
  mutateClassroomRevealQuiz,
  mutateClassroomSubmitQuizAnswer,
  mutateClassroomSubmitResponse,
  mutateClassroomSendChat,
  mutateClassroomCreateBookmark,
  mutateClassroomRaiseHand,
  endClassroomSession,
} from '@/lib/classroom-v2/server';
import {
  type ChatMessage,
  type UserRole,
  type CanonicalPuzzleState,
  type CanonicalCurriculumState,
  type BoardArrow,
  type BoardHighlight,
  type StudentBoardColorPermission,
} from '@/lib/classroom-v2/types';
import { checkProcessedMutation, recordProcessedMutation } from '@/lib/classroom-v2/idempotency';
import { assertClassroomAccess } from '@/lib/classroom-v2/access';
import { parseChatRow } from '@/lib/classroom-v2/chat';

type AuthContext = { userId: string; userRole: UserRole };

/**
 * Helper to resolve authenticated user and sanitized role.
 */
async function getAuthContext(): Promise<AuthContext | null> {
  const user = await getCurrentUser();
  if (!user) return null;
  const rawRole = (user.role || 'student').toLowerCase();
  const userRole: UserRole = rawRole === 'admin' || rawRole === 'coach' ? rawRole : 'student';
  return { userId: user.id, userRole };
}

type Guarded =
  | { ok: true; auth: AuthContext; classId: string; sessionId: string }
  | { ok: false; result: { success: false; error: string } };

/**
 * SECURITY: authenticate the caller AND prove they belong to the class that owns
 * this session (assigned coach, enrolled student, or admin). Every classroom action
 * goes through here before it reads or changes anything.
 */
async function guard(target: { sessionId?: string; classId?: string }): Promise<Guarded> {
  const auth = await getAuthContext();
  if (!auth) return { ok: false, result: { success: false, error: 'Unauthorized' } };
  const access = await assertClassroomAccess(auth, target);
  if (!access.ok) return { ok: false, result: { success: false, error: access.error } };
  return { ok: true, auth, classId: access.classId, sessionId: access.sessionId };
}

export async function getCanonicalClassroomSnapshotAction(
  classId: string,
  sessionId: string
) {
  const g = await guard({ sessionId, classId });
  if (!g.ok) return g.result;
  try {
    const snapshot = await getCanonicalClassroomSnapshot(
      g.classId,
      g.sessionId,
      g.auth.userId,
      g.auth.userRole
    );
    return { success: true, data: snapshot };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to retrieve snapshot.' };
  }
}

export async function mutateClassroomMoveAction(
  sessionId: string,
  moveInput: { from: string; to: string; promotion?: string } | string,
  expectedVersion?: number,
  mutationId?: string,
  expectedFen?: string
) {
  // SECURITY: authenticate and authorize BEFORE consulting the idempotency cache.
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;

  if (mutationId) {
    const cached = await checkProcessedMutation(mutationId);
    if (cached) return cached;
  }

  const res = await mutateClassroomMove(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    moveInput,
    expectedVersion,
    mutationId,
    expectedFen
  );

  if (mutationId && res.success) {
    await recordProcessedMutation(mutationId, res, g.sessionId, 'move');
  }
  return res;
}

export async function mutateClassroomUndoAction(
  sessionId: string,
  expectedVersion?: number,
  mutationId?: string
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;

  if (mutationId) {
    const cached = await checkProcessedMutation(mutationId);
    if (cached) return cached;
  }

  const res = await mutateClassroomUndo(g.sessionId, g.auth.userId, g.auth.userRole, expectedVersion);
  if (mutationId && res.success) {
    await recordProcessedMutation(mutationId, res, g.sessionId, 'undo');
  }
  return res;
}

export async function mutateClassroomResetAction(
  sessionId: string,
  expectedVersion?: number,
  options?: { exitStudy?: boolean }
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  // Default (no options) = back to the loaded study's start; `exitStudy` = leave it for a standard board.
  return mutateClassroomReset(g.sessionId, g.auth.userId, g.auth.userRole, expectedVersion, {
    exitStudy: options?.exitStudy === true,
  });
}

export async function mutateClassroomLockAction(
  sessionId: string,
  isLocked: boolean,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomLock(g.sessionId, g.auth.userId, g.auth.userRole, isLocked, expectedVersion);
}

export async function mutateClassroomFreeMoveAction(
  sessionId: string,
  allow: boolean,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomFreeMove(g.sessionId, g.auth.userId, g.auth.userRole, allow, expectedVersion);
}

export async function mutateClassroomPermissionAction(
  sessionId: string,
  targetStudentId: string,
  enable: boolean | StudentBoardColorPermission,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomPermission(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    targetStudentId,
    enable,
    expectedVersion
  );
}

export async function mutateClassroomLoadPuzzleAction(
  sessionId: string,
  puzzle: CanonicalPuzzleState,
  expectedVersion?: number,
  mutationId?: string
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;

  if (mutationId) {
    const cached = await checkProcessedMutation(mutationId);
    if (cached) return cached;
  }

  const res = await mutateClassroomLoadPuzzle(g.sessionId, g.auth.userId, g.auth.userRole, puzzle, expectedVersion);
  if (mutationId && res.success) {
    await recordProcessedMutation(mutationId, res, g.sessionId, 'load_puzzle');
  }
  return res;
}

export async function mutateClassroomRevealPuzzleSolutionAction(
  sessionId: string,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomRevealPuzzleSolution(g.sessionId, g.auth.userId, g.auth.userRole, expectedVersion);
}

export async function mutateClassroomNextPuzzleAction(
  sessionId: string,
  puzzle: CanonicalPuzzleState,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomNextPuzzle(g.sessionId, g.auth.userId, g.auth.userRole, puzzle, expectedVersion);
}

export async function mutateClassroomSubmitPuzzleResultAction(
  sessionId: string,
  puzzleId: string,
  solved: boolean,
  attempts: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomSubmitPuzzleResult(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    puzzleId,
    solved,
    attempts
  );
}

export async function mutateClassroomLoadGameAction(
  sessionId: string,
  pgnText: string,
  gameTitle?: string,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomLoadGame(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    pgnText,
    gameTitle,
    expectedVersion
  );
}

export async function mutateClassroomLoadCurriculumAction(
  sessionId: string,
  curriculum: CanonicalCurriculumState,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomLoadCurriculum(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    curriculum,
    expectedVersion
  );
}

export async function mutateClassroomNavigateMoveAction(
  sessionId: string,
  targetMoveIndex: number,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomNavigateMove(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    targetMoveIndex,
    expectedVersion
  );
}

export async function mutateClassroomSetDrawingAction(
  sessionId: string,
  arrows: BoardArrow[],
  highlights: BoardHighlight[],
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomSetDrawing(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    arrows,
    highlights,
    expectedVersion
  );
}

export async function mutateClassroomStartQuizAction(
  sessionId: string,
  question: string,
  options: string[],
  correctIndex: number,
  explanation: string,
  expectedVersion?: number,
  mutationId?: string
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;

  if (mutationId) {
    const cached = await checkProcessedMutation(mutationId);
    if (cached) return cached;
  }

  const res = await mutateClassroomStartQuiz(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    question,
    options,
    correctIndex,
    explanation,
    expectedVersion
  );

  if (mutationId && res.success) {
    await recordProcessedMutation(mutationId, res, g.sessionId, 'start_quiz');
  }
  return res;
}

export async function mutateClassroomCloseQuizAction(
  sessionId: string,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomCloseQuiz(g.sessionId, g.auth.userId, g.auth.userRole, expectedVersion);
}

export async function mutateClassroomRevealQuizAction(
  sessionId: string,
  expectedVersion?: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomRevealQuiz(g.sessionId, g.auth.userId, g.auth.userRole, expectedVersion);
}

export async function mutateClassroomSubmitQuizAnswerAction(
  sessionId: string,
  quizId: string,
  selectedOptionIndex: number
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomSubmitQuizAnswer(
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    quizId,
    selectedOptionIndex
  );
}

export async function mutateClassroomSubmitResponseAction(
  sessionId: string,
  classId: string,
  prompt: string,
  response: string
) {
  const user = await getCurrentUser();
  if (!user) return { success: false, error: 'Unauthorized' };
  const g = await guard({ sessionId, classId });
  if (!g.ok) return g.result;
  const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Student';
  return mutateClassroomSubmitResponse(
    g.sessionId,
    g.classId,
    user.id,
    userName,
    prompt,
    response
  );
}

export async function mutateClassroomSendChatAction(
  classId: string,
  sessionId: string,
  message: string,
  isPrivate = false,
  recipientId?: string,
  clientMessageId?: string
) {
  const user = await getCurrentUser();
  if (!user) return { success: false, error: 'Unauthorized' };
  const g = await guard({ sessionId, classId });
  if (!g.ok) return g.result;
  const senderName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Participant';

  return mutateClassroomSendChat(
    g.classId,
    g.sessionId,
    g.auth.userId,
    senderName,
    g.auth.userRole,
    message,
    isPrivate,
    recipientId,
    clientMessageId
  );
}

export async function mutateClassroomCreateBookmarkAction(
  classId: string,
  sessionId: string,
  fen: string,
  moveIndex: number,
  note: string
) {
  const g = await guard({ sessionId, classId });
  if (!g.ok) return g.result;
  return mutateClassroomCreateBookmark(
    g.classId,
    g.sessionId,
    g.auth.userId,
    fen,
    moveIndex,
    note
  );
}

export async function mutateClassroomRaiseHandAction(
  sessionId: string,
  raised: boolean
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  return mutateClassroomRaiseHand(g.sessionId, g.auth.userId, raised);
}

export async function mutateClassroomLowerStudentHandAction(
  sessionId: string,
  targetStudentId: string
) {
  const g = await guard({ sessionId });
  if (!g.ok) return g.result;
  if (g.auth.userRole !== 'coach' && g.auth.userRole !== 'admin') {
    return { success: false, error: 'Only coach or admin can lower student hands.' };
  }
  return mutateClassroomRaiseHand(g.sessionId, targetStudentId, false);
}


export async function endClassroomSessionAction(
  classId: string,
  sessionId: string,
  attendanceRecords?: Array<{ studentProfileId: string; status: 'PRESENT' | 'ABSENT' | 'LATE' | 'LEFT_EARLY' | 'EXCUSED'; feedback?: string }>,
  mutationId?: string,
  reviewNotes?: string,
  actualDurationMinutes?: number,
  recordingUrl?: string,
  homeworkChapterId?: string
) {
  // SECURITY: authenticate and authorize before consulting the idempotency cache, so a
  // known mutation id can never return a cached result to an unauthorized caller.
  const g = await guard({ sessionId, classId });
  if (!g.ok) return g.result;

  if (mutationId) {
    const cached = await checkProcessedMutation(mutationId);
    if (cached) return cached;
  }

  const res = await endClassroomSession(
    g.classId,
    g.sessionId,
    g.auth.userId,
    g.auth.userRole,
    attendanceRecords,
    reviewNotes,
    actualDurationMinutes,
    recordingUrl,
    homeworkChapterId
  );
  if (mutationId && res.success) {
    await recordProcessedMutation(mutationId, res, g.sessionId, 'end_class');
  }
  return res;
}

export async function getClassroomChatHistoryAction(classId: string) {
  // SECURITY: only the class's coach, enrolled students and admins may read its chat.
  const g = await guard({ classId });
  if (!g.ok) return g.result;
  try {
    const admin = createSupabaseAdmin();
    const { data, error } = await admin
      .from('classroom_chat')
      .select('*')
      .eq('class_id', g.classId)
      .order('created_at', { ascending: true })
      .limit(150);

    if (error) throw error;

    // SECURITY: students only ever receive private messages they sent or were sent.
    // Coaches/admins of the class see the whole conversation.
    const messages = (data || [])
      .map((row: any) => parseChatRow(row, g.sessionId))
      .filter((m: ChatMessage) => {
        if (!m.isPrivate) return true;
        if (g.auth.userRole !== 'student') return true;
        return m.senderId === g.auth.userId || m.recipientId === g.auth.userId;
      });

    return { success: true, messages };
  } catch (err: any) {
    console.warn('[getClassroomChatHistoryAction Error]', err);
    return { success: false, error: err?.message || 'Failed to load chat history' };
  }
}
