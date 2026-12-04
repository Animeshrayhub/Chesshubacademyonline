'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
  useMemo,
} from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseClient } from '@/lib/supabase/client';
import {
  type ClassroomSnapshot,
  type CanonicalBoardState,
  type CanonicalPuzzleState,
  type CanonicalGameState,
  type CanonicalCurriculumState,
  type ClassroomQuizState,
  type PermissionsState,
  type UserRole,
  type BoardArrow,
  type BoardHighlight,
  type MoveData,
  type ParticipantInfo,
  type ChatMessage,
  type StudentResponseItem,
  type ClassroomBookmark,
  type CoachQuestion,
  type PuzzleAttemptResult,
  type StudentBoardColorPermission,
} from '@/lib/classroom-v2/types';
import { classroomReducer } from '@/lib/classroom-v2/reducer';
import { DEFAULT_INITIAL_FEN } from '@/lib/classroom-v2/constants';
import { describeAttendanceFailures } from '@/lib/classes/attendance';
import { validateChessMove, parsePgnToMoves } from '@/lib/classroom-v2/validation';
import { evaluateIncomingMove } from '@/lib/classroom-v2/realtimeLogic';
import { isChatVisibleTo, mergeChatMessages, newChatMessageId } from '@/lib/classroom-v2/chat';
import {
  canUserMoveBoard,
  getUserAllowedColor,
  parseBoardControllers,
} from '@/lib/classroom-v2/permissions';
import { playChessSound } from '@/utils/chessAudio';
import {
  mutateClassroomMoveAction,
  mutateClassroomUndoAction,
  mutateClassroomResetAction,
  mutateClassroomLockAction,
  mutateClassroomFreeMoveAction,
  mutateClassroomPermissionAction,
  mutateClassroomLoadPuzzleAction,
  mutateClassroomRevealPuzzleSolutionAction,
  mutateClassroomNextPuzzleAction,
  mutateClassroomSubmitPuzzleResultAction,
  mutateClassroomLoadGameAction,
  mutateClassroomLoadCurriculumAction,
  mutateClassroomNavigateMoveAction,
  mutateClassroomSetDrawingAction,
  mutateClassroomStartQuizAction,
  mutateClassroomCloseQuizAction,
  mutateClassroomRevealQuizAction,
  mutateClassroomSubmitQuizAnswerAction,
  mutateClassroomSubmitResponseAction,
  mutateClassroomSendChatAction,
  mutateClassroomCreateBookmarkAction,
  mutateClassroomRaiseHandAction,
  mutateClassroomLowerStudentHandAction,
  getCanonicalClassroomSnapshotAction,
  getClassroomChatHistoryAction,
  endClassroomSessionAction,
} from '@/actions/classroom';

export interface ClassroomContextValue {
  snapshot: ClassroomSnapshot;
  isCoach: boolean;
  canMove: boolean;
  allowedColor: StudentBoardColorPermission;
  isBoardLocked: boolean;
  userId: string;
  userName: string;
  role: UserRole;
  connectionState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  participants: ParticipantInfo[];
  messages: ChatMessage[];
  responses: StudentResponseItem[];
  bookmarks: ClassroomBookmark[];
  hasRaisedHand: boolean;
  isCoachReconnecting: boolean;
  reactions: Array<{ id: string; emoji: string; userName: string }>;
  errorMessage: string | null;
  /** Set after End Class when some students' attendance could NOT be saved (names + reasons). */
  endClassWarning: string | null;
  clearError: () => void;
  /** Last puzzle attempt result (student-local, not broadcast to others) */
  puzzleAttemptResult: PuzzleAttemptResult | null;
  clearPuzzleAttemptResult: () => void;
  // Actions
  onMakeMove: (from: string, to: string, promotion?: string) => Promise<boolean>;
  onUndoMove: () => Promise<boolean>;
  /** No options: back to the loaded study's start. `exitStudy`: leave the study for a standard board. */
  onResetBoard: (options?: { exitStudy?: boolean }) => Promise<boolean>;
  onToggleBoardLock: (isLocked: boolean) => Promise<boolean>;
  onToggleFreeMove: (allow: boolean) => Promise<boolean>;
  onToggleStudentPermission: (studentId: string, enable: boolean | StudentBoardColorPermission) => Promise<boolean>;
  onLoadPuzzle: (puzzle: CanonicalPuzzleState) => Promise<boolean>;
  onRevealPuzzleSolution: () => Promise<boolean>;
  onNextPuzzle: (puzzle: CanonicalPuzzleState) => Promise<boolean>;
  onSubmitPuzzleResult: (puzzleId: string, solved: boolean, attempts: number) => Promise<boolean>;
  onLoadGame: (pgn: string, title?: string) => Promise<boolean>;
  onLoadCurriculum: (curriculum: CanonicalCurriculumState) => Promise<boolean>;
  onNavigateMove: (moveIndex: number) => Promise<boolean>;
  onSetDrawing: (arrows: BoardArrow[], highlights: BoardHighlight[]) => Promise<boolean>;
  onStartQuiz: (question: string, options: string[], correctIndex: number, explanation: string) => Promise<boolean>;
  onCloseQuiz: () => Promise<boolean>;
  onRevealQuiz: () => Promise<boolean>;
  onSubmitQuizAnswer: (quizId: string, selectedOptionIndex: number) => Promise<boolean>;
  onSubmitResponse: (prompt: string, response: string) => Promise<boolean>;
  /** Whether student responses are revealed to the class */
  areResponsesRevealed: boolean;
  onToggleRevealResponses: (reveal: boolean) => Promise<boolean>;
  onEvaluateResponse: (responseId: string, status: 'correct' | 'incorrect' | 'pending') => Promise<boolean>;
  onSendMessage: (message: string, isPrivate: boolean, recipientId?: string) => Promise<boolean>;
  /** Re-send a message whose delivery failed. */
  onRetryMessage: (messageId: string) => Promise<boolean>;
  onCreateBookmark: (fen: string, moveIndex: number, note: string) => Promise<boolean>;
  onToggleRaiseHand: (raised: boolean) => Promise<boolean>;
  onCoachLowerHand: (targetStudentId: string) => Promise<boolean>;
  onCoachLowerAllHands: () => Promise<boolean>;
  onSendReaction: (emoji: string) => Promise<boolean>;
  /** Coach broadcasts a question prompt to all students */
  onAskQuestion: (question: CoachQuestion) => Promise<boolean>;
  /** When enabled by coach, student drawings broadcast live to entire class */
  studentShowcaseMode: boolean;
  onToggleStudentShowcaseMode: (enabled: boolean) => void;
  onEndClass: (
    attendanceRecords?: any[],
    reviewNotes?: string,
    actualDurationMinutes?: number,
    recordingUrl?: string,
    homeworkChapterId?: string
  ) => Promise<boolean>;
}

const ClassroomContext = createContext<ClassroomContextValue | null>(null);

interface ClassroomStateProviderProps {
  initialSnapshot: ClassroomSnapshot;
  classId: string;
  sessionId: string;
  userId: string;
  userName: string;
  role: UserRole;
  students?: Array<{ studentProfileId: string; userId: string; firstName: string; lastName: string; email: string }>;
  coachName?: string;
  children: React.ReactNode;
}

