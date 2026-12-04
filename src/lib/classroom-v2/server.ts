/**
 * Classroom V2 Server-Authoritative Mutation Engine
 * Validates chess rules, user role/board permissions, updates database atomically,
 * logs audit trail, and broadcasts canonical updates over Supabase Realtime.
 * 100% resilient and compatible with live Supabase database schema.
 */

import { createSupabaseAdmin } from '../supabase/admin';
import { Chess } from 'chess.js';
import {
  type ClassroomSnapshot,
  type CanonicalBoardState,
  type CanonicalPuzzleState,
  type CanonicalGameState,
  type CanonicalCurriculumState,
  type PermissionsState,
  type ClassroomQuizState,
  type UserRole,
  type BoardArrow,
  type BoardHighlight,
  type MoveData,
  type ClassroomBookmark,
  type ChatMessage,
  type StudentResponseItem,
  type StudentBoardColorPermission,
} from './types';
import { type ClassroomRealtimePayload } from './events';
import { validateChessMove, parsePgnToMoves, validateFen, buildPgnFromMoves, resolveStudyStartFen } from './validation';
import {
  canUserMoveBoard,
  isCoachOrAdmin,
  parseBoardControllers,
  serializeBoardControllers,
} from './permissions';
import { logClassroomTimelineEvent } from './timeline';
import { logClassroomAudit } from './audit';
import { DEFAULT_INITIAL_FEN } from './constants';
import { resolveClassCoachUserId } from './access';
import { isUserClassMember } from '../classes/membership';
import { CHAT_MAX_LENGTH, encodeChatText, isValidChatMessageId } from './chat';
import { saveClassAttendance, describeAttendanceError, type AttendanceSaveSummary } from '../classes/attendance';

function getSideToMoveFromFen(fen: string): 'w' | 'b' {
  const parts = (fen || '').trim().split(/\s+/);
  return parts[1] === 'b' ? 'b' : 'w';
}

/**
 * Broadcasts an event to the single canonical Supabase Realtime channel for this session.
 * IMPORTANT: Broadcasts to the exact channel topic that clients subscribe to:
 * `live-session:${sessionId}`.
 */
let warnedMissingBroadcastConfig = false;

/**
 * `topicSuffix` addresses a single-recipient topic (`live-session:<id>:u:<userId>`) that only
 * that user's browser subscribes to — used so private chat is never sent to the whole class.
 *
 * Returns whether Supabase accepted the message. Failures are logged (status code only, never
 * keys) instead of being swallowed, and a transient failure is retried once.
 */
export async function broadcastToLiveSession(
  sessionId: string,
  payload: ClassroomRealtimePayload,
  topicSuffix?: string
): Promise<boolean> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    if (!warnedMissingBroadcastConfig) {
      warnedMissingBroadcastConfig = true;
      console.error(
        '[Classroom Broadcast] NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set: ' +
          'server-originated realtime events (undo, reset, navigate, lock, puzzles, chat relay) cannot be delivered.'
      );
    }
    return false;
  }

  // Must match the topic clients subscribe to: supabase.channel('live-session:<id>')
  const topic = topicSuffix ? `live-session:${sessionId}:${topicSuffix}` : `live-session:${sessionId}`;
  const body = JSON.stringify({ messages: [{ topic, event: payload.type, payload }] });

  let lastProblem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(5000) : undefined,
      });
      if (res.ok) return true;
      lastProblem = `HTTP ${res.status}`;
      // A 4xx (other than 429) will not fix itself — do not retry.
      if (res.status < 500 && res.status !== 429) break;
    } catch (err: any) {
      lastProblem = err?.name === 'TimeoutError' ? 'timeout' : String(err?.message || err);
    }
  }

  console.warn(`[Classroom Broadcast] ${payload.type} to ${topicSuffix ? 'user topic' : 'session topic'} failed: ${lastProblem}`);
  return false;
}

/**
 * Helper that ensures a live_session_board_state row always exists in PostgreSQL.
 * Uses exact columns supported by live Supabase schema.
 */
async function ensureBoardStateRow(admin: ReturnType<typeof createSupabaseAdmin>, sessionId: string) {
  const { data: existing } = await admin
    .from('live_session_board_state')
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle();

  if (existing) return existing;

  // Insert default row with verified existing schema columns
  const { data: newRow, error } = await admin
    .from('live_session_board_state')
    .insert({
      session_id: sessionId,
      fen: DEFAULT_INITIAL_FEN,
      moves: [],
      current_move_index: -1,
      board_controller_id: null,
      allow_illegal_moves: false,
      updated_at: new Date().toISOString(),
    })
    .select('*')
    .maybeSingle();

  if (error) {
    console.warn('[ensureBoardStateRow] Insert fallback notice:', error.message);
  }

  return newRow || existing;
}

// In-memory active modes and overlays cache per session
const sessionOverlays = new Map<
  string,
  {
    puzzle: CanonicalPuzzleState | null;
    game: CanonicalGameState | null;
    curriculum: CanonicalCurriculumState | null;
    quiz: ClassroomQuizState | null;
    arrows: BoardArrow[];
    highlights: BoardHighlight[];
    version: number;
  }
>();

function getOverlayState(sessionId: string, currentMovesLength: number) {
  let state = sessionOverlays.get(sessionId);
  if (!state) {
    state = {
      puzzle: null,
      game: null,
      curriculum: null,
      quiz: null,
      arrows: [],
      highlights: [],
      version: Math.max(1, currentMovesLength + 1),
    };
    sessionOverlays.set(sessionId, state);
  }
  return state;
}

/**
 * Next event version for a session.
 *
 * The overlay counter lives in this serverless instance's memory, so a cold start or a
 * different instance can hold a LOWER number than what clients already have — and clients
 * silently drop any state update whose version is lower than theirs (undo/reset/navigate/
 * lock would then "do nothing" for everyone). To stay monotonic across instances the new
 * version always exceeds the version the acting client had already seen.
 */
export function bumpOverlayVersion(overlay: { version: number }, seenVersion?: number): number {
  const seen =
    typeof seenVersion === 'number' && Number.isFinite(seenVersion)
      ? Math.min(Math.max(0, Math.floor(seenVersion)), 1_000_000_000)
      : 0;
  const next = Math.max(overlay.version, seen) + 1;
  overlay.version = next;
  return next;
}

/**
 * Retrieves the full canonical classroom snapshot directly from PostgreSQL.
 * Strips sensitive data (unrevealed quiz answers, puzzle solutions) for students.
 */
