import { describe, it, expect } from 'vitest';
import {
  DIFFICULTY_LEVELS,
  LICHESS_THEMES,
  LICHESS_THEME_MAP,
  getDifficultyForRating,
  getDifficultyRange,
  getR2BandsForRange,
  isOfficialTheme,
} from '@/lib/puzzles/config';
import { pickPuzzle, resolveDailyPuzzle, type ResolverDeps } from '@/lib/puzzles/resolver';
import { buildAnalyticsFromRows } from '@/lib/puzzles/results';
import type { DbPuzzleResult } from '@/lib/puzzles/types';

function makeMockDeps(): ResolverDeps {
  const sampleFallback = [
    {
      id: 'p-beg-pin',
      rating: 850,
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K2R w KQkq - 4 4',
      solution: ['f3f7'],
      themes: ['pin', 'mateIn1'],
      category: 'TACTICS',
      sideToMove: 'white' as const,
    },
    {
      id: 'p-int-fork',
      rating: 1350,
      fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 2 6',
      solution: ['c4f7'],
      themes: ['fork', 'tactics'],
      category: 'TACTICS',
      sideToMove: 'white' as const,
    },
    {
      id: 'p-adv-skewer',
      rating: 1950,
      fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 2 6',
      solution: ['c4f7'],
      themes: ['skewer'],
      category: 'TACTICS',
      sideToMove: 'white' as const,
    },
  ];

  return {
    academy: async () => [],
    academyById: async () => null,
    r2Configured: () => false,
    r2ByTheme: async () => [],
    r2ByBand: async () => [],
    r2ById: async () => null,
    lichessById: async () => null,
    lichessDaily: async () => null,
    fallback: { TACTICS: sampleFallback, MIXED: sampleFallback },
    random: () => 0.5,
  };
}

describe('Puzzle config & official Lichess themes', () => {
  it('defines the 4 required difficulty levels with exact rating ranges', () => {
    expect(DIFFICULTY_LEVELS.map((d) => [d.id, d.minRating, d.maxRating])).toEqual([
      ['BEGINNER', 0, 1000],
      ['INTERMEDIATE', 1001, 1600],
      ['ADVANCED', 1601, 2200],
      ['EXPERT', 2201, 3500],
    ]);
    expect(getDifficultyRange('BEGINNER')).toEqual({ min: 0, max: 1000 });
    expect(getDifficultyRange('INTERMEDIATE')).toEqual({ min: 1001, max: 1600 });
    expect(getDifficultyRange('ADVANCED')).toEqual({ min: 1601, max: 2200 });
    expect(getDifficultyRange('EXPERT')).toEqual({ min: 2201, max: 3500 });
    expect(getDifficultyForRating(950).id).toBe('BEGINNER');
    expect(getDifficultyForRating(1550).id).toBe('INTERMEDIATE');
    expect(getDifficultyForRating(2100).id).toBe('ADVANCED');
    expect(getDifficultyForRating(2400).id).toBe('EXPERT');
  });

  it('maps rating ranges to all overlapping R2 bands', () => {
    expect(getR2BandsForRange(0, 1000)).toEqual(['band_0400_0799', 'band_0800_0999', 'band_1000_1199']);
    expect(getR2BandsForRange(1001, 1600)).toEqual(['band_1000_1199', 'band_1200_1399', 'band_1400_1599', 'band_1600_1799']);
  });

  it('includes all required tactical, mate, and endgame official Lichess themes', () => {
    const required = [
      'pin', 'fork', 'skewer', 'discoveredAttack', 'doubleCheck', 'hangingPiece',
      'deflection', 'attraction', 'clearance', 'interference', 'xRayAttack', 'intermezzo',
      'sacrifice', 'trappedPiece',
      'mateIn1', 'mateIn2', 'mateIn3', 'backRankMate', 'anastasiaMate', 'smotheredMate',
      'arabianMate', 'bodenMate',
      'pawnEndgame', 'rookEndgame', 'queenEndgame', 'bishopEndgame', 'knightEndgame', 'endgame',
    ];
    for (const id of required) {
      expect(isOfficialTheme(id)).toBe(true);
      expect(LICHESS_THEME_MAP[id]).toBeDefined();
    }
    expect(LICHESS_THEMES.length).toBeGreaterThanOrEqual(required.length);
  });
});

describe('Strict Theme + Difficulty combined filtering', () => {
  it('returns only Beginner + Pin puzzles when both filters are requested', async () => {
    const deps = makeMockDeps();
    const res = await pickPuzzle(
      { category: 'TACTICS', theme: 'pin', minRating: 0, maxRating: 1000, exclude: new Set() },
      deps
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.puzzle.id).toBe('p-beg-pin');
      expect(res.puzzle.rating).toBeLessThanOrEqual(1000);
      expect(res.puzzle.themes).toContain('pin');
    }
  });

  it('never silently drops either filter when no puzzle matches both theme and rating range', async () => {
    const deps = makeMockDeps();
    // 'fork' only exists at rating 1350 in mock deps; requesting Beginner (0-1000) + fork must NOT return 1350
    const res = await pickPuzzle(
      { category: 'TACTICS', theme: 'fork', minRating: 0, maxRating: 1000, exclude: new Set() },
      deps
    );
    expect(res.ok).toBe(false);
  });
});

describe('Daily puzzle consistency & student analytics', () => {
  it('returns the exact same daily puzzle on repeated calls on the same day', async () => {
    const deps = makeMockDeps();
    const day = new Date('2026-12-08T10:00:00Z');
    const a = await resolveDailyPuzzle(day, deps);
    const b = await resolveDailyPuzzle(day, deps);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.id).toBe(b?.id);
    expect(a?.fen).toBe(b?.fen);
  });

  it('aggregates accuracy, theme-wise, difficulty-wise, and history from puzzle_results', () => {
    const rows: DbPuzzleResult[] = [
      {
        id: '1', student_id: 's1', puzzle_source: 'lichess', puzzle_id: 'pz1',
        puzzle_rating: 850, puzzle_themes: ['pin', 'mateIn1'],
        solved_at: '2026-12-08T10:00:00Z', attempts: 1, solved: true,
        time_seconds: 12, accuracy: 100, is_favourite: false, coach_assigned: false, created_at: '2026-12-08T10:00:00Z',
      },
      {
        id: '2', student_id: 's1', puzzle_source: 'lichess', puzzle_id: 'pz2',
        puzzle_rating: 1350, puzzle_themes: ['fork'],
        solved_at: '2026-12-08T09:00:00Z', attempts: 3, solved: false,
        time_seconds: 30, accuracy: 0, is_favourite: false, coach_assigned: false, created_at: '2026-12-08T09:00:00Z',
      },
    ];
    const analytics = buildAnalyticsFromRows(rows);
    expect(analytics.totalAttempted).toBe(2);
    expect(analytics.correctAnswers).toBe(1);
    expect(analytics.incorrectAnswers).toBe(1);
    expect(analytics.accuracyPercentage).toBe(50);
    expect(analytics.difficultyPerformance.find((d) => d.tier === 'BEGINNER')?.accuracy).toBe(100);
    expect(analytics.difficultyPerformance.find((d) => d.tier === 'INTERMEDIATE')?.accuracy).toBe(0);
    expect(analytics.themePerformance.find((t) => t.theme === 'pin')?.accuracy).toBe(100);
    expect(analytics.themePerformance.find((t) => t.theme === 'fork')?.accuracy).toBe(0);
    expect(analytics.recentHistory).toHaveLength(2);
  });
});

