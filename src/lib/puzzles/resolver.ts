/**
 * Puzzle resolver — decides WHICH puzzle a student gets and proves it is playable.
 *
 * Order (unchanged): the Academy bank first (coach/admin-curated), then the Cloudflare R2 Lichess
 * pool, then the small hard-coded list. New rules:
 *   - never serve a puzzle the student already solved (or is told to skip) — if everything in the
 *     chosen set has been solved the caller gets `exhausted` and shows a clear message, not repeats;
 *   - never serve a broken puzzle: every candidate's whole solution line is replayed move by move
 *     from its starting position, and a puzzle that does not replay is skipped;
 *   - a puzzle can be reloaded by its exact id from every source (Mistakes review).
 *
 * The solution never leaves the server: callers receive `ResolvedPuzzle` and strip it before
 * answering the browser.
 */
import { Chess } from 'chess.js';
import { getPuzzleBank, getPuzzleBankEntryById, type DbHomeworkPuzzle } from './puzzleBankService';
import { VERIFIED_CATEGORY_PUZZLES } from './fallbackPool';
import { isValidFen, normalizeSolutionLine, sideToMove } from './moves';
import { dayKey } from './rules';
import { isR2Configured, getPuzzlesByTheme, getPuzzlesByRatingBand, getPuzzlesByRatingRange, getPuzzleById, getRatingBandKey } from '../r2/puzzles';
import { ratingInRange } from './config';
import type { PuzzleData } from './types';

export type PuzzleOrigin = 'ACADEMY' | 'LICHESS';

export interface ResolvedPuzzle {
  id: string;
  source: PuzzleOrigin;
  rating: number;
  themes: string[];
  /** Position the student starts from (the opponent's setup move, if any, is already played). */
  fen: string;
  sideToMove: 'white' | 'black';
  /** The whole line as UCI, student move first, every ply proven legal. */
  solution: string[];
  category: string;
  title?: string;
  hint1?: string;
  explanation?: string;
  opponentMove?: { from: string; to: string; san?: string };
}

export interface PickArgs {
  category: string;
  /** An explicit motif such as `fork` ('ALL' / undefined means any). */
  theme?: string;
  targetRating?: number;
  minRating?: number;
  maxRating?: number;
  /** Puzzle ids the student must not be served (already solved, or just seen). */
  exclude: ReadonlySet<string>;
}

export type PickResult =
  | { ok: true; puzzle: ResolvedPuzzle }
  | { ok: false; reason: 'exhausted' | 'none' };

export interface ResolverDeps {
  academy(filter: { theme?: string; minRating?: number; maxRating?: number; limit: number }): Promise<DbHomeworkPuzzle[]>;
  academyById(id: string): Promise<DbHomeworkPuzzle | null>;
  r2Configured(): boolean;
  r2ByTheme(theme: string, opts: { targetRating?: number; minRating?: number; maxRating?: number; count: number; excludeIds: string[] }): Promise<PuzzleData[]>;
  r2ByBand(bandKey: string, opts: { count: number; excludeIds: string[] }): Promise<PuzzleData[]>;
  r2ByRange?(minRating: number, maxRating: number, opts: { count: number; excludeIds: string[] }): Promise<PuzzleData[]>;
  r2ById(id: string): Promise<PuzzleData | null>;
  lichessById(id: string): Promise<ResolvedPuzzle | null>;
  lichessDaily(): Promise<ResolvedPuzzle | null>;
  fallback: Record<string, Array<{ id: string; rating: number; fen: string; solution: string[]; themes: string[]; category: string; sideToMove: 'white' | 'black' }>>;
  random(): number;
}

// ─── Candidate → ResolvedPuzzle (with proof) ────────────────────────────────

function prove(
  base: Omit<ResolvedPuzzle, 'solution' | 'sideToMove'> & { solution: unknown; fenForLine?: string }
): ResolvedPuzzle | null {
  if (!isValidFen(base.fen)) return null;
  const line = normalizeSolutionLine(base.fen, base.solution);
  if (!line.ok || line.uci.length === 0) return null;
  const { fenForLine: _ignored, ...rest } = base;
  return { ...rest, solution: line.uci, sideToMove: sideToMove(base.fen) };
}

