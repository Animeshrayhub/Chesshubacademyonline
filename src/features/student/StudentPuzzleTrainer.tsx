'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Chess } from 'chess.js';
import { wrapChessboard } from '@/components/dashboard/ui/ChessboardWrapper';
import { recordStudentActivityAction } from '@/actions/activity';
import { playChessSound } from '@/utils/chessAudio';
import {
  recordPuzzleAttempt,
  getStudentPuzzleStats,
  saveStudentPuzzleStats,
  hydrateStatsFromDb,
  getTodayDateString,
} from '@/lib/puzzles/progress';
import ChessCoachAvatar, { CoachAvatarState } from '@/components/dashboard/ui/ChessCoachAvatar';
import { customChessPieces } from '@/components/dashboard/ui/ChessPieces';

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

export interface MatchedMove {
  from: string;
  to: string;
  promotion?: string;
  san: string;
  uci: string;
  captured?: string;
}

/**
 * Robustly matches any move representation (SAN like "Nd6+", "O-O", "Nxc8" or UCI like "f5d6", "e7e8q")
 * against the legal moves of the current board position.
 */
export function findMatchingLegalMove(game: Chess, moveStr: string): MatchedMove | null {
  if (!moveStr || !game) return null;
  const raw = moveStr.trim();
  const clean = raw.toLowerCase().replace(/[\s\-\#\+\!\?\=x]/g, '');

  let legalMoves: any[] = [];
  try {
    legalMoves = game.moves({ verbose: true });
  } catch {
    return null;
  }

  for (const m of legalMoves) {
    const uci = `${m.from}${m.to}${m.promotion || ''}`.toLowerCase();
    const san = m.san;
    const cleanSan = san.toLowerCase().replace(/[\s\-\#\+\!\?\=x]/g, '');

    // 1. Direct UCI match (e.g. "f5d6", "e7e8q")
    if (uci === raw.toLowerCase() || uci === clean) {
      return { from: m.from, to: m.to, promotion: m.promotion, san: m.san, uci, captured: m.captured };
    }

    // 2. Direct SAN match (e.g. "Nd6+", "O-O", "Nxc8")
    if (san.toLowerCase() === raw.toLowerCase() || san === raw) {
      return { from: m.from, to: m.to, promotion: m.promotion, san: m.san, uci, captured: m.captured };
    }

    // 3. Sanitized SAN match (e.g. "nd6", "nxc8" vs "Nd6+", "Nxc8")
    if (cleanSan === clean) {
      return { from: m.from, to: m.to, promotion: m.promotion, san: m.san, uci, captured: m.captured };
    }

    // 4. Match stripped check/exclamation symbols e.g. "Nd6" vs "Nd6+"
    const rawNoPunct = raw.replace(/[\+\#\!]*/g, '').toLowerCase();
    const sanNoPunct = san.replace(/[\+\#\!]*/g, '').toLowerCase();
    if (sanNoPunct === rawNoPunct) {
      return { from: m.from, to: m.to, promotion: m.promotion, san: m.san, uci, captured: m.captured };
    }
  }

  // 5. Fallback via chess.js parse
  try {
    const temp = new Chess(game.fen());
    const res = temp.move(raw, { strict: false });
    if (res) {
      const uci = `${res.from}${res.to}${res.promotion || ''}`.toLowerCase();
      return { from: res.from, to: res.to, promotion: res.promotion, san: res.san, uci, captured: res.captured };
    }
  } catch {}

  return null;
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

export type TrainerMode = 'daily' | 'unlimited' | 'theme' | 'rating' | 'mistakes';

export const THEME_LIST = [
  { id: 'ALL', label: 'All Motifs', icon: '⚡' },
  { id: 'fork', label: 'Fork Tactics', icon: '🍴' },
  { id: 'pin', label: 'Pin Tactics', icon: '📌' },
  { id: 'skewer', label: 'Skewer', icon: '🍢' },
  { id: 'mateIn1', label: 'Mate in 1', icon: '⚡' },
  { id: 'mateIn2', label: 'Mate in 2', icon: '👑' },
  { id: 'mateIn3', label: 'Mate in 3', icon: '🏆' },
  { id: 'discoveredAttack', label: 'Discovered Attack', icon: '🔍' },
  { id: 'doubleCheck', label: 'Double Check', icon: '⚔️' },
  { id: 'sacrifice', label: 'Sacrifice', icon: '💥' },
  { id: 'deflection', label: 'Deflection', icon: '🔀' },
  { id: 'hangingPiece', label: 'Hanging Piece', icon: '🎯' },
  { id: 'endgame', label: 'Endgame', icon: '🏁' },
  { id: 'backRankMate', label: 'Back Rank Mate', icon: '🏰' },
  { id: 'interference', label: 'Interference', icon: '🛑' },
  { id: 'attraction', label: 'Attraction', icon: '🧲' },
  { id: 'clearance', label: 'Clearance', icon: '🧹' },
  { id: 'overload', label: 'Overloaded Piece', icon: '⚖️' },
  { id: 'trappedPiece', label: 'Trapped Piece', icon: '🕸️' },
  { id: 'quietMove', label: 'Quiet Move', icon: '🤫' },
  { id: 'zugzwang', label: 'Zugzwang', icon: '⏳' },
];

export const DIFFICULTY_TIERS = [
  { id: 'AUTO', label: 'Adaptive (My Rating)', icon: '🎯' },
  { id: 'BEGINNER', label: 'Beginner (<1000)', icon: '🌱' },
  { id: 'INTERMEDIATE', label: 'Intermediate (1000-1400)', icon: '⚔️' },
  { id: 'ADVANCED', label: 'Advanced (1400-1800)', icon: '🔥' },
  { id: 'EXPERT', label: 'Expert (1800-2200)', icon: '💎' },
  { id: 'MASTER', label: 'Master (2200+)', icon: '👑' },
];

export default function StudentPuzzleTrainer() {
  const [practiceMode, setPracticeMode] = useState<TrainerMode>('daily');
  const [selectedCategory, setSelectedCategory] = useState<PuzzleCategory>('TACTICS');
  const [selectedTheme, setSelectedTheme] = useState<string>('ALL');
  const [difficultyTier, setDifficultyTier] = useState<'AUTO' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT' | 'MASTER'>('AUTO');
  const [categoryIndex, setCategoryIndex] = useState(0);
  const seenPuzzlesRef = useRef<string[]>([]);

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

  // Fetch puzzle from proxy route with adaptive matchmaking, theme filters, & mistakes queue support
  const fetchPuzzle = useCallback(
    async (
      mode: TrainerMode,
      category: PuzzleCategory,
      idx: number,
      currentRating: number,
      themeOverride?: string,
      tierOverride?: 'AUTO' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT' | 'MASTER'
    ) => {
      // 'theme' and 'rating' modes behave like 'unlimited' server-side
      const resolvedMode: 'daily' | 'unlimited' | 'mistakes' =
        mode === 'theme' || mode === 'rating' ? 'unlimited' : mode;
      setLoading(true);
      setIsSolved(false);
      setIsFailed(false);
      setIsReplayingSolution(false);
      setRatingDelta(null);
      setHintLevel(0);
      setCustomSquareStyles({});
      setSolutionStep(0);
      setAttempts(1);
      setLives(MAX_CHANCES);
      setUserMoveInput('');

      try {
        let url = '';
        if (resolvedMode === 'daily') {
          url = `/api/puzzles/lichess?type=daily&date=${getTodayDateString()}`;
        } else if (resolvedMode === 'mistakes') {
          const currentStats = getStudentPuzzleStats();
          const mistakes = mistakesQueue.length > 0 ? mistakesQueue : (currentStats.reviewMistakes || []);
          if (mistakes.length === 0) {
            setCurrentPuzzle(null);
            setFeedback({
              type: 'success',
              text: '🎉 Great job! You have zero failed puzzles in your mistake review queue.',
            });
            setPetReaction('All mistakes conquered! Switch to Unlimited Practice or Daily Challenge.');
            setLoading(false);
            return;
          }
          const targetId = mistakes[idx % mistakes.length];
          url = `/api/puzzles/lichess?puzzleId=${targetId}`;
        } else {
          const activeTier = tierOverride || difficultyTier;
          let targetRating = currentRating;
          if (activeTier === 'BEGINNER')          targetRating = 900;
          else if (activeTier === 'INTERMEDIATE') targetRating = 1200;
          else if (activeTier === 'ADVANCED')     targetRating = 1600;
          else if (activeTier === 'EXPERT')       targetRating = 2000;
          else if (activeTier === 'MASTER')       targetRating = 2300;

          const activeTheme = themeOverride !== undefined ? themeOverride : selectedTheme;
          const themeQuery = activeTheme && activeTheme !== 'ALL' ? `&theme=${encodeURIComponent(activeTheme)}` : '';
          const excludeQuery = seenPuzzlesRef.current.length > 0 ? `&exclude=${seenPuzzlesRef.current.slice(-25).join(',')}` : '';

          url = `/api/puzzles/lichess?category=${category}&index=${idx}&rating=${targetRating}${themeQuery}${excludeQuery}`;
        }

        const res = await fetch(url);
        const data = await res.json();

        if (data.success && data.puzzle) {
          const p: LichessPuzzle = data.puzzle;
          setCurrentPuzzle(p);
          setBoardFen(p.fen);
          const fens = buildSolutionFens(p.fen, p.solution || []);
          setSolutionFens(fens);
          setStepReviewIndex(0);

          // Highlight opponent's setup move on the board
          if ((p as any).opponentMove?.from && (p as any).opponentMove?.to) {
            setLastMoveSquares({
              from: (p as any).opponentMove.from,
              to: (p as any).opponentMove.to,
            });
          } else {
            setLastMoveSquares({});
          }

          if (p.id && !seenPuzzlesRef.current.includes(p.id)) {
            seenPuzzlesRef.current.push(p.id);
          }

          try {
            chessRef.current = new Chess(p.fen);
          } catch (e) {
            chessRef.current = new Chess();
          }

          setSolveStartTime(Date.now());

          // Refresh persistence: check if Daily Challenge or puzzle was already completed today
          const todayStr = getTodayDateString();
          const currentStats = getStudentPuzzleStats();
          const alreadySolvedToday =
            mode === 'daily' &&
            ((currentStats.dailyChallengeSolvedDate === todayStr && currentStats.dailyChallengeSolvedPuzzleId === p.id) ||
              currentStats.historyLog?.some((h) => h.puzzleId === p.id && h.isCorrect && h.date.startsWith(todayStr)));

          if (alreadySolvedToday) {
            setIsSolved(true);
            setFeedback({
              type: 'success',
              text: `✓ Today's Daily Challenge completed! (+XP & rating awarded). You can review or practice unlimited puzzles.`,
            });
            setPetReaction('Daily Challenge completed for today! Keep up the great tactical momentum.');
          } else {
            setFeedback({
              type: 'neutral',
              text: `Find the best move for ${p.sideToMove === 'white' ? 'White ⚪' : 'Black ⬛'}! (${MAX_CHANCES} chances remaining)`,
            });
            setPetReaction(
              p.source === 'ACADEMY'
                ? '♟️ Academy Curated Lesson Puzzle! Find the coach-assigned tactical sequence.'
                : '⚡ Rated tactical position loaded! Calculate all defensive replies.'
            );
          }
        } else {
          setFeedback({
            type: 'warn',
            text: data.error || 'No matching puzzles found for this theme/tier. Try another filter.',
          });
        }
      } catch (err) {
        setFeedback({
          type: 'error',
          text: 'Failed to load puzzle. Please check your connection.',
        });
      } finally {
        setLoading(false);
      }
    },
    [difficultyTier, selectedTheme, mistakesQueue]
  );

  // Initial load & Hydration from Database
  useEffect(() => {
    // 1. Initial local stats hydration
    const stats = getStudentPuzzleStats();
    if (stats) {
      if (stats.currentStreak > 0) setStreak(stats.currentStreak);
      if (stats.tacticalRating > 0) setStudentRating(stats.tacticalRating);
      if (stats.totalSolved > 0) setPuzzlesSolved(stats.totalSolved);
      if (stats.totalAttempted > 0) setPuzzlesAttempted(stats.totalAttempted);
      if (Array.isArray(stats.reviewMistakes)) setMistakesQueue(stats.reviewMistakes);
    }

    // 2. Fetch server database sync
    fetch('/api/puzzles/result')
      .then((res) => res.json())
      .then((data) => {
        if (data?.success && data.stats) {
          const dbStats = data.stats;
          const hydrated = hydrateStatsFromDb(dbStats);
          setStudentRating(hydrated.tacticalRating);
          setPuzzlesSolved(hydrated.totalSolved);
          setPuzzlesAttempted(hydrated.totalAttempted);
          setStreak(hydrated.currentStreak);
          setMistakesQueue(hydrated.reviewMistakes || []);
          if (typeof dbStats.todaySolved === 'number') setTodaySolved(dbStats.todaySolved);
          if (typeof dbStats.dailyGoalAchieved === 'boolean') setDailyGoalAchieved(dbStats.dailyGoalAchieved);
        }
      })
      .catch((e) => console.warn('Could not sync DB puzzle stats on mount:', e));
  }, []);

  // Fetch puzzle when mode, category, or index changes
  useEffect(() => {
    const r = Math.max(400, studentRating);
    if (practiceMode === 'theme') {
      fetchPuzzle('theme', selectedCategory, categoryIndex, r, selectedTheme);
    } else if (practiceMode === 'rating') {
      fetchPuzzle('rating', selectedCategory, categoryIndex, r, undefined, difficultyTier);
    } else {
      fetchPuzzle(practiceMode, selectedCategory, categoryIndex, r);
    }
  }, [practiceMode, selectedCategory, categoryIndex, studentRating, fetchPuzzle, selectedTheme, difficultyTier]);

  // Handle move validation with universal SAN & UCI recognition
  const checkMoveUci = (rawMove: string): boolean => {
    if (!currentPuzzle || isSolved || isFailed || isReplayingSolution) return false;
    if (!rawMove || !rawMove.trim()) return false;

    const expectedMoveStr = currentPuzzle.solution[solutionStep];
    if (!expectedMoveStr) return false;

    // Auto-complete pawn promotion if student omitted promotion letter
    let testMove = rawMove.trim();
    if (testMove.length === 4) {
      const fromSq = testMove.substring(0, 2);
      const toSq = testMove.substring(2, 4);
      const piece = chessRef.current.get(fromSq as any);
      if (piece && piece.type === 'p') {
        const destRank = toSq[1];
        if (destRank === '8' || destRank === '1') {
          const promoChar = expectedMoveStr && expectedMoveStr.length >= 5 ? expectedMoveStr[4].toLowerCase() : 'q';
          testMove = `${testMove}${promoChar}`;
        }
      }
    }

    // Resolve user's move and expected move on current board
    const userMatched = findMatchingLegalMove(chessRef.current, testMove) || findMatchingLegalMove(chessRef.current, rawMove);
    const expectedMatched = findMatchingLegalMove(chessRef.current, expectedMoveStr);

    let isCorrect = false;

    if (userMatched && expectedMatched) {
      // Direct legal move match (same origin, destination, and promotion)
      isCorrect =
        userMatched.from === expectedMatched.from &&
        userMatched.to === expectedMatched.to &&
        (userMatched.promotion || '') === (expectedMatched.promotion || '');
    } else {
      // Fallback string comparisons for edge-cases
      const cleanUser = testMove.toLowerCase().replace(/[\s\-\#\+\!\?\=x]/g, '');
      const cleanExp = expectedMoveStr.trim().toLowerCase().replace(/[\s\-\#\+\!\?\=x]/g, '');
      isCorrect = cleanUser === cleanExp;
    }

    if (isCorrect && (userMatched || expectedMatched)) {
      const moveToPlay = userMatched || expectedMatched!;
      setLastMoveSquares({ from: moveToPlay.from, to: moveToPlay.to });
      // Execute move on chess engine
      try {
        chessRef.current.move({
          from: moveToPlay.from as any,
          to: moveToPlay.to as any,
          promotion: moveToPlay.promotion as any,
        });
        setBoardFen(chessRef.current.fen());
        playChessSound(moveToPlay.captured ? 'capture' : 'move');
      } catch (e) {
        console.warn('Could not execute player move:', e);
      }

      setUserMoveInput('');
      const nextStep = solutionStep + 1;
      setSolutionStep(nextStep);

      // Check if puzzle is fully solved
      if (nextStep >= currentPuzzle.solution.length) {
        handlePuzzleSolved();
        return true;
      }

      // Play opponent automated reply if there are more moves in solution
      const opponentReply = currentPuzzle.solution[nextStep];
      if (opponentReply) {
        setTimeout(() => {
          try {
            const oppMatched = findMatchingLegalMove(chessRef.current, opponentReply);
            if (oppMatched) {
              setLastMoveSquares({ from: oppMatched.from, to: oppMatched.to });
              chessRef.current.move({
                from: oppMatched.from as any,
                to: oppMatched.to as any,
                promotion: oppMatched.promotion as any,
              });
              playChessSound(oppMatched.captured ? 'capture' : 'move');
            } else {
              chessRef.current.move(opponentReply);
              playChessSound('capture');
            }
            setBoardFen(chessRef.current.fen());
            setSolutionStep(nextStep + 1);

            if (nextStep + 1 >= currentPuzzle.solution.length) {
              handlePuzzleSolved();
            }
          } catch (e) {
            console.warn('Could not execute opponent reply:', e);
          }
        }, 400);
      }

      setFeedback({
        type: 'success',
        text: `Best move (${moveToPlay.san})! Continue the combination...`,
      });
      setPetReaction('Excellent! Now find the following blow!');
      return true;
    } else {
      const remainingLives = lives - 1;
      setLives(remainingLives);
      setAttempts((a) => a + 1);
      playChessSound('quiz_wrong');

      const playedName = userMatched ? userMatched.san : rawMove.trim();

      if (remainingLives > 0) {
        setFeedback({
          type: 'error',
          text: `❌ Move "${playedName}" is not best. ${remainingLives} ${
            remainingLives === 1 ? 'chance' : 'chances'
          } remaining! Try again.`,
        });
        setPetReaction(
          remainingLives === 1
            ? '⚠️ Final chance! Double-check king safety and undefended pieces.'
            : `${remainingLives} chances left! Take your time to calculate all lines.`
        );
        return false;
      } else {
        // 0 lives left -> fail the puzzle
        handlePuzzleFailed(false);
        return false;
      }
    }
  };

  // Automated solution playback when puzzle fails or is forfeited
  const playSolutionAnimation = (solutionMoves: string[]) => {
    clearAnimationInterval();
    setIsReplayingSolution(true);
    let currentPly = 0;

    try {
      chessRef.current = new Chess(currentPuzzle!.fen);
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

  // On Complete Solve
  const handlePuzzleSolved = async () => {
    setIsSolved(true);
    playChessSound('victory');
    setStepReviewIndex(currentPuzzle?.solution ? currentPuzzle.solution.length : 0);

    const durationSec = Math.max(1, Math.round((Date.now() - solveStartTime) / 1000));
    const accuracyVal = attempts === 1 ? 100 : Math.max(50, Math.round(100 / attempts));

    if (currentPuzzle) {
      setLadderOffset((prev) => prev + 30);
      setTodaySolved((prev) => {
        const nextCount = prev + 1;
        if (nextCount >= 5) setDailyGoalAchieved(true);
        return nextCount;
      });
      const recordRes = recordPuzzleAttempt(
        currentPuzzle.id,
        currentPuzzle.rating,
        true,
        currentPuzzle.themes,
        { hintsUsed: hintLevel }
      );
      setStreak(recordRes.newStats.currentStreak);
      setPuzzlesSolved(recordRes.newStats.totalSolved);
      setPuzzlesAttempted(recordRes.newStats.totalAttempted);
      setStudentRating(recordRes.newStats.tacticalRating);
      setRatingDelta(recordRes.ratingDelta);
      setMistakesQueue(recordRes.newStats.reviewMistakes || []);

      setFeedback({
        type: 'success',
        text: `🎉 PUZZLE SOLVED in ${durationSec}s! (+${recordRes.ratingDelta} ⭐, +${recordRes.xpGain} XP)`,
      });
      setPetReaction('Masterful tactical vision! Keep this winning streak alive!');

      if (practiceMode === 'daily') {
        const stats = getStudentPuzzleStats();
        stats.dailyChallengeSolvedDate = getTodayDateString();
        stats.dailyChallengeSolvedPuzzleId = currentPuzzle.id;
        saveStudentPuzzleStats(stats);
      }

      // Record real activity in database & save puzzle result with tactical stats
      try {
        recordStudentActivityAction({
          activityType: practiceMode === 'daily' ? 'DAILY_PUZZLE' : 'PUZZLE',
          activityId: currentPuzzle.id,
          durationSeconds: durationSec,
          result: 'SOLVED',
          accuracy: accuracyVal,
          metadata: {
            puzzleRating: currentPuzzle.rating,
            category: selectedCategory,
            attempts,
            themes: currentPuzzle.themes,
            hintsUsed: hintLevel,
          },
        }).catch(() => {});

        const syncRes = await fetch('/api/puzzles/result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            puzzleId: currentPuzzle.id,
            puzzleSource: currentPuzzle.source || 'LICHESS',
            puzzleRating: currentPuzzle.rating,
            puzzleThemes: currentPuzzle.themes,
            solved: true,
            attempts,
            timeSeconds: durationSec,
            accuracy: accuracyVal,
            hintsUsed: hintLevel,
            isDailyChallenge: practiceMode === 'daily',
          }),
        });

        if (syncRes.ok) {
          const sData = await syncRes.json();
          if (typeof sData.tacticalRating === 'number') {
            setStudentRating(sData.tacticalRating);
            setRatingDelta(sData.ratingDelta);
            setStreak(sData.streak);
            setPuzzlesSolved(sData.puzzlesSolved);
            setPuzzlesAttempted(sData.puzzlesAttempted);
            setMistakesQueue(sData.reviewMistakes || []);
            hydrateStatsFromDb({
              tacticalRating: sData.tacticalRating,
              totalSolved: sData.puzzlesSolved,
              totalAttempted: sData.puzzlesAttempted,
              currentStreak: sData.streak,
              reviewMistakes: sData.reviewMistakes,
            });
            setFeedback({
              type: 'success',
              text: sData.alreadySolved
                ? `🎉 PUZZLE SOLVED in ${durationSec}s! (Review practice: no duplicate XP)`
                : `🎉 PUZZLE SOLVED in ${durationSec}s! (${sData.ratingDelta >= 0 ? '+' : ''}${sData.ratingDelta} ⭐, +${sData.xpGain} XP)`,
            });
          }
        } else if (syncRes.status === 401) {
          // Gracefully continue in guest/offline mode
          setFeedback({
            type: 'success',
            text: `🎉 PUZZLE SOLVED in ${durationSec}s! (+${recordRes.ratingDelta} ⭐, +${recordRes.xpGain} XP saved locally)`,
          });
        }
      } catch (err) {
        console.warn('Could not sync puzzle result to database (offline/guest):', err);
      }
    }
  };

  // On Puzzle Failed or Forfeited
  const handlePuzzleFailed = async (isForfeit = false) => {
    if (!currentPuzzle) return;

    setIsFailed(true);
    playChessSound('quiz_wrong');
    setLadderOffset((prev) => Math.max(-500, prev - 50));

    const durationSec = Math.max(1, Math.round((Date.now() - solveStartTime) / 1000));
    const recordRes = recordPuzzleAttempt(
      currentPuzzle.id,
      currentPuzzle.rating,
      false,
      currentPuzzle.themes,
      { isForfeit }
    );

    setStreak(0);
    setStudentRating(recordRes.newStats.tacticalRating);
    setRatingDelta(recordRes.ratingDelta);
    setPuzzlesAttempted(recordRes.newStats.totalAttempted);
    setMistakesQueue(recordRes.newStats.reviewMistakes || []);

    setFeedback({
      type: 'error',
      text: isForfeit
        ? `🏳️ Forfeited (${recordRes.ratingDelta} ⭐). Solution is replaying on the board:`
        : `❌ Out of chances! Puzzle failed (${recordRes.ratingDelta} ⭐). Solution is replaying on the board:`,
    });
    setPetReaction('Don&apos;t worry! Analyzing missed tactics is how champions learn.');

    try {
      recordStudentActivityAction({
        activityType: practiceMode === 'daily' ? 'DAILY_PUZZLE' : 'PUZZLE',
        activityId: currentPuzzle.id,
        durationSeconds: durationSec,
        result: 'FAILED',
        accuracy: 0,
        metadata: {
          puzzleRating: currentPuzzle.rating,
          category: selectedCategory,
          attempts,
          themes: currentPuzzle.themes,
          forfeit: isForfeit,
        },
      }).catch(() => {});

      const syncRes = await fetch('/api/puzzles/result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          puzzleId: currentPuzzle.id,
          puzzleSource: currentPuzzle.source || 'LICHESS',
          puzzleRating: currentPuzzle.rating,
          puzzleThemes: currentPuzzle.themes,
          solved: false,
          attempts,
          timeSeconds: durationSec,
          accuracy: 0,
          forfeit: isForfeit,
        }),
      });

      if (syncRes.ok) {
        const sData = await syncRes.json();
        if (typeof sData.tacticalRating === 'number') {
          setStudentRating(sData.tacticalRating);
          setRatingDelta(sData.ratingDelta);
          setStreak(sData.streak);
          setPuzzlesSolved(sData.puzzlesSolved);
          setPuzzlesAttempted(sData.puzzlesAttempted);
          setMistakesQueue(sData.reviewMistakes || []);
          hydrateStatsFromDb({
            tacticalRating: sData.tacticalRating,
            totalSolved: sData.puzzlesSolved,
            totalAttempted: sData.puzzlesAttempted,
            currentStreak: sData.streak,
            reviewMistakes: sData.reviewMistakes,
          });
          setFeedback({
            type: 'error',
            text: isForfeit
              ? `🏳️ Forfeited (${sData.ratingDelta} ⭐). Solution is replaying on the board:`
              : `❌ Out of chances! Puzzle failed (${sData.ratingDelta} ⭐). Solution is replaying on the board:`,
          });
        }
      }
    } catch (err) {
      console.error('Failed to sync failed puzzle to database:', err);
    }

    // Playback winning solution on the board
    playSolutionAnimation(currentPuzzle.solution);
  };

  // AI Coach Conceptual Clue Handler (No square highlighting on board)
  const handleRequestHint = () => {
    if (!currentPuzzle || isSolved || isFailed || isReplayingSolution || hintLevel > 0) return;
    const currentExpected = currentPuzzle.solution[solutionStep];
    if (!currentExpected) return;

    setHintLevel(1);
    // Deliberately keep board clean (no square highlight styles) to enforce independent board calculation

    let clueText = '';
    if (currentPuzzle.hint1) {
      clueText = currentPuzzle.hint1;
    } else if (currentPuzzle.explanation) {
      clueText = currentPuzzle.explanation;
    } else {
      let fromSquare = '';
      let toSquare = '';
      const matchedExpected = findMatchingLegalMove(chessRef.current, currentExpected);
      if (matchedExpected) {
        fromSquare = matchedExpected.from;
        toSquare = matchedExpected.to;
      } else if (currentExpected.length >= 4) {
        fromSquare = currentExpected.substring(0, 2);
        toSquare = currentExpected.substring(2, 4);
      }

      let pieceName = 'piece';
      if (fromSquare) {
        try {
          const piece = chessRef.current.get(fromSquare as any);
          if (piece) {
            const names: Record<string, string> = {
              p: 'pawn',
              n: 'Knight',
              b: 'Bishop',
              r: 'Rook',
              q: 'Queen',
              k: 'King',
            };
            pieceName = names[piece.type] || 'piece';
          }
        } catch {}
      }

      const themes = (currentPuzzle.themes || []).map((t) => t.toLowerCase());

      if (themes.some((t) => t.includes('mate'))) {
        clueText = `Notice the enemy King's limited escape routes. Look for a forcing check that sets up a mating net or exploits a trapped back rank!`;
      } else if (themes.includes('fork')) {
        clueText = `Search for a double attack (fork) where your ${pieceName} can attack two vulnerable enemy pieces at the same time!`;
      } else if (themes.includes('pin')) {
        clueText = `Look for an enemy piece that is pinned to their King or Queen and cannot move without fatal loss.`;
      } else if (themes.includes('skewer')) {
        clueText = `Notice high-value enemy pieces aligned on the same file, rank, or diagonal. Can you attack the front piece to win the piece behind it?`;
      } else if (themes.includes('discoveredattack')) {
        clueText = `Moving your ${pieceName} creates an ambush — look for the piece hidden behind it that delivers a discovered threat!`;
      } else if (themes.includes('hangingpiece')) {
        clueText = `Scan the board for loose, undefended enemy pieces. One of their pieces has zero defenders!`;
      } else if (themes.includes('sacrifice')) {
        clueText = `Consider a bold sacrifice to break open opponent's shelter and initiate a decisive breakthrough.`;
      } else {
        let isCapture = false;
        if (toSquare) {
          try {
            isCapture = !!chessRef.current.get(toSquare as any);
          } catch {}
        }

        if (isCapture) {
          clueText = `Look for a tactical capture with your ${pieceName} that eliminates an essential defender or wins key material.`;
        } else {
          clueText = `Examine forcing checks and active maneuvers with your ${pieceName} that create unstoppable threats.`;
        }
      }
    }

    setFeedback({
      type: 'warn',
      text: `🧠 AI Coach Clue: ${clueText}`,
    });
    setPetReaction(`Coach says: &ldquo;${clueText}&rdquo;`);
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

    const targetMatchRating = Math.max(400, studentRating + ladderOffset);

    if (practiceMode === 'daily') {
      setPracticeMode('unlimited');
      setCategoryIndex((prev) => prev + 1);
      fetchPuzzle('unlimited', selectedCategory, categoryIndex + 1, targetMatchRating);
    } else if (practiceMode === 'mistakes') {
      setCategoryIndex((prev) => prev + 1);
      fetchPuzzle('mistakes', selectedCategory, categoryIndex + 1, targetMatchRating);
    } else if (practiceMode === 'theme') {
      setCategoryIndex((prev) => prev + 1);
      fetchPuzzle('theme', selectedCategory, categoryIndex + 1, targetMatchRating, selectedTheme);
    } else if (practiceMode === 'rating') {
      setCategoryIndex((prev) => prev + 1);
      fetchPuzzle('rating', selectedCategory, categoryIndex + 1, targetMatchRating, undefined, difficultyTier);
    } else {
      setCategoryIndex((prev) => prev + 1);
      fetchPuzzle('unlimited', selectedCategory, categoryIndex + 1, targetMatchRating);
    }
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

  return (
    <div className="space-y-5">
      {/* ── Mode Navigation Bar ── */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center gap-2">
        {[
          { id: 'daily',    label: 'Daily Challenge', icon: '⭐', color: 'amber'   },
          { id: 'unlimited', label: 'Random Practice', icon: '♾️', color: 'purple' },
          { id: 'theme',    label: 'By Theme',         icon: '🎯', color: 'blue'   },
          { id: 'rating',   label: 'By Difficulty',    icon: '📊', color: 'emerald'},
          { id: 'mistakes', label: `Review Mistakes${mistakesQueue.length > 0 ? ` (${mistakesQueue.length})` : ''}`, icon: '🔁', color: 'red' },
        ].map((m) => {
          const active = practiceMode === m.id;
          const colorMap: Record<string, string> = {
            amber:   'bg-amber-500 text-slate-950 shadow-gold border-amber-400',
            purple:  'bg-purple-600 text-white border-purple-500',
            blue:    'bg-blue-600 text-white border-blue-500',
            emerald: 'bg-emerald-600 text-white border-emerald-500',
            red:     'bg-red-600 text-white border-red-500',
          };
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                const newMode = m.id as TrainerMode;
                setPracticeMode(newMode);
                setCategoryIndex(0);
                const r = Math.max(400, studentRating + ladderOffset);
                if (newMode === 'daily')    fetchPuzzle('daily',     selectedCategory, 0, r);
                if (newMode === 'unlimited') fetchPuzzle('unlimited', selectedCategory, 0, r);
                if (newMode === 'theme')    fetchPuzzle('unlimited', selectedCategory, 0, r, selectedTheme);
                if (newMode === 'rating')   fetchPuzzle('unlimited', selectedCategory, 0, r, undefined, difficultyTier);
                if (newMode === 'mistakes') fetchPuzzle('mistakes',  selectedCategory, 0, r);
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 border ${
                active ? colorMap[m.color] : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border-slate-700'
              }`}
            >
              <span>{m.icon}</span>
              <span>{m.label}</span>
            </button>
          );
        })}
      </div>

      {/* ── Theme Grid (shown when mode === 'theme') ── */}
      {practiceMode === 'theme' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
          <p className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest">Choose a Tactical Theme:</p>
          <div className="flex flex-wrap gap-2">
            {THEME_LIST.map((th) => {
              const active = selectedTheme === th.id;
              return (
                <button
                  key={th.id}
                  type="button"
                  onClick={() => {
                    setSelectedTheme(th.id);
                    setCategoryIndex(0);
                    fetchPuzzle('theme', selectedCategory, 0, Math.max(400, studentRating + ladderOffset), th.id);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 border ${
                    active
                      ? 'bg-blue-600 text-white border-blue-500 shadow-sm'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border-slate-700'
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

      {/* ── Difficulty Tier Cards (shown when mode === 'rating') ── */}
      {practiceMode === 'rating' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
          <p className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest">Choose Your Difficulty Level:</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {DIFFICULTY_TIERS.map((tier) => {
              const active = difficultyTier === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => {
                    setDifficultyTier(tier.id as any);
                    setCategoryIndex(0);
                    fetchPuzzle('rating', selectedCategory, 0, Math.max(400, studentRating + ladderOffset), undefined, tier.id as any);
                  }}
                  className={`p-3 rounded-xl text-center transition-all border flex flex-col items-center gap-1 ${
                    active
                      ? 'bg-emerald-600 text-white border-emerald-500 shadow-md'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border-slate-700'
                  }`}
                >
                  <span className="text-xl">{tier.icon}</span>
                  <span className="text-[10px] font-extrabold leading-tight">{tier.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Unlimited mode category + theme dropdown ── */}
      {practiceMode === 'unlimited' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Category:</span>
            {(['TACTICS', 'CHECKMATE', 'CALCULATION', 'ENDGAME', 'MIXED'] as PuzzleCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  setCategoryIndex(0);
                  fetchPuzzle('unlimited', cat, 0, Math.max(400, studentRating + ladderOffset));
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all border ${
                  selectedCategory === cat
                    ? 'bg-blue-600 text-white border-blue-500'
                    : 'bg-slate-800 text-slate-400 hover:text-white border-slate-700'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1">
            <span className="text-[10px] text-slate-400 font-bold uppercase">Theme:</span>
            <select
              value={selectedTheme}
              onChange={(e) => {
                const t = e.target.value;
                setSelectedTheme(t);
                setCategoryIndex(0);
                fetchPuzzle('unlimited', selectedCategory, 0, Math.max(400, studentRating + ladderOffset), t);
              }}
              className="bg-transparent text-xs font-semibold text-amber-300 focus:outline-none cursor-pointer"
            >
              {THEME_LIST.map((th) => (
                <option key={th.id} value={th.id} className="bg-slate-900 text-white">{th.icon} {th.label}</option>
              ))}
            </select>
          </div>
        </div>
      )}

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

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl flex items-center justify-between">
          <div>
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Solved / Total</p>
            <p className="text-xl font-extrabold font-mono text-blue-400 mt-0.5">
              {puzzlesSolved} / {puzzlesAttempted}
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
              boardOrientation={currentPuzzle?.sideToMove === 'black' ? 'black' : 'white'}
              customDarkSquareStyle={{ backgroundColor: '#b58863' }}
              customLightSquareStyle={{ backgroundColor: '#f0d9b5' }}
              customPieces={customChessPieces}
              customSquareStyles={getCustomSquareStyles()}
              customBoardStyle={{
                borderRadius: '0.75rem',
                boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
              }}
              animationDuration={250}
              arePiecesDraggable={!isSolved && !isFailed && !isReplayingSolution && !loading}
            />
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

            {/* Themes */}
            {currentPuzzle?.themes && currentPuzzle.themes.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {currentPuzzle.themes.slice(0, 4).map((th) => (
                  <span key={th} className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[10px] font-semibold">
                    #{th}
                  </span>
                ))}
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

              {!canAdvance && (
                <button
                  type="button"
                  onClick={() => setShowForfeitModal(true)}
                  disabled={loading || isReplayingSolution}
                  className="px-3 py-2 bg-red-950/60 hover:bg-red-900/80 text-red-300 border border-red-800/60 rounded-xl text-xs font-bold transition flex items-center gap-1"
                >
                  <span>🏳️</span>
                  <span>Give Up</span>
                </button>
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
                  handlePuzzleFailed(true);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold transition"
              >
                Confirm Give Up
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