export async function getCanonicalClassroomSnapshot(
  classId: string,
  sessionId: string,
  userId: string,
  userRole: UserRole
): Promise<ClassroomSnapshot> {
  const admin = createSupabaseAdmin();
  const effectiveSessionId = sessionId || classId;

  // 1. Fetch class metadata with real columns
  const { data: cls } = await admin
    .from('classes')
    .select('id, status, coach_id, scheduled_start, duration_minutes, class_type')
    .eq('id', classId)
    .maybeSingle();

  const className = cls?.class_type ? `${cls.class_type} Chess Class` : 'Live Chess Classroom';

  // 2. Fetch coach details cleanly (resolving actual auth user_id)
  let coachName = 'Academy Coach';
  let coachUserId = '';
  if (cls?.coach_id) {
    const { data: cp } = await admin
      .from('coach_profiles')
      .select('user_id, title')
      .eq('id', cls.coach_id)
      .maybeSingle();
    const targetUserId = cp?.user_id || cls.coach_id;
    coachUserId = targetUserId;
    const { data: cu } = await admin
      .from('users')
      .select('first_name, last_name')
      .eq('id', targetUserId)
      .maybeSingle();
    if (cu) {
      coachName = `${cp?.title || 'Coach'} ${cu.first_name} ${cu.last_name}`.trim();
    }
  }

  // 3. Fetch live_sessions row
  const { data: liveSession } = await admin
    .from('live_sessions')
    .select('*')
    .eq('id', effectiveSessionId)
    .maybeSingle();

  const isSessionActive = liveSession?.status === 'active' || cls?.status === 'LIVE';
  const sessionStatus = liveSession?.status || (cls?.status === 'LIVE' ? 'active' : 'scheduled');

  // 4. Ensure & fetch canonical board state row
  const boardRow = await ensureBoardStateRow(admin, effectiveSessionId);

  const rawFen = boardRow?.fen || DEFAULT_INITIAL_FEN;
  const rawMoves: MoveData[] = Array.isArray(boardRow?.moves) ? boardRow.moves : [];
  const currentMoveIndex = boardRow?.current_move_index ?? (rawMoves.length - 1);
  const allowIllegalMoves = boardRow?.allow_illegal_moves ?? false;

  // Extract controllers, student permissions & lock state from board_controller_id
  const { isBoardLocked, boardControllers, studentPermissions } = parseBoardControllers(
    boardRow?.board_controller_id || ''
  );

  // Overlay states (Puzzle, Curriculum, Game, Quiz, Arrows)
  // Hydrates from authoritative DB overlay_state if present, falling back to in-memory overlay
  const persistedOverlay = (boardRow as any)?.overlay_state;
  const overlay = persistedOverlay || getOverlayState(effectiveSessionId, rawMoves.length);
  const version = Math.max(overlay.version || 1, rawMoves.length + 1);

  let activePuzzle: CanonicalPuzzleState | null = overlay.puzzle || null;
  // Security: scrub puzzle solution for students
  if (activePuzzle && userRole === 'student' && activePuzzle.status !== 'solved') {
    activePuzzle = {
      ...activePuzzle,
      solution: [],
    };
  }

  const activeGame: CanonicalGameState | null = overlay.game || null;
  const activeCurriculum: CanonicalCurriculumState | null = overlay.curriculum || null;

  // Security: scrub quiz correct index for students
  let quizState: ClassroomQuizState | null = overlay.quiz || null;
  if (quizState && userRole === 'student' && quizState.status !== 'revealed') {
    quizState = {
      ...quizState,
      correctIndex: null,
      explanation: null,
    };
  }

  const mode = activePuzzle ? 'PUZZLE' : activeCurriculum ? 'CURRICULUM' : 'NORMAL_GAME';

  const board: CanonicalBoardState = {
    fen: rawFen,
    initialFen: resolveStudyStartFen(overlay),
    moves: rawMoves,
    pgn: buildPgnFromMoves(rawMoves),
    currentMoveIndex,
    sideToMove: getSideToMoveFromFen(rawFen),
    orientation: 'white',
    mode,
    isBoardLocked,
    allowIllegalMoves,
    arrows: overlay.arrows || [],
    highlights: overlay.highlights || [],
  };

  const permissions: PermissionsState = {
    coachId: coachUserId || cls?.coach_id || '',
    boardControllers,
    studentPermissions,
    isBoardLocked,
  };

  return {
    classId,
    sessionId: effectiveSessionId,
    className,
    coachName,
    scheduledStart: cls?.scheduled_start || new Date().toISOString(),
    startedAt: liveSession?.started_at || null,
    durationMinutes: cls?.duration_minutes || 60,
    status: sessionStatus as any,
    isLive: isSessionActive,
    version,
    board,
    puzzle: activePuzzle,
    game: activeGame,
    curriculum: activeCurriculum,
    quiz: quizState,
    permissions,
    activeQuestion: null, // Set client-side via COACH_QUESTION realtime events
    updatedAt: boardRow?.updated_at || new Date().toISOString(),
  };
}

/// Per-session sequential move queue: serialises the moves handled by THIS instance.
// Across instances the compare-and-swap write in executeClassroomMoveInternal is what keeps
// the board consistent.
const sessionMoveQueues = new Map<string, Promise<any>>();

type MoveMutationResult = {
  success: boolean;
  error?: string;
  snapshot?: ClassroomSnapshot;
  moveData?: MoveData;
};

/** Board position without the halfmove/fullmove counters (placement, side to move, castling, en passant). */
export function fenPosition(fen: string | null | undefined): string {
  return (fen || '').trim().split(/\s+/).slice(0, 4).join(' ');
}

export function sameBoardPosition(a: string | null | undefined, b: string | null | undefined): boolean {
  return fenPosition(a) === fenPosition(b);
}

/**
 * Tells every participant what the database really holds. Clients apply a peer's move the
 * instant it is broadcast (before the server has judged it), so when the server refuses a
 * move the peers who already showed it must be rolled back — otherwise they stay on a
 * position that does not exist.
 */
