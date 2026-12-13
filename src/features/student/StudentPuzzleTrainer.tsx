'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Chess } from 'chess.js';
import { wrapChessboard } from '@/components/dashboard/ui/ChessboardWrapper';
import { playChessSound } from '@/utils/chessAudio';
import { findMatchingLegalMove, isBarePromotion, type MatchedMove } from '@/lib/puzzles/moves';
import PromotionPicker, { type PromotionPiece } from '@/components/dashboard/ui/PromotionPicker';
import ChessCoachAvatar, { CoachAvatarState } from '@/components/dashboard/ui/ChessCoachAvatar';
import { customChessPieces } from '@/components/dashboard/ui/ChessPieces';
import PuzzleAnalyticsPanel from '@/features/student/PuzzleAnalyticsPanel';
import {
  DIFFICULTY_LEVELS,
  LICHESS_THEMES,
  THEME_GROUPS,
  getThemeLabel,
  type DifficultySelection,
  type ThemeGroupId,
} from '@/lib/puzzles/config';
import type { StudentPuzzleAnalytics } from '@/lib/puzzles/results';

const ChessboardComponent = dynamic(
  () => import('react-chessboard').then((mod) => wrapChessboard(mod.Chessboard)),
  { ssr: false }
) as any;

export type PuzzleCategory = 'TACTICS' | 'CHECKMATE' | 'CALCULATION' | 'ENDGAME' | 'MIXED';

export interface LichessPuzzle {
  id: string;
  rating: number;
  fen: string;
  solution: string[];
  themes: string[];
  category: string;
  sideToMove: 'white' | 'black';
  title?: string;
  source?: 'ACADEMY' | 'LICHESS';
  hint1?: string;
  explanation?: string;
}

export const MAX_CHANCES = 6;

// Re-exported so existing imports from this file keep working. The matcher itself is shared with
// the server (which is what actually decides whether a move is right): lib/puzzles/moves.ts.
export { findMatchingLegalMove };
export type { MatchedMove };

type ServerReply = { ok: boolean; status: number; data: any };

/** Codes meaning "the answer was checked but the result is not saved yet — retry". */
const SAVE_PENDING_CODES = ['history_unavailable', 'save_failed', 'save_pending'];

/** One call to the server-checked puzzle API. Never throws. */
async function attemptApi(body: Record<string, unknown>): Promise<ServerReply> {
  try {
    const res = await fetch('/api/puzzles/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success !== false, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Network problem. Check your connection and try again.' } };
  }
}

function buildSolutionFens(initialFen: string, solutionMoves: string[]): string[] {
  try {
    const tempGame = new Chess(initialFen);
    const fens: string[] = [initialFen];
    for (const moveStr of solutionMoves) {
      const matched = findMatchingLegalMove(tempGame, moveStr);
      if (matched) {
        tempGame.move({
          from: matched.from as any,
          to: matched.to as any,
          promotion: matched.promotion as any,
        });
      } else {
        tempGame.move(moveStr);
      }
      fens.push(tempGame.fen());
    }
    return fens;
  } catch {
    return [initialFen];
  }
}

export type TrainerMode = 'daily' | 'unlimited' | 'theme' | 'rating' | 'mistakes' | 'analytics';

export const THEME_LIST = [
  { id: 'ALL', label: 'All Motifs', icon: '⚡' },
  ...LICHESS_THEMES.map((t) => ({ id: t.id, label: t.label, icon: t.icon })),
];

export const DIFFICULTY_TIERS = [
  { id: 'AUTO', label: 'Adaptive (Auto)', icon: '🎯' },
  ...DIFFICULTY_LEVELS.map((d) => ({
    id: d.id,
    label: `${d.label} (${d.rangeLabel})`,
    icon: d.icon,
  })),
];

/** The browser's view of a puzzle that is open: no solution, no themes (they would give the answer away). */
function toTrainerPuzzle(p: any): LichessPuzzle {
  return {
    id: p.id,
    rating: p.rating,
    fen: p.fen,
    solution: [], // never sent while the puzzle is open
    themes: [],
    category: p.category || 'TACTICS',
    sideToMove: p.sideToMove,
    title: p.title,
    source: p.source,
  };
}

