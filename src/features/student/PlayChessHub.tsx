'use client';

import React, { useState, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Chess } from 'chess.js';
import DashboardIcon from '@/components/dashboard/ui/DashboardIcon';
import Button from '@/components/ui/Button';
import { customChessPieces } from '@/components/dashboard/ui/ChessPieces';
import { wrapChessboard } from '@/components/dashboard/ui/ChessboardWrapper';
import StudentBotTrainingView from '@/components/dashboard/ui/StudentBotTrainingView';
import CashfreeCheckoutButton from '@/components/payment/CashfreeCheckoutButton';
import { COACHING_PACKAGES_LIST, PackageId } from '@/constants/PRICING';
import { validatePgn, exportGameToPgn, type SavedGame } from '@/lib/games';
import { BOT_LEVELS, UNLOCK_REQUIREMENTS, DEFAULT_DAILY_POINTS_CAP } from '@/lib/bot-training/botService';
import type { LichessPublicStats } from '@/lib/lichess/user';

const ChessboardComponent = dynamic(
  () =>
    import('react-chessboard').then((mod) => wrapChessboard(mod.Chessboard)),
  { ssr: false }
) as any;

export type PlayChessHubTab = 'play' | 'bots' | 'my-games' | 'analysis' | 'leaderboard';

interface PlayChessHubProps {
  initialGames: SavedGame[];
  studentProfileId: string;
  initialBalance?: {
    totalRemaining: number;
    totalPurchased: number;
    activePackagesCount: number;
  };
}