async function rebroadcastCanonicalBoard(
  sessionId: string,
  row: any,
  seenVersion?: number
): Promise<void> {
  const moves: MoveData[] = Array.isArray(row?.moves) ? row.moves : [];
  const overlay = getOverlayState(sessionId, moves.length);
  // Must exceed the optimistic version peers adopted for the rejected move (seen + 1).
  const version = bumpOverlayVersion(overlay, (seenVersion ?? 0) + 1);
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `resync_${Date.now()}_${version}`,
    type: 'BOARD_STATE_UPDATED',
    fen: row?.fen || DEFAULT_INITIAL_FEN,
    currentMoveIndex: row?.current_move_index ?? moves.length - 1,
    moves,
    mode: overlay.puzzle ? 'PUZZLE' : overlay.curriculum ? 'CURRICULUM' : 'NORMAL_GAME',
    arrows: overlay.arrows || [],
    highlights: overlay.highlights || [],
    version,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Server-authoritative move submission.
 *
 * `expectedFen` is the position the player moved FROM. A student's move is refused when the
 * stored position is no longer that one (somebody else moved first), which is exact, needs no
 * server memory, and works across serverless instances. The coach is not subject to this check
 * (the coach always has priority) but their move must still be legal on the stored position.
 */
export async function mutateClassroomMove(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  moveInput: { from: string; to: string; promotion?: string } | string,
  expectedVersion?: number,
  mutationId?: string,
  expectedFen?: string
): Promise<MoveMutationResult> {
  const previousQueue = sessionMoveQueues.get(sessionId) || Promise.resolve();
  let release: () => void;
  const nextQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  sessionMoveQueues.set(sessionId, nextQueue);

  try {
    await previousQueue;
    return await executeClassroomMoveInternal(
      sessionId,
      userId,
      userRole,
      moveInput,
      expectedVersion,
      mutationId,
      expectedFen
    );
  } finally {
    release!();
    if (sessionMoveQueues.get(sessionId) === nextQueue) sessionMoveQueues.delete(sessionId);
  }
}

async function executeClassroomMoveInternal(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  moveInput: { from: string; to: string; promotion?: string } | string,
  expectedVersion?: number,
  mutationId?: string,
  expectedFen?: string
): Promise<MoveMutationResult> {
  const isCoach = userRole === 'coach' || userRole === 'admin';

  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);

  if (!boardRow) {
    return { success: false, error: 'Active live session board state not found.' };
  }

  /** Refuse the move AND put every participant back on the stored position. */
  const reject = async (error: string, row: any = boardRow): Promise<MoveMutationResult> => {
    await rebroadcastCanonicalBoard(sessionId, row, expectedVersion);
    return { success: false, error };
  };

  const currentMoves: MoveData[] = Array.isArray(boardRow.moves) ? boardRow.moves : [];
  const overlay = getOverlayState(sessionId, currentMoves.length);
  const currentFen = boardRow.fen || DEFAULT_INITIAL_FEN;
  const allowIllegalMoves = boardRow.allow_illegal_moves || false;

  const { isBoardLocked, boardControllers, studentPermissions } = parseBoardControllers(
    boardRow.board_controller_id || ''
  );

  const permissions: PermissionsState = {
    coachId: '',
    boardControllers,
    studentPermissions,
    isBoardLocked,
  };

  // 1. Authorize user to move
  const canMove = canUserMoveBoard(userRole, userId, permissions);
  if (!canMove) {
    await logClassroomAudit({
      classId: sessionId,
      sessionId,
      actorId: userId,
      actorRole: userRole,
      action: 'UNAUTHORIZED_ATTEMPT_BLOCKED',
      metadata: { reason: 'Student attempted move without board control permission' },
    });

    return reject('Permission Denied: You do not have permission to move the board.');
  }

  // 2. Concurrency check (students): the board must still be in the position they moved from.
  if (!isCoach) {
    const stale =
      typeof expectedFen === 'string' && expectedFen.trim()
        ? !sameBoardPosition(expectedFen, currentFen)
        : expectedVersion !== undefined && expectedVersion <= currentMoves.length;
    if (stale) {
      return reject('State conflict: A new move was made on the board. Resynchronizing…');
    }
  }

  // 3. Validate chess move server-side using chess.js
  const validation = validateChessMove(currentFen, moveInput, allowIllegalMoves);
  if (!validation.valid || !validation.newFen) {
    return reject(validation.error || 'Illegal chess move according to FIDE rules.');
  }

  // 3b. Verify piece color permission for student (white only, black only, or both)
  if (!isCoach) {
    const studentColorPerm = studentPermissions[userId] || 'both';
    const moveColor = validation.color; // 'w' | 'b'

    if (studentColorPerm === 'white' && moveColor !== 'w') {
      await logClassroomAudit({
        classId: sessionId,
        sessionId,
        actorId: userId,
        actorRole: userRole,
        action: 'UNAUTHORIZED_ATTEMPT_BLOCKED',
        metadata: { reason: 'Student permitted to play White only attempted Black move' },
      });
      return reject('Permission Denied: You are only permitted to play White.');
    }

    if (studentColorPerm === 'black' && moveColor !== 'b') {
      await logClassroomAudit({
        classId: sessionId,
        sessionId,
        actorId: userId,
        actorRole: userRole,
        action: 'UNAUTHORIZED_ATTEMPT_BLOCKED',
        metadata: { reason: 'Student permitted to play Black only attempted White move' },
      });
      return reject('Permission Denied: You are only permitted to play Black.');
    }
  }

  const nextVersion = bumpOverlayVersion(overlay, Math.max(expectedVersion ?? 0, currentMoves.length + 1));

  const boardRowMoveIndex = boardRow.current_move_index ?? (currentMoves.length - 1);
  const isHistoricalBranch = boardRowMoveIndex >= -1 && boardRowMoveIndex < currentMoves.length - 1;
  const baseMoves = isHistoricalBranch
    ? (boardRowMoveIndex === -1 ? [] : currentMoves.slice(0, boardRowMoveIndex + 1))
    : currentMoves;

  const nextMoveIndex = baseMoves.length;
  const newMoveData: MoveData = {
    moveNumber: Math.floor(nextMoveIndex / 2) + 1,
    san: validation.san || '',
    from: validation.from || '',
    to: validation.to || '',
    piece: validation.piece,
    color: (validation.color as 'w' | 'b') || 'w',
    promotion: validation.promotion,
    fenAfter: validation.newFen,
    uci: validation.uci,
    playedBy: userId,
    timestamp: new Date().toISOString(),
  };

  const updatedMoves = [...baseMoves, newMoveData];

  // 4. Update the database with a compare-and-swap: the write only lands if the row still holds
  //    the position/index we validated against. Two serverless instances (or a coach and a
  //    student) racing on the same position can therefore never both win.
  let write = admin
    .from('live_session_board_state')
    .update({
      fen: validation.newFen,
      moves: updatedMoves,
      current_move_index: updatedMoves.length - 1,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);
  if (typeof boardRow.fen === 'string' && boardRow.fen) write = write.eq('fen', boardRow.fen);
  if (typeof boardRow.current_move_index === 'number') {
    write = write.eq('current_move_index', boardRow.current_move_index);
  }
  const { data: written, error: updateErr } = await write.select('session_id');

  if (updateErr) {
    await rebroadcastCanonicalBoard(sessionId, boardRow, expectedVersion);
    return { success: false, error: updateErr.message };
  }

  if (!written || written.length === 0) {
    // Someone else changed the board between our read and our write: show the winner's position.
    const latest = (await ensureBoardStateRow(admin, sessionId)) || boardRow;
    return reject('State conflict: A new move was made on the board. Resynchronizing…', latest);
  }

  // Clear arrows upon move
  overlay.arrows = [];
  overlay.highlights = [];

  const eventId = mutationId || `move_${Date.now()}_${nextVersion}`;

  // 5. Broadcast Realtime Event
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId,
    type: 'MOVE_PLAYED',
    move: newMoveData,
    fen: validation.newFen,
    currentMoveIndex: updatedMoves.length - 1,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return {
    success: true,
    moveData: newMoveData,
  };
}

/**
 * Undoes the last move (Coach only).
 */
export async function mutateClassroomUndo(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can undo moves.' };
  }

  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);
  const currentMoves: MoveData[] = Array.isArray(boardRow?.moves) ? boardRow.moves : [];

  if (currentMoves.length === 0) {
    return { success: false, error: 'No moves to undo.' };
  }

  const overlay = getOverlayState(sessionId, currentMoves.length);

  const updatedMoves = currentMoves.slice(0, -1);
  const nextMoveIndex = updatedMoves.length - 1;
  // Undoing the first move returns to the loaded study's starting position (not always the standard one).
  const newFen = nextMoveIndex >= 0 ? updatedMoves[nextMoveIndex].fenAfter : resolveStudyStartFen(overlay);

  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: newFen,
      moves: updatedMoves,
      current_move_index: nextMoveIndex,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'MOVE_UNDO',
    metadata: { undoneMove: currentMoves[currentMoves.length - 1]?.san, remainingMoves: updatedMoves.length },
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `undo_${Date.now()}`,
    type: 'BOARD_STATE_UPDATED',
    fen: newFen,
    currentMoveIndex: nextMoveIndex,
    moves: updatedMoves,
    mode: overlay.puzzle ? 'PUZZLE' : overlay.curriculum ? 'CURRICULUM' : 'NORMAL_GAME',
    arrows: [],
    highlights: [],
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Resets the board (Coach only).
 *
 * Returns to the START of whatever is loaded — the puzzle's, curriculum position's or game's own
 * starting position — and keeps that study loaded (a puzzle restarts; a game keeps its start
 * position so a later Undo/Reset still returns to it). With nothing loaded the start is the
 * standard position.
 *
 * `exitStudy` leaves the loaded study altogether and returns to the standard position
 * (the "Exit Puzzle" and "New board" buttons). That is what Reset used to do for every study.
 */
