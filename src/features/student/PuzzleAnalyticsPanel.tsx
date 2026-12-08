'use client';

import React from 'react';
import type { StudentPuzzleAnalytics } from '@/lib/puzzles/results';

interface PuzzleAnalyticsPanelProps {
  analytics: StudentPuzzleAnalytics | null;
  loading: boolean;
  currentStreak: number;
  bestStreak: number;
  tacticalRating: number;
  ratingEarned: boolean;
  onPracticeTheme?: (themeId: string) => void;
  onRefresh?: () => void;
}

export default function PuzzleAnalyticsPanel({
  analytics,
  loading,
  currentStreak,
  bestStreak,
  tacticalRating,
  ratingEarned,
  onPracticeTheme,
  onRefresh,
}: PuzzleAnalyticsPanelProps) {
  if (loading && !analytics) {
    return (
      <div className="bg-[#0e0f12] border border-neutral-800 rounded-3xl p-8 flex flex-col items-center justify-center gap-3 text-neutral-400 text-xs">
        <span className="text-2xl animate-spin">⏳</span>
        <span>Loading your puzzle analytics...</span>
      </div>
    );
  }

  const totalAttempted = analytics?.totalAttempted ?? 0;
  const correctAnswers = analytics?.correctAnswers ?? 0;
  const incorrectAnswers = analytics?.incorrectAnswers ?? 0;
  const accuracy = analytics?.accuracyPercentage ?? 0;

  // Find weakest theme with at least 2 attempts for a smart recommendation
  const weakestTheme = analytics?.themePerformance
    ?.filter((t) => t.attempted >= 2 && t.accuracy < 75)
    ?.sort((a, b) => a.accuracy - b.accuracy)[0];

  return (
    <div className="space-y-5">
      {/* Header & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0e0f12] border border-neutral-800 rounded-2xl p-4">
        <div>
          <h3 className="text-sm font-extrabold text-white tracking-wide">
            Puzzle Progress &amp; Performance Analytics
          </h3>
          <p className="text-xs text-neutral-400 mt-0.5">
            Track accuracy across Lichess tactical motifs, difficulty bands, and daily streaks.
          </p>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="px-3.5 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-amber-400 text-xs font-bold transition disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : '↻ Refresh Stats'}
          </button>
        )}
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Attempted</p>
          <p className="text-xl font-extrabold font-mono text-white mt-1">{totalAttempted}</p>
        </div>
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Correct</p>
          <p className="text-xl font-extrabold font-mono text-emerald-400 mt-1">{correctAnswers}</p>
        </div>
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Incorrect</p>
          <p className="text-xl font-extrabold font-mono text-rose-400 mt-1">{incorrectAnswers}</p>
        </div>
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Accuracy</p>
          <p className="text-xl font-extrabold font-mono text-amber-400 mt-1">{accuracy}%</p>
        </div>
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Daily Streak</p>
          <p className="text-xl font-extrabold font-mono text-emerald-400 mt-1">{currentStreak} 🔥</p>
        </div>
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Best Streak</p>
          <p className="text-xl font-extrabold font-mono text-amber-300 mt-1">
            {bestStreak} <span className="text-[10px] font-sans text-neutral-500">({ratingEarned ? tacticalRating : '—'})</span>
          </p>
        </div>
      </div>

      {/* Coach Recommendation Banner */}
      {weakestTheme && onPracticeTheme && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-xl">💡</span>
            <div>
              <p className="text-xs font-extrabold text-amber-300">Recommended Focus Area</p>
              <p className="text-xs text-neutral-300">
                Your accuracy on <strong>{weakestTheme.label}</strong> is {weakestTheme.accuracy}% ({weakestTheme.solved}/{weakestTheme.attempted}). Targeted practice will boost your calculation.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onPracticeTheme(weakestTheme.theme)}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-xs transition"
          >
            Train {weakestTheme.label} →
          </button>
        </div>
      )}

      {/* Breakdowns: Difficulty + Theme */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Difficulty-wise Performance */}
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-5 space-y-4">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
            Difficulty-Wise Performance
          </h4>
          <div className="space-y-3">
            {(analytics?.difficultyPerformance ?? []).map((row) => (
              <div key={row.tier} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    {row.label} <span className="text-neutral-500 font-mono text-[11px]">({row.rangeLabel})</span>
                  </span>
                  <span className="font-mono text-neutral-300">
                    {row.solved}/{row.attempted}{' '}
                    <span className={row.accuracy >= 70 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                      ({row.accuracy}%)
                    </span>
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-neutral-900 overflow-hidden border border-neutral-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      row.accuracy >= 70 ? 'bg-emerald-500' : row.attempted > 0 ? 'bg-amber-500' : 'bg-neutral-800'
                    }`}
                    style={{ width: `${row.attempted > 0 ? Math.max(4, row.accuracy) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Theme-wise Performance */}
        <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-5 space-y-4">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
            Theme-Wise Performance
          </h4>
          {!analytics || analytics.themePerformance.length === 0 ? (
            <p className="text-xs text-neutral-400 py-6 text-center">
              Solve a few themed puzzles to unlock your motif accuracy breakdown.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {analytics.themePerformance.map((row) => (
                <div
                  key={row.theme}
                  className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-neutral-950 border border-neutral-800/80"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">{row.label}</p>
                    <p className="text-[10px] text-neutral-500 font-mono">
                      {row.solved} solved / {row.attempted} attempted
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-xs font-mono font-bold px-2 py-0.5 rounded-lg ${
                        row.accuracy >= 75
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : row.accuracy >= 50
                          ? 'bg-amber-500/15 text-amber-400'
                          : 'bg-rose-500/15 text-rose-400'
                      }`}
                    >
                      {row.accuracy}%
                    </span>
                    {onPracticeTheme && (
                      <button
                        type="button"
                        onClick={() => onPracticeTheme(row.theme)}
                        className="text-[11px] font-bold text-amber-400 hover:text-amber-300 px-2 py-1 rounded-lg bg-neutral-900 border border-neutral-800"
                      >
                        Train
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Training History */}
      <div className="bg-[#0e0f12] border border-neutral-800 rounded-2xl p-5 space-y-3">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
          Recent Activity &amp; Training History
        </h4>
        {!analytics || analytics.recentHistory.length === 0 ? (
          <p className="text-xs text-neutral-400 py-4 text-center">
            No puzzle attempts recorded yet. Start solving to build your training log!
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-800 text-[10px] uppercase tracking-wider text-neutral-400">
                  <th className="py-2 pr-3">Puzzle</th>
                  <th className="py-2 pr-3">Rating</th>
                  <th className="py-2 pr-3">Themes</th>
                  <th className="py-2 pr-3">Result</th>
                  <th className="py-2 pr-3">Accuracy</th>
                  <th className="py-2 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-900">
                {analytics.recentHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-neutral-900/50">
                    <td className="py-2 pr-3 font-mono text-white font-semibold">{item.puzzleId}</td>
                    <td className="py-2 pr-3 font-mono text-amber-300">{item.puzzleRating ?? '—'}</td>
                    <td className="py-2 pr-3 text-neutral-400 max-w-[180px] truncate">
                      {item.themes.slice(0, 3).join(', ') || '—'}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          item.solved
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                        }`}
                      >
                        {item.solved ? 'Solved' : 'Missed'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-neutral-300">
                      {item.accuracy !== null ? `${item.accuracy}%` : '—'}
                    </td>
                    <td className="py-2 text-right text-neutral-500 font-mono text-[11px]">
                      {item.solvedAt ? new Date(item.solvedAt).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