export default function StudentPuzzleTrainer() {
  const [practiceMode, setPracticeMode] = useState<TrainerMode>('daily');
  const [selectedCategory, setSelectedCategory] = useState<PuzzleCategory>('TACTICS');
  const [selectedTheme, setSelectedTheme] = useState<string>('ALL');
  const [activeThemeGroup, setActiveThemeGroup] = useState<ThemeGroupId>('TACTICAL');
  const [difficultyTier, setDifficultyTier] = useState<DifficultySelection>('AUTO');
  const [trainingMode, setTrainingMode] = useState<'AUTOMATIC' | 'MANUAL'>('AUTOMATIC');
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [categoryIndex, setCategoryIndex] = useState(0);
  const seenPuzzlesRef = useRef<string[]>([]);

  const [analytics, setAnalytics] = useState<StudentPuzzleAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [bestStreak, setBestStreak] = useState(0);
  const [ratingEarned, setRatingEarned] = useState(false);

  const [currentPuzzle, setCurrentPuzzle] = useState<LichessPuzzle | null>(null);
  const [loading, setLoading] = useState(true);

  // Chessboard state
  const [boardFen, setBoardFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [solutionStep, setSolutionStep] = useState(0);
  const [userMoveInput, setUserMoveInput] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'neutral' | 'warn'; text: string }>({
    type: 'neutral',
    text: 'Analyze the position and play your move on the board or enter UCI notation (e.g. f3f7).',
  });

  // Solving stats & metrics
  const [attempts, setAttempts] = useState(1);
  const [lives, setLives] = useState(MAX_CHANCES);
  const [solveStartTime, setSolveStartTime] = useState<number>(Date.now());
  const [isSolved, setIsSolved] = useState(false);
  const [isFailed, setIsFailed] = useState(false);
  const [isReplayingSolution, setIsReplayingSolution] = useState(false);
  const [ratingDelta, setRatingDelta] = useState<number | null>(null);
  const [hintLevel, setHintLevel] = useState<0 | 1 | 2>(0);
  const [streak, setStreak] = useState(0);
  const [puzzlesSolved, setPuzzlesSolved] = useState(0);
  const [puzzlesAttempted, setPuzzlesAttempted] = useState(0);
  const [studentRating, setStudentRating] = useState<number>(1200);
  const [ladderOffset, setLadderOffset] = useState<number>(0);
  const [todaySolved, setTodaySolved] = useState<number>(0);
  const [dailyGoalAchieved, setDailyGoalAchieved] = useState<boolean>(false);
  const [mistakesQueue, setMistakesQueue] = useState<string[]>([]);
  const [showForfeitModal, setShowForfeitModal] = useState(false);
  const [petReaction, setPetReaction] = useState<string>('Ready to calculate tactics? Look for checks and captures!');
  const [customSquareStyles, setCustomSquareStyles] = useState<Record<string, React.CSSProperties>>({});
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);
  const [lastMoveSquares, setLastMoveSquares] = useState<{ from?: string; to?: string }>({});

  // Dynamic 2D Board highlight resolver: combines last move, selected piece, check, and legal dots
  const getCustomSquareStyles = useCallback(() => {
    const styles: Record<string, React.CSSProperties> = { ...customSquareStyles };

    // 1. Last move highlights (soft gold/yellow)
    if (lastMoveSquares.from) {
      styles[lastMoveSquares.from] = {
        ...(styles[lastMoveSquares.from] || {}),
        backgroundColor: 'rgba(255, 255, 0, 0.28)',
      };
    }
    if (lastMoveSquares.to) {
      styles[lastMoveSquares.to] = {
        ...(styles[lastMoveSquares.to] || {}),
        backgroundColor: 'rgba(255, 255, 0, 0.38)',
      };
    }

    // 2. Selected square highlight
    if (selectedSquare) {
      styles[selectedSquare] = {
        ...(styles[selectedSquare] || {}),
        backgroundColor: 'rgba(212, 175, 55, 0.55)',
      };
    }

    // 3. Check highlight on King
    try {
      if (chessRef.current.inCheck()) {
        const turn = chessRef.current.turn();
        const board = chessRef.current.board();
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            const piece = board[r][c];
            if (piece && piece.type === 'k' && piece.color === turn) {
              const file = String.fromCharCode(97 + c);
              const rank = 8 - r;
              const sq = `${file}${rank}`;
              styles[sq] = {
                ...(styles[sq] || {}),
                backgroundColor: 'rgba(239, 68, 68, 0.65)',
                boxShadow: 'inset 0 0 10px rgba(220, 38, 38, 0.9)',
              };
            }
          }
        }
      }
    } catch {}

    return styles;
  }, [customSquareStyles, lastMoveSquares, selectedSquare]);

  // Click-to-move handler
  const handleSquareClick = (squareOrObj: any) => {
    if (isSolved || isFailed || isReplayingSolution || loading || !currentPuzzle) return;

    const square = typeof squareOrObj === 'string' ? squareOrObj : (squareOrObj?.square || '');
    if (!square) return;

    // 1. If nothing is selected, try selecting player piece
    if (!selectedSquare) {
      const piece = chessRef.current.get(square as any);
      if (piece && piece.color === chessRef.current.turn()) {
        setSelectedSquare(square);
        const moves = chessRef.current.moves({ square: square as any, verbose: true });
        const dots: Record<string, React.CSSProperties> = {};
        for (const m of moves) {
          if (m.captured) {
            dots[m.to] = {
              background: 'radial-gradient(circle, rgba(239, 68, 68, 0.7) 22%, transparent 23%)',
              boxShadow: 'inset 0 0 0 3px rgba(239, 68, 68, 0.6)',
              borderRadius: '50%',
            };
          } else {
            dots[m.to] = {
              background: 'radial-gradient(circle, rgba(16, 185, 129, 0.65) 24%, transparent 25%)',
              borderRadius: '50%',
            };
          }
        }
        setCustomSquareStyles(dots);
      }
      return;
    }

    // 2. If clicking same square, deselect
    if (square === selectedSquare) {
      setSelectedSquare(null);
      setCustomSquareStyles({});
      return;
    }

    // 3. If clicking another piece of player's color, switch selection
    const clickedPiece = chessRef.current.get(square as any);
    if (clickedPiece && clickedPiece.color === chessRef.current.turn()) {
      setSelectedSquare(square);
      const moves = chessRef.current.moves({ square: square as any, verbose: true });
      const dots: Record<string, React.CSSProperties> = {};
      for (const m of moves) {
        if (m.captured) {
          dots[m.to] = {
            background: 'radial-gradient(circle, rgba(239, 68, 68, 0.7) 22%, transparent 23%)',
            boxShadow: 'inset 0 0 0 3px rgba(239, 68, 68, 0.6)',
            borderRadius: '50%',
          };
        } else {
          dots[m.to] = {
            background: 'radial-gradient(circle, rgba(16, 185, 129, 0.65) 24%, transparent 25%)',
            borderRadius: '50%',
          };
        }
      }
      setCustomSquareStyles(dots);
      return;
    }

    // 4. Try making move from selectedSquare to square
    const moveUci = `${selectedSquare}${square}`;
    setSelectedSquare(null);
    setCustomSquareStyles({});
    checkMoveUci(moveUci);
  };

  // Interactive solution step review state
  const [solutionFens, setSolutionFens] = useState<string[]>([]);
  const [stepReviewIndex, setStepReviewIndex] = useState<number>(0);
  const animationIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const clearAnimationInterval = useCallback(() => {
    if (animationIntervalRef.current) {
      clearInterval(animationIntervalRef.current);
      animationIntervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearAnimationInterval();
    };
  }, [clearAnimationInterval]);

  const chessRef = useRef<Chess>(new Chess());

  // Retry currently displayed puzzle from scratch
  const handleRetryCurrentPuzzle = () => {
    if (!currentPuzzle) return;
    if (!currentPuzzle.solution || currentPuzzle.solution.length === 0) {
      setFeedback({ type: 'warn', text: 'Load the next puzzle to keep practising.' });
      return;
    }
    clearAnimationInterval();
    setIsSolved(false);
    setIsFailed(false);
    setIsReplayingSolution(false);
    setSolutionStep(0);
    setAttempts(1);
    setLives(MAX_CHANCES);
    setUserMoveInput('');
    setHintLevel(0);
    setCustomSquareStyles({});
    setStepReviewIndex(0);
    setBoardFen(currentPuzzle.fen);
    try {
      chessRef.current = new Chess(currentPuzzle.fen);
    } catch {
      chessRef.current = new Chess();
    }
    setFeedback({
      type: 'neutral',
      text: `Try again! Find the best move for ${currentPuzzle.sideToMove === 'white' ? 'White ⚪' : 'Black ⬛'}! (${MAX_CHANCES} chances remaining)`,
    });
    setPetReaction('Calculate all responses before making your move!');
  };

  // ── Server-checked puzzle flow ────────────────────────────────────────────────
  // The SERVER picks the puzzle, keeps the solution, checks every move, counts mistakes and hints,
  // and alone changes rating / XP / streak / the mistakes list. This screen only draws the board and
  // shows what the server says — it never receives the solution while a puzzle is open.
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [moveBusy, setMoveBusy] = useState(false);
  const startSeq = useRef(0);
  const skipAutoStartOnce = useRef(false);
  const moveBusyRef = useRef(false);
  /** The pending "opponent's reply" draw (cancelled if the puzzle changes or the page closes). */
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A pawn is on the last rank and the student has not chosen its piece yet. */
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string; color: 'w' | 'b' } | null>(null);
  const pendingPromotionRef = useRef<{ from: string; to: string; color: 'w' | 'b' } | null>(null);
  const openPromotionPicker = (p: { from: string; to: string; color: 'w' | 'b' } | null) => {
    pendingPromotionRef.current = p;
    setPendingPromotion(p);
  };
  useEffect(
    () => () => {
      if (replyTimerRef.current) clearTimeout(replyTimerRef.current);
    },
    []
  );
  const ratingRef = useRef(studentRating);
  ratingRef.current = studentRating;
  const ladderRef = useRef(ladderOffset);
  ladderRef.current = ladderOffset;
  /** Ask for a fresh puzzle with the current mode / filters (even when nothing else changed). */
  const bump = useCallback(() => setReloadTick((t) => t + 1), []);

  /** The server's numbers are the only numbers: rating, streak, counts, today's goal, review list. */
  const applyStats = useCallback((st: any) => {
    if (!st) return;
    if (typeof st.tacticalRating === 'number') setStudentRating(st.tacticalRating);
    if (typeof st.ratingEarned === 'boolean') setRatingEarned(st.ratingEarned);
    if (typeof st.currentStreak === 'number') setStreak(st.currentStreak);
    if (typeof st.bestStreak === 'number') setBestStreak(st.bestStreak);
    if (typeof st.totalSolved === 'number') setPuzzlesSolved(st.totalSolved);
    if (typeof st.totalAttempted === 'number') setPuzzlesAttempted(st.totalAttempted);
    if (Array.isArray(st.reviewMistakes)) setMistakesQueue(st.reviewMistakes);
    if (typeof st.todaySolved === 'number') setTodaySolved(st.todaySolved);
    if (typeof st.dailyGoalAchieved === 'boolean') setDailyGoalAchieved(st.dailyGoalAchieved);
  }, []);

  const loadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    const res = await attemptApi({ action: 'analytics' });
    if (res.ok) {
      applyStats(res.data.stats);
      if (res.data.analytics) setAnalytics(res.data.analytics);
    }
    setAnalyticsLoading(false);
  }, [applyStats]);

  /** Show a puzzle the server has just opened (or re-opened after a refresh). */
  const applyAttempt = useCallback((a: any, stats: any, resumed: boolean) => {
    const p = a.puzzle;
    setCurrentPuzzle(toTrainerPuzzle(p));
    setAttemptId(a.attemptId);
    setBoardFen(p.fen);
    try {
      chessRef.current = new Chess(p.fen);
    } catch {
      chessRef.current = new Chess();
    }
    setLastMoveSquares(p.opponentMove?.from && p.opponentMove?.to ? { from: p.opponentMove.from, to: p.opponentMove.to } : {});
    setLives(a.chancesLeft);
    setAttempts(MAX_CHANCES - a.chancesLeft + 1);
    setHintLevel((a.hintLevel || 0) as 0 | 1 | 2);
    setSolveStartTime(Date.now());
    if (p.id && !seenPuzzlesRef.current.includes(p.id)) seenPuzzlesRef.current.push(p.id);
    applyStats(stats);
    setFeedback({
      type: 'neutral',
      text: resumed
        ? `Welcome back — your puzzle is right where you left it. ${a.chancesLeft} ${a.chancesLeft === 1 ? 'chance' : 'chances'} remaining.`
        : `Find the best move for ${p.sideToMove === 'white' ? 'White ⚪' : 'Black ⬛'}! (${a.chancesLeft} chances remaining)`,
    });
    setPetReaction(
      p.source === 'ACADEMY'
        ? '♟️ Academy Curated Lesson Puzzle! Find the coach-assigned tactical sequence.'
        : '⚡ Rated tactical position loaded! Calculate all defensive replies.'
    );
  }, [applyStats]);

  // Ask the server for the next puzzle (mode, category, theme and level are only a REQUEST — the
  // server chooses, never repeats a puzzle the student solved, and says plainly when it has run out).
  const fetchPuzzle = useCallback(
    async (mode: TrainerMode, category: PuzzleCategory, idx: number) => {
      const seq = ++startSeq.current;
      clearAnimationInterval();
      setLoading(true);
      setIsSolved(false);
      setIsFailed(false);
      setIsReplayingSolution(false);
      setRatingDelta(null);
      setHintLevel(0);
      setCustomSquareStyles({});
      setSelectedSquare(null);
      setSolutionStep(0);
      setAttempts(1);
      setLives(MAX_CHANCES);
      setUserMoveInput('');
      setAttemptId(null);
      setSolutionFens([]);
      setStepReviewIndex(0);
      if (replyTimerRef.current) {
        clearTimeout(replyTimerRef.current);
        replyTimerRef.current = null;
      }
      openPromotionPicker(null);
      moveBusyRef.current = false;
      setMoveBusy(false);

      const activeTier =
        trainingMode === 'MANUAL' && difficultyTier !== 'AUTO' && difficultyTier !== 'ALL'
          ? difficultyTier
          : 'AUTO';
      const activeTheme =
        (mode === 'theme' || mode === 'rating' || mode === 'unlimited') && selectedTheme !== 'ALL'
          ? selectedTheme
          : undefined;

      const res = await attemptApi({
        action: 'start',
        mode,
        category,
        theme: activeTheme,
        tier: activeTier,
        rating: Math.max(400, ratingRef.current + ladderRef.current),
        exclude: seenPuzzlesRef.current.slice(-25),
        index: idx,
      });
      if (seq !== startSeq.current) return; // a newer request replaced this one

      if (!res.ok) {
        const code = res.data?.code;
        setCurrentPuzzle(null);
        if (code === 'no_mistakes') {
          setFeedback({ type: 'success', text: '🎉 Great job! You have zero failed puzzles in your mistake review queue.' });
          setPetReaction('All mistakes conquered! Switch to Unlimited Practice or Daily Challenge.');
        } else if (code === 'exhausted' || code === 'empty') {
          setFeedback({ type: 'warn', text: res.data?.error || 'No matching puzzles found for this theme/tier. Try another filter.' });
        } else {
          setFeedback({ type: 'error', text: res.data?.error || 'Failed to load puzzle. Please check your connection.' });
        }
        setLoading(false);
        return;
      }

      if (res.data.alreadySolvedToday) {
        const p = res.data.puzzle;
        setCurrentPuzzle(toTrainerPuzzle(p));
        setBoardFen(p.fen);
        try {
          chessRef.current = new Chess(p.fen);
        } catch {
          chessRef.current = new Chess();
        }
        setLastMoveSquares({});
        setIsSolved(true);
        applyStats(res.data.stats);
        setFeedback({
          type: 'success',
          text: `✓ Today's Daily Challenge completed! (+XP & rating awarded). You can review or practice unlimited puzzles.`,
        });
        setPetReaction('Daily Challenge completed for today! Keep up the great tactical momentum.');
        setLoading(false);
        return;
      }

      applyAttempt(res.data.attempt, res.data.stats, false);
      setLoading(false);
    },
    [difficultyTier, trainingMode, selectedTheme, clearAnimationInterval, applyStats, applyAttempt]
  );

  // On opening the page: FIRST pick up a puzzle that was left open (a refresh must not reset the
  // mistakes already made on it), and only then let the normal "load a puzzle" effect run.
  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await attemptApi({ action: 'resume' });
      if (!alive) return;
      if (res.ok) {
        applyStats(res.data.stats);
        const a = res.data.attempt;
        if (a) {
          skipAutoStartOnce.current = true;
          setPracticeMode(a.mode as TrainerMode);
          applyAttempt(a, res.data.stats, true);
          setLoading(false);
        }
      }
      setBootstrapped(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load a puzzle when the mode / category / filters change, or when asked to (bump).
  useEffect(() => {
    if (!bootstrapped) return;
    if (skipAutoStartOnce.current) {
      skipAutoStartOnce.current = false;
      return;
    }
    if (practiceMode === 'analytics') {
      loadAnalytics();
      return;
    }
    fetchPuzzle(practiceMode, selectedCategory, categoryIndex);
  }, [bootstrapped, practiceMode, selectedCategory, categoryIndex, selectedTheme, difficultyTier, trainingMode, reloadTick, fetchPuzzle, loadAnalytics]);

  // ── Moves ──────────────────────────────────────────────────────────────────

  /** Replay of a FINISHED puzzle (its solution has been revealed). Counts for nothing. */
  const checkMoveLocal = (rawMove: string): boolean => {
    if (!currentPuzzle) return false;
    const expectedMoveStr = currentPuzzle.solution[solutionStep];
    if (!expectedMoveStr) return false;

    // The piece to promote to is chosen in the picker before a move gets here (see checkMoveUci).
    const userMatched = findMatchingLegalMove(chessRef.current, rawMove.trim());
    const expectedMatched = findMatchingLegalMove(chessRef.current, expectedMoveStr);
    const isCorrect =
      !!userMatched &&
      !!expectedMatched &&
      userMatched.from === expectedMatched.from &&
      userMatched.to === expectedMatched.to &&
      (userMatched.promotion || '') === (expectedMatched.promotion || '');

    if (isCorrect && userMatched) {
      setLastMoveSquares({ from: userMatched.from, to: userMatched.to });
      try {
        chessRef.current.move({ from: userMatched.from as any, to: userMatched.to as any, promotion: userMatched.promotion as any });
        setBoardFen(chessRef.current.fen());
        playChessSound(userMatched.captured ? 'capture' : 'move');
      } catch (e) {
        console.warn('Could not execute player move:', e);
      }
      setUserMoveInput('');
      const nextStep = solutionStep + 1;
      setSolutionStep(nextStep);
      if (nextStep >= currentPuzzle.solution.length) {
        handleReplaySolved();
        return true;
      }
      const opponentReply = currentPuzzle.solution[nextStep];
      // The board stays locked until the opponent's reply is on it.
      moveBusyRef.current = true;
      setMoveBusy(true);
      replyTimerRef.current = setTimeout(() => {
        replyTimerRef.current = null;
        try {
          const oppMatched = findMatchingLegalMove(chessRef.current, opponentReply);
          if (oppMatched) {
            setLastMoveSquares({ from: oppMatched.from, to: oppMatched.to });
            chessRef.current.move({ from: oppMatched.from as any, to: oppMatched.to as any, promotion: oppMatched.promotion as any });
            playChessSound(oppMatched.captured ? 'capture' : 'move');
          }
          setBoardFen(chessRef.current.fen());
          setSolutionStep(nextStep + 1);
          if (nextStep + 1 >= currentPuzzle.solution.length) handleReplaySolved();
        } catch (e) {
          console.warn('Could not execute opponent reply:', e);
        } finally {
          moveBusyRef.current = false;
          setMoveBusy(false);
        }
      }, 400);
      setFeedback({ type: 'success', text: `Best move (${userMatched.san})! Continue the combination...` });
      return true;
    }

    const remainingLives = lives - 1;
    setLives(remainingLives);
    setAttempts((a) => a + 1);
    playChessSound('quiz_wrong');
    if (remainingLives > 0) {
      setFeedback({
        type: 'error',
        text: `❌ Move "${userMatched ? userMatched.san : rawMove.trim()}" is not best. ${remainingLives} ${remainingLives === 1 ? 'chance' : 'chances'} remaining! Try again.`,
      });
    } else {
      handleReplayFailed();
    }
    return false;
  };

  /** A move on a live (counting) puzzle: shown at once, then confirmed or taken back by the server. */
  const submitLiveMove = (rawMove: string): boolean => {
    if (!attemptId || moveBusyRef.current) return false;
    const raw = rawMove.trim();
    if (!raw) return false;

    // A pawn reaching the last rank never gets here without its piece: checkMoveUci opens the picker.
    const m = findMatchingLegalMove(chessRef.current, raw);
    if (!m) {
      setFeedback({ type: 'warn', text: 'That move is not legal in this position.' });
      return false;
    }

    // Optimistic board update.
    try {
      chessRef.current.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
    } catch {
      return false;
    }
    setBoardFen(chessRef.current.fen());
    setLastMoveSquares({ from: m.from, to: m.to });
    setUserMoveInput('');
    playChessSound(m.captured ? 'capture' : 'move');
    moveBusyRef.current = true;
    setMoveBusy(true);

    const sentFor = attemptId;
    (async () => {
      let res = await attemptApi({ action: 'move', attemptId: sentFor, move: raw });
      // The answer may be right but not saved yet (a database hiccup): the server keeps it and
      // finishes on a retry, so retry a few times before telling the student.
      for (let i = 0; i < 3 && !res.ok && SAVE_PENDING_CODES.includes(res.data?.code); i++) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
        res = await attemptApi({ action: 'move', attemptId: sentFor, move: raw });
      }
      moveBusyRef.current = false;
      setMoveBusy(false);
      handleVerdict(res, m.uci);
    })();
    return true;
  };

  const takeBackOptimisticMove = () => {
    try {
      chessRef.current.undo();
    } catch {}
    setBoardFen(chessRef.current.fen());
    setLastMoveSquares({});
  };

  const handleVerdict = (res: { ok: boolean; data: any }, playedUci: string) => {
    if (!res.ok) {
      const code = res.data?.code;
      if (SAVE_PENDING_CODES.includes(code)) {
        setFeedback({
          type: 'warn',
          text: "Your move was checked, but your result couldn't be saved yet. Refresh this page — it will be saved automatically.",
        });
        return;
      }
      takeBackOptimisticMove();
      if (code === 'attempt_not_found') {
        setAttemptId(null);
        setFeedback({ type: 'warn', text: 'This puzzle is no longer active. Load a new one to continue.' });
      } else {
        setFeedback({ type: 'error', text: res.data?.error || 'Could not check your move. Please try again.' });
      }
      return;
    }

    const d = res.data;
    if (d.verdict === 'illegal') {
      takeBackOptimisticMove();
      setFeedback({ type: 'warn', text: 'That move is not legal in this position.' });
      return;
    }
    if (d.verdict === 'promotion_needed') {
      takeBackOptimisticMove();
      setFeedback({ type: 'warn', text: 'Choose the piece you want to promote to (Queen, Rook, Bishop or Knight).' });
      return;
    }
    if (d.verdict === 'finished') {
      applyFinish(d.finish, d.stats);
      return;
    }

    if (d.verdict === 'wrong') {
      takeBackOptimisticMove();
      playChessSound('quiz_wrong');
      setLives(d.chancesLeft);
      setAttempts((a) => a + 1);
      if (d.finish) {
        applyFinish(d.finish, d.stats);
        return;
      }
      setFeedback({
        type: 'error',
        text: `❌ Move "${d.san}" is not best. ${d.chancesLeft} ${d.chancesLeft === 1 ? 'chance' : 'chances'} remaining! Try again.`,
      });
      setPetReaction(
        d.chancesLeft === 1
          ? '⚠️ Final chance! Double-check king safety and undefended pieces.'
          : `${d.chancesLeft} chances left! Take your time to calculate all lines.`
      );
      return;
    }

    // correct — make the board match exactly what the server accepted (e.g. an under-promotion)
    if (d.move && d.move.uci !== playedUci) {
      takeBackOptimisticMove();
      try {
        chessRef.current.move({ from: d.move.from, to: d.move.to, promotion: d.move.promotion });
        setBoardFen(chessRef.current.fen());
        setLastMoveSquares({ from: d.move.from, to: d.move.to });
      } catch {}
    }
    setSolutionStep((s) => s + (d.reply ? 2 : 1));

    const finishAfterReply = () => {
      if (d.finish) applyFinish(d.finish, d.stats);
    };

    if (d.reply) {
      // The board stays locked until the opponent's reply is drawn, so a fast next move can never
      // meet a board that is still waiting for it.
      moveBusyRef.current = true;
      setMoveBusy(true);
      replyTimerRef.current = setTimeout(() => {
        replyTimerRef.current = null;
        try {
          chessRef.current.move({ from: d.reply.from, to: d.reply.to, promotion: d.reply.promotion });
          setLastMoveSquares({ from: d.reply.from, to: d.reply.to });
          setBoardFen(chessRef.current.fen());
          playChessSound(d.reply.captured ? 'capture' : 'move');
        } catch (e) {
          console.warn('Could not execute opponent reply:', e);
        } finally {
          moveBusyRef.current = false;
          setMoveBusy(false);
        }
        finishAfterReply();
      }, 400);
    } else {
      finishAfterReply();
    }

    if (!d.finish) {
      setFeedback({ type: 'success', text: `Best move (${d.san})! Continue the combination...` });
      setPetReaction('Excellent! Now find the following blow!');
    }
  };

  // Handle a move from the board or the text box.
  const checkMoveUci = (rawMove: string): boolean => {
    if (!currentPuzzle || isSolved || isFailed || isReplayingSolution) return false;
    if (!rawMove || !rawMove.trim()) return false;
    // One move at a time: not while the server is checking one, the opponent's reply is being drawn,
    // or the student is still choosing a promotion piece.
    if (moveBusyRef.current || pendingPromotionRef.current) return false;

    // A pawn reaching the last rank: the STUDENT picks the piece (it may need to be a knight).
    const bare = /^([a-h][1-8])[-\s]?([a-h][1-8])$/i.exec(rawMove.trim());
    if (bare && isBarePromotion(chessRef.current, rawMove)) {
      setSelectedSquare(null);
      setCustomSquareStyles({});
      openPromotionPicker({ from: bare[1].toLowerCase(), to: bare[2].toLowerCase(), color: chessRef.current.turn() });
      return false; // the pawn goes back to its square until a piece is chosen
    }

    if (attemptId) return submitLiveMove(rawMove);
    return checkMoveLocal(rawMove);
  };

  const choosePromotion = (piece: PromotionPiece) => {
    const p = pendingPromotionRef.current;
    if (!p) return;
    openPromotionPicker(null);
    checkMoveUci(`${p.from}${p.to}${piece}`);
  };

  // Automated solution playback when puzzle fails or is forfeited
  const playSolutionAnimation = (solutionMoves: string[], startFen?: string) => {
    clearAnimationInterval();
    setIsReplayingSolution(true);
    let currentPly = 0;

    try {
      chessRef.current = new Chess(startFen ?? currentPuzzle!.fen);
      setBoardFen(chessRef.current.fen());
      setStepReviewIndex(0);
    } catch {}

    animationIntervalRef.current = setInterval(() => {
      if (currentPly >= solutionMoves.length) {
        clearAnimationInterval();
        setIsReplayingSolution(false);
        setStepReviewIndex(solutionMoves.length);
        return;
      }

      const moveStr = solutionMoves[currentPly];
      try {
        const matched = findMatchingLegalMove(chessRef.current, moveStr);
        if (matched) {
          chessRef.current.move({
            from: matched.from as any,
            to: matched.to as any,
            promotion: matched.promotion as any,
          });
          playChessSound(matched.captured ? 'capture' : 'move');
        } else {
          chessRef.current.move(moveStr);
          playChessSound(currentPly % 2 === 0 ? 'move' : 'capture');
        }
        setBoardFen(chessRef.current.fen());
        setStepReviewIndex(currentPly + 1);
      } catch (err) {
        console.warn('Animation move failed:', err);
      }

      currentPly++;
    }, 700);
  };

  // Step-by-step interactive inspection controls
  const handleStepBack = () => {
    clearAnimationInterval();
    setIsReplayingSolution(false);
    if (stepReviewIndex > 0) {
      const newIdx = stepReviewIndex - 1;
      setStepReviewIndex(newIdx);
      setBoardFen(solutionFens[newIdx]);
      playChessSound('move');
    }
  };

  const handleStepForward = () => {
    clearAnimationInterval();
    setIsReplayingSolution(false);
    if (stepReviewIndex < solutionFens.length - 1) {
      const newIdx = stepReviewIndex + 1;
      setStepReviewIndex(newIdx);
      setBoardFen(solutionFens[newIdx]);
      playChessSound('move');
    }
  };

  const handleStepToStart = () => {
    clearAnimationInterval();
    setIsReplayingSolution(false);
    setStepReviewIndex(0);
    setBoardFen(solutionFens[0]);
    playChessSound('move');
  };

  const handleStepToEnd = () => {
    clearAnimationInterval();
    setIsReplayingSolution(false);
    const last = solutionFens.length - 1;
    setStepReviewIndex(last);
    setBoardFen(solutionFens[last]);
    playChessSound('move');
  };

  const handleReplayAnimation = () => {
    if (currentPuzzle?.solution) {
      playSolutionAnimation(currentPuzzle.solution);
    }
  };

  // The server has ended the puzzle (solved, out of chances, or given up) and applied the rules.
  // Everything shown here — rating change, XP, streak, goal — is the server's answer.
  const applyFinish = (fin: any, stats: any) => {
    if (!fin) return;
    const v = fin.view || {};
    const solved = fin.result === 'solved';
    const reveal = fin.reveal || {};
    const line: string[] = Array.isArray(reveal.solution) ? reveal.solution : [];
    const startFen: string = reveal.startFen;

    applyStats(stats);
    setAttemptId(null);
    moveBusyRef.current = false;
    setMoveBusy(false);

    // From now on the board may show (and replay) the solution — the result is already decided.
    setCurrentPuzzle((p) =>
      p ? { ...p, solution: line, themes: reveal.themes || p.themes, explanation: reveal.explanation, title: p.title || reveal.title } : p
    );
    setSolutionFens(buildSolutionFens(startFen, line));
    setRatingDelta(v.kind === 'first' ? v.ratingDelta : null);
    setLadderOffset((prev) => (solved ? prev + 30 : Math.max(-500, prev - 50)));

    const goalNote = v.goalJustReached
      ? ` · 🏆 Daily goal reached! +${v.bonusXp} XP · ${v.streak}-day streak`
      : '';

    if (solved) {
      setIsSolved(true);
      playChessSound('victory');
      setStepReviewIndex(line.length);
      const secs = Math.max(1, Math.round((Date.now() - solveStartTime) / 1000));
      let text: string;
      if (v.kind === 'first') {
        const reduced = v.tier !== 'clean' ? ' (reduced: mistakes or hints used)' : '';
        text = `🎉 PUZZLE SOLVED in ${secs}s! (${v.ratingDelta >= 0 ? '+' : ''}${v.ratingDelta} ⭐, +${v.xpGain} XP)${reduced}${goalNote}`;
      } else if (v.kind === 'review') {
        text = v.reviewCleared
          ? `✅ Review solved! +${v.xpGain} XP — this mistake is cleared from your list 🎯${goalNote}`
          : v.xpGain > 0
          ? `✅ Review solved! +${v.xpGain} XP — solve it again on another day to clear it.${goalNote}`
          : `✅ Solved again today — solve it on a different day to clear it.`;
      } else {
        text = `🎉 PUZZLE SOLVED in ${secs}s! (Review practice: no rating or XP for puzzles you've solved before)`;
      }
      setFeedback({ type: 'success', text });
      setPetReaction('Masterful tactical vision! Keep this winning streak alive!');
    } else {
      setIsFailed(true);
      playChessSound('quiz_wrong');
      const lost = v.kind === 'first' ? ` (${v.ratingDelta} ⭐)` : '';
      setFeedback({
        type: 'error',
        text: fin.forfeit
          ? `🏳️ Gave up${lost}. Solution is replaying on the board:`
          : `❌ Out of chances! Puzzle failed${lost}. It's saved to your Review Mistakes list. Solution is replaying on the board:`,
      });
      setPetReaction("Don't worry! Analyzing missed tactics is how champions learn.");
      playSolutionAnimation(line, startFen);
    }
  };

  // Replay of a finished puzzle: nothing is recorded.
  const handleReplaySolved = () => {
    setIsSolved(true);
    playChessSound('victory');
    setStepReviewIndex(currentPuzzle?.solution ? currentPuzzle.solution.length : 0);
    setFeedback({ type: 'success', text: '🎉 Replay solved! (Practice only — it does not change your rating.)' });
  };

  const handleReplayFailed = () => {
    if (!currentPuzzle) return;
    setIsFailed(true);
    setFeedback({ type: 'error', text: '❌ Out of chances on the replay. Solution is replaying on the board:' });
    playSolutionAnimation(currentPuzzle.solution, currentPuzzle.fen);
  };

  // "Give Up" on a live puzzle: the server counts it as a failed attempt and shows the answer.
  const handleGiveUp = async () => {
    if (!currentPuzzle) return;
    if (!attemptId) {
      handleReplayFailed();
      return;
    }
    const res = await attemptApi({ action: 'giveup', attemptId });
    if (!res.ok) {
      if (res.data?.code === 'attempt_not_found') setAttemptId(null);
      setFeedback({ type: 'error', text: res.data?.error || 'Could not give up this puzzle. Please try again.' });
      return;
    }
    applyFinish(res.data.finish, res.data.stats);
  };

  // AI Coach clue: asked of the server (it counts as a hint towards the reward, and never gives the move).
  const handleRequestHint = async () => {
    if (!currentPuzzle || isSolved || isFailed || isReplayingSolution || hintLevel > 0) return;
    if (!attemptId) {
      setFeedback({ type: 'warn', text: 'Hints are only available on puzzles that count towards your rating.' });
      return;
    }
    const res = await attemptApi({ action: 'hint', attemptId });
    if (!res.ok) {
      if (res.data?.code === 'attempt_not_found') setAttemptId(null);
      setFeedback({ type: 'error', text: res.data?.error || 'Could not get a hint right now.' });
      return;
    }
    setHintLevel(Math.min(2, res.data.level) as 1 | 2);
    setFeedback({ type: 'warn', text: `🧠 AI Coach Clue: ${res.data.hint}` });
    setPetReaction(`Coach says: “${res.data.hint}”`);
  };

  // Piece drop handler on board
  const handlePieceDrop = (sourceOrObj: any, targetArg?: string): boolean => {
    if (isSolved || isFailed || isReplayingSolution || loading || !currentPuzzle) return false;

    let source = '';
    let target = '';
    if (sourceOrObj && typeof sourceOrObj === 'object' && sourceOrObj.sourceSquare) {
      source = sourceOrObj.sourceSquare;
      target = sourceOrObj.targetSquare;
    } else if (typeof sourceOrObj === 'string' && targetArg) {
      source = sourceOrObj;
      target = targetArg;
    }

    if (!source || !target) return false;

    const uci = `${source}${target}`.toLowerCase();
    return checkMoveUci(uci);
  };

  const canAdvance = isSolved || isFailed;

  const handleNextPuzzle = () => {
    clearAnimationInterval();

    if (!canAdvance) {
      setFeedback({
        type: 'warn',
        text: '🔒 Puzzle in progress! You must solve it or click "Give Up" to advance.',
      });
      return;
    }

    // The effect that follows these state changes asks the server for the next puzzle.
    if (practiceMode === 'daily') setPracticeMode('unlimited');
    setCategoryIndex((prev) => prev + 1);
    bump();
  };

  const coachAvatarState: CoachAvatarState = isSolved
    ? 'completed'
    : isFailed
    ? 'incorrect'
    : hintLevel > 0
    ? 'hint'
    : attempts > 1
    ? 'incorrect'
    : loading
    ? 'idle'
    : 'puzzle_start';

  const baseOrientation = currentPuzzle?.sideToMove === 'black' ? 'black' : 'white';
  const effectiveOrientation = boardFlipped
    ? (baseOrientation === 'white' ? 'black' : 'white')
    : baseOrientation;

  const accuracyPct = puzzlesAttempted > 0 ? Math.round((puzzlesSolved / puzzlesAttempted) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* ── Mode Navigation Bar ── */}
      <div className="bg-[#0c0d10] border border-neutral-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 shadow-lg">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'daily', label: 'Daily Puzzle', icon: '⭐', activeClass: 'bg-amber-500 text-black border-amber-400 shadow-gold' },
            { id: 'theme', label: 'By Theme', icon: '🎯', activeClass: 'bg-white text-black border-white' },
            { id: 'rating', label: 'By Difficulty', icon: '📊', activeClass: 'bg-emerald-500 text-black border-emerald-400' },
            { id: 'unlimited', label: 'Random Practice', icon: '♾️', activeClass: 'bg-amber-500/20 text-amber-300 border-amber-400/60' },
            { id: 'mistakes', label: `Review Mistakes${mistakesQueue.length > 0 ? ` (${mistakesQueue.length})` : ''}`, icon: '🔁', activeClass: 'bg-rose-600 text-white border-rose-500' },
            { id: 'analytics', label: 'Progress & Stats', icon: '📈', activeClass: 'bg-amber-500 text-black border-amber-400' },
          ].map((m) => {
            const active = practiceMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  const newMode = m.id as TrainerMode;
                  setPracticeMode(newMode);
                  setCategoryIndex(0);
                  if (newMode === 'rating' && trainingMode === 'AUTOMATIC' && difficultyTier === 'AUTO') {
                    setTrainingMode('MANUAL');
                    setDifficultyTier('BEGINNER');
                  }
                  bump();
                }}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 border ${
                  active ? m.activeClass : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800 border-neutral-800'
                }`}
              >
                <span>{m.icon}</span>
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        {/* Manual vs Automatic Difficulty Progression Toggle */}
        {practiceMode !== 'daily' && practiceMode !== 'mistakes' && practiceMode !== 'analytics' && (
          <div className="flex items-center gap-1 bg-neutral-950 border border-neutral-800 rounded-xl p-1">
            <button
              type="button"
              onClick={() => {
                setTrainingMode('AUTOMATIC');
                setDifficultyTier('AUTO');
                bump();
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                trainingMode === 'AUTOMATIC'
                  ? 'bg-emerald-500 text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
              title="Gradually adjusts puzzle difficulty based on your solving streak without altering your official rating"
            >
              🤖 Auto Adaptive
            </button>
            <button
              type="button"
              onClick={() => {
                setTrainingMode('MANUAL');
                if (difficultyTier === 'AUTO') setDifficultyTier('BEGINNER');
                bump();
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                trainingMode === 'MANUAL'
                  ? 'bg-amber-500 text-black'
                  : 'text-neutral-400 hover:text-white'
              }`}
              title="Manually lock a specific rating tier"
            >
              🎛️ Manual Level
            </button>
          </div>
        )}
      </div>

      {/* ── Analytics Dashboard View ── */}
      {practiceMode === 'analytics' && (
        <PuzzleAnalyticsPanel
          analytics={analytics}
          loading={analyticsLoading}
          currentStreak={streak}
          bestStreak={bestStreak}
          tacticalRating={studentRating}
          ratingEarned={ratingEarned}
          onRefresh={loadAnalytics}
          onPracticeTheme={(themeId) => {
            setSelectedTheme(themeId);
            setPracticeMode('theme');
            setCategoryIndex(0);
            bump();
          }}
        />
      )}

      {/* ── Theme Grid + Combined Difficulty Filter (shown when mode === 'theme') ── */}
      {practiceMode === 'theme' && (
        <div className="bg-[#0c0d10] border border-neutral-800 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {THEME_GROUPS.map((grp) => (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => setActiveThemeGroup(grp.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition border ${
                    activeThemeGroup === grp.id
                      ? 'bg-amber-500 text-black border-amber-400'
                      : 'bg-neutral-900 text-neutral-400 hover:text-white border-neutral-800'
                  }`}
                >
                  {grp.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setSelectedTheme('ALL');
                  setCategoryIndex(0);
                  bump();
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition border ${
                  selectedTheme === 'ALL'
                    ? 'bg-white text-black border-white'
                    : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800 border-neutral-800'
                }`}
              >
                ⚡ All Themes
              </button>
            </div>

            {/* Combined Difficulty Filter */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Difficulty:</span>
              <button
                type="button"
                onClick={() => {
                  setTrainingMode('AUTOMATIC');
                  setDifficultyTier('AUTO');
                  bump();
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                  trainingMode === 'AUTOMATIC' || difficultyTier === 'AUTO'
                    ? 'bg-emerald-500 text-black border-emerald-400'
                    : 'bg-neutral-900 text-neutral-400 border-neutral-800 hover:text-white'
                }`}
              >
                Auto
              </button>
              {DIFFICULTY_LEVELS.map((lvl) => {
                const active = trainingMode === 'MANUAL' && difficultyTier === lvl.id;
                return (
                  <button
                    key={lvl.id}
                    type="button"
                    onClick={() => {
                      setTrainingMode('MANUAL');
                      setDifficultyTier(lvl.id);
                      setCategoryIndex(0);
                      bump();
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                      active
                        ? 'bg-amber-500 text-black border-amber-400'
                        : 'bg-neutral-900 text-neutral-400 border-neutral-800 hover:text-white'
                    }`}
                  >
                    {lvl.label} ({lvl.rangeLabel})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {LICHESS_THEMES.filter((t) => t.group === activeThemeGroup).map((th) => {
              const active = selectedTheme === th.id;
              return (
                <button
                  key={th.id}
                  type="button"
                  title={th.description}
                  onClick={() => {
                    setSelectedTheme(th.id);
                    setCategoryIndex(0);
                    bump();
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 border ${
                    active
                      ? 'bg-emerald-500 text-black border-emerald-400 shadow-sm'
                      : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800 border-neutral-800'
                  }`}
                >
                  <span>{th.icon}</span>
                  <span>{th.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Difficulty Tier Cards + Optional Theme Filter (shown when mode === 'rating') ── */}
      {practiceMode === 'rating' && (
        <div className="bg-[#0c0d10] border border-neutral-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] font-extrabold text-amber-400 uppercase tracking-widest">
              Select Difficulty Band (Strict Rating Range):
            </p>
            <div className="flex items-center gap-2 bg-neutral-950 border border-neutral-800 rounded-xl px-3 py-1.5">
              <span className="text-[10px] text-neutral-400 font-bold uppercase">Theme Filter:</span>
              <select
                value={selectedTheme}
                onChange={(e) => {
                  setSelectedTheme(e.target.value);
                  setCategoryIndex(0);
                  bump();
                }}
                className="bg-transparent text-xs font-semibold text-amber-300 focus:outline-none cursor-pointer"
              >
                {THEME_LIST.map((th) => (
                  <option key={th.id} value={th.id} className="bg-neutral-950 text-white">
                    {th.icon} {th.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setTrainingMode('AUTOMATIC');
                setDifficultyTier('AUTO');
                setCategoryIndex(0);
                bump();
              }}
              className={`p-3 rounded-xl text-center transition-all border flex flex-col items-center gap-1 ${
                trainingMode === 'AUTOMATIC' || difficultyTier === 'AUTO'
                  ? 'bg-emerald-500 text-black border-emerald-400 shadow-md'
                  : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800 border-neutral-800'
              }`}
            >
              <span className="text-xl">🎯</span>
              <span className="text-[11px] font-extrabold leading-tight">Adaptive Auto</span>
              <span className="text-[10px] opacity-80">Matches Your Skill</span>
            </button>
            {DIFFICULTY_LEVELS.map((tier) => {
              const active = trainingMode === 'MANUAL' && difficultyTier === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => {
                    setTrainingMode('MANUAL');
                    setDifficultyTier(tier.id);
                    setCategoryIndex(0);
                    bump();
                  }}
                  className={`p-3 rounded-xl text-center transition-all border flex flex-col items-center gap-1 ${
                    active
                      ? 'bg-amber-500 text-black border-amber-400 shadow-md'
                      : 'bg-neutral-900 text-neutral-300 hover:bg-neutral-800 border-neutral-800'
                  }`}
                >
                  <span className="text-xl">{tier.icon}</span>
                  <span className="text-[11px] font-extrabold leading-tight">{tier.label}</span>
                  <span className="text-[10px] font-mono opacity-80">{tier.rangeLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Random Puzzle mode category + theme + difficulty bar ── */}
      {practiceMode === 'unlimited' && (
        <div className="bg-[#0c0d10] border border-neutral-800 rounded-2xl p-3 flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Category:</span>
            {(['TACTICS', 'CHECKMATE', 'CALCULATION', 'ENDGAME', 'MIXED'] as PuzzleCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  setCategoryIndex(0);
                  bump();
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all border ${
                  selectedCategory === cat
                    ? 'bg-amber-500 text-black border-amber-400'
                    : 'bg-neutral-900 text-neutral-400 hover:text-white border-neutral-800'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 bg-neutral-950 border border-neutral-800 rounded-xl px-2.5 py-1">
            <span className="text-[10px] text-neutral-400 font-bold uppercase">Theme:</span>
            <select
              value={selectedTheme}
              onChange={(e) => {
                setSelectedTheme(e.target.value);
                setCategoryIndex(0);
                bump();
              }}
              className="bg-transparent text-xs font-semibold text-amber-300 focus:outline-none cursor-pointer"
            >
              {THEME_LIST.map((th) => (
                <option key={th.id} value={th.id} className="bg-neutral-950 text-white">{th.icon} {th.label}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5 bg-neutral-950 border border-neutral-800 rounded-xl px-2.5 py-1">
            <span className="text-[10px] text-neutral-400 font-bold uppercase">Level:</span>
            <select
              value={trainingMode === 'AUTOMATIC' ? 'AUTO' : difficultyTier}
              onChange={(e) => {
                const v = e.target.value as DifficultySelection;
                if (v === 'AUTO') {
                  setTrainingMode('AUTOMATIC');
                  setDifficultyTier('AUTO');
                } else {
                  setTrainingMode('MANUAL');
                  setDifficultyTier(v);
                }
                setCategoryIndex(0);
                bump();
              }}
              className="bg-transparent text-xs font-semibold text-emerald-300 focus:outline-none cursor-pointer"
            >
              <option value="AUTO" className="bg-neutral-950 text-white">🎯 Auto Adaptive</option>
              {DIFFICULTY_LEVELS.map((lvl) => (
                <option key={lvl.id} value={lvl.id} className="bg-neutral-950 text-white">
                  {lvl.icon} {lvl.label} ({lvl.rangeLabel})
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {practiceMode !== 'analytics' && (
      <>

      {/* Daily Tactical Quota Progress Banner */}
      <div className="bg-slate-900 border border-slate-800 p-3.5 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-xl shrink-0">
            🎯
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-extrabold text-white">Daily Tactical Quota:</span>
              <span className="text-amber-400 font-mono font-black text-xs">{Math.min(todaySolved, 5)} / 5 Solved</span>
              {dailyGoalAchieved && (
                <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-extrabold px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                  <span>👑</span>
                  <span>Daily Master Achieved (+50 XP)</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Solve 5 puzzles daily to earn the Daily Master badge and keep your solving streak alive!
            </p>
          </div>
        </div>

        {/* 5-Step Progress Indicators */}
        <div className="flex items-center gap-1.5 shrink-0">
          {[1, 2, 3, 4, 5].map((step) => (
            <div
              key={step}
              className={`w-7 h-7 rounded-xl flex items-center justify-center text-xs font-black transition-all ${
                todaySolved >= step
                  ? 'bg-amber-500 text-slate-950 shadow-gold scale-105'
                  : 'bg-slate-950 border border-slate-800 text-slate-500'
              }`}
              title={`Puzzle ${step} of 5`}
            >
              {step === 5 ? (todaySolved >= 5 ? '👑' : '5') : (todaySolved >= step ? '✓' : step)}
            </div>
          ))}
        </div>
      </div>

      {/* KPI Stats Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Tactics Rating</p>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-xl font-extrabold font-mono text-amber-400">{studentRating}</span>
              {ratingDelta !== null && (
                <span
                  className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${
                    ratingDelta > 0 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'
                  }`}
                >
                  {ratingDelta > 0 ? `+${ratingDelta}` : ratingDelta}
                </span>
              )}
            </div>
          </div>
          <span className="text-2xl">⭐</span>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Solving Streak</p>
            <p className="text-xl font-extrabold font-mono text-emerald-400 mt-0.5">{streak} 🔥</p>
          </div>
          <span className="text-2xl">🔥</span>
        </div>

        <div className="bg-[#0c0d10] border border-neutral-800 p-4 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-wider">Solved / Accuracy</p>
            <p className="text-xl font-extrabold font-mono text-emerald-400 mt-0.5">
              {puzzlesSolved} / {puzzlesAttempted}{' '}
              <span className="text-xs text-amber-400">({accuracyPct}%)</span>
            </p>
          </div>
          <span className="text-2xl">🎯</span>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Puzzle Difficulty</p>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="text-xl font-extrabold font-mono text-purple-400">
                {currentPuzzle?.rating || '—'}
              </span>
              {ladderOffset !== 0 && (
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                    ladderOffset > 0
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                  }`}
                  title="Dynamic Ladder: +30 on solve, -50 on fail"
                >
                  Ladder {ladderOffset > 0 ? `+${ladderOffset}` : ladderOffset}
                </span>
              )}
              {currentPuzzle?.source === 'ACADEMY' && (
                <span className="text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 px-1 py-0.2 rounded uppercase">
                  Academy
                </span>
              )}
            </div>
          </div>
          <span className="text-2xl">⚡</span>
        </div>
      </div>

      {/* Main Solver Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Interactive Board Column */}
        <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-3xl p-5 flex flex-col items-center justify-center">
          <div className="w-full max-w-[500px] aspect-square relative rounded-xl overflow-hidden shadow-2xl">
            {loading ? (
              <div className="absolute inset-0 bg-slate-950/80 flex flex-col items-center justify-center text-slate-400 text-xs font-bold gap-3 z-10">
                <span className="text-3xl animate-spin">⏳</span>
                <span>Selecting skill-matched puzzle...</span>
              </div>
            ) : null}

            {isReplayingSolution && (
              <div className="absolute top-2 left-2 z-20 px-3 py-1 rounded-lg bg-red-600/90 text-white text-[11px] font-bold shadow-lg animate-pulse flex items-center gap-1.5">
                <span>▶️</span>
                <span>Demonstrating Winning Solution...</span>
              </div>
            )}

            <ChessboardComponent
              position={boardFen}
              onPieceDrop={handlePieceDrop}
              onSquareClick={handleSquareClick}
              boardOrientation={effectiveOrientation}
              customDarkSquareStyle={{ backgroundColor: '#b58863' }}
              customLightSquareStyle={{ backgroundColor: '#f0d9b5' }}
              customPieces={customChessPieces}
              customSquareStyles={getCustomSquareStyles()}
              customBoardStyle={{
                borderRadius: '0.75rem',
                boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
              }}
              animationDuration={250}
              arePiecesDraggable={!isSolved && !isFailed && !isReplayingSolution && !loading && !moveBusy && !pendingPromotion}
            />

            {pendingPromotion && (
              <PromotionPicker
                color={pendingPromotion.color}
                onPick={choosePromotion}
                onCancel={() => openPromotionPicker(null)}
              />
            )}
          </div>

          {/* Board Utility Bar: Flip Board + Reset */}
          <div className="w-full max-w-[500px] mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setBoardFlipped((f) => !f)}
              className="px-3 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 text-xs font-bold transition flex items-center gap-1.5"
              title="Flip chessboard perspective"
            >
              <span>🔄</span>
              <span>Flip Board ({effectiveOrientation === 'white' ? 'White Bottom' : 'Black Bottom'})</span>
            </button>
            {canAdvance && (
              <button
                type="button"
                onClick={handleRetryCurrentPuzzle}
                disabled={loading || isReplayingSolution}
                className="px-3 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-amber-400 text-xs font-bold transition flex items-center gap-1.5"
              >
                <span>↺</span>
                <span>Reset Puzzle</span>
              </button>
            )}
          </div>

          {/* Interactive Step-by-Step Solution Walkthrough Controls */}
          {canAdvance && solutionFens.length > 1 && (
            <div className="w-full max-w-[500px] mt-3 p-2 bg-slate-950/90 border border-slate-800 rounded-2xl flex items-center justify-between gap-2 shadow-inner">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleStepToStart}
                  disabled={isReplayingSolution || stepReviewIndex === 0}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 text-xs font-bold transition"
                  title="Go to starting position"
                >
                  ⏮️
                </button>
                <button
                  type="button"
                  onClick={handleStepBack}
                  disabled={isReplayingSolution || stepReviewIndex === 0}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 text-xs font-bold transition flex items-center gap-1"
                  title="Previous move"
                >
                  <span>◀</span>
                  <span className="hidden sm:inline text-[11px]">Prev</span>
                </button>
              </div>

              <div className="text-center">
                <span className="text-[11px] font-mono font-bold text-amber-400">
                  Move {stepReviewIndex} / {solutionFens.length - 1}
                </span>
                <span className="text-[10px] text-slate-400 block">
                  {stepReviewIndex === 0
                    ? 'Puzzle Start'
                    : stepReviewIndex === solutionFens.length - 1
                    ? 'Solution Complete'
                    : 'Tactical Line'}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleStepForward}
                  disabled={isReplayingSolution || stepReviewIndex >= solutionFens.length - 1}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 text-xs font-bold transition flex items-center gap-1"
                  title="Next move"
                >
                  <span className="hidden sm:inline text-[11px]">Next</span>
                  <span>▶</span>
                </button>
                <button
                  type="button"
                  onClick={handleStepToEnd}
                  disabled={isReplayingSolution || stepReviewIndex >= solutionFens.length - 1}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 text-xs font-bold transition"
                  title="Go to final position"
                >
                  ⏭️
                </button>
                <button
                  type="button"
                  onClick={handleReplayAnimation}
                  disabled={isReplayingSolution}
                  className="p-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 text-amber-400 text-xs font-bold transition ml-1"
                  title="Replay animated walkthrough"
                >
                  🔁
                </button>
              </div>
            </div>
          )}

          {/* Pet Companion Dialogue Banner */}
          <div className="w-full max-w-[500px] mt-4 p-3 rounded-2xl bg-slate-950/60 border border-slate-800 flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-base shrink-0">
              🐾
            </div>
            <p className="text-xs text-slate-300 italic leading-snug">
              &ldquo;{petReaction}&rdquo;
            </p>
          </div>
        </div>

        {/* Puzzle Details & Controls */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            {/* 👨‍🏫 ChessHub Academy Coach Avatar */}
            <ChessCoachAvatar
              state={coachAvatarState}
              customMessage={
                isSolved
                  ? 'Great job! Puzzle solved!'
                  : isFailed
                  ? 'Almost! Check the solution walkthrough below.'
                  : hintLevel > 0 && currentPuzzle?.hint1
                  ? currentPuzzle.hint1
                  : undefined
              }
            />

            <div className="border-b border-slate-800 pb-4 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-amber-400 uppercase tracking-widest block">
                  {practiceMode === 'daily'
                    ? 'Official Daily Challenge'
                    : practiceMode === 'mistakes'
                    ? 'Reviewing Failed Mistake'
                    : `${selectedCategory} Practice`}
                </span>

                <div className="flex items-center gap-2">
                  <span
                    className="text-[10px] font-bold text-slate-400 bg-slate-800/80 border border-slate-700/50 px-2 py-0.5 rounded-full flex items-center gap-1"
                    title="Zen Mode: Purely untimed calculation. Take all the time you need to calculate thoroughly."
                  >
                    <span>🧘</span>
                    <span className="hidden sm:inline">Zen Mode • Untimed</span>
                  </span>

                  {/* Lives Hearts (6 chances) */}
                  <div
                    className="flex items-center gap-1 bg-slate-800/60 border border-slate-700/50 px-2.5 py-1 rounded-full text-xs shadow-inner"
                    title={`${lives} / ${MAX_CHANCES} chances remaining`}
                  >
                    <div className="flex items-center gap-0.5">
                      {Array.from({ length: MAX_CHANCES }).map((_, idx) => (
                        <span
                          key={idx}
                          className={`text-sm transition-transform duration-200 ${
                            idx < lives
                              ? 'scale-100 opacity-100'
                              : 'scale-90 opacity-20 grayscale'
                          }`}
                        >
                          {idx < lives ? '❤️' : '🖤'}
                        </span>
                      ))}
                    </div>
                    <span className="text-[10px] font-mono font-bold text-amber-300 ml-1">
                      {lives}/{MAX_CHANCES}
                    </span>
                  </div>
                </div>
              </div>

              <h3 className="font-heading font-extrabold text-lg text-white mt-1">
                {currentPuzzle?.sideToMove === 'white' ? 'White to Play & Win' : 'Black to Play & Win'}
              </h3>
              <p className="text-xs text-slate-400 mt-1 flex items-center gap-2">
                <span>Puzzle ID:</span>
                <strong className="text-slate-300 font-mono">{currentPuzzle?.id || '—'}</strong>
                {currentPuzzle?.source === 'ACADEMY' && (
                  <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300">
                    Coach Curated
                  </span>
                )}
              </p>
            </div>

            {/* Themes (revealed after completion) */}
            {canAdvance && currentPuzzle?.themes && currentPuzzle.themes.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {currentPuzzle.themes.slice(0, 6).map((th) => (
                  <span key={th} className="px-2 py-0.5 rounded-md bg-neutral-900 border border-neutral-800 text-amber-300 text-[10px] font-semibold">
                    #{getThemeLabel(th)}
                  </span>
                ))}
              </div>
            )}

            {/* Daily Puzzle Explanation / Next-Day Info */}
            {practiceMode === 'daily' && canAdvance && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-neutral-200 space-y-1">
                <p className="font-bold text-amber-300">
                  {currentPuzzle?.explanation ? 'Solution Insight:' : 'Daily Challenge Status:'}
                </p>
                {currentPuzzle?.explanation && (
                  <p className="text-neutral-300 leading-relaxed">{currentPuzzle.explanation}</p>
                )}
                <p className="text-[11px] text-neutral-400">
                  Next official Daily Puzzle unlocks tomorrow at 00:00 IST.
                </p>
              </div>
            )}

            {/* Move Input Form (Alternative to drag & drop) */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                checkMoveUci(userMoveInput);
              }}
              className="space-y-2"
            >
              <div className="flex gap-2">
                <input
                  type="text"
                  value={userMoveInput}
                  disabled={isSolved || isFailed || isReplayingSolution}
                  onChange={(e) => setUserMoveInput(e.target.value)}
                  placeholder="Play on board or enter move (e.g. Nd6+, f5d6, e4)..."
                  className="flex-grow px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white font-mono text-xs focus:outline-none focus:border-amber-400 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={isSolved || isFailed || isReplayingSolution}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold rounded-xl text-xs disabled:opacity-50"
                >
                  Submit
                </button>
              </div>
            </form>

            {/* Feedback Alert */}
            <div
              className={`p-3.5 rounded-xl text-xs font-semibold transition-all ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'
                  : feedback.type === 'error'
                  ? 'bg-red-500/15 border border-red-500/30 text-red-300'
                  : feedback.type === 'warn'
                  ? 'bg-amber-500/15 border border-amber-500/30 text-amber-300'
                  : 'bg-slate-800/60 border border-slate-700/60 text-slate-300'
              }`}
            >
              {feedback.text}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRequestHint}
                  disabled={isSolved || isFailed || isReplayingSolution || hintLevel > 0}
                  className="px-3 py-2 bg-purple-950/40 hover:bg-purple-900/60 disabled:opacity-40 text-purple-300 border border-purple-800/60 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                  title="Get an AI Coach conceptual clue without revealing board coordinates"
                >
                  <span>🧠</span>
                  <span>{hintLevel > 0 ? 'Coach Clue' : 'AI Hint'}</span>
                </button>

                {(isSolved || isFailed || attempts > 1) && (
                  <button
                    type="button"
                    onClick={handleRetryCurrentPuzzle}
                    disabled={loading || isReplayingSolution}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                    title="Try solving this puzzle again from the start"
                  >
                    <span>🔄</span>
                    <span>Retry</span>
                  </button>
                )}
              </div>

              {!canAdvance ? (
                <button
                  type="button"
                  onClick={() => setShowForfeitModal(true)}
                  disabled={loading || isReplayingSolution}
                  className="px-3 py-2 bg-red-950/60 hover:bg-red-900/80 text-red-300 border border-red-800/60 rounded-xl text-xs font-bold transition flex items-center gap-1"
                >
                  <span>🏳️</span>
                  <span>Show Solution / Give Up</span>
                </button>
              ) : (
                solutionFens.length > 1 && (
                  <button
                    type="button"
                    onClick={handleReplayAnimation}
                    disabled={isReplayingSolution}
                    className="px-3 py-2 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 rounded-xl text-xs font-bold transition flex items-center gap-1"
                  >
                    <span>▶️</span>
                    <span>Show Solution</span>
                  </button>
                )
              )}
            </div>

            {/* Next Puzzle Button: Strictly locked until puzzle is solved or forfeited */}
            <button
              type="button"
              onClick={handleNextPuzzle}
              disabled={!canAdvance}
              className={`w-full py-2.5 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-1.5 ${
                canAdvance
                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-gold cursor-pointer'
                  : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed opacity-60'
              }`}
            >
              <span>{canAdvance ? 'Next Puzzle →' : '🔒 Solve or Give Up to Advance'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Give Up / Forfeit Confirmation Modal */}
      {showForfeitModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-5 max-w-sm w-full space-y-4 shadow-2xl text-white">
            <div className="flex items-center gap-3">
              <span className="text-2xl">⚠️</span>
              <h4 className="font-bold text-sm">Give Up & View Solution?</h4>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Forfeiting this puzzle will count as an unsolved attempt, apply a small tactical rating penalty, and queue this puzzle in your <strong>Review Mistakes</strong> tab. The winning solution will then be demonstrated on the board.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowForfeitModal(false)}
                className="px-3.5 py-1.5 rounded-xl border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800 transition"
              >
                Keep Trying
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowForfeitModal(false);
                  handleGiveUp();
                }}
                className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold transition"
              >
                Confirm Give Up
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