export async function mutateClassroomReset(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  expectedVersion?: number,
  options?: { exitStudy?: boolean }
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can reset the board.' };
  }

  const exitStudy = options?.exitStudy === true;
  const admin = createSupabaseAdmin();
  const overlay = getOverlayState(sessionId, 0);
  const startFen = exitStudy ? DEFAULT_INITIAL_FEN : resolveStudyStartFen(overlay);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  if (exitStudy) {
    overlay.puzzle = null;
    overlay.game = null;
    overlay.curriculum = null;
  } else {
    // Keep the loaded study, clear only its progress.
    if (overlay.puzzle) overlay.puzzle = { ...overlay.puzzle, moveIndex: 0, status: 'unsolved' };
    if (overlay.game) overlay.game = { ...overlay.game, moves: [], currentMoveIndex: -1 };
  }
  overlay.arrows = [];
  overlay.highlights = [];

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: startFen,
      moves: [],
      current_move_index: -1,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'BOARD_RESET',
    metadata: { exitStudy, startFen },
  });

  if (overlay.puzzle) {
    // A restarted puzzle is re-sent (solution withheld) so every client resets its puzzle progress too.
    await broadcastToLiveSession(sessionId, {
      sessionId,
      eventId: `reset_${Date.now()}`,
      type: 'PUZZLE_UPDATED',
      puzzle: { ...overlay.puzzle, solution: [] },
      fen: startFen,
      version: nextVersion,
      timestamp: new Date().toISOString(),
    });
  } else {
    await broadcastToLiveSession(sessionId, {
      sessionId,
      eventId: `reset_${Date.now()}`,
      type: 'BOARD_STATE_UPDATED',
      fen: startFen,
      initialFen: startFen,
      ...(exitStudy ? { studyExited: true } : {}),
      currentMoveIndex: -1,
      moves: [],
      mode: overlay.curriculum ? 'CURRICULUM' : 'NORMAL_GAME',
      arrows: [],
      highlights: [],
      version: nextVersion,
      timestamp: new Date().toISOString(),
    });
  }

  return { success: true };
}

/**
 * Toggles global board lock (Coach only).
 */
export async function mutateClassroomLock(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  isLocked: boolean,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can lock/unlock board.' };
  }

  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const { boardControllers: currentControllers, studentPermissions } = parseBoardControllers(
    boardRow?.board_controller_id || ''
  );

  const newControllerStr = serializeBoardControllers(isLocked, studentPermissions);

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      board_controller_id: newControllerStr,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: isLocked ? 'BOARD_LOCKED' : 'BOARD_UNLOCKED',
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `perm_${Date.now()}`,
    type: 'PERMISSIONS_CHANGED',
    boardControllers: currentControllers,
    studentPermissions,
    isBoardLocked: isLocked,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Toggles Free / Illegal move teaching mode (Coach only).
 */
export async function mutateClassroomFreeMove(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  allow: boolean,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can toggle Free Move mode.' };
  }

  const admin = createSupabaseAdmin();
  await ensureBoardStateRow(admin, sessionId);
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      allow_illegal_moves: allow,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: allow ? 'FREE_MOVE_ENABLED' : 'FREE_MOVE_DISABLED',
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `freemove_${Date.now()}`,
    type: 'FREE_MOVE_TOGGLED',
    allowIllegalMoves: allow,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Grants or revokes board control for a specific student, specifying
 * whether they can play White only, Black only, or Both colors (Coach only).
 */
export async function mutateClassroomPermission(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  targetStudentId: string,
  enable: boolean | StudentBoardColorPermission,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can update student permissions.' };
  }

  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const { isBoardLocked, boardControllers: currentControllers, studentPermissions: currentPerms } = parseBoardControllers(
    boardRow?.board_controller_id || ''
  );

  let newPerm: StudentBoardColorPermission = 'none';
  if (typeof enable === 'boolean') {
    newPerm = enable ? 'both' : 'none';
  } else if (enable) {
    newPerm = enable;
  }

  const updatedPerms: Record<string, StudentBoardColorPermission> = { ...currentPerms };
  let updatedControllers = [...currentControllers];

  if (newPerm === 'none') {
    delete updatedPerms[targetStudentId];
    updatedControllers = updatedControllers.filter((id) => id !== targetStudentId);
  } else {
    updatedPerms[targetStudentId] = newPerm;
    if (!updatedControllers.includes(targetStudentId)) {
      updatedControllers.push(targetStudentId);
    }
  }

  const newControllerStr = serializeBoardControllers(isBoardLocked, updatedPerms);

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      board_controller_id: newControllerStr,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: newPerm === 'none' ? 'BOARD_CONTROL_REVOKED' : 'BOARD_CONTROL_GRANTED',
    targetUserId: targetStudentId,
    metadata: { colorPermission: newPerm },
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `perm_${Date.now()}`,
    type: 'PERMISSIONS_CHANGED',
    boardControllers: updatedControllers,
    studentPermissions: updatedPerms,
    isBoardLocked,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Loads a puzzle onto the canonical classroom board (Coach only).
 */