export function ClassroomStateProvider({
  initialSnapshot,
  classId,
  sessionId,
  userId,
  userName,
  role,
  students = [],
  coachName = 'Academy Coach',
  children,
}: ClassroomStateProviderProps) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<ClassroomSnapshot>(initialSnapshot);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [responses, setResponses] = useState<StudentResponseItem[]>([]);
  const [areResponsesRevealed, setAreResponsesRevealed] = useState<boolean>(initialSnapshot.areResponsesRevealed || false);
  const areResponsesRevealedRef = useRef(initialSnapshot.areResponsesRevealed || false);
  useEffect(() => {
    areResponsesRevealedRef.current = areResponsesRevealed;
  }, [areResponsesRevealed]);
  const [bookmarks, setBookmarks] = useState<ClassroomBookmark[]>([]);
  const [reactions, setReactions] = useState<Array<{ id: string; emoji: string; userName: string }>>([]);
  const [hasRaisedHand, setHasRaisedHand] = useState(false);
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set([userId]));
  const [isAnyCoachOnline, setIsAnyCoachOnline] = useState(false);
  const [raisedHandUserIds, setRaisedHandUserIds] = useState<Set<string>>(new Set());
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'reconnecting' | 'disconnected'>('connecting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [endClassWarning, setEndClassWarning] = useState<string | null>(null);
  const [puzzleAttemptResult, setPuzzleAttemptResult] = useState<PuzzleAttemptResult | null>(null);
  const clearPuzzleAttemptResult = useCallback(() => setPuzzleAttemptResult(null), []);
  const [studentShowcaseMode, setStudentShowcaseMode] = useState(false);

  const isCoach = role === 'coach' || role === 'admin';
  const canMove = canUserMoveBoard(role, userId, snapshot.permissions) && connectionState !== 'disconnected';
  const allowedColor = getUserAllowedColor(role, userId, snapshot.permissions);
  const isBoardLocked = snapshot.permissions.isBoardLocked;

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const activeChannelRef = useRef<any>(null);

  // Synchronous mutation & version tracking refs (immune to React re-renders)
  const localVersionRef = useRef(initialSnapshot.version);
  const localCurrentMoveIndexRef = useRef(initialSnapshot.board.currentMoveIndex);
  const localFenRef = useRef(initialSnapshot.board.fen);
  const localMovesRef = useRef<MoveData[]>(initialSnapshot.board.moves);
  const moveQueueRef = useRef<Promise<any>>(Promise.resolve());
  const lastProcessedMoveIdRef = useRef<string | null>(null);
  const processedMoveIdsSet = useRef<Set<string>>(new Set());
  const lastActivityTimestampRef = useRef<number>(Date.now());

  // Moves this browser has applied optimistically but the server has not yet confirmed.
  const pendingMovesRef = useRef(0);

  // Mutable callback and prop refs to keep Realtime channel subscription stable
  const reconcileSnapshotRef = useRef<(opts?: { force?: boolean }) => Promise<void>>(() => Promise.resolve());
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const userNameRef = useRef(userName);
  userNameRef.current = userName;
  const roleRef = useRef(role);
  roleRef.current = role;
  const isCoachRef = useRef(isCoach);
  isCoachRef.current = isCoach;

  const clearError = useCallback(() => setErrorMessage(null), []);

  // ── Snapshot Reconciliation ───────────────────────────────────────────────
  const reconcileSnapshot = useCallback(async (opts?: { force?: boolean }) => {
    try {
      const res = await getCanonicalClassroomSnapshotAction(classId, sessionId);
      if (res.success && res.data) {
        // Update board if:
        // 1. Server version is ahead of local version, OR
        // 2. Server move index is at or ahead of local, OR
        // 3. FEN is different (e.g. coach reset board to initial FEN or navigated history)
        // ...unless this browser has moves the server has not confirmed yet: replacing the
        // board now would erase a move the player just made. (A rejected move passes `force`.)
        const hasUnconfirmedLocalMoves = pendingMovesRef.current > 0 && !opts?.force;
        const isServerAheadOrDifferent =
          !hasUnconfirmedLocalMoves &&
          (res.data.version > localVersionRef.current ||
            res.data.board.currentMoveIndex >= localCurrentMoveIndexRef.current ||
            res.data.board.fen !== localFenRef.current);

        if (isServerAheadOrDifferent) {
          localFenRef.current = res.data.board.fen;
          localMovesRef.current = res.data.board.moves;
          localCurrentMoveIndexRef.current = res.data.board.currentMoveIndex;
          localVersionRef.current = Math.max(localVersionRef.current, res.data.version);

          setSnapshot((prev) => ({
            ...res.data!,
            // These only ever arrive over realtime; the stored snapshot does not know about them.
            activeQuestion: prev.activeQuestion,
            areResponsesRevealed: prev.areResponsesRevealed,
            version: Math.max(prev.version, res.data!.version),
          }));
        } else {
          // Keep local board, but sync non-board properties (permissions, participants, etc.)
          setSnapshot((prev) => ({
            ...prev,
            permissions: res.data!.permissions,
            status: res.data!.status,
            version: Math.max(prev.version, res.data!.version),
          }));
        }
      }
    } catch (err) {
      console.warn('[Snapshot Reconcile Error]', err);
    }
  }, [classId, sessionId]);

  useEffect(() => {
    reconcileSnapshotRef.current = reconcileSnapshot;
  }, [reconcileSnapshot]);

  // ── Chat History (initial load, reconnect catch-up and fallback sync) ────
  const syncChatHistory = useCallback(async () => {
    if (!classId) return;
    try {
      const res: any = await getClassroomChatHistoryAction(classId);
      if (res?.success && Array.isArray(res.messages) && res.messages.length > 0) {
        setMessages((prev) => mergeChatMessages(prev, res.messages as ChatMessage[]));
      }
    } catch {
      /* the periodic sync will try again */
    }
  }, [classId]);
  const syncChatHistoryRef = useRef(syncChatHistory);
  syncChatHistoryRef.current = syncChatHistory;

  useEffect(() => {
    syncChatHistory();
  }, [syncChatHistory]);

  /** A chat message arriving over realtime (public topic or this user's private topic). */
  const handleIncomingChat = useCallback((payload: any) => {
    const msg: ChatMessage | undefined = payload?.message;
    if (!msg?.id) return;
    // Defence in depth: never show a private message that is not ours, even if one reaches the browser.
    if (!isChatVisibleTo(msg, { userId: userIdRef.current, role: roleRef.current })) return;
    setMessages((prev) => mergeChatMessages(prev, [{ ...msg, status: 'sent' }]));
  }, []);
  const handleIncomingChatRef = useRef(handleIncomingChat);
  handleIncomingChatRef.current = handleIncomingChat;

  // ── Realtime WebSocket Setup & Connection Resilience ─────────────────────
  useEffect(() => {
    let isMounted = true;
    let isIntentionalClose = false;
    // A live-connection problem (missing config, a library error) must not take the classroom down: the
    // board and chat still work through the server, so show a notice and keep going.
    let supabase: ReturnType<typeof createSupabaseClient> | null = null;
    try {
      supabase = createSupabaseClient();
    } catch (err) {
      console.error('[Classroom] the live connection could not be created:', err);
      setConnectionState('disconnected');
      setErrorMessage('The live connection could not start. The board and chat still work, but updates from other people may arrive late. Reload the page to retry.');
    }
    const channelName = `live-session:${sessionId}`;
    let currentChannel: any = null;
    // Private chat arrives on a topic only this user subscribes to, never on the shared class topic.
    let currentUserChannel: any = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;
    let reconnectAttempts = 0;

    const initChannelUnsafe = () => {
      if (!isMounted || !supabase) return;
      if (currentChannel || currentUserChannel) {
        try {
          isIntentionalClose = true;
          if (currentChannel) supabase.removeChannel(currentChannel);
          if (currentUserChannel) supabase.removeChannel(currentUserChannel);
        } catch {} finally {
          isIntentionalClose = false;
        }
      }

      const channel = supabase.channel(channelName, {
        config: {
          presence: {
            key: userIdRef.current,
          },
        },
      });

      // PostgreSQL replication listener: ensures eventual consistency if a client drops broadcast packets
      channel.on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'live_session_board_state',
          filter: `session_id=eq.${sessionId}`,
        },
        (changePayload: any) => {
          lastActivityTimestampRef.current = Date.now();
          const row = changePayload?.new;
          if (!row) return;
          const rawMoves = Array.isArray(row.moves) ? row.moves : [];
          const moveIdx = row.current_move_index ?? (rawMoves.length - 1);
          const parsedPerms = parseBoardControllers(row.board_controller_id || '');

          // CRITICAL: If client is strictly ahead for a FORWARD move, NEVER roll back.
          // However, for navigation events (coach reviewing history), always accept.
          // We detect navigation by checking if the FEN is different from what we expect
          // at that move index in our local moves array.
          const isAheadForward = moveIdx < localCurrentMoveIndexRef.current &&
            rawMoves.length <= localMovesRef.current.length;

          if (isAheadForward) {
            // Client has more moves than server db row — likely optimistic update not yet persisted.
            // Only sync permissions, never roll back the board.
            setSnapshot((current) => ({
              ...current,
              permissions: {
                ...current.permissions,
                boardControllers: parsedPerms.boardControllers,
                studentPermissions: parsedPerms.studentPermissions,
                isBoardLocked: parsedPerms.isBoardLocked,
              },
            }));
            return;
          }

          // If move index and FEN exactly match, only sync permissions.
          if (moveIdx === localCurrentMoveIndexRef.current && row.fen === localFenRef.current) {
            setSnapshot((current) => ({
              ...current,
              permissions: {
                ...current.permissions,
                boardControllers: parsedPerms.boardControllers,
                studentPermissions: parsedPerms.studentPermissions,
                isBoardLocked: parsedPerms.isBoardLocked,
              },
            }));
            return;
          }

          // Client fell behind or coach navigated (forward or backward) -> sync to canonical DB state.
          localFenRef.current = row.fen || DEFAULT_INITIAL_FEN;
          if (rawMoves.length > 0) localMovesRef.current = rawMoves;
          localCurrentMoveIndexRef.current = moveIdx;

          setSnapshot((current) => ({
            ...current,
            board: {
              ...current.board,
              fen: row.fen || current.board.fen,
              moves: rawMoves.length > 0 ? rawMoves : current.board.moves,
              currentMoveIndex: moveIdx,
              allowIllegalMoves: Boolean(row.allow_illegal_moves),
              sideToMove: ((row.fen?.split(' ')[1] as 'w' | 'b') || current.board.sideToMove),
              isBoardLocked: parsedPerms.isBoardLocked,
            },
            permissions: {
              ...current.permissions,
              boardControllers: parsedPerms.boardControllers,
              studentPermissions: parsedPerms.studentPermissions,
              isBoardLocked: parsedPerms.isBoardLocked,
            },
          }));
        }
      );

      channel.on('broadcast', { event: '*' }, (eventPayload: any) => {
        lastActivityTimestampRef.current = Date.now();
        const payload = eventPayload?.payload;
        if (!payload) return;

        // Chat: merged by message id so a message is never shown twice, whichever path delivered it first.
        if (payload.type === 'CHAT_MESSAGE' || payload.type === 'PRIVATE_CHAT_MESSAGE') {
          handleIncomingChatRef.current(payload);
          return;
        }

        // Instant direct client board drawing handler (<50ms)
        if (payload.type === 'BOARD_DRAWING') {
          if (payload.senderId !== userIdRef.current) {
            setSnapshot((current) => ({
              ...current,
              board: {
                ...current.board,
                arrows: Array.isArray(payload.arrows) ? payload.arrows : [],
                highlights: Array.isArray(payload.highlights) ? payload.highlights : [],
              },
            }));
          }
          return;
        }

        // Live student drawing showcase mode toggle
        if (payload.type === 'STUDENT_SHOWCASE_MODE') {
          setStudentShowcaseMode(Boolean(payload.enabled));
          return;
        }

        // Live classroom bookmark created
        if (payload.type === 'CLASSROOM_BOOKMARK_CREATED') {
          if (payload.bookmark) {
            setBookmarks((prev) => {
              if (prev.some((b) => b.id === payload.bookmark.id)) return prev;
              return [payload.bookmark, ...prev];
            });
          }
          return;
        }

        // Dedicated sub-second move handler with echo prevention & monotonic ordering
        if (payload.type === 'MOVE_PLAYED') {
          const moveEventId = payload.eventId || payload.moveId;
          const isMyMove =
            payload.move?.playedBy === userIdRef.current ||
            (moveEventId && processedMoveIdsSet.current.has(moveEventId)) ||
            moveEventId === lastProcessedMoveIdRef.current;

          if (isMyMove) {
            // COACH / SENDER'S OWN MOVE ECHO:
            // The originating client has ALREADY applied this move optimistically!
            if (moveEventId) processedMoveIdsSet.current.add(moveEventId);
            if (payload.version && payload.version > localVersionRef.current) {
              localVersionRef.current = payload.version;
            }
            if (payload.currentMoveIndex !== undefined && payload.currentMoveIndex > localCurrentMoveIndexRef.current) {
              localCurrentMoveIndexRef.current = payload.currentMoveIndex;
            }

            // Confirm server version in snapshot without re-animating or re-playing audio
            setSnapshot((current) => ({
              ...current,
              version: Math.max(current.version, payload.version || current.version),
              updatedAt: payload.timestamp || current.updatedAt,
            }));
            return;
          }

          // Move from another participant:
          if (moveEventId && processedMoveIdsSet.current.has(moveEventId)) {
            return; // Duplicate event ignored!
          }
          if (moveEventId) {
            processedMoveIdsSet.current.add(moveEventId);
            if (processedMoveIdsSet.current.size > 200) {
              const items = Array.from(processedMoveIdsSet.current);
              processedMoveIdsSet.current = new Set(items.slice(-100));
            }
          }

          // Never trust a peer's move blindly: it must be the next legal move from the position this
          // browser is showing. Stale/duplicate ones are dropped; illegal, out-of-turn or conflicting
          // ones are not shown and trigger a resync to the stored position instead.
          const decision = evaluateIncomingMove(
            { fen: localFenRef.current, currentMoveIndex: localCurrentMoveIndexRef.current },
            payload,
            Boolean(snapshotRef.current?.board?.allowIllegalMoves)
          );
          if (decision.action === 'ignore') return;
          if (decision.action === 'reject') {
            console.warn('[Realtime] Not showing a peer move that does not fit this position:', decision.reason);
            reconcileSnapshotRef.current();
            return;
          }

          // Gap detection: MUST snapshot version BEFORE updating localVersionRef to detect gaps.
          const priorVersion = localVersionRef.current;

          // Synchronize local in-memory tracking refs
          if (payload.fen) localFenRef.current = payload.fen;
          if (payload.move) {
            localMovesRef.current = [...localMovesRef.current.slice(0, payload.currentMoveIndex), payload.move];
          }
          if (payload.currentMoveIndex !== undefined) {
            localCurrentMoveIndexRef.current = payload.currentMoveIndex;
          }
          if (payload.version) {
            localVersionRef.current = Math.max(localVersionRef.current, payload.version);
          }

          const perfT3 = typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now();

          setSnapshot((current) => classroomReducer(current, payload));

          if (process.env.NODE_ENV === 'development' && payload.perf_t0) {
            requestAnimationFrame(() => {
              const perfT4 = typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now();
              console.log('[REMOTE MOVE PERFORMANCE]', {
                move_id: moveEventId,
                t0: payload.perf_t0,
                t1: payload.perf_t1,
                t2: payload.perf_t2,
                t3: perfT3,
                t4: perfT4,
                localUpdateLatency: Math.max(0, Math.round((payload.perf_t1 - payload.perf_t0) * 10) / 10),
                networkLatency: Math.max(0, Math.round((perfT3 - payload.perf_t2) * 10) / 10),
                remoteRenderLatency: Math.max(0, Math.round((perfT4 - perfT3) * 10) / 10),
                totalRemoteLatency: Math.max(0, Math.round((perfT4 - payload.perf_t0) * 10) / 10),
              });
            });
          }

          const san = payload.move?.san || '';
          const isCapture = san.includes('x');
          const isCheck = san.includes('+') || san.includes('#');
          playChessSound(isCheck ? 'check' : isCapture ? 'capture' : 'move');

          // Gap detection: reconcile if we skipped a move or the incoming version skips ahead by more than 1
          if (decision.needsReconcile || (payload.version && payload.version > priorVersion + 1)) {
            console.warn('[Realtime Gap] Received version', payload.version, 'while at', priorVersion, '- Reconciling in background');
            reconcileSnapshotRef.current();
          }
          return;
        }

        if (payload.type === 'BOARD_STATE_UPDATED') {
          // Gap detection for non-move board events (undo, reset, navigation, puzzle load, etc.)
          const priorVersionForBoard = localVersionRef.current;
          if (payload.fen) localFenRef.current = payload.fen;
          if (payload.moves) localMovesRef.current = payload.moves;
          if (payload.currentMoveIndex !== undefined) localCurrentMoveIndexRef.current = payload.currentMoveIndex;
          if (payload.version) localVersionRef.current = Math.max(localVersionRef.current, payload.version);

          // Apply reducer
          setSnapshot((current) => classroomReducer(current, payload));

          // Gap detection BEFORE version was updated
          if (payload.version && payload.version > priorVersionForBoard + 1) {
            reconcileSnapshotRef.current();
          }
          return;
        }

        // Apply reducer for other events (puzzle, quiz, permissions, etc.)
        const priorVersionOther = localVersionRef.current;
        if (payload.version) localVersionRef.current = Math.max(localVersionRef.current, payload.version);
        setSnapshot((current) => classroomReducer(current, payload));

        if (payload.version && payload.version > priorVersionOther + 1) {
          reconcileSnapshotRef.current();
        }

        // Special handling for secondary real-time entities
        if (payload.type === 'REACTION') {
          setReactions((prev) => [
            ...prev.slice(-15),
            { id: `rx_${Date.now()}_${Math.random()}`, emoji: payload.emoji, userName: payload.userName },
          ]);
        } else if (payload.type === 'STUDENT_RESPONSE') {
          const isForMe = isCoachRef.current || areResponsesRevealedRef.current || payload.response?.studentId === userIdRef.current;
          if (isForMe && payload.response) {
            setResponses((prev) => {
              if (prev.some((r) => r.id === payload.response.id)) return prev;
              return [payload.response, ...prev];
            });
          }
        } else if (payload.type === 'RESPONSE_EVALUATED') {
          setResponses((prev) =>
            prev.map((r) => {
              if (r.id === payload.responseId) {
                return { ...r, status: payload.status, coachFeedback: payload.coachFeedback };
              }
              return r;
            })
          );
          if (roleRef.current === 'student' && payload.status === 'correct') {
            try { playChessSound('capture'); } catch {}
          }
        } else if (payload.type === 'TOGGLE_REVEAL_RESPONSES') {
          const revealed = Boolean(payload.areResponsesRevealed);
          setAreResponsesRevealed(revealed);
          areResponsesRevealedRef.current = revealed;
          setSnapshot((current) => ({
            ...current,
            areResponsesRevealed: revealed,
          }));
          if (payload.allResponses && Array.isArray(payload.allResponses)) {
            setResponses(payload.allResponses);
          }
        } else if (payload.type === 'BOOKMARK_CREATED') {
          setBookmarks((prev) => [payload.bookmark, ...prev]);
        } else if (payload.type === 'PUZZLE_SOLVED') {
          setPuzzleAttemptResult({
            puzzleId: payload.puzzleId,
            studentId: payload.studentId,
            solved: payload.solved,
            attempts: payload.attempts,
            timestamp: payload.timestamp,
          });
          if (payload.studentId === userIdRef.current) {
            setTimeout(() => setPuzzleAttemptResult(null), 4000);
          }
        } else if (payload.type === 'RAISE_HAND_CHANGED') {
          setRaisedHandUserIds((prev) => {
            const next = new Set(prev);
            if (payload.raised) {
              if (!prev.has(payload.studentId) && isCoachRef.current && payload.studentId !== userIdRef.current) {
                playChessSound('hand');
              }
              next.add(payload.studentId);
            } else {
              next.delete(payload.studentId);
            }
            return next;
          });
          if (payload.studentId === userIdRef.current) {
            setHasRaisedHand(payload.raised);
          }
        } else if (payload.type === 'CLASS_ENDED') {
          playChessSound('fanfare');
          setSnapshot((prev) => ({
            ...prev,
            status: 'ended',
            isLive: false,
            sessionSummary: {
              reviewNotes: payload.reviewNotes,
              actualDurationMinutes: payload.actualDurationMinutes,
              endedAt: payload.endedAt,
              attendanceRecords: payload.attendanceRecords,
            },
          }));
        }
      });

      // Realtime Presence tracking
      channel
        .on('presence', { event: 'sync' }, () => {
          const state = channel.presenceState();
          const online = new Set<string>();
          let coachFound = false;
          for (const [key, presences] of Object.entries(state)) {
            if (key) online.add(key);
            if (Array.isArray(presences)) {
              for (const p of presences as any[]) {
                if (p?.userId) online.add(p.userId);
                if (p?.role === 'coach' || p?.role === 'admin') coachFound = true;
              }
            }
          }
          setOnlineUserIds(online);
          setIsAnyCoachOnline(coachFound);
        })
        .on('presence', { event: 'join' }, ({ key, newPresences }: any) => {
          setOnlineUserIds((prev) => {
            const next = new Set(prev);
            if (key) next.add(key);
            if (Array.isArray(newPresences)) {
              for (const p of newPresences) {
                if (p?.userId) next.add(p.userId);
                if (p?.role === 'coach' || p?.role === 'admin') setIsAnyCoachOnline(true);
              }
            }
            return next;
          });
        })
        .on('presence', { event: 'leave' }, ({ key, leftPresences }: any) => {
          setOnlineUserIds((prev) => {
            const next = new Set(prev);
            if (key) next.delete(key);
            if (Array.isArray(leftPresences)) {
              for (const p of leftPresences) {
                if (p?.userId) next.delete(p.userId);
              }
            }
            return next;
          });
        });

      channel.subscribe((status: string) => {
        if (!isMounted || isIntentionalClose) return;
        if (status === 'SUBSCRIBED') {
          reconnectAttempts = 0;
          setConnectionState('connected');
          channel.track({
            userId: userIdRef.current,
            userName: userNameRef.current,
            role: roleRef.current,
            onlineAt: new Date().toISOString(),
          });
          // Catch up on anything missed before we were connected (page load gap) or while the
          // connection was down (reconnect): the stored board position and the chat history.
          reconcileSnapshotRef.current();
          syncChatHistoryRef.current();
        } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
          scheduleReconnect();
        } else if (status === 'CLOSED') {
          if (!isIntentionalClose && isMounted) {
            scheduleReconnect();
          }
        }
      });

      currentChannel = channel;
      activeChannelRef.current = channel;

      const userChannel = supabase.channel(`${channelName}:u:${userIdRef.current}`);
      userChannel.on('broadcast', { event: '*' }, (eventPayload: any) => {
        const p = eventPayload?.payload;
        if (p?.type === 'PRIVATE_CHAT_MESSAGE' || p?.type === 'CHAT_MESSAGE') {
          lastActivityTimestampRef.current = Date.now();
          handleIncomingChatRef.current(p);
        }
      });
      userChannel.subscribe();
      currentUserChannel = userChannel;
    };

    // Setting up the channel can throw (the library refuses some call orders). Never let that escape:
    // an escape from this effect blanks the whole page, and one from the reconnect timer ends reconnecting.
    const initChannel = () => {
      try {
        initChannelUnsafe();
      } catch (err) {
        console.error('[Classroom] realtime setup failed; will retry:', err);
        scheduleReconnect();
      }
    };

    const scheduleReconnect = () => {
      if (reconnectTimeout || !isMounted || isIntentionalClose) return;
      reconnectAttempts++;
      const delay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), 10000) + Math.floor(Math.random() * 500);
      setConnectionState('reconnecting');
      reconnectTimeout = setTimeout(() => {
        reconnectTimeout = null;
        if (!isMounted || isIntentionalClose) return;
        initChannel();
      }, delay);
    };

    initChannel();

    const handleOnline = () => {
      // "connected" is only ever reported once the realtime channel itself confirms it.
      if (activeChannelRef.current?.state === 'joined') {
        setConnectionState('connected');
        reconcileSnapshotRef.current();
      } else {
        setConnectionState('reconnecting');
        scheduleReconnect(); // SUBSCRIBED catches up on the board and chat
      }
    };

    const handleOffline = () => {
      setConnectionState('disconnected');
    };

    const handleFocus = () => {
      // Avoid stale board: reconcile if disconnected or inactive for > 8s
      if (activeChannelRef.current?.state !== 'joined' || Date.now() - lastActivityTimestampRef.current > 8000) {
        reconcileSnapshotRef.current();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);

    // Safety net only: realtime delivers chat instantly; this catches anything a dropped
    // connection missed (the history is merged by message id, so it never duplicates).
    const chatSyncInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncChatHistoryRef.current();
    }, 15000);

    return () => {
      isMounted = false;
      isIntentionalClose = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      clearInterval(chatSyncInterval);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
      if (currentChannel) {
        try {
          supabase.removeChannel(currentChannel);
        } catch {}
      }
      if (currentUserChannel) {
        try {
          supabase.removeChannel(currentUserChannel);
        } catch {}
      }
      activeChannelRef.current = null;
    };
  }, [sessionId, classId]);

  // ── Compute Participants List ─────────────────────────────────────────────
  // Track whether presence has synced at least once to prevent false-positive "coach reconnecting" on load
  const presenceEstablishedRef = useRef(false);
  useEffect(() => {
    if (onlineUserIds.size > 0) {
      presenceEstablishedRef.current = true;
    }
  }, [onlineUserIds]);

  const participants: ParticipantInfo[] = useMemo(() => {
    const coachId = snapshot.permissions.coachId || '';
    // Coach is online if: (a) current user is coach/admin, (b) coachId is in presence,
    // or (c) any participant in presence has coach/admin role.
    const isCoachCurrentUser = (role === 'coach' || role === 'admin');
    const isCoachInPresence = coachId ? onlineUserIds.has(coachId) : false;
    const hasAnyCoachPresence = isAnyCoachOnline || isCoachInPresence;
    const isCoachOnlineFromPresence = isCoachCurrentUser || hasAnyCoachPresence;

    const list: ParticipantInfo[] = [
      {
        userId: coachId || 'coach',
        firstName: coachName,
        lastName: '',
        role: 'coach',
        isOnline: isCoachOnlineFromPresence,
        hasBoardControl: true,
        raisedHand: false,
      },
    ];

    for (const s of students) {
      const isOnline = onlineUserIds.has(s.userId);
      const studentPerm: StudentBoardColorPermission =
        snapshot.permissions.studentPermissions?.[s.userId] ||
        (snapshot.permissions.boardControllers.includes(s.userId) ? 'both' : 'none');
      const hasControl = studentPerm !== 'none';
      const raisedHand = raisedHandUserIds.has(s.userId);

      list.push({
        userId: s.userId,
        studentProfileId: s.studentProfileId,
        firstName: s.firstName || 'Student',
        lastName: s.lastName || '',
        role: 'student',
        isOnline,
        hasBoardControl: hasControl,
        colorPermission: studentPerm,
        raisedHand,
      });
    }

    return list;
  }, [students, coachName, onlineUserIds, snapshot.permissions.boardControllers, snapshot.permissions.studentPermissions, snapshot.permissions.coachId, raisedHandUserIds, role, userId, isAnyCoachOnline]);

  // ── Action Handlers ───────────────────────────────────────────────────────

  const onMakeMove = useCallback(
    async (from: string, to: string, promotion?: string): Promise<boolean> => {
      const perfStart = performance.now();

      if (!canMove || isBoardLocked) {
        // Silently reject — the piece snaps back naturally.
        return false;
      }

      // Check allowed piece color for student
      if (!isCoach) {
        const studentColorPerm = getUserAllowedColor(role, userId, snapshotRef.current.permissions);
        if (studentColorPerm === 'none') {
          return false;
        }
      }

      // Validate against the SYNCHRONOUS local FEN (handles rapid moves without React render delay)
      const currentBoardFen = localFenRef.current || snapshotRef.current.board.fen;
      const allowIllegalMoves = Boolean(snapshotRef.current?.board?.allowIllegalMoves);
      const validation = validateChessMove(currentBoardFen, { from, to, promotion }, allowIllegalMoves);
      if (!validation.valid || !validation.newFen) {
        return false;
      }

      if (!isCoach) {
        const studentColorPerm = getUserAllowedColor(role, userId, snapshotRef.current.permissions);
        if (studentColorPerm === 'white' && validation.color !== 'w') {
          return false;
        }
        if (studentColorPerm === 'black' && validation.color !== 'b') {
          return false;
        }
      }

      const expectedVersion = localVersionRef.current;
      const nextVersion = expectedVersion + 1;
      const mutationId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${from}_${to}`;

      // Synchronously record this move in local tracking refs BEFORE broadcasting or saving
      lastProcessedMoveIdRef.current = mutationId;
      processedMoveIdsSet.current.add(mutationId);
      if (processedMoveIdsSet.current.size > 200) {
        const items = Array.from(processedMoveIdsSet.current);
        processedMoveIdsSet.current = new Set(items.slice(-100));
      }

      // Historical branching: if currentMoveIndex is before the end of the move history, truncate future moves
      const isHistoricalBranch = localCurrentMoveIndexRef.current >= -1 && localCurrentMoveIndexRef.current < localMovesRef.current.length - 1;
      const baseMoves = isHistoricalBranch
        ? (localCurrentMoveIndexRef.current === -1 ? [] : localMovesRef.current.slice(0, localCurrentMoveIndexRef.current + 1))
        : localMovesRef.current;

      const nextMoveIndex = baseMoves.length;
      const newMoveData: MoveData = {
        moveNumber: Math.floor(nextMoveIndex / 2) + 1,
        san: validation.san || '',
        from,
        to,
        piece: validation.piece,
        color: (validation.color as 'w' | 'b') || 'w',
        promotion,
        fenAfter: validation.newFen,
        uci: validation.uci,
        playedBy: userId,
        timestamp: new Date().toISOString(),
      };

      // Advance synchronous local references immediately
      localFenRef.current = validation.newFen;
      localMovesRef.current = [...baseMoves, newMoveData];
      localCurrentMoveIndexRef.current = nextMoveIndex;
      localVersionRef.current = nextVersion;

      // Optimistic UI state (<1ms local board and notation update)
      setSnapshot((current) => ({
        ...current,
        version: nextVersion,
        board: {
          ...current.board,
          fen: validation.newFen!,
          moves: localMovesRef.current,
          currentMoveIndex: nextMoveIndex,
          sideToMove: validation.color === 'w' ? 'b' : 'w',
          arrows: [],
          highlights: [],
        },
      }));

      // Instant audio feedback
      const moveSan = validation.san || '';
      playChessSound(moveSan.includes('+') || moveSan.includes('#') ? 'check' : moveSan.includes('x') ? 'capture' : 'move');

      const perfT1 = typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now();

      // Instant direct client-side WebSocket broadcast (<30ms peer sync)
      try {
        const perfT2 = typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now();
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'MOVE_PLAYED',
          payload: {
            sessionId,
            eventId: mutationId,
            moveId: mutationId,
            type: 'MOVE_PLAYED',
            move: newMoveData,
            fen: validation.newFen!,
            currentMoveIndex: nextMoveIndex,
            version: nextVersion,
            timestamp: new Date().toISOString(),
            perf_t0: typeof performance !== 'undefined' ? performance.timeOrigin + perfStart : Date.now(),
            perf_t1: perfT1,
            perf_t2: perfT2,
          },
        });
      } catch (err) {
        console.warn('[onMakeMove Direct Broadcast Notice]', err);
      }

      const localApplyMs = performance.now() - perfStart;

      // Queue Server-Authoritative Persist & Broadcast in sequential background FIFO queue
      pendingMovesRef.current += 1;
      moveQueueRef.current = moveQueueRef.current.then(async () => {
        const serverReqStart = performance.now();
        try {
          const res = await mutateClassroomMoveAction(
            sessionId,
            { from, to, promotion },
            expectedVersion,
            mutationId,
            // The position this move was played FROM: the server refuses it if somebody else
            // moved first, instead of guessing from a per-instance counter.
            currentBoardFen
          );
          pendingMovesRef.current = Math.max(0, pendingMovesRef.current - 1);
          const serverRoundtripMs = performance.now() - serverReqStart;

          if (process.env.NODE_ENV === 'development') {
            console.log('[BOARD PERFORMANCE]', {
              move_id: mutationId,
              source: from,
              target: to,
              local_apply_ms: Math.round(localApplyMs * 10) / 10,
              server_roundtrip_ms: Math.round(serverRoundtripMs * 10) / 10,
              version: nextVersion,
              connection_status: connectionState,
            });
          }

          if (!res.success) {
            console.warn('[onMakeMove] Move rejected by server, recovering canonical state:', res.error);
            setErrorMessage(res.error || 'Move rejected by server.');
            // Forced: the server says our optimistic move is not part of the game.
            await reconcileSnapshotRef.current({ force: true });
          }
        } catch (err) {
          pendingMovesRef.current = Math.max(0, pendingMovesRef.current - 1);
          console.error('[onMakeMove] Server mutation error:', err);
          await reconcileSnapshotRef.current({ force: true });
        }
      });

      // Synchronously return true so react-chessboard drops the piece cleanly
      return true;
    },
    [canMove, isBoardLocked, isCoach, role, sessionId, userId, connectionState]
  );

  const onUndoMove = useCallback(async (): Promise<boolean> => {
    const res = await mutateClassroomUndoAction(sessionId, snapshotRef.current.version);
    if (!res.success) {
      setErrorMessage(res.error || 'Failed to undo move.');
      return false;
    }
    return true;
  }, [sessionId]);

  const onResetBoard = useCallback(async (options?: { exitStudy?: boolean }): Promise<boolean> => {
    const res = await mutateClassroomResetAction(sessionId, snapshotRef.current.version, {
      exitStudy: options?.exitStudy === true,
    });
    if (!res.success) {
      setErrorMessage(res.error || 'Failed to reset board.');
      return false;
    }
    return true;
  }, [sessionId]);

  const onToggleBoardLock = useCallback(
    async (isLocked: boolean): Promise<boolean> => {
      // Optimistic update
      setSnapshot((current) => ({
        ...current,
        permissions: { ...current.permissions, isBoardLocked: isLocked },
        board: { ...current.board, isBoardLocked: isLocked },
      }));

      // Instant peer broadcast
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'PERMISSIONS_CHANGED',
          payload: {
            sessionId,
            eventId: `perm_${Date.now()}`,
            type: 'PERMISSIONS_CHANGED',
            boardControllers: snapshotRef.current.permissions.boardControllers,
            studentPermissions: snapshotRef.current.permissions.studentPermissions,
            isBoardLocked: isLocked,
            version: localVersionRef.current + 1,
            timestamp: new Date().toISOString(),
          },
        });
      } catch {}

      const res = await mutateClassroomLockAction(sessionId, isLocked, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to update board lock.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onToggleFreeMove = useCallback(
    async (allow: boolean): Promise<boolean> => {
      setSnapshot((current) => ({
        ...current,
        board: {
          ...current.board,
          allowIllegalMoves: allow,
        },
      }));
      const res = await mutateClassroomFreeMoveAction(sessionId, allow, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to toggle Free Move mode.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onToggleStudentPermission = useCallback(
    async (targetStudentId: string, enable: boolean | StudentBoardColorPermission): Promise<boolean> => {
      let resolvedPerm: StudentBoardColorPermission = 'none';
      if (typeof enable === 'boolean') {
        resolvedPerm = enable ? 'both' : 'none';
      } else if (enable) {
        resolvedPerm = enable;
      }

      let nextControllers: string[] = [];
      let nextStudentPerms: Record<string, StudentBoardColorPermission> = {};

      setSnapshot((current) => {
        nextControllers =
          resolvedPerm !== 'none'
            ? Array.from(new Set([...current.permissions.boardControllers, targetStudentId]))
            : current.permissions.boardControllers.filter((id) => id !== targetStudentId);

        nextStudentPerms = {
          ...(current.permissions.studentPermissions || {}),
        };

        if (resolvedPerm === 'none') {
          delete nextStudentPerms[targetStudentId];
        } else {
          nextStudentPerms[targetStudentId] = resolvedPerm;
        }

        return {
          ...current,
          permissions: {
            ...current.permissions,
            boardControllers: nextControllers,
            studentPermissions: nextStudentPerms,
          },
        };
      });

      // Instant peer broadcast
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'PERMISSIONS_CHANGED',
          payload: {
            sessionId,
            eventId: `perm_${Date.now()}`,
            type: 'PERMISSIONS_CHANGED',
            boardControllers: nextControllers,
            studentPermissions: nextStudentPerms,
            isBoardLocked: snapshotRef.current.permissions.isBoardLocked,
            version: localVersionRef.current + 1,
            timestamp: new Date().toISOString(),
          },
        });
      } catch {}

      const res = await mutateClassroomPermissionAction(
        sessionId,
        targetStudentId,
        enable,
        snapshotRef.current.version
      );
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to update student permission.');
        reconcileSnapshot();
        return false;
      }
      return true;
    },
    [sessionId, reconcileSnapshot]
  );


  const onLoadPuzzle = useCallback(
    async (puzzle: CanonicalPuzzleState): Promise<boolean> => {
      const res = await mutateClassroomLoadPuzzleAction(sessionId, puzzle, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to load puzzle.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onRevealPuzzleSolution = useCallback(async (): Promise<boolean> => {
    const res = await mutateClassroomRevealPuzzleSolutionAction(sessionId, snapshotRef.current.version);
    if (!res.success) {
      setErrorMessage(res.error || 'Failed to reveal puzzle solution.');
      return false;
    }
    return true;
  }, [sessionId]);

  const onNextPuzzle = useCallback(
    async (puzzle: CanonicalPuzzleState): Promise<boolean> => {
      const res = await mutateClassroomNextPuzzleAction(sessionId, puzzle, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to advance to next puzzle.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onSubmitPuzzleResult = useCallback(
    async (puzzleId: string, solved: boolean, attempts: number): Promise<boolean> => {
      const res = await mutateClassroomSubmitPuzzleResultAction(sessionId, puzzleId, solved, attempts);
      return res.success;
    },
    [sessionId]
  );

  const onLoadGame = useCallback(
    async (pgn: string, title?: string): Promise<boolean> => {
      const res = await mutateClassroomLoadGameAction(sessionId, pgn, title, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to load game.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onLoadCurriculum = useCallback(
    async (curriculum: CanonicalCurriculumState): Promise<boolean> => {
      const res = await mutateClassroomLoadCurriculumAction(sessionId, curriculum, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to load curriculum.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onNavigateMove = useCallback(
    async (moveIndex: number): Promise<boolean> => {
      const currentMoves = snapshotRef.current.board.moves;
      const clampedIndex = Math.max(-1, Math.min(moveIndex, currentMoves.length - 1));

      // Compute the FEN at the target history index (purely from local move array)
      let targetFen: string;
      if (clampedIndex < 0) {
        targetFen = snapshotRef.current.board.initialFen || DEFAULT_INITIAL_FEN;
      } else {
        targetFen = currentMoves[clampedIndex]?.fenAfter || DEFAULT_INITIAL_FEN;
      }

      // 1. Apply locally and instantly (0ms) — always, for both coach and student
      setSnapshot((current) => ({
        ...current,
        board: {
          ...current.board,
          fen: targetFen,
          currentMoveIndex: clampedIndex,
        },
      }));

      // Coaches: persist and broadcast to all students (so everyone reviews the same position)
      if (isCoachRef.current) {
        // Optimistic update to local refs so new moves correctly compute expectedVersion
        localCurrentMoveIndexRef.current = clampedIndex;
        localFenRef.current = targetFen;

        // Direct client broadcast for sub-50ms peer sync
        try {
          activeChannelRef.current?.send({
            type: 'broadcast',
            event: 'BOARD_STATE_UPDATED',
            payload: {
              type: 'BOARD_STATE_UPDATED',
              sessionId,
              eventId: `nav_${Date.now()}`,
              fen: targetFen,
              currentMoveIndex: clampedIndex,
              moves: currentMoves,
              mode: snapshotRef.current.board.mode,
              arrows: [],
              highlights: [],
              version: localVersionRef.current,
              timestamp: new Date().toISOString(),
            },
          });
        } catch (err) {
          console.warn('[onNavigateMove Broadcast Error]', err);
        }

        // Background server persist (does not block the UI)
        mutateClassroomNavigateMoveAction(sessionId, clampedIndex, snapshotRef.current.version).catch(() => {});
      }
      // Students: local-only board navigation (history review mode, does NOT touch canonical state)

      return true;
    },
    [sessionId]
  );

  const onSetDrawing = useCallback(
    async (arrows: BoardArrow[], highlights: BoardHighlight[]): Promise<boolean> => {
      // 1. Optimistic local update (0ms)
      setSnapshot((current) => ({
        ...current,
        board: {
          ...current.board,
          arrows,
          highlights,
        },
      }));

      // 2. Direct client broadcast (<50ms across all students)
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'BOARD_DRAWING',
          payload: {
            type: 'BOARD_DRAWING',
            arrows,
            highlights,
            sessionId,
            senderId: userId,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onSetDrawing Broadcast Error]', err);
      }

      // 3. Persist to server (debounced / background)
      mutateClassroomSetDrawingAction(sessionId, arrows, highlights, snapshotRef.current.version).catch(() => {});
      return true;
    },
    [sessionId, userId]
  );

  const onToggleStudentShowcaseMode = useCallback(
    (enabled: boolean) => {
      setStudentShowcaseMode(enabled);
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'STUDENT_SHOWCASE_MODE',
          payload: {
            type: 'STUDENT_SHOWCASE_MODE',
            enabled,
            sessionId,
            senderId: userId,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onToggleStudentShowcaseMode Broadcast Error]', err);
      }
    },
    [sessionId, userId]
  );

  const onStartQuiz = useCallback(
    async (question: string, options: string[], correctIndex: number, explanation: string): Promise<boolean> => {
      const res = await mutateClassroomStartQuizAction(sessionId, question, options, correctIndex, explanation, snapshotRef.current.version);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to start quiz.');
        return false;
      }
      return true;
    },
    [sessionId]
  );

  const onCloseQuiz = useCallback(async (): Promise<boolean> => {
    const res = await mutateClassroomCloseQuizAction(sessionId, snapshotRef.current.version);
    return res.success;
  }, [sessionId]);

  const onRevealQuiz = useCallback(async (): Promise<boolean> => {
    const res = await mutateClassroomRevealQuizAction(sessionId, snapshotRef.current.version);
    return res.success;
  }, [sessionId]);

  const onSubmitQuizAnswer = useCallback(
    async (quizId: string, selectedOptionIndex: number): Promise<boolean> => {
      const res = await mutateClassroomSubmitQuizAnswerAction(sessionId, quizId, selectedOptionIndex);
      return res.success;
    },
    [sessionId]
  );

  const onSubmitResponse = useCallback(
    async (prompt: string, response: string): Promise<boolean> => {
      // 1. Optimistically append locally for student
      const respItem: StudentResponseItem = {
        id: `resp_${Date.now()}_${Math.random()}`,
        sessionId,
        studentId: userId,
        studentName: userName,
        prompt,
        response,
        createdAt: new Date().toISOString(),
      };
      setResponses((prev) => [respItem, ...prev]);

      // 2. Direct broadcast on active channel
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'STUDENT_RESPONSE',
          payload: {
            type: 'STUDENT_RESPONSE',
            sessionId,
            response: respItem,
          },
        });
      } catch {}

      // 3. Persist to DB
      const res = await mutateClassroomSubmitResponseAction(sessionId, classId, prompt, response);
      return res.success;
    },
    [sessionId, classId, userId, userName]
  );

  const onEvaluateResponse = useCallback(
    async (responseId: string, status: 'correct' | 'incorrect' | 'pending'): Promise<boolean> => {
      // 1. Optimistic update
      setResponses((prev) =>
        prev.map((r) => (r.id === responseId ? { ...r, status } : r))
      );

      // 2. Direct broadcast over Realtime
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'RESPONSE_EVALUATED',
          payload: {
            type: 'RESPONSE_EVALUATED',
            sessionId,
            responseId,
            status,
            version: snapshotRef.current.version,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onEvaluateResponse Broadcast Error]', err);
      }

      return true;
    },
    [sessionId]
  );

  const onToggleRevealResponses = useCallback(
    async (reveal: boolean): Promise<boolean> => {
      // 1. Optimistic update
      setAreResponsesRevealed(reveal);
      setSnapshot((current) => ({
        ...current,
        areResponsesRevealed: reveal,
      }));

      // 2. Direct broadcast to all students with full list of responses
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'TOGGLE_REVEAL_RESPONSES',
          payload: {
            type: 'TOGGLE_REVEAL_RESPONSES',
            sessionId,
            areResponsesRevealed: reveal,
            allResponses: reveal ? responses : undefined,
            version: snapshotRef.current.version,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onToggleRevealResponses Broadcast Error]', err);
      }

      return true;
    },
    [sessionId, responses]
  );

  const markMessage = useCallback((id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }, []);

  /**
   * Delivers one chat message and reports what really happened.
   * The same id is used by the optimistic copy, the direct broadcast, the saved row and the
   * server broadcast, so every path merges into a single message.
   */
  const deliverChatMessage = useCallback(
    async (msg: ChatMessage): Promise<boolean> => {
      // Public messages also go straight to the class over the open socket for instant delivery.
      // Private messages are NEVER put on the shared topic — the server relays them only to the
      // recipient's own topic.
      if (!msg.isPrivate) {
        try {
          activeChannelRef.current?.send({
            type: 'broadcast',
            event: 'CHAT_MESSAGE',
            payload: {
              type: 'CHAT_MESSAGE',
              sessionId,
              eventId: `chat_${msg.id}`,
              message: { ...msg, status: 'sent' },
              version: 0,
              timestamp: msg.createdAt,
            },
          });
        } catch {}
      }

      try {
        const res: any = await mutateClassroomSendChatAction(
          classId,
          sessionId,
          msg.message,
          msg.isPrivate,
          msg.recipientId,
          msg.id
        );
        if (res?.success) {
          markMessage(msg.id, {
            status: 'sent',
            createdAt: res.data?.createdAt || msg.createdAt,
            recipientId: res.data?.recipientId ?? msg.recipientId,
          });
          return true;
        }
        markMessage(msg.id, { status: 'failed' });
        setErrorMessage(res?.error || 'Message could not be sent.');
        return false;
      } catch {
        markMessage(msg.id, { status: 'failed' });
        setErrorMessage('Message could not be sent. Check your connection and try again.');
        return false;
      }
    },
    [classId, sessionId, markMessage]
  );

  const onSendMessage = useCallback(
    async (message: string, isPrivate: boolean, recipientId?: string): Promise<boolean> => {
      const text = message.trim();
      if (!text) return false;

      // Show it immediately as "sending"; it becomes "sent" only once the server confirms.
      const optimisticMsg: ChatMessage = {
        id: newChatMessageId(),
        sessionId,
        senderId: userId,
        senderName: userName,
        senderRole: role,
        message: text,
        isPrivate,
        recipientId,
        createdAt: new Date().toISOString(),
        status: 'sending',
      };
      setMessages((prev) => mergeChatMessages(prev, [optimisticMsg]));
      return deliverChatMessage(optimisticMsg);
    },
    [sessionId, userId, userName, role, deliverChatMessage]
  );

  const onRetryMessage = useCallback(
    async (messageId: string): Promise<boolean> => {
      const failed = messages.find((m) => m.id === messageId && m.status === 'failed');
      if (!failed) return false;
      markMessage(messageId, { status: 'sending' });
      return deliverChatMessage({ ...failed, status: 'sending' });
    },
    [messages, markMessage, deliverChatMessage]
  );

  const onCreateBookmark = useCallback(
    async (fen: string, moveIndex: number, note: string): Promise<boolean> => {
      const cleanNote = note.trim() || `Instructive moment on move ${Math.max(1, Math.floor(moveIndex / 2) + 1)}`;
      const newBookmark: ClassroomBookmark = {
        id: `bm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        classId,
        sessionId,
        createdBy: userName,
        fen,
        moveIndex,
        note: cleanNote,
        createdAt: new Date().toISOString(),
      };

      // 1. Optimistic local update
      setBookmarks((prev) => [newBookmark, ...prev]);

      // 2. Direct broadcast over Realtime
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'CLASSROOM_BOOKMARK_CREATED',
          payload: {
            type: 'CLASSROOM_BOOKMARK_CREATED',
            bookmark: newBookmark,
          },
        });
      } catch {}

      // 3. Persist to DB
      const res = await mutateClassroomCreateBookmarkAction(classId, sessionId, fen, moveIndex, cleanNote);
      return res.success;
    },
    [classId, sessionId, userName]
  );

  const onToggleRaiseHand = useCallback(
    async (raised: boolean): Promise<boolean> => {
      // 1. Optimistic local state update (0ms)
      setHasRaisedHand(raised);
      setRaisedHandUserIds((prev) => {
        const next = new Set(prev);
        if (raised) next.add(userId);
        else next.delete(userId);
        return next;
      });

      // 2. Direct realtime peer broadcast (<30ms)
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'RAISE_HAND_CHANGED',
          payload: {
            type: 'RAISE_HAND_CHANGED',
            studentId: userId,
            studentName: userName,
            raised,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onToggleRaiseHand broadcast error]', err);
      }

      // 3. Persist to server
      const res = await mutateClassroomRaiseHandAction(sessionId, raised);
      return res.success;
    },
    [sessionId, userId, userName]
  );

  const onCoachLowerHand = useCallback(
    async (targetStudentId: string): Promise<boolean> => {
      if (!isCoach) return false;

      // 1. Optimistic local update
      setRaisedHandUserIds((prev) => {
        const next = new Set(prev);
        next.delete(targetStudentId);
        return next;
      });

      // 2. Broadcast to all peers immediately
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'RAISE_HAND_CHANGED',
          payload: {
            type: 'RAISE_HAND_CHANGED',
            studentId: targetStudentId,
            raised: false,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (err) {
        console.warn('[onCoachLowerHand broadcast error]', err);
      }

      // 3. Persist via server action
      const res = await mutateClassroomLowerStudentHandAction(sessionId, targetStudentId);
      return res.success;
    },
    [sessionId, isCoach]
  );

  const onCoachLowerAllHands = useCallback(
    async (): Promise<boolean> => {
      if (!isCoach) return false;
      const ids = Array.from(raisedHandUserIds);
      setRaisedHandUserIds(new Set());

      for (const studentId of ids) {
        try {
          activeChannelRef.current?.send({
            type: 'broadcast',
            event: 'RAISE_HAND_CHANGED',
            payload: {
              type: 'RAISE_HAND_CHANGED',
              studentId,
              raised: false,
              timestamp: new Date().toISOString(),
            },
          });
        } catch {}
        mutateClassroomLowerStudentHandAction(sessionId, studentId).catch(() => {});
      }
      return true;
    },
    [sessionId, isCoach, raisedHandUserIds]
  );

  const isCoachOnline = participants.some((p) => (p.role === 'coach' || p.role === 'admin') && p.isOnline);
  // Only show "coach reconnecting" banner AFTER presence has synced at least once.
  // This prevents a false-positive banner from briefly flashing on initial page load
  // before the Supabase Presence 'sync' event has fired.
  const isCoachReconnecting = !isCoachOnline && snapshot.isLive && role === 'student' && presenceEstablishedRef.current;

  const onSendReaction = useCallback(
    async (emoji: string): Promise<boolean> => {
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'REACTION',
          payload: {
            type: 'REACTION',
            emoji,
            userId,
            userName,
            timestamp: new Date().toISOString(),
          },
        });
        setReactions((prev) => [
          ...prev.slice(-15),
          { id: `rx_${Date.now()}_${Math.random()}`, emoji, userName },
        ]);
        return true;
      } catch {
        return false;
      }
    },
    [userId, userName]
  );

  const onAskQuestion = useCallback(
    async (question: CoachQuestion): Promise<boolean> => {
      if (!isCoach) return false;
      try {
        activeChannelRef.current?.send({
          type: 'broadcast',
          event: 'COACH_QUESTION',
          payload: {
            type: 'COACH_QUESTION',
            sessionId,
            eventId: `q_${Date.now()}`,
            version: snapshotRef.current.version,
            timestamp: new Date().toISOString(),
            question,
          },
        });
        // Apply locally for coach view
        setSnapshot((prev) => ({ ...prev, activeQuestion: question }));
        return true;
      } catch (err) {
        console.warn('[onAskQuestion] Error broadcasting question:', err);
        return false;
      }
    },
    [isCoach, sessionId]
  );

  const onEndClass = useCallback(
    async (
      attendanceRecords?: any[],
      reviewNotes?: string,
      actualDurationMinutes?: number,
      recordingUrl?: string,
      homeworkChapterId?: string
    ): Promise<boolean> => {
      const res = await endClassroomSessionAction(
        classId,
        sessionId,
        attendanceRecords,
        undefined,
        reviewNotes,
        actualDurationMinutes,
        recordingUrl,
        homeworkChapterId
      );
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to end class.');
        return false;
      }
      // The class has ended, but if any student's attendance did not save the coach must be told WHO,
      // on a screen they are still looking at — navigating away now would hide it.
      const notSaved = describeAttendanceFailures(res.attendance, (id) => {
        const p = participants.find((x) => x.studentProfileId === id || x.userId === id);
        return p ? `${p.firstName} ${p.lastName}`.trim() : undefined;
      });
      if (notSaved) {
        setEndClassWarning(`${notSaved} Mark it under Attendance — nothing else was lost.`);
        return false;
      }
      router.push('/dashboard/coach/classes');
      return true;
    },
    [classId, sessionId, router, participants]
  );

  const value = useMemo<ClassroomContextValue>(
    () => ({
      snapshot,
      isCoach,
      canMove,
      allowedColor,
      isBoardLocked,
      userId,
      userName,
      role,
      connectionState,
      participants,
      messages,
      responses,
      bookmarks,
      hasRaisedHand,
      isCoachReconnecting,
      reactions,
      errorMessage,
      endClassWarning,
      clearError,
      puzzleAttemptResult,
      clearPuzzleAttemptResult,
      onMakeMove,
      onUndoMove,
      onResetBoard,
      onToggleBoardLock,
      onToggleFreeMove,
      onToggleStudentPermission,
      onLoadPuzzle,
      onRevealPuzzleSolution,
      onNextPuzzle,
      onSubmitPuzzleResult,
      onLoadGame,
      onLoadCurriculum,
      onNavigateMove,
      onSetDrawing,
      onStartQuiz,
      onCloseQuiz,
      onRevealQuiz,
      onSubmitQuizAnswer,
      onSubmitResponse,
      areResponsesRevealed,
      onToggleRevealResponses,
      onEvaluateResponse,
      onSendMessage,
      onRetryMessage,
      onCreateBookmark,
      onToggleRaiseHand,
      onCoachLowerHand,
      onCoachLowerAllHands,
      onSendReaction,
      onAskQuestion,
      studentShowcaseMode,
      onToggleStudentShowcaseMode,
      onEndClass,
    }),
    [
      snapshot,
      isCoach,
      canMove,
      allowedColor,
      isBoardLocked,
      userId,
      userName,
      role,
      connectionState,
      participants,
      messages,
      responses,
      areResponsesRevealed,
      bookmarks,
      hasRaisedHand,
      isCoachReconnecting,
      reactions,
      errorMessage,
      endClassWarning,
      clearError,
      puzzleAttemptResult,
      clearPuzzleAttemptResult,
      studentShowcaseMode,
      onToggleStudentShowcaseMode,
      onMakeMove,
      onUndoMove,
      onResetBoard,
      onToggleBoardLock,
      onToggleFreeMove,
      onToggleStudentPermission,
      onLoadPuzzle,
      onRevealPuzzleSolution,
      onNextPuzzle,
      onSubmitPuzzleResult,
      onLoadGame,
      onLoadCurriculum,
      onNavigateMove,
      onSetDrawing,
      onStartQuiz,
      onCloseQuiz,
      onRevealQuiz,
      onSubmitQuizAnswer,
      onSubmitResponse,
      onToggleRevealResponses,
      onEvaluateResponse,
      onSendMessage,
      onRetryMessage,
      onCreateBookmark,
      onToggleRaiseHand,
      onCoachLowerHand,
      onCoachLowerAllHands,
      onSendReaction,
      onAskQuestion,
      onEndClass,
    ]
  );

  return <ClassroomContext.Provider value={value}>{children}</ClassroomContext.Provider>;
}

export function useClassroomState() {
  const ctx = useContext(ClassroomContext);
  if (!ctx) {
    throw new Error('useClassroomState must be used within ClassroomStateProvider');
  }
  return ctx;
}