function fromAcademy(p: DbHomeworkPuzzle): ResolvedPuzzle | null {
  return prove({
    id: p.id,
    source: 'ACADEMY',
    rating: typeof p.rating === 'number' && p.rating > 0 ? p.rating : 1200,
    themes: [p.theme || 'tactics'],
    fen: p.fen,
    solution: p.solution,
    category: p.difficulty || 'tactics',
    title: p.title,
    hint1: p.hint_1 || undefined,
    explanation: p.explanation || undefined,
  });
}

function fromR2(p: PuzzleData): ResolvedPuzzle | null {
  const opp = p.opponentMoveUci;
  return prove({
    id: p.id,
    source: 'LICHESS',
    rating: p.rating,
    themes: p.themes || [],
    fen: p.initialFen,
    solution: p.solution,
    category: p.difficulty,
    opponentMove: opp ? { from: opp.substring(0, 2), to: opp.substring(2, 4), san: p.opponentMoveSan } : undefined,
  });
}

function fromFallback(p: ResolverDeps['fallback'][string][number]): ResolvedPuzzle | null {
  return prove({
    id: p.id,
    source: 'LICHESS',
    rating: p.rating,
    themes: p.themes,
    fen: p.fen,
    solution: p.solution,
    category: p.category,
  });
}

/**
 * Turns a Lichess `/api/puzzle/...` payload into a puzzle. Lichess's `initialPly` has been read
 * two different ways in this codebase (one ply apart), so every candidate position is tried and
 * only the one the solution actually replays from is used.
 */
export function lichessPayloadToPuzzle(data: any): ResolvedPuzzle | null {
  try {
    const puzzle = data?.puzzle;
    const pgn: string | undefined = data?.game?.pgn;
    if (!puzzle || !pgn || !Array.isArray(puzzle.solution)) return null;

    const chess = new Chess();
    chess.loadPgn(pgn.replace(/\{[^}]*\}/g, '').replace(/\$\d+/g, '').trim());
    const history = chess.history({ verbose: true });

    const ply = typeof puzzle.initialPly === 'number' ? puzzle.initialPly : history.length - 1;
    const candidates = Array.from(new Set([history.length, ply + 1, ply])).filter((n) => n > 0 && n <= history.length);

    for (const n of candidates) {
      const g = new Chess();
      for (let i = 0; i < n; i++) g.move(history[i].san);
      const fen = g.fen();
      const line = normalizeSolutionLine(fen, puzzle.solution);
      if (!line.ok) continue;
      const last = history[n - 1];
      return {
        id: String(puzzle.id),
        source: 'LICHESS',
        rating: typeof puzzle.rating === 'number' ? puzzle.rating : 1500,
        themes: (puzzle.themes || []).filter((t: string) => t !== 'master' && t !== 'masterVsMaster'),
        fen,
        sideToMove: sideToMove(fen),
        solution: line.uci,
        category: 'DAILY_PUZZLE',
        opponentMove: last ? { from: last.from, to: last.to, san: last.san } : undefined,
      };
    }
  } catch {
    // fall through
  }
  return null;
}

async function fetchLichessJson(url: string): Promise<any | null> {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        ...(process.env.LICHESS_API_TOKEN ? { Authorization: `Bearer ${process.env.LICHESS_API_TOKEN}` } : {}),
      },
      signal: ctl.signal,
      next: { revalidate: 1800 },
    } as any);
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// ─── Real dependencies ──────────────────────────────────────────────────────

export const defaultDeps: ResolverDeps = {
  async academy(filter) {
    const res = await getPuzzleBank({
      theme: filter.theme,
      minRating: filter.minRating,
      maxRating: filter.maxRating,
      limit: filter.limit,
    });
    return res.success ? res.data.puzzles : [];
  },
  academyById: (id) => getPuzzleBankEntryById(id),
  r2Configured: () => !!isR2Configured(),
  r2ByTheme: (theme, opts) => getPuzzlesByTheme(theme, opts),
  r2ByBand: (bandKey, opts) => getPuzzlesByRatingBand(bandKey, opts),
  r2ByRange: (minRating, maxRating, opts) => getPuzzlesByRatingRange(minRating, maxRating, opts),
  r2ById: (id) => getPuzzleById(id),
  async lichessById(id) {
    const data = await fetchLichessJson(`https://lichess.org/api/puzzle/${encodeURIComponent(id)}`);
    return data ? lichessPayloadToPuzzle(data) : null;
  },
  async lichessDaily() {
    const data = await fetchLichessJson('https://lichess.org/api/puzzle/daily');
    return data ? lichessPayloadToPuzzle(data) : null;
  },
  fallback: VERIFIED_CATEGORY_PUZZLES,
  random: Math.random,
};