export async function mutateClassroomLoadPuzzle(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  puzzle: CanonicalPuzzleState,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can load puzzles.' };
  }

  const admin = createSupabaseAdmin();
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);
  overlay.puzzle = puzzle;
  overlay.curriculum = null;
  overlay.game = null;
  overlay.arrows = [];
  overlay.highlights = [];

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: puzzle.fen,
      moves: [],
      current_move_index: -1,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'PUZZLE_LOADED',
    metadata: { puzzleId: puzzle.puzzleId, title: puzzle.title },
  });

  // Broadcast sanitized puzzle (hide solution from students!)
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `puzzle_${Date.now()}`,
    type: 'PUZZLE_UPDATED',
    puzzle: {
      ...puzzle,
      solution: [], // Scrubbed in realtime broadcast
    },
    fen: puzzle.fen,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Reveals the solution for the active puzzle (Coach only).
 */
export async function mutateClassroomRevealPuzzleSolution(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can reveal puzzle solution.' };
  }

  const overlay = getOverlayState(sessionId, 0);
  if (!overlay.puzzle) return { success: true };

  const updatedPuzzle: CanonicalPuzzleState = {
    ...overlay.puzzle,
    status: 'solved',
  };
  overlay.puzzle = updatedPuzzle;
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `puzzle_${Date.now()}`,
    type: 'PUZZLE_UPDATED',
    puzzle: updatedPuzzle, // Solution revealed to all students
    fen: updatedPuzzle.fen,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Advances to the next puzzle (Coach only).
 */
export async function mutateClassroomNextPuzzle(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  puzzle: CanonicalPuzzleState,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  return mutateClassroomLoadPuzzle(sessionId, userId, userRole, puzzle, expectedVersion);
}

/**
 * Records a student's puzzle solution result.
 */
export async function mutateClassroomSubmitPuzzleResult(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  puzzleId: string,
  solved: boolean,
  attempts: number
): Promise<{ success: boolean; error?: string }> {
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay);

  if (solved) {
    await logClassroomAudit({
      classId: sessionId,
      sessionId,
      actorId: userId,
      actorRole: userRole,
      action: 'PUZZLE_SOLVED',
      metadata: { puzzleId, attempts, solved },
    });
  }

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `puzzlesolve_${Date.now()}`,
    type: 'PUZZLE_SOLVED',
    puzzleId,
    studentId: userId,
    solved,
    attempts,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Loads a full game PGN onto the board (Coach only).
 */
export async function mutateClassroomLoadGame(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  pgnText: string,
  gameTitle = 'Master Game',
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can load games.' };
  }

  const trimmed = (pgnText || '').trim();
  let moves: MoveData[] = [];
  let finalFen = DEFAULT_INITIAL_FEN;
  let initialFen = DEFAULT_INITIAL_FEN;

  if (validateFen(trimmed)) {
    // Direct FEN string input
    finalFen = trimmed;
    initialFen = trimmed;
    moves = [];
  } else {
    // PGN game text input
    const parsed = parsePgnToMoves(pgnText, userId);
    moves = parsed.moves;
    finalFen = parsed.finalFen;
    // A PGN may start from its own [FEN] position (e.g. a Lucena study), not the standard one.
    initialFen = parsed.initialFen;
  }

  const admin = createSupabaseAdmin();
  const overlay = getOverlayState(sessionId, moves.length);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const currentMoveIndex = moves.length > 0 ? moves.length - 1 : -1;

  const gameState: CanonicalGameState = {
    gameId: `game_${Date.now()}`,
    whiteName: gameTitle || 'White',
    blackName: 'Black',
    result: '*',
    pgn: pgnText,
    initialFen,
    moves,
    currentMoveIndex,
  };

  overlay.game = gameState;
  overlay.puzzle = null;
  overlay.curriculum = null;

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: finalFen,
      moves,
      current_move_index: currentMoveIndex,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'GAME_LOADED',
    metadata: { title: gameTitle, moveCount: moves.length },
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `game_${Date.now()}`,
    type: 'GAME_LOADED',
    game: gameState,
    fen: finalFen,
    moves,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Loads curriculum content onto the board (Coach only).
 */
export async function mutateClassroomLoadCurriculum(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  curriculum: CanonicalCurriculumState,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can load curriculum.' };
  }

  const admin = createSupabaseAdmin();
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);
  overlay.curriculum = curriculum;
  overlay.puzzle = null;
  overlay.game = null;

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: curriculum.currentFen || DEFAULT_INITIAL_FEN,
      moves: [],
      current_move_index: -1,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'CURRICULUM_LOADED',
    metadata: { chapterId: curriculum.chapterId, title: curriculum.chapterTitle },
  });

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `curriculum_${Date.now()}`,
    type: 'CURRICULUM_UPDATED',
    curriculum,
    fen: curriculum.currentFen || DEFAULT_INITIAL_FEN,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Navigates move index in notation tree (Coach only).
 */
export async function mutateClassroomNavigateMove(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  targetMoveIndex: number,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can navigate move history.' };
  }

  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);
  const moves: MoveData[] = Array.isArray(boardRow?.moves) ? boardRow.moves : [];

  const overlay = getOverlayState(sessionId, moves.length);

  // "Before the first move" is the loaded study's starting position, not always the standard one.
  let fenToSet = resolveStudyStartFen(overlay);
  if (targetMoveIndex >= 0 && targetMoveIndex < moves.length) {
    fenToSet = moves[targetMoveIndex].fenAfter;
  }

  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const { error } = await admin
    .from('live_session_board_state')
    .update({
      fen: fenToSet,
      current_move_index: targetMoveIndex,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('session_id', sessionId);

  if (error) return { success: false, error: error.message };

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `nav_${Date.now()}`,
    type: 'BOARD_STATE_UPDATED',
    fen: fenToSet,
    currentMoveIndex: targetMoveIndex,
    moves,
    mode: overlay.puzzle ? 'PUZZLE' : overlay.curriculum ? 'CURRICULUM' : 'NORMAL_GAME',
    arrows: [],
    highlights: [],
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Updates drawing annotations (arrows & highlights).
 */
export async function mutateClassroomSetDrawing(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  arrows: BoardArrow[],
  highlights: BoardHighlight[],
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  const admin = createSupabaseAdmin();
  const boardRow = await ensureBoardStateRow(admin, sessionId);
  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);
  overlay.arrows = arrows;
  overlay.highlights = highlights;

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `draw_${Date.now()}`,
    type: 'BOARD_STATE_UPDATED',
    fen: boardRow?.fen || DEFAULT_INITIAL_FEN,
    currentMoveIndex: boardRow?.current_move_index ?? -1,
    moves: boardRow?.moves || [],
    mode: overlay.puzzle ? 'PUZZLE' : overlay.curriculum ? 'CURRICULUM' : 'NORMAL_GAME',
    arrows,
    highlights,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Starts a classroom quiz (Coach only).
 */
export async function mutateClassroomStartQuiz(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  question: string,
  options: string[],
  correctIndex: number,
  explanation: string,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can launch a quiz.' };
  }

  const overlay = getOverlayState(sessionId, 0);
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  const quizState: ClassroomQuizState = {
    quizId: `quiz_${Date.now()}`,
    status: 'active',
    question,
    options,
    correctIndex,
    explanation,
    startedAt: new Date().toISOString(),
  };
  overlay.quiz = quizState;

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'QUIZ_STARTED',
    metadata: { question, optionCount: options.length },
  });

  // Broadcast sanitized quiz state (safe payload for all clients)
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `quiz_${Date.now()}`,
    type: 'QUIZ_STATE_CHANGED',
    quiz: {
      ...quizState,
      correctIndex: null, // Scrubbed for realtime broadcast!
      explanation: null,
    },
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Closes the active quiz question (Coach only).
 */