export default function PlayChessHub({
  initialGames,
  studentProfileId,
  initialBalance,
}: PlayChessHubProps) {
  const [activeTab, setActiveTab] = useState<PlayChessHubTab>('play');

  // ─── MY GAMES STATE ──────────────────────────────────────────────────────────
  const [games, setGames] = useState<SavedGame[]>(initialGames);
  const [selectedGame, setSelectedGame] = useState<SavedGame | null>(initialGames[0] || null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterResult, setFilterResult] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importPgnText, setImportPgnText] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  // Rename modal
  const [renameModalGame, setRenameModalGame] = useState<SavedGame | null>(null);
  const [renameTitleInput, setRenameTitleInput] = useState('');
  const [renaming, setRenaming] = useState(false);

  // Board Replay for My Games
  const [replayFen, setReplayFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [replayMoves, setReplayMoves] = useState<string[]>([]);
  const [replayIndex, setReplayIndex] = useState(-1);
  const replayGameRef = useRef<Chess>(new Chess());

  // ─── LOCAL TWO-PLAYER STATE ──────────────────────────────────────────────────
  const [localGame, setLocalGame] = useState<Chess>(new Chess());
  const [localFen, setLocalFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [localHistory, setLocalHistory] = useState<string[]>([]);
  const [localOrientation, setLocalOrientation] = useState<'white' | 'black'>('white');
  const [localTimeControl, setLocalTimeControl] = useState<'unlimited' | '5+0' | '10+0' | '15+10'>('10+0');
  const [localWhiteTime, setLocalWhiteTime] = useState(600);
  const [localBlackTime, setLocalBlackTime] = useState(600);
  const [localGameActive, setLocalGameActive] = useState(false);
  const [localResultNotice, setLocalResultNotice] = useState<string | null>(null);
  const localTimerRef = useRef<NodeJS.Timeout | null>(null);

  // ─── LICHESS INTEGRATION STATE ───────────────────────────────────────────────
  const [lichessSearchUser, setLichessSearchUser] = useState('');
  const [lichessProfile, setLichessProfile] = useState<LichessPublicStats | null>(null);
  const [lichessSearching, setLichessSearching] = useState(false);
  const [lichessSearchError, setLichessSearchError] = useState<string | null>(null);
  const [lichessConnectedUser, setLichessConnectedUser] = useState<string | null>(null);
  const [lichessTokenInput, setLichessTokenInput] = useState('');
  const [lichessConnecting, setLichessConnecting] = useState(false);
  const [lichessImportGames, setLichessImportGames] = useState<any[]>([]);
  const [loadingLichessGames, setLoadingLichessGames] = useState(false);

  // ─── STOCKFISH ANALYSIS STATE ────────────────────────────────────────────────
  const [analysisFen, setAnalysisFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [analysisBestMove, setAnalysisBestMove] = useState('');
  const [analysisEval, setAnalysisEval] = useState('');
  const [analysisThinking, setAnalysisThinking] = useState(false);
  const stockfishWorkerRef = useRef<Worker | null>(null);

  // ─── COACHING & BALANCE STATE ────────────────────────────────────────────────
  const [balance, setBalance] = useState(
    initialBalance || { totalRemaining: 0, totalPurchased: 0, activePackagesCount: 0 }
  );

  // ─── INITIAL EFFECTS ─────────────────────────────────────────────────────────
  useEffect(() => {
    // Load Lichess connection status
    fetch('/api/lichess/connect')
      .then((r) => r.json())
      .then((data) => {
        if (data.success && data.data?.connected) {
          setLichessConnectedUser(data.data.username);
        }
      })
      .catch(() => {});

    // Load wallet balance if not provided
    if (!initialBalance) {
      fetch('/api/payment/balance')
        .then((r) => r.json())
        .then((d) => {
          if (d.success) {
            setBalance({
              totalRemaining: d.totalRemaining ?? 0,
              totalPurchased: d.totalPurchased ?? 0,
              activePackagesCount: d.activePackagesCount ?? 0,
            });
          }
        })
        .catch(() => {});
    }

    return () => {
      stockfishWorkerRef.current?.terminate();
      if (localTimerRef.current) clearInterval(localTimerRef.current);
    };
  }, [initialBalance]);

  // Load game into replay board when selected
  useEffect(() => {
    if (!selectedGame || !selectedGame.pgn) {
      replayGameRef.current = new Chess();
      setReplayFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
      setReplayMoves([]);
      setReplayIndex(-1);
      return;
    }

    const val = validatePgn(selectedGame.pgn);
    if (val.valid && val.moves) {
      const g = new Chess();
      replayGameRef.current = g;
      setReplayMoves(val.moves);
      setReplayIndex(-1);
      setReplayFen(g.fen());
    } else {
      setReplayMoves([]);
      setReplayIndex(-1);
    }
  }, [selectedGame]);

  // Local game clock timer
  useEffect(() => {
    if (!localGameActive || localTimeControl === 'unlimited') return;

    localTimerRef.current = setInterval(() => {
      if (localGame.turn() === 'w') {
        setLocalWhiteTime((prev) => {
          if (prev <= 1) {
            clearInterval(localTimerRef.current!);
            setLocalGameActive(false);
            setLocalResultNotice('⏰ Black wins on time!');
            return 0;
          }
          return prev - 1;
        });
      } else {
        setLocalBlackTime((prev) => {
          if (prev <= 1) {
            clearInterval(localTimerRef.current!);
            setLocalGameActive(false);
            setLocalResultNotice('⏰ White wins on time!');
            return 0;
          }
          return prev - 1;
        });
      }
    }, 1000);

    return () => {
      if (localTimerRef.current) clearInterval(localTimerRef.current);
    };
  }, [localGameActive, localGame, localTimeControl]);

  // ─── LOCAL GAME HANDLERS ─────────────────────────────────────────────────────
  const startNewLocalGame = (tc: 'unlimited' | '5+0' | '10+0' | '15+10') => {
    const fresh = new Chess();
    setLocalGame(fresh);
    setLocalFen(fresh.fen());
    setLocalHistory([]);
    setLocalTimeControl(tc);
    const secs = tc === '5+0' ? 300 : tc === '10+0' ? 600 : tc === '15+10' ? 900 : 99999;
    setLocalWhiteTime(secs);
    setLocalBlackTime(secs);
    setLocalGameActive(true);
    setLocalResultNotice(null);
  };

  const onLocalPieceDrop = (sourceSquare: string, targetSquare: string): boolean => {
    if (!localGameActive && localHistory.length > 0) return false;

    try {
      const move = localGame.move({
        from: sourceSquare,
        to: targetSquare,
        promotion: 'q',
      });

      if (!move) return false;

      setLocalFen(localGame.fen());
      setLocalHistory(localGame.history());
      setLocalGameActive(true);

      // Check game over
      if (localGame.isCheckmate()) {
        const winner = localGame.turn() === 'w' ? 'Black' : 'White';
        setLocalResultNotice(`🏆 Checkmate! ${winner} wins!`);
        setLocalGameActive(false);
        autoSaveLocalGame(winner === 'White' ? '1-0' : '0-1');
      } else if (localGame.isDraw() || localGame.isStalemate() || localGame.isThreefoldRepetition()) {
        setLocalResultNotice('🤝 Game drawn by rule!');
        setLocalGameActive(false);
        autoSaveLocalGame('1/2-1/2');
      }

      return true;
    } catch {
      return false;
    }
  };

  const autoSaveLocalGame = async (resultTag: string) => {
    try {
      const pgn = localGame.pgn();
      const res = await fetch('/api/games', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Local Game (${new Date().toLocaleDateString()})`,
          pgn,
          white_player: 'Player 1',
          black_player: 'Player 2',
          result: resultTag,
          status: 'completed',
          time_control: localTimeControl,
        }),
      });
      if (res.ok) {
        const saved = await res.json();
        setGames((prev) => [saved, ...prev]);
      }
    } catch {}
  };

  // ─── REPLAY NAVIGATION ───────────────────────────────────────────────────────
  const stepReplay = (targetIndex: number) => {
    if (replayMoves.length === 0) return;
    const clamped = Math.max(-1, Math.min(replayMoves.length - 1, targetIndex));
    const g = new Chess();
    for (let i = 0; i <= clamped; i++) {
      g.move(replayMoves[i]);
    }
    replayGameRef.current = g;
    setReplayIndex(clamped);
    setReplayFen(g.fen());
    setAnalysisFen(g.fen());
  };

  // ─── MY GAMES ACTIONS ────────────────────────────────────────────────────────
  const handleImportPgn = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportError(null);

    const val = validatePgn(importPgnText);
    if (!val.valid) {
      setImportError(`PGN Parsing Error: ${val.error || 'Invalid move structure'}`);
      return;
    }

    setImporting(true);
    try {
      const title = importTitle || val.metadata?.event || `Imported Game vs ${val.metadata?.black || 'Opponent'}`;
      const res = await fetch('/api/games', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          pgn: importPgnText,
          white_player: val.metadata?.white || null,
          black_player: val.metadata?.black || null,
          result: val.metadata?.result || '*',
          status: 'completed',
          time_control: val.metadata?.timeControl || null,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to save imported game.');
      }

      const newGame: SavedGame = await res.json();
      setGames([newGame, ...games]);
      setSelectedGame(newGame);
      setIsImportModalOpen(false);
      setImportPgnText('');
      setImportTitle('');
    } catch (err: any) {
      setImportError(err.message || 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleRenameGame = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameModalGame || !renameTitleInput.trim()) return;

    setRenaming(true);
    try {
      const res = await fetch(`/api/games/${renameModalGame.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: renameTitleInput.trim() }),
      });

      if (res.ok) {
        const updated = await res.json();
        setGames((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
        if (selectedGame?.id === updated.id) setSelectedGame(updated);
        setRenameModalGame(null);
      }
    } catch {
      alert('Failed to rename game.');
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteGame = async (gameId: string) => {
    if (!confirm('Are you sure you want to delete this saved game?')) return;

    try {
      const res = await fetch(`/api/games/${gameId}`, { method: 'DELETE' });
      if (res.ok) {
        const filtered = games.filter((g) => g.id !== gameId);
        setGames(filtered);
        if (selectedGame?.id === gameId) {
          setSelectedGame(filtered[0] || null);
        }
      }
    } catch {
      alert('Failed to delete game.');
    }
  };

  const handleExportPgn = (game: SavedGame) => {
    const pgnContent = exportGameToPgn(game);
    const blob = new Blob([pgnContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${game.title.replace(/\s+/g, '_')}.pgn`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ─── LICHESS ACTIONS ─────────────────────────────────────────────────────────
  const handleLichessSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lichessSearchUser.trim()) return;

    setLichessSearching(true);
    setLichessSearchError(null);
    setLichessProfile(null);

    try {
      const res = await fetch(`/api/lichess/profile?username=${encodeURIComponent(lichessSearchUser.trim())}`);
      const data = await res.json();
      if (data.success && data.data) {
        setLichessProfile(data.data);
      } else {
        setLichessSearchError(data.error || 'User not found.');
      }
    } catch {
      setLichessSearchError('Failed to connect to Lichess API.');
    } finally {
      setLichessSearching(false);
    }
  };

  const handleConnectLichess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lichessSearchUser.trim()) return;

    setLichessConnecting(true);
    try {
      const res = await fetch('/api/lichess/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: lichessSearchUser.trim(),
          accessToken: lichessTokenInput.trim() || undefined,
        }),
      });

      if (res.ok) {
        setLichessConnectedUser(lichessSearchUser.trim());
        setLichessTokenInput('');
        alert('Lichess account linked successfully!');
      } else {
        const err = await res.json();
        alert(err.error || 'Connection failed.');
      }
    } catch {
      alert('Failed to connect.');
    } finally {
      setLichessConnecting(false);
    }
  };

  const handleDisconnectLichess = async () => {
    if (!confirm('Disconnect your linked Lichess account?')) return;
    try {
      const res = await fetch('/api/lichess/connect', { method: 'DELETE' });
      if (res.ok) {
        setLichessConnectedUser(null);
        setLichessImportGames([]);
      }
    } catch {}
  };

  const loadLichessGamesForImport = async () => {
    setLoadingLichessGames(true);
    try {
      const usernameParam = lichessConnectedUser ? `?username=${encodeURIComponent(lichessConnectedUser)}` : '';
      const res = await fetch(`/api/lichess/import${usernameParam}`);
      const data = await res.json();
      if (data.success && data.games) {
        setLichessImportGames(data.games);
      }
    } catch {}
    finally {
      setLoadingLichessGames(false);
    }
  };

  const importSingleLichessGame = async (gameObj: any) => {
    try {
      const res = await fetch('/api/lichess/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pgn: gameObj.pgn,
          title: `Lichess vs ${gameObj.opponent}`,
          lichessUrl: `https://lichess.org/${gameObj.id}`,
          opponent: gameObj.opponent,
          result: gameObj.result,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setGames((prev) => [data.game, ...prev]);
        setSelectedGame(data.game);
        alert(`Imported game vs ${gameObj.opponent} to My Games!`);
      }
    } catch {
      alert('Failed to import game.');
    }
  };

  // ─── STOCKFISH ANALYSIS ──────────────────────────────────────────────────────
  const runStockfishAnalysis = () => {
    if (typeof window === 'undefined') return;
    setAnalysisThinking(true);
    setAnalysisBestMove('');
    setAnalysisEval('');

    try {
      stockfishWorkerRef.current?.terminate();
      const worker = new Worker('/stockfish/stockfish.js');
      stockfishWorkerRef.current = worker;

      worker.onmessage = (e) => {
        const line = String(e.data);
        if (line.startsWith('info depth')) {
          const scoreMatch = line.match(/score cp (-?\d+)/);
          if (scoreMatch) {
            setAnalysisEval((parseInt(scoreMatch[1], 10) / 100).toFixed(2));
          }
          const mateMatch = line.match(/score mate (-?\d+)/);
          if (mateMatch) {
            setAnalysisEval(`Mate in ${mateMatch[1]}`);
          }
        } else if (line.startsWith('bestmove')) {
          setAnalysisBestMove(line.split(' ')[1] || 'none');
          setAnalysisThinking(false);
          worker.terminate();
        }
      };

      worker.postMessage('uci');
      worker.postMessage(`position fen ${analysisFen}`);
      worker.postMessage('go depth 14');
    } catch {
      setAnalysisThinking(false);
    }
  };

  // Filtered games
  const filteredGames = games.filter((g) => {
    if (filterResult !== 'ALL' && g.result !== filterResult) return false;
    if (filterStatus !== 'ALL' && g.status !== filterStatus) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
        g.title.toLowerCase().includes(q) ||
        g.white_player?.toLowerCase().includes(q) ||
        g.black_player?.toLowerCase().includes(q) ||
        g.opening?.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const isPackageExhausted = balance.totalRemaining <= 0;

  return (
    <div className="space-y-6">
      {/* ── TOP HEADER & TAB BAR ────────────────────────────────────────────── */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] font-extrabold uppercase tracking-widest text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full">
                ChessHub Play Center
              </span>
              <span className="text-xs text-slate-400">• Standard 2D Chessboard</span>
            </div>
            <h1 className="text-2xl font-heading font-black text-white">
              Play Chess, Bot Training &amp; Game Center
            </h1>
            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
              Challenge 15 calibrated AI bot levels, replay &amp; export saved PGN games, connect Lichess, analyze with Stockfish, and track achievements.
            </p>
          </div>

          {/* Quick coaching wallet link on side */}
          <Link
            href="/dashboard/student/coaching"
            className="flex items-center gap-3 bg-slate-950/80 hover:bg-slate-950 border border-slate-800 hover:border-amber-500/50 p-3 rounded-2xl transition-all self-start lg:self-auto group shadow-lg"
          >
            <div className="text-2xl group-hover:scale-110 transition-transform">🪙</div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Live Coaching</span>
              <div className="flex items-baseline gap-1">
                <span className={`text-xl font-black ${isPackageExhausted ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {balance.totalRemaining}
                </span>
                <span className="text-[11px] text-slate-400">credits</span>
              </div>
            </div>
            <span className="ml-2 text-[10px] font-bold bg-slate-800 group-hover:bg-amber-500 group-hover:text-slate-950 text-slate-300 px-2.5 py-1 rounded-xl transition-all border border-slate-700/60 whitespace-nowrap">
              Coaching on Side →
            </span>
          </Link>
        </div>

        {/* 5 Responsive Navigation Tabs */}
        <div className="flex items-center gap-1.5 mt-6 border-t border-slate-800 pt-4 overflow-x-auto no-scrollbar">
          {[
            { id: 'play', label: 'Play Chess', icon: '♟️' },
            { id: 'bots', label: 'Bot Training (15 Levels)', icon: '🤖' },
            { id: 'my-games', label: `My Games (${games.length})`, icon: '📚' },
            { id: 'analysis', label: 'Game Analysis', icon: '⚡' },
            { id: 'leaderboard', label: 'Leaderboard', icon: '🏆' },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as PlayChessHubTab)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-2 ${
                  isActive
                    ? 'bg-amber-500 text-slate-950 shadow-gold'
                    : 'bg-slate-950/60 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800'
                }`}
              >
                <span>{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── TAB 1: PLAY CHESS (LOCAL 2-PLAYER & LICHESS INTEGRATION) ─────────── */}
      {activeTab === 'play' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Interactive 2D Board for Local Play */}
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl flex flex-col items-center gap-4">
            <div className="w-full flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">Shared Device Play</span>
                <h3 className="text-base font-bold text-white">Local Two-Player Match</h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono text-slate-300 bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800">
                  {localTimeControl}
                </span>
                <button
                  type="button"
                  onClick={() => setLocalOrientation(localOrientation === 'white' ? 'black' : 'white')}
                  className="text-xs px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold transition-all"
                  title="Flip Board"
                >
                  🔄 Flip
                </button>
              </div>
            </div>

            {/* Time Clocks */}
            {localTimeControl !== 'unlimited' && (
              <div className="w-full grid grid-cols-2 gap-3 max-w-[440px]">
                <div className={`p-2.5 rounded-xl border flex items-center justify-between ${localGame.turn() === 'b' ? 'bg-amber-500/20 border-amber-500' : 'bg-slate-950 border-slate-800'}`}>
                  <span className="text-[10px] font-bold text-slate-400">Black</span>
                  <span className="font-mono text-base font-bold text-white">
                    {Math.floor(localBlackTime / 60)}:{(localBlackTime % 60).toString().padStart(2, '0')}
                  </span>
                </div>
                <div className={`p-2.5 rounded-xl border flex items-center justify-between ${localGame.turn() === 'w' ? 'bg-amber-500/20 border-amber-500' : 'bg-slate-950 border-slate-800'}`}>
                  <span className="text-[10px] font-bold text-slate-400">White</span>
                  <span className="font-mono text-base font-bold text-white">
                    {Math.floor(localWhiteTime / 60)}:{(localWhiteTime % 60).toString().padStart(2, '0')}
                  </span>
                </div>
              </div>
            )}

            {/* 2D Board */}
            <div className="w-full max-w-[440px] aspect-square rounded-2xl overflow-hidden shadow-2xl border-4 border-slate-800 relative bg-slate-950">
              <ChessboardComponent
                options={{
                  position: localFen,
                  boardOrientation: localOrientation,
                  onPieceDrop: onLocalPieceDrop,
                  darkSquareStyle: { backgroundColor: 'transparent' },
                  lightSquareStyle: { backgroundColor: 'transparent' },
                  boardStyle: {
                    backgroundImage: "url('https://raw.githubusercontent.com/GiorgioMegrelli/chess.com-boards-and-pieces/master/boards/walnut.png')",
                    backgroundSize: 'cover',
                  },
                  pieces: customChessPieces,
                }}
              />
            </div>

            {/* Result notification */}
            {localResultNotice && (
              <div className="w-full max-w-[440px] p-3 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300 text-xs font-bold text-center animate-fadeIn">
                {localResultNotice} (Saved to My Games)
              </div>
            )}

            {/* Controls */}
            <div className="w-full max-w-[440px] flex items-center gap-2 justify-between flex-wrap">
              <div className="flex items-center gap-1.5">
                {(['5+0', '10+0', '15+10', 'unlimited'] as const).map((tc) => (
                  <button
                    key={tc}
                    type="button"
                    onClick={() => startNewLocalGame(tc)}
                    className={`text-[10px] font-bold px-2.5 py-1.5 rounded-lg border transition-all ${
                      localTimeControl === tc
                        ? 'bg-amber-500 text-slate-950 border-amber-500 shadow-gold'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:bg-slate-800'
                    }`}
                  >
                    {tc}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const winner = localGame.turn() === 'w' ? 'Black' : 'White';
                    setLocalResultNotice(`${localGame.turn() === 'w' ? 'White' : 'Black'} resigned. ${winner} wins!`);
                    setLocalGameActive(false);
                    autoSaveLocalGame(winner === 'White' ? '1-0' : '0-1');
                  }}
                  className="text-[10px] font-bold px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/30 transition-all"
                >
                  Resign
                </button>
                <button
                  type="button"
                  onClick={() => startNewLocalGame(localTimeControl)}
                  className="text-[10px] font-bold px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white transition-all"
                >
                  New Match
                </button>
              </div>
            </div>
          </div>

          {/* Right: Online Lichess Play & Side Coaching */}
          <div className="lg:col-span-5 space-y-6">
            {/* Side Coaching Session Card */}
            <div className="bg-gradient-to-r from-slate-900 via-slate-900 to-amber-950/30 border border-slate-800 hover:border-amber-500/40 rounded-3xl p-5 shadow-2xl flex items-center justify-between gap-4 transition-all">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-2xl flex-shrink-0">
                  🎓
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
                      Coaching Session
                    </span>
                    <span className="text-[10px] text-slate-500">• On Side</span>
                  </div>
                  <h4 className="text-sm font-bold text-white">
                    {balance.totalRemaining} Live Sessions Available
                  </h4>
                  <p className="text-[11px] text-slate-400">Prepaid 1-on-1 Grandmaster training</p>
                </div>
              </div>
              <Link
                href="/dashboard/student/coaching"
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs transition-all shadow-gold whitespace-nowrap flex-shrink-0"
              >
                Manage on Side →
              </Link>
            </div>

            {/* Online Multiplayer via Lichess */}
            <div className="bg-gradient-to-br from-slate-900 to-indigo-950/60 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-xl">
                  🌐
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Online Multiplayer via Lichess</h3>
                  <p className="text-[11px] text-slate-400">Play rated games against global opponents</p>
                </div>
              </div>

              <div className="p-3 bg-slate-950/60 border border-slate-800 rounded-2xl space-y-2 text-xs">
                <p className="text-slate-300 text-[11px] leading-relaxed">
                  ChessHub Academy links directly to official Lichess open challenge rooms so you play seamlessly with zero lag. Note: Real-time matches open on Lichess.
                </p>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <a
                    href="https://lichess.org/?any#hook"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs text-center transition-all shadow-md flex items-center justify-center gap-1.5"
                  >
                    <span>⚡ Quick Match</span>
                    <span className="text-[10px] opacity-75">↗</span>
                  </a>
                  <a
                    href="https://lichess.org/tournament"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs text-center border border-slate-700 transition-all flex items-center justify-center gap-1.5"
                  >
                    <span>🏆 Arena Tourneys</span>
                    <span className="text-[10px] opacity-75">↗</span>
                  </a>
                </div>
              </div>
            </div>

            {/* Public Lichess Profile Lookup */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                  <span>🔍</span>
                  <span>Public Lichess Profile Lookup</span>
                </h3>
                {lichessConnectedUser && (
                  <span className="text-[10px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                    Linked: @{lichessConnectedUser}
                  </span>
                )}
              </div>

              <form onSubmit={handleLichessSearch} className="flex gap-2">
                <input
                  type="text"
                  placeholder="Enter Lichess username (e.g. MagnusCarlsen)"
                  value={lichessSearchUser}
                  onChange={(e) => setLichessSearchUser(e.target.value)}
                  className="flex-grow bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono"
                />
                <button
                  type="submit"
                  disabled={lichessSearching || !lichessSearchUser.trim()}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-all shadow-gold disabled:opacity-50"
                >
                  {lichessSearching ? '...' : 'Search'}
                </button>
              </form>

              {lichessSearchError && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/20 text-rose-400 rounded-xl text-xs">
                  {lichessSearchError}
                </div>
              )}

              {lichessProfile && (
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3 animate-fadeIn text-xs">
                  <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
                    <div>
                      <h4 className="font-bold text-white text-sm flex items-center gap-1.5">
                        {lichessProfile.title && (
                          <span className="text-amber-400 font-mono">{lichessProfile.title}</span>
                        )}
                        <span>{lichessProfile.username}</span>
                        {lichessProfile.online && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" title="Online" />
                        )}
                      </h4>
                      <span className="text-[10px] text-slate-400">Total Games: {lichessProfile.gamesCount}</span>
                    </div>
                    <a
                      href={lichessProfile.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[10px] text-primary hover:underline font-bold"
                    >
                      View on Lichess ↗
                    </a>
                  </div>

                  <div className="grid grid-cols-4 gap-2 text-center">
                    <div className="bg-slate-900 p-2 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-400 font-bold uppercase block">Rapid</span>
                      <span className="font-mono font-bold text-amber-400 text-xs">
                        {lichessProfile.ratings.rapid || '—'}
                      </span>
                    </div>
                    <div className="bg-slate-900 p-2 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-400 font-bold uppercase block">Blitz</span>
                      <span className="font-mono font-bold text-amber-400 text-xs">
                        {lichessProfile.ratings.blitz || '—'}
                      </span>
                    </div>
                    <div className="bg-slate-900 p-2 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-400 font-bold uppercase block">Bullet</span>
                      <span className="font-mono font-bold text-amber-400 text-xs">
                        {lichessProfile.ratings.bullet || '—'}
                      </span>
                    </div>
                    <div className="bg-slate-900 p-2 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-400 font-bold uppercase block">Classical</span>
                      <span className="font-mono font-bold text-amber-400 text-xs">
                        {lichessProfile.ratings.classical || '—'}
                      </span>
                    </div>
                  </div>

                  {lichessProfile.stats && (
                    <div className="flex items-center justify-between text-[11px] text-slate-300 pt-1 border-t border-slate-800/80">
                      <span>Wins: <strong className="text-emerald-400">{lichessProfile.stats.win ?? 0}</strong></span>
                      <span>Draws: <strong className="text-slate-400">{lichessProfile.stats.draw ?? 0}</strong></span>
                      <span>Losses: <strong className="text-rose-400">{lichessProfile.stats.loss ?? 0}</strong></span>
                    </div>
                  )}

                  {/* Connect account button */}
                  {!lichessConnectedUser && (
                    <button
                      type="button"
                      onClick={handleConnectLichess}
                      disabled={lichessConnecting}
                      className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition-all border border-slate-700"
                    >
                      {lichessConnecting ? 'Linking...' : `Link @${lichessProfile.username} to My ChessHub`}
                    </button>
                  )}
                </div>
              )}

              {/* Connected Account Management */}
              {lichessConnectedUser && (
                <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl flex items-center justify-between text-xs">
                  <div>
                    <span className="font-bold text-emerald-300 block">Connected Account</span>
                    <span className="text-[10px] text-slate-400">@{lichessConnectedUser}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={loadLichessGamesForImport}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-bold"
                    >
                      {loadingLichessGames ? 'Loading...' : 'Import Games'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectLichess}
                      className="px-2 py-1 rounded-lg text-rose-400 hover:bg-rose-500/20 text-[11px] font-bold"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              )}

              {/* Imported Games preview */}
              {lichessImportGames.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                    Recent Lichess Games (Click to Import)
                  </span>
                  <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                    {lichessImportGames.map((g) => (
                      <div
                        key={g.id}
                        onClick={() => importSingleLichessGame(g)}
                        className="p-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 cursor-pointer flex items-center justify-between text-xs transition-colors"
                      >
                        <div>
                          <span className="font-bold text-white block">vs {g.opponent}</span>
                          <span className="text-[10px] text-slate-400">{g.speed} • {g.result}</span>
                        </div>
                        <span className="text-[10px] text-amber-400 font-bold bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                          + Import
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: 15-LEVEL BOT TRAINING ────────────────────────────────────── */}
      {activeTab === 'bots' && (
        <div className="space-y-6">
          <StudentBotTrainingView />
        </div>
      )}

      {/* ── TAB 3: MY GAMES (PGN IMPORT, REPLAY, RENAME, EXPORT) ─────────────── */}
      {activeTab === 'my-games' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Column: Game List, Filter & Search */}
          <div className="xl:col-span-5 space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                  <DashboardIcon iconKey="bookOpen" className="w-4 h-4 text-amber-400" />
                  <span>My Saved Games ({filteredGames.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsImportModalOpen(true)}
                  className="text-xs font-bold px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 transition-all shadow-gold flex items-center gap-1"
                >
                  <span>📥 Import PGN</span>
                </button>
              </div>

              {/* Search & Filters */}
              <div className="space-y-2">
                <input
                  type="text"
                  placeholder="Search by title, opponent, or opening..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Result</label>
                    <select
                      value={filterResult}
                      onChange={(e) => setFilterResult(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none"
                    >
                      <option value="ALL">All Results</option>
                      <option value="1-0">White Won (1-0)</option>
                      <option value="0-1">Black Won (0-1)</option>
                      <option value="1/2-1/2">Draw (½-½)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Status</label>
                    <select
                      value={filterStatus}
                      onChange={(e) => setFilterStatus(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="completed">Completed</option>
                      <option value="in_progress">In Progress</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Game Cards */}
              <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
                {filteredGames.length === 0 ? (
                  <div className="text-center py-10 text-slate-400 text-xs italic">
                    No games match your search or filters. Click &quot;Import PGN&quot; to add a game.
                  </div>
                ) : (
                  filteredGames.map((g) => {
                    const isSelected = selectedGame?.id === g.id;
                    return (
                      <div
                        key={g.id}
                        onClick={() => setSelectedGame(g)}
                        className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-col gap-2 ${
                          isSelected
                            ? 'border-amber-500 bg-amber-500/10 shadow-lg'
                            : 'border-slate-800 hover:border-slate-700 bg-slate-950/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-xs font-bold text-white truncate">{g.title}</h4>
                            <span className="text-[10px] text-slate-400 mt-0.5 block">
                              {new Date(g.created_at).toLocaleDateString()} {g.opening ? `• ${g.opening}` : ''}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRenameModalGame(g);
                                setRenameTitleInput(g.title);
                              }}
                              className="text-slate-400 hover:text-amber-400 p-1"
                              title="Rename Game"
                            >
                              ✏️
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteGame(g.id);
                              }}
                              className="text-slate-400 hover:text-rose-400 p-1"
                              title="Delete Game"
                            >
                              <DashboardIcon iconKey="trash" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 text-[10px]">
                          <div className="flex items-center gap-2">
                            {g.result && (
                              <span className="font-mono font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                                {g.result}
                              </span>
                            )}
                            {g.white_player && g.black_player && (
                              <span className="text-slate-300 truncate max-w-[140px]">
                                {g.white_player} vs {g.black_player}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExportPgn(g);
                            }}
                            className="text-slate-400 hover:text-white font-bold"
                            title="Export to PGN"
                          >
                            Export PGN ↗
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Right Column: Move-by-Move Replay Board & PGN History */}
          <div className="xl:col-span-7 bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-6">
            {selectedGame ? (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                  <div>
                    <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest block">
                      Replay &amp; Inspection Board
                    </span>
                    <h3 className="font-heading font-extrabold text-base text-white">
                      {selectedGame.title}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleExportPgn(selectedGame)}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-all border border-slate-700"
                    >
                      Export PGN
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('analysis');
                        setAnalysisFen(replayFen);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-all shadow-gold"
                    >
                      ⚡ Stockfish Review
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Chessboard */}
                  <div className="lg:col-span-7 flex flex-col items-center gap-3">
                    <div className="w-full max-w-[380px] aspect-square rounded-2xl overflow-hidden shadow-2xl border-4 border-slate-800 relative bg-slate-950">
                      <ChessboardComponent
                        options={{
                          position: replayFen,
                          allowDragging: false,
                          darkSquareStyle: { backgroundColor: 'transparent' },
                          lightSquareStyle: { backgroundColor: 'transparent' },
                          boardStyle: {
                            backgroundImage: "url('https://raw.githubusercontent.com/GiorgioMegrelli/chess.com-boards-and-pieces/master/boards/walnut.png')",
                            backgroundSize: 'cover',
                          },
                          pieces: customChessPieces,
                        }}
                      />
                    </div>

                    {/* Step Navigation Controls */}
                    <div className="flex items-center gap-1 bg-slate-950 p-1.5 rounded-2xl border border-slate-800">
                      <button
                        type="button"
                        onClick={() => stepReplay(-1)}
                        className="px-2.5 py-1 text-white hover:bg-slate-800 rounded-lg text-xs font-bold"
                        title="Start of Game"
                      >
                        |◀
                      </button>
                      <button
                        type="button"
                        onClick={() => stepReplay(replayIndex - 1)}
                        className="px-2.5 py-1 text-white hover:bg-slate-800 rounded-lg text-xs font-bold"
                        title="Previous Move"
                      >
                        ◀
                      </button>
                      <span className="text-[10px] text-slate-300 font-mono px-3 select-none">
                        Move {replayIndex + 1} / {replayMoves.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => stepReplay(replayIndex + 1)}
                        className="px-2.5 py-1 text-white hover:bg-slate-800 rounded-lg text-xs font-bold"
                        title="Next Move"
                      >
                        ▶
                      </button>
                      <button
                        type="button"
                        onClick={() => stepReplay(replayMoves.length - 1)}
                        className="px-2.5 py-1 text-white hover:bg-slate-800 rounded-lg text-xs font-bold"
                        title="End of Game"
                      >
                        ▶|
                      </button>
                    </div>
                  </div>

                  {/* Move List */}
                  <div className="lg:col-span-5 bg-slate-950 border border-slate-800 rounded-2xl p-4 h-full min-h-[380px] flex flex-col justify-between">
                    <div>
                      <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block mb-2">
                        Move Sequence Notation
                      </span>
                      <div className="max-h-[300px] overflow-y-auto space-y-1 font-mono text-xs pr-1">
                        {replayMoves.length === 0 ? (
                          <p className="text-slate-500 italic text-xs">No move sequence found in this game.</p>
                        ) : (
                          <div className="grid grid-cols-2 gap-y-1 gap-x-2">
                            {replayMoves.map((m, idx) => {
                              if (idx % 2 === 0) {
                                const moveNum = Math.floor(idx / 2) + 1;
                                const isWhiteActive = replayIndex === idx;
                                const isBlackActive = replayIndex === idx + 1;
                                return (
                                  <div key={idx} className="col-span-2 flex items-center justify-between py-0.5 px-2 rounded bg-slate-900/50">
                                    <span className="text-slate-500 text-[11px] w-6">{moveNum}.</span>
                                    <span
                                      onClick={() => stepReplay(idx)}
                                      className={`cursor-pointer font-bold ${isWhiteActive ? 'text-amber-400 underline' : 'text-slate-300 hover:text-white'}`}
                                    >
                                      {m}
                                    </span>
                                    <span
                                      onClick={() => stepReplay(idx + 1)}
                                      className={`cursor-pointer font-bold ${isBlackActive ? 'text-amber-400 underline' : 'text-slate-400 hover:text-white'}`}
                                    >
                                      {replayMoves[idx + 1] || ''}
                                    </span>
                                  </div>
                                );
                              }
                              return null;
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="py-20 text-center text-slate-400 text-xs italic">
                Select a game from the left to replay moves or import a new PGN.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TAB 4: GAME ANALYSIS (STOCKFISH REVIEW) ─────────────────────────── */}
      {activeTab === 'analysis' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl flex flex-col items-center gap-4">
            <div className="w-full flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest block">
                  Engine Evaluation
                </span>
                <h3 className="text-base font-bold text-white">Stockfish Grandmaster Analysis</h3>
              </div>
              <Button
                variant="primary"
                size="sm"
                onClick={runStockfishAnalysis}
                disabled={analysisThinking}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
              >
                {analysisThinking ? 'Stockfish Thinking...' : '⚡ Evaluate Position'}
              </Button>
            </div>

            <div className="w-full max-w-[420px] aspect-square rounded-2xl overflow-hidden shadow-2xl border-4 border-slate-800 relative bg-slate-950">
              <ChessboardComponent
                options={{
                  position: analysisFen,
                  allowDragging: true,
                  onPieceDrop: (source: string, target: string) => {
                    try {
                      const g = new Chess(analysisFen);
                      const m = g.move({ from: source, to: target, promotion: 'q' });
                      if (m) {
                        setAnalysisFen(g.fen());
                        return true;
                      }
                      return false;
                    } catch {
                      return false;
                    }
                  },
                  darkSquareStyle: { backgroundColor: 'transparent' },
                  lightSquareStyle: { backgroundColor: 'transparent' },
                  boardStyle: {
                    backgroundImage: "url('https://raw.githubusercontent.com/GiorgioMegrelli/chess.com-boards-and-pieces/master/boards/walnut.png')",
                    backgroundSize: 'cover',
                  },
                  pieces: customChessPieces,
                }}
              />
            </div>

            {(analysisBestMove || analysisEval) && (
              <div className="w-full max-w-[420px] p-4 rounded-2xl bg-slate-950 border border-slate-800 grid grid-cols-2 gap-4 text-xs font-mono animate-fadeIn">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block mb-0.5">Evaluation Score</span>
                  <span className="text-lg font-bold text-amber-400">{analysisEval || '—'}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block mb-0.5">Recommended Move</span>
                  <span className="text-lg font-bold text-emerald-400 uppercase">{analysisBestMove || '—'}</span>
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-4">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <span>🧠 Plain-English Coaching Insights</span>
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Drag pieces freely on the board above to test hypothetical counter-moves. Click &quot;Evaluate Position&quot; to prompt Stockfish for the computer assessment.
            </p>
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-2 text-xs">
              <span className="text-[10px] text-amber-400 font-bold uppercase tracking-wider block">Tactical Tip</span>
              <p className="text-slate-300 leading-relaxed">
                Before deciding on attacking sacrifices, verify king safety and ensure your backward pawns are solidly defended against discovered attacks.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 5: LEADERBOARDS (BTP, RATING & ACTIVITY) ────────────────────── */}
      {activeTab === 'leaderboard' && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div>
              <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest block">Academy Rankings</span>
              <h2 className="text-xl font-heading font-black text-white">Student Leaderboards</h2>
            </div>
            <Link
              href="/dashboard/student/leaderboard"
              className="text-xs font-bold text-primary hover:underline"
            >
              Open Full Leaderboard Hub →
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
              <span className="text-xs font-bold text-amber-400 flex items-center gap-1.5">
                <span>🤖 Bot Training Points</span>
              </span>
              <p className="text-[11px] text-slate-400">
                Earned strictly by beating progressive bots (+20 Win, +5 Draw, -10 Loss). Separate from playing rating.
              </p>
            </div>
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
              <span className="text-xs font-bold text-sky-400 flex items-center gap-1.5">
                <span>♟️ Playing Elo Rating</span>
              </span>
              <p className="text-[11px] text-slate-400">
                Academy Elo calculated across competitive matches and verified games.
              </p>
            </div>
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
              <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
                <span>⚡ Daily Activity &amp; Puzzles</span>
              </span>
              <p className="text-[11px] text-slate-400">
                Weekly study streaks, tactical quiz completions, and puzzle solved counts.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── IMPORT PGN MODAL ─────────────────────────────────────────────────── */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-lg w-full space-y-4 shadow-2xl animate-scaleUp">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white">Import Game from PGN</h3>
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleImportPgn} className="space-y-3 text-xs">
              {importError && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/20 text-rose-400 rounded-xl">
                  {importError}
                </div>
              )}

              <div>
                <label className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Game Title / Opponent</label>
                <input
                  type="text"
                  placeholder="e.g. Kasparov vs Topalov, 1999"
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>

              <div>
                <label className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Paste PGN Content (Required)</label>
                <textarea
                  rows={6}
                  placeholder="[Event &quot;Tournament&quot;]&#10;1. e4 e5 2. Nf3 Nc6..."
                  value={importPgnText}
                  onChange={(e) => setImportPgnText(e.target.value)}
                  required
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsImportModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={importing || !importPgnText.trim()}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold shadow-gold disabled:opacity-50"
                >
                  {importing ? 'Validating...' : 'Validate & Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── RENAME GAME MODAL ────────────────────────────────────────────────── */}
      {renameModalGame && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-white">Rename Saved Game</h3>
            <form onSubmit={handleRenameGame} className="space-y-3 text-xs">
              <input
                type="text"
                value={renameTitleInput}
                onChange={(e) => setRenameTitleInput(e.target.value)}
                required
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRenameModalGame(null)}
                  className="px-3 py-1.5 rounded-xl text-slate-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={renaming}
                  className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold"
                >
                  {renaming ? 'Saving...' : 'Rename'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}