// ─── Picking ─────────────────────────────────────────────────────────────────

const CATEGORY_THEME: Record<string, string> = {
  CHECKMATE: 'mateIn2',
  TACTICS: 'fork',
  ENDGAME: 'endgame',
  CALCULATION: 'long',
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export async function pickPuzzle(args: PickArgs, deps: ResolverDeps = defaultDeps): Promise<PickResult> {
  const category = (args.category || 'MIXED').toUpperCase();
  const theme = args.theme && args.theme !== 'ALL' ? args.theme : undefined;
  const target = args.targetRating;
  const hasExplicitRange = args.minRating !== undefined && args.maxRating !== undefined;
  const strictRange = hasExplicitRange ? { min: args.minRating!, max: args.maxRating! } : null;
  let skippedBecauseSeen = false;

  const seen = (id: string) => {
    if (args.exclude.has(id)) {
      skippedBecauseSeen = true;
      return true;
    }
    return false;
  };

  const matchesStrict = (p: { rating: number; themes: string[] }) => {
    if (strictRange && !ratingInRange(p.rating, strictRange)) return false;
    if (theme) {
      const want = norm(theme);
      if (!p.themes.some((t) => norm(t) === want)) return false;
    }
    return true;
  };

  // 1. Academy bank — check with strict rating range & theme if requested.
  try {
    const list = await deps.academy({
      theme: theme || (category === 'MIXED' ? undefined : category),
      minRating: strictRange ? strictRange.min : (target ? Math.max(400, target - 200) : undefined),
      maxRating: strictRange ? strictRange.max : (target ? target + 200 : undefined),
      limit: 60,
    });
    for (const p of list) {
      if (seen(p.id)) continue;
      const ok = fromAcademy(p);
      if (ok && matchesStrict(ok)) return { ok: true, puzzle: ok };
    }
  } catch (e) {
    console.warn('[puzzles/resolver] Academy bank unavailable:', e);
  }

  // 2. Cloudflare R2 Lichess pool (strict theme + rating range).
  if (deps.r2Configured()) {
    try {
      const wantTheme = theme || CATEGORY_THEME[category];
      const excludeIds = Array.from(args.exclude);
      let list: PuzzleData[] = [];

      if (wantTheme && wantTheme !== 'ALL') {
        list = await deps.r2ByTheme(wantTheme, {
          targetRating: target,
          minRating: strictRange?.min,
          maxRating: strictRange?.max,
          count: 20,
          excludeIds,
        });
      } else if (strictRange && deps.r2ByRange) {
        list = await deps.r2ByRange(strictRange.min, strictRange.max, { count: 20, excludeIds });
      } else {
        list = await deps.r2ByBand(target ? getRatingBandKey(target) : 'band_1200_1399', { count: 20, excludeIds });
      }

      for (const p of list) {
        if (seen(p.id)) continue;
        const ok = fromR2(p);
        if (ok && matchesStrict(ok)) return { ok: true, puzzle: ok };
      }
    } catch (e) {
      console.warn('[puzzles/resolver] R2 pool unavailable:', e);
    }
  }

  // 3. The hard-coded fallback list. Strictly enforce both theme and rating range if provided.
  let pool = deps.fallback[category] || deps.fallback.MIXED || [];
  if (theme) {
    const want = norm(theme);
    const allFallback = Object.values(deps.fallback).flat();
    const dedup = new Map<string, (typeof allFallback)[number]>();
    for (const p of allFallback) dedup.set(p.id, p);
    pool = Array.from(dedup.values()).filter((p) => p.themes.some((t) => norm(t) === want));
  }
  if (strictRange) {
    pool = pool.filter((p) => ratingInRange(p.rating, strictRange));
  }
  const sorted = target ? [...pool].sort((a, b) => Math.abs(a.rating - target) - Math.abs(b.rating - target)) : pool;
  for (const p of sorted) {
    if (seen(p.id)) continue;
    const ok = fromFallback(p);
    if (ok && matchesStrict(ok)) return { ok: true, puzzle: ok };
  }

  return { ok: false, reason: skippedBecauseSeen ? 'exhausted' : 'none' };
}

// ─── Exact lookup (Mistakes review) ─────────────────────────────────────────

export async function loadPuzzleById(id: string, deps: ResolverDeps = defaultDeps): Promise<ResolvedPuzzle | null> {
  const clean = (id || '').trim();
  if (!clean) return null;

  for (const list of Object.values(deps.fallback)) {
    const hit = list.find((p) => p.id === clean);
    if (hit) {
      const ok = fromFallback(hit);
      if (ok) return ok;
    }
  }

  try {
    const bank = await deps.academyById(clean);
    if (bank) {
      const ok = fromAcademy(bank);
      if (ok) return ok;
    }
  } catch {}

  if (deps.r2Configured()) {
    try {
      const r2 = await deps.r2ById(clean);
      if (r2) {
        const ok = fromR2(r2);
        if (ok) return ok;
      }
    } catch {}
  }

  try {
    return await deps.lichessById(clean);
  } catch {
    return null;
  }
}

// ─── Daily puzzle ────────────────────────────────────────────────────────────

let resolvedDailyCache: { day: string; puzzle: ResolvedPuzzle; isFallback: boolean; cachedAt: number } | null = null;

/** Today's daily puzzle: the live Lichess one, or a fixed pick for the day when Lichess is down. */
export async function resolveDailyPuzzle(
  when: Date | string | number = Date.now(),
  deps: ResolverDeps = defaultDeps
): Promise<ResolvedPuzzle | null> {
  const day = dayKey(when);

  // Only use in-memory cache with defaultDeps so unit tests injecting custom deps stay isolated
  if (deps === defaultDeps && resolvedDailyCache && resolvedDailyCache.day === day) {
    if (!resolvedDailyCache.isFallback || Date.now() - resolvedDailyCache.cachedAt < 5 * 60 * 1000) {
      return resolvedDailyCache.puzzle;
    }
  }

  try {
    const live = await deps.lichessDaily();
    if (live) {
      if (deps === defaultDeps) {
        resolvedDailyCache = { day, puzzle: live, isFallback: false, cachedAt: Date.now() };
      }
      return live;
    }
  } catch {}

  const dayNum = parseInt(day.replace(/\D/g, ''), 10) || 1;
  const pool = deps.fallback.TACTICS || [];
  for (let i = 0; i < pool.length; i++) {
    const ok = fromFallback(pool[(dayNum + i) % pool.length]);
    if (ok) {
      const fb = { ...ok, category: 'DAILY_PUZZLE' };
      if (deps === defaultDeps) {
        resolvedDailyCache = { day, puzzle: fb, isFallback: true, cachedAt: Date.now() };
      }
      return fb;
    }
  }
  return null;
}

// ─── Health (what the admin needs to know) ───────────────────────────────────

export interface SourceHealth {
  academyPuzzles: number | null;
  r2Configured: boolean;
  fallbackPuzzles: number;
  warnings: string[];
}

export async function puzzleSourceHealth(deps: ResolverDeps = defaultDeps): Promise<SourceHealth> {
  const warnings: string[] = [];
  let academyPuzzles: number | null = null;
  try {
    academyPuzzles = (await deps.academy({ limit: 200 })).length;
    if (academyPuzzles === 0) warnings.push('The Academy puzzle bank is empty — students only get Lichess and fallback puzzles.');
  } catch {
    warnings.push('The Academy puzzle bank could not be read.');
  }
  const r2Configured = deps.r2Configured();
  if (!r2Configured) warnings.push('Cloudflare R2 is not configured — only the Academy bank and the short built-in list can be served.');
  const fallbackPuzzles = (deps.fallback.MIXED || []).length;
  if (!r2Configured && (academyPuzzles ?? 0) < 20) {
    warnings.push(`Only ${fallbackPuzzles + (academyPuzzles ?? 0)} puzzles are available in total — students will run out quickly.`);
  }
  return { academyPuzzles, r2Configured, fallbackPuzzles, warnings };
}