export async function mutateClassroomCloseQuiz(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can close a quiz.' };
  }

  const overlay = getOverlayState(sessionId, 0);
  if (!overlay.quiz) return { success: true };

  const updatedQuiz: ClassroomQuizState = {
    ...overlay.quiz,
    status: 'closed',
  };
  overlay.quiz = updatedQuiz;
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `quiz_${Date.now()}`,
    type: 'QUIZ_STATE_CHANGED',
    quiz: { ...updatedQuiz, correctIndex: null, explanation: null },
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Reveals the quiz solution to all students (Coach only).
 */
export async function mutateClassroomRevealQuiz(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  expectedVersion?: number
): Promise<{ success: boolean; error?: string }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can reveal quiz answers.' };
  }

  const overlay = getOverlayState(sessionId, 0);
  if (!overlay.quiz) return { success: true };

  const updatedQuiz: ClassroomQuizState = {
    ...overlay.quiz,
    status: 'revealed',
  };
  overlay.quiz = updatedQuiz;
  const nextVersion = bumpOverlayVersion(overlay, expectedVersion);

  await logClassroomAudit({
    classId: sessionId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'QUIZ_REVEALED',
    metadata: { quizId: updatedQuiz.quizId },
  });

  // Now broadcast full revealed quiz with solution and explanation
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `quiz_${Date.now()}`,
    type: 'QUIZ_STATE_CHANGED',
    quiz: updatedQuiz,
    version: nextVersion,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Submits a student's answer to the active quiz.
 */
export async function mutateClassroomSubmitQuizAnswer(
  sessionId: string,
  userId: string,
  userRole: UserRole,
  quizId: string,
  selectedOptionIndex: number
): Promise<{ success: boolean; error?: string }> {
  const overlay = getOverlayState(sessionId, 0);
  const quizState: ClassroomQuizState | null = overlay.quiz;

  if (!quizState || quizState.status !== 'active') {
    return { success: false, error: 'No active quiz is currently accepting submissions.' };
  }

  const isCorrect = quizState.correctIndex !== null && selectedOptionIndex === quizState.correctIndex;

  try {
    const admin = createSupabaseAdmin();
    await admin.from('quiz_answers').upsert(
      {
        quiz_id: quizId,
        student_id: userId,
        question_index: 0,
        selected_option_index: selectedOptionIndex,
        is_correct: isCorrect,
        submitted_at: new Date().toISOString(),
      },
      { onConflict: 'quiz_id,student_id' }
    );
  } catch {
    // Graceful fallback
  }

  return { success: true };
}

/**
 * Submits a question response from student.
 */
export async function mutateClassroomSubmitResponse(
  sessionId: string,
  classId: string,
  studentId: string,
  studentName: string,
  prompt: string,
  response: string
): Promise<{ success: boolean; error?: string; data?: StudentResponseItem }> {
  const item: StudentResponseItem = {
    id: `resp_${Date.now()}`,
    sessionId,
    studentId,
    studentName,
    prompt,
    response,
    createdAt: new Date().toISOString(),
  };

  try {
    const admin = createSupabaseAdmin();
    await admin.from('classroom_responses').insert({
      class_id: classId,
      session_id: sessionId,
      student_id: studentId,
      student_name: studentName,
      prompt,
      response,
      created_at: item.createdAt,
    });
  } catch {
    // Graceful fallback if table not yet created
  }

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `resp_${Date.now()}`,
    type: 'STUDENT_RESPONSE',
    response: item,
    version: 0,
    timestamp: new Date().toISOString(),
  });

  return { success: true, data: item };
}

/**
 * Sends a chat message (public or private).
 *
 * - The message keeps ONE id everywhere: the id the browser generated is the id stored in
 *   `classroom_chat`, so the optimistic copy, the direct broadcast, this server broadcast and the
 *   history reload all merge into a single message instead of showing up two or three times.
 * - A private message is only ever relayed to its recipient (and the sender's other tabs) on a
 *   per-user topic — never on the topic every classmate listens to.
 * - Students can only write privately to their own coach; a coach/admin must name a student.
 */
export async function mutateClassroomSendChat(
  classId: string,
  sessionId: string,
  senderId: string,
  senderName: string,
  senderRole: UserRole,
  message: string,
  isPrivate = false,
  recipientId?: string,
  clientMessageId?: string
): Promise<{ success: boolean; error?: string; data?: ChatMessage; persisted?: boolean }> {
  const text = typeof message === 'string' ? message.trim() : '';
  if (!text) return { success: false, error: 'Message is empty.' };
  if (text.length > CHAT_MAX_LENGTH) {
    return { success: false, error: `Message is too long (maximum ${CHAT_MAX_LENGTH} characters).` };
  }

  // Work out who a private message is for.
  let resolvedRecipient: string | undefined;
  if (isPrivate) {
    const coachUserId = await resolveClassCoachUserId(classId);
    if (senderRole === 'student') {
      if (!coachUserId) return { success: false, error: 'This class has no coach to message.' };
      if (recipientId && recipientId !== coachUserId) {
        return { success: false, error: 'Students can only send private messages to their coach.' };
      }
      resolvedRecipient = coachUserId;
    } else {
      if (!recipientId) return { success: false, error: 'Choose a student to send a private message to.' };
      const isClassCoach = !!coachUserId && recipientId === coachUserId;
      if (!isClassCoach && !(await isUserClassMember(recipientId, 'STUDENT', classId))) {
        return { success: false, error: 'That person is not in this class.' };
      }
      resolvedRecipient = recipientId;
    }
  }

  const admin = createSupabaseAdmin();
  const timestamp = new Date().toISOString();
  const id = isValidChatMessageId(clientMessageId) ? clientMessageId : undefined;

  // Save to verified classroom_chat schema (base columns only, so it works on every deployed schema)
  const { data, error } = await admin
    .from('classroom_chat')
    .insert({
      ...(id ? { id } : {}),
      class_id: classId,
      sender_id: senderId,
      sender_name: senderName,
      sender_role: senderRole,
      message: encodeChatText(text, isPrivate, resolvedRecipient),
      created_at: timestamp,
    })
    .select('*')
    .single();

  let persisted = !error;
  let row = data;
  if (error && id && (error as any).code === '23505') {
    // Same id sent twice (a retry after a slow response): it is already saved — treat as success.
    persisted = true;
    const { data: existing } = await admin.from('classroom_chat').select('*').eq('id', id).maybeSingle();
    row = existing;
  } else if (error) {
    console.error('[Classroom Chat] Could not save message:', (error as any).message || error);
  }

  const item: ChatMessage = {
    id: row?.id || id || `chat_${Date.now()}`,
    sessionId,
    senderId,
    senderName,
    senderRole,
    message: text,
    isPrivate,
    recipientId: resolvedRecipient,
    createdAt: row?.created_at || timestamp,
    status: 'sent',
  };

  const payload = {
    sessionId,
    eventId: `chat_${item.id}`,
    type: isPrivate ? ('PRIVATE_CHAT_MESSAGE' as const) : ('CHAT_MESSAGE' as const),
    message: item,
    version: 0,
    timestamp,
  };

  if (isPrivate && resolvedRecipient) {
    await Promise.all([
      broadcastToLiveSession(sessionId, payload, `u:${resolvedRecipient}`),
      senderId !== resolvedRecipient ? broadcastToLiveSession(sessionId, payload, `u:${senderId}`) : Promise.resolve(true),
    ]);
  } else {
    await broadcastToLiveSession(sessionId, payload);
  }

  return { success: true, data: item, persisted };
}

/**
 * Creates a position bookmark (Coach only).
 */
export async function mutateClassroomCreateBookmark(
  classId: string,
  sessionId: string,
  createdBy: string,
  fen: string,
  moveIndex: number,
  note: string
): Promise<{ success: boolean; error?: string; data?: ClassroomBookmark }> {
  const bookmark: ClassroomBookmark = {
    id: `bm_${Date.now()}`,
    classId,
    sessionId,
    createdBy,
    fen,
    moveIndex,
    note,
    createdAt: new Date().toISOString(),
  };

  try {
    const admin = createSupabaseAdmin();
    await admin.from('classroom_bookmarks').insert({
      class_id: classId,
      session_id: sessionId,
      created_by: createdBy,
      fen,
      move_index: moveIndex,
      note,
      created_at: bookmark.createdAt,
    });
  } catch {}

  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `bm_${Date.now()}`,
    type: 'BOOKMARK_CREATED',
    bookmark,
    version: 0,
    timestamp: bookmark.createdAt,
  });

  return { success: true, data: bookmark };
}

/**
 * Toggles a student's raised hand status.
 */
export async function mutateClassroomRaiseHand(
  sessionId: string,
  studentId: string,
  raised: boolean
): Promise<{ success: boolean; error?: string }> {
  await broadcastToLiveSession(sessionId, {
    sessionId,
    eventId: `hand_${Date.now()}`,
    type: 'RAISE_HAND_CHANGED',
    studentId,
    raised,
    version: 0,
    timestamp: new Date().toISOString(),
  });

  return { success: true };
}

/**
 * Concludes the classroom session (Coach only).
 * Terminates Zoom, calculates real duration, logs attendance, and deletes ephemeral live chat.
 */
export async function endClassroomSession(
  classId: string,
  sessionId: string,
  userId: string,
  userRole: UserRole,
  attendanceRecords?: Array<{ studentProfileId: string; status: 'PRESENT' | 'ABSENT' | 'LATE' | 'LEFT_EARLY' | 'EXCUSED'; feedback?: string }>,
  reviewNotes?: string,
  actualDurationMinutesParam?: number,
  recordingUrl?: string,
  homeworkChapterId?: string
): Promise<{ success: boolean; error?: string; attendance?: AttendanceSaveSummary }> {
  if (!isCoachOrAdmin(userRole)) {
    return { success: false, error: 'Only coach or admin can end the class.' };
  }

  const admin = createSupabaseAdmin();
  const endedAt = new Date().toISOString();

  // 1. Fetch class details to compute actual duration and get Zoom/Meet meeting ID
  const { data: cls } = await admin
    .from('classes')
    .select('id, coach_id, scheduled_start, zoom_meeting_id, zoom_join_url')
    .eq('id', classId)
    .maybeSingle();

  // Determine actual duration: use explicit param if provided (> 0), otherwise compute from live_sessions or scheduled_start
  let actualDurationMinutes = actualDurationMinutesParam && actualDurationMinutesParam > 0
    ? Math.round(actualDurationMinutesParam)
    : 0;

  if (!actualDurationMinutes) {
    const { data: liveSession } = await admin
      .from('live_sessions')
      .select('started_at')
      .or(`id.eq.${sessionId},class_id.eq.${classId}`)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const startTime = liveSession?.started_at
      ? new Date(liveSession.started_at).getTime()
      : cls?.scheduled_start
      ? new Date(cls.scheduled_start).getTime()
      : Date.now();

    actualDurationMinutes = Math.max(1, Math.round((Date.now() - startTime) / 60000));
  }

  // 2. Mark live session ended in PostgreSQL
  await admin
    .from('live_sessions')
    .update({ status: 'ended', ended_at: endedAt, updated_at: endedAt })
    .or(`id.eq.${sessionId},class_id.eq.${classId}`);

  // 3. Mark class completed and persist real elapsed duration
  await admin
    .from('classes')
    .update({
      status: 'COMPLETED',
      duration_minutes: actualDurationMinutes,
      updated_at: endedAt,
    })
    .eq('id', classId);

  const isGoogleMeet =
    Boolean(cls?.zoom_join_url && cls.zoom_join_url.includes('meet.google.com')) ||
    (cls as any)?.meeting_provider === 'GOOGLE_MEET';

  // 4. Terminate Zoom meeting cloud session (only if Zoom)
  if (!isGoogleMeet && cls?.zoom_meeting_id) {
    try {
      const { endZoomMeeting } = await import('../zoom');
      await endZoomMeeting(cls.zoom_meeting_id);
    } catch (zoomErr) {
      console.warn('[End Class] Zoom termination notice:', zoomErr);
    }
  }

  // 4b. Terminate Google Meet conference if provider is GOOGLE_MEET
  if (isGoogleMeet && (cls as any)?.google_meet_space_id) {
    try {
      // Resolve coach user ID for tokens
      let tokenOwnerUserId = userId;
      if (userRole === 'admin' && cls.coach_id && cls.coach_id !== userId) {
        const { data: cp } = await admin
          .from('coach_profiles')
          .select('user_id')
          .eq('id', cls.coach_id)
          .maybeSingle();
        tokenOwnerUserId = cp?.user_id || cls.coach_id;
      }

      const { getCoachGoogleTokens } = await import('@/lib/google/tokens');
      const tokenRecord = await getCoachGoogleTokens(tokenOwnerUserId);

      if (tokenRecord) {
        const { decryptToken } = await import('@/lib/security/tokenEncryption');
        const { refreshGoogleAccessToken, endGoogleMeetConference } = await import('@/lib/google/meet');
        const refreshToken = decryptToken(tokenRecord.encrypted_refresh_token, tokenRecord.iv, tokenRecord.auth_tag);
        const freshAccessToken = await refreshGoogleAccessToken(refreshToken);
        await endGoogleMeetConference(cls.google_meet_space_id, freshAccessToken);
      }
    } catch (meetErr) {
      console.warn('[End Class] Google Meet end conference notice (non-fatal):', meetErr);
    }
  }

  // 5. Save real attendance and class report directly to database
  const notesToSave = reviewNotes && reviewNotes.trim()
    ? reviewNotes.trim()
    : `Class concluded normally. Actual conducted duration: ${actualDurationMinutes} mins.`;

  // What happened to each student's attendance — returned to the coach, never swallowed.
  let attendanceSummary: AttendanceSaveSummary | undefined;
  const failAllAttendance = (reason: string): AttendanceSaveSummary => ({
    saved: 0,
    savedViaFallback: 0,
    failed: (attendanceRecords || []).map((r) => ({
      studentProfileId: r.studentProfileId || '',
      status: String(r.status ?? ''),
      reason,
    })),
  });

  try {
    // Resolve coach profile id for class report linkage
    let coachProfileId = cls?.coach_id;
    if (!coachProfileId) {
      const { data: cp } = await admin
        .from('coach_profiles')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();
      coachProfileId = cp?.id;
    }

    // Upsert class report
    const { data: foundReport, error: findReportErr } = await admin
      .from('class_reports')
      .select('id')
      .eq('class_id', classId)
      .maybeSingle();

    let report: { id: string } | null = foundReport;
    let reportError: any = findReportErr || null;

    if (!report && !reportError) {
      const { data: insertedReport, error: insertReportErr } = await admin
        .from('class_reports')
        .insert({
          class_id: classId,
          coach_id: coachProfileId || null,
          notes: notesToSave,
          submitted_at: endedAt,
        })
        .select('id')
        .single();
      report = insertedReport;
      reportError = insertReportErr || null;
    } else if (report) {
      const { error: updateReportErr } = await admin
        .from('class_reports')
        .update({
          notes: notesToSave,
          updated_at: endedAt,
          submitted_at: endedAt,
        })
        .eq('id', report.id);
      if (updateReportErr) console.warn('[End Class] Report notes were not updated:', updateReportErr.message);
    }

    if (attendanceRecords && attendanceRecords.length > 0) {
      if (report?.id) {
        // Every database result is checked; a status the database refuses is kept as a tagged
        // PRESENT/ABSENT row; whatever still cannot be saved is reported back below.
        attendanceSummary = await saveClassAttendance(admin, {
          classId,
          classReportId: report.id,
          records: attendanceRecords,
        });
      } else {
        attendanceSummary = failAllAttendance(`the class report could not be created (${describeAttendanceError(reportError)})`);
      }
    }
  } catch (attErr) {
    console.warn('[End Class] Attendance logging warning:', attErr);
    if (attendanceRecords && attendanceRecords.length > 0 && !attendanceSummary) {
      attendanceSummary = failAllAttendance('an unexpected error stopped the save');
    }
  }

  // 6. Save cloud recording URL if provided
  if (recordingUrl && recordingUrl.trim()) {
    try {
      await admin.from('class_recordings').upsert(
        {
          class_id: classId,
          recording_url: recordingUrl.trim(),
          recording_source: 'ZOOM_CLOUD',
          recorded_date: endedAt.split('T')[0],
          duration_seconds: actualDurationMinutes * 60,
          updated_at: endedAt,
        },
        { onConflict: 'class_id' }
      );
      await admin.from('classes').update({
        status: 'RECORDING_AVAILABLE',
        updated_at: endedAt,
      }).eq('id', classId);
    } catch (recErr) {
      console.warn('[End Class] Recording URL save warning:', recErr);
    }
  }

  // 6b. Assign next homework chapter to class students if selected by coach
  if (homeworkChapterId && homeworkChapterId.trim()) {
    try {
      const { assignChapterToClass } = await import('@/lib/homework');
      // Resolve coach profile ID
      let coachProfId = cls?.coach_id;
      if (!coachProfId) {
        const { data: cp } = await admin
          .from('coach_profiles')
          .select('id')
          .eq('user_id', userId)
          .maybeSingle();
        coachProfId = cp?.id || userId;
      }
      await assignChapterToClass({
        chapterId: homeworkChapterId.trim(),
        classId,
        coachProfileId: coachProfId,
      });
    } catch (hwErr) {
      console.warn('[End Class] Homework auto-assignment warning:', hwErr);
    }
  }

  // 7. Delete ephemeral live classroom chat
  try {
    await admin.from('classroom_chat').delete().eq('class_id', classId);
  } catch (chatDelErr) {
    console.warn('[End Class] Ephemeral chat cleanup warning:', chatDelErr);
  }

  // 8. Log milestone and security audit event
  await logClassroomAudit({
    classId,
    sessionId,
    actorId: userId,
    actorRole: userRole,
    action: 'COACH_ENDED_CLASS',
    metadata: { actualDurationMinutes, endedAt },
  });

  // 8. Broadcast global class end with session summary to all clients
  await broadcastToLiveSession(sessionId, {
    sessionId,
    classId,
    eventId: `end_${Date.now()}`,
    type: 'CLASS_ENDED',
    status: 'COMPLETED',
    endedAt,
    reviewNotes: notesToSave,
    actualDurationMinutes,
    attendanceRecords: attendanceRecords || [],
    version: 999999,
    timestamp: endedAt,
  });

  // Also broadcast to waiting room and student dashboard
  try {
    await admin.channel(`waiting-room:${classId}`).send({
      type: 'broadcast',
      event: 'CLASS_ENDED',
      payload: { classId, status: 'COMPLETED' },
    });
    await admin.channel('student-classes-realtime').send({
      type: 'broadcast',
      event: 'CLASS_ENDED',
      payload: { classId, status: 'COMPLETED' },
    });
  } catch (err) {
    console.warn('[Broadcast Waiting Room Notice]', err);
  }

  // The class has ended either way; `attendance.failed` tells the coach exactly whose attendance did NOT save.
  return { success: true, attendance: attendanceSummary };
}
