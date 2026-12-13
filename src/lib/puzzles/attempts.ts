/**
 * Server-checked puzzle attempts.
 *
 * The browser never receives the solution while a puzzle is being solved. It asks the server to
 * START an attempt, then sends each move; the server answers right/wrong, plays the opponent's
 * reply, counts the mistakes and hints itself, and — when the puzzle ends — applies the rating,
 * XP, daily-goal, streak and review-list rules (see rules.ts / outcome.ts). The browser can no
 * longer claim "I solved it", a puzzle rating, or a number of hints.
 *
 * State lives in the student's stats record (`activeAttempt`), not in server memory: the app runs
 * on several serverless instances that do not share memory, so a move could land on a different
 * instance than the one that started the attempt. Every change goes through `updateStudentStats`
 * (conflict-safe), and ending a puzzle is a retry-safe pipeline (history → result row → award) so
 * a dropped connection can never reward twice or lose a result.
 */
import { randomUUID } from 'crypto';
import { Chess } from 'chess.js';
import type { ActiveAttemptState, StudentStats } from '../students/stats';
import { NO_CHANGE, readStudentStats, updateStudentStats } from '../students/statsStore';
import { deliversCheckmate, findMatchingLegalMove, isBarePromotion, sideToMove } from './moves';
import { MAX_CHANCES, attemptAccuracy, dayKey, normalizeQueue } from './rules';
import { applyAttemptOutcome, publicPuzzleStats, type Classification, type OutcomeView, type PublicPuzzleStats } from './outcome';
import {
  defaultDeps,
  loadPuzzleById,
  pickPuzzle,
  resolveDailyPuzzle,
  type ResolvedPuzzle,
  type ResolverDeps,
} from './resolver';
import { readPuzzleHistory, readSolvedPuzzleIds, saveResultRow, getStudentPuzzleAnalytics, type StudentPuzzleAnalytics } from './results';
import { DIFFICULTY_BY_ID, getDifficultyRange, type DifficultyTierId } from './config';

// ─── Types ───────────────────────────────────────────────────────────────────

export type TrainerMode = ActiveAttemptState['mode'];

export interface Ctx {
  admin: any;
  profileId: string;
  deps?: ResolverDeps;
  now?: () => number;
  /** Test hook passed to the stats store (simulates a competing writer). */
  beforeWrite?: () => void | Promise<void>;
}

export interface StartInput {
  mode: TrainerMode;
  category?: string;
  theme?: string;
  tier?: string;
  /** Asks for puzzles near this rating. Only chooses difficulty — it is never used for rewards. */
  rating?: number;
  minRating?: number;
  maxRating?: number;
  exclude?: string[];
  /** Mistakes mode: cycle position, or an exact puzzle to review. */
  index?: number;
  puzzleId?: string;
}

export interface MoveOut {
  from: string;
  to: string;
  promotion?: string;
  uci: string;
  san: string;
  captured?: string;
}

/** What the browser is allowed to know about a puzzle in progress. NO solution. */
export interface PublicPuzzle {
  id: string;
  rating: number;
  /** The position to draw right now (after any moves already played). */
  fen: string;
  startFen: string;
  sideToMove: 'white' | 'black';
  category: string;
  source: 'ACADEMY' | 'LICHESS';
  title?: string;
  opponentMove?: { from: string; to: string; san?: string };
  movesToFind: number;
}

export interface PublicAttempt {
  attemptId: string;
  mode: TrainerMode;
  puzzle: PublicPuzzle;
  chancesLeft: number;
  maxChances: number;
  hintLevel: number;
}

export interface FinishPayload {
  result: 'solved' | 'failed';
  forfeit: boolean;
  /** True only on the call that actually applied the result (false on a retried request). */
  fresh?: boolean;
  view: OutcomeView;
  reveal: {
    puzzleId: string;
    startFen: string;
    solution: string[];
    themes: string[];
    title?: string;
    explanation?: string;
    mode?: TrainerMode;
    durationSeconds?: number;
    wrongMoves?: number;
    accuracy?: number;
  };
}

export type Failure = { ok: false; code: string; message: string; status: number };
const fail = (code: string, message: string, status = 400): Failure => ({ ok: false, code, message, status });

// ─── Helpers ─────────────────────────────────────────────────────────────────

const nowOf = (ctx: Ctx) => (ctx.now ? ctx.now() : Date.now());

function positionAt(a: ActiveAttemptState): Chess {
  const g = new Chess(a.fen);
  for (let i = 0; i < a.step && i < a.solution.length; i++) {
    const m = findMatchingLegalMove(g, a.solution[i]);
    if (!m) break;
    g.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
  }
  return g;
}

function moveOut(g: Chess, uci: string): MoveOut | null {
  const m = findMatchingLegalMove(g, uci);
  if (!m) return null;
  return { from: m.from, to: m.to, promotion: m.promotion, uci: m.uci, san: m.san, captured: m.captured };
}

function toPublicAttempt(a: ActiveAttemptState): PublicAttempt {
  const g = positionAt(a);
  let opponentMove: PublicPuzzle['opponentMove'];
  if (a.step > 0) {
    // the position being shown follows the opponent's last reply
    const last = a.solution[a.step - 1];
    opponentMove = { from: last.substring(0, 2), to: last.substring(2, 4) };
  } else if (a.setupMove) {
    opponentMove = a.setupMove;
  }
  return {
    attemptId: a.id,
    mode: a.mode,
    puzzle: {
      id: a.puzzleId,
      rating: a.puzzleRating,
      fen: g.fen(),
      startFen: a.fen,
      sideToMove: sideToMove(g.fen()),
      category: a.category || 'TACTICS',
      source: a.source,
      title: a.title,
      opponentMove,
      movesToFind: Math.ceil(a.solution.length / 2),
    },
    chancesLeft: Math.max(0, MAX_CHANCES - a.wrongMoves),
    maxChances: MAX_CHANCES,
    hintLevel: a.hintLevel || 0,
  };
}

const TIER_RATING: Record<string, number> = {
  BEGINNER: 900,
  INTERMEDIATE: 1200,
  ADVANCED: 1600,
  EXPERT: 2000,
  MASTER: 2300,
};

function clampRating(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(3000, Math.max(400, Math.round(n))) : undefined;
}

function sanitizeIds(list: unknown, max = 100): string[] {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => typeof x === 'string' && x.length > 0 && x.length < 80).slice(-max);
}

// ─── Start ───────────────────────────────────────────────────────────────────

export type StartResult =
  | { ok: true; attempt: PublicAttempt; stats: PublicPuzzleStats }
  | { ok: true; alreadySolvedToday: true; puzzle: PublicPuzzle; stats: PublicPuzzleStats }
  | Failure;

export async function startAttempt(ctx: Ctx, input: StartInput): Promise<StartResult> {
  const deps = ctx.deps ?? defaultDeps;
  const today = dayKey(nowOf(ctx));

  const read = await readStudentStats(ctx.admin, ctx.profileId);
  if (!read) return fail('profile_not_found', 'Student profile not found.', 404);
  const stats = read.stats;

  // A puzzle left half-finished: complete or forfeit it first, so abandoning one after seeing
  // what a wrong move does cannot be used to probe the answer for free.
  const cur = stats.activeAttempt;
  if (cur) {
    if (!cur.finished && (cur.wrongMoves > 0 || (cur.hintsUsed || 0) > 0)) {
      const marked = await markFinished(ctx, cur.id, 'failed', true);
      if (!marked.ok) return marked;
    }
    if (cur.finished || cur.wrongMoves > 0 || (cur.hintsUsed || 0) > 0) {
      const fin = await finalizeAttempt(ctx, cur.id);
      if (!fin.ok) {
        return fail('save_pending', 'Your last puzzle result is still being saved. Please try again in a moment.', 503);
      }
    }
  }

  const mode = input.mode;
  let puzzle: ResolvedPuzzle | null = null;
  let dailyFor: string | undefined;

  if (mode === 'daily') {
    puzzle = await resolveDailyPuzzle(nowOf(ctx), deps);
    if (!puzzle) return fail('unavailable', "Today's daily puzzle could not be loaded. Please try again shortly.", 503);
    if (stats.dailyChallengeSolvedDate === today) {
      return {
        ok: true,
        alreadySolvedToday: true,
        puzzle: publicOf(puzzle),
        stats: publicPuzzleStats(stats, today),
      };
    }
    dailyFor = today;
  } else if (mode === 'mistakes') {
    const queue = normalizeQueue(stats);
    if (queue.length === 0) return fail('no_mistakes', 'You have no puzzles to review. Great job!', 404);
    const wanted = input.puzzleId && queue.some((q) => q.id === input.puzzleId) ? input.puzzleId : null;
    const start = Math.max(0, Math.floor(input.index || 0)) % queue.length;
    const order = wanted ? [wanted] : queue.map((_, i) => queue[(start + i) % queue.length].id);
    for (const id of order) {
      puzzle = await loadPuzzleById(id, deps);
      if (puzzle) break;
    }
    if (!puzzle) return fail('not_found', 'Your review puzzles could not be loaded right now. Please try again shortly.', 503);
  } else {
    const solved = await readSolvedPuzzleIds(ctx.admin, ctx.profileId);
    // Never offered again: puzzles already solved, puzzles waiting on the review list, and a puzzle
    // just abandoned WITH mistakes/hints (it is forfeited above). One abandoned clean (e.g. switching
    // tabs) may simply be offered again.
    const hard = new Set<string>([...solved, ...normalizeQueue(stats).map((q) => q.id)]);
    if (cur && (cur.wrongMoves > 0 || (cur.hintsUsed || 0) > 0)) hard.add(cur.puzzleId);
    // The browser's "seen recently" list only spreads puzzles out — it must never be the reason a
    // student is told they have solved everything.
    const soft = sanitizeIds(input.exclude);

    const tier = (input.tier || 'AUTO').toUpperCase();
    const tierRange = getDifficultyRange(tier);
    const explicitMin = clampRating(input.minRating);
    const explicitMax = clampRating(input.maxRating);
    const minRating = explicitMin ?? tierRange?.min;
    const maxRating = explicitMax ?? tierRange?.max;

    const tierTarget = (tier in DIFFICULTY_BY_ID) ? DIFFICULTY_BY_ID[tier as DifficultyTierId].targetRating : undefined;
    const target =
      tierTarget ?? clampRating(input.rating) ?? TIER_RATING[tier] ?? (typeof stats.tacticalRating === 'number' ? stats.tacticalRating : 1200);

    const category = (input.category || 'TACTICS').toUpperCase();
    let picked = await pickPuzzle(
      { category, theme: input.theme, targetRating: target, minRating, maxRating, exclude: new Set([...soft, ...hard]) },
      deps
    );
    if (!picked.ok && picked.reason === 'exhausted' && soft.length > 0) {
      picked = await pickPuzzle({ category, theme: input.theme, targetRating: target, minRating, maxRating, exclude: hard }, deps);
    }
    if (!picked.ok) {
      return picked.reason === 'exhausted'
        ? fail('exhausted', "You've solved every puzzle available for this choice. Try another theme or level — new puzzles are added regularly.", 404)
        : fail('empty', 'No puzzles are available for this choice right now. Try another theme or level.', 404);
    }
    puzzle = picked.puzzle;
  }

  const state: ActiveAttemptState = {
    id: randomUUID(),
    puzzleId: puzzle.id,
    source: puzzle.source,
    mode,
    puzzleRating: puzzle.rating,
    themes: puzzle.themes,
    fen: puzzle.fen,
    solution: puzzle.solution,
    step: 0,
    wrongMoves: 0,
    hintsUsed: 0,
    hintLevel: 0,
    startedAt: nowOf(ctx),
    hint1: puzzle.hint1,
    explanation: puzzle.explanation,
    title: puzzle.title,
    category: puzzle.category,
    setupMove: puzzle.opponentMove,
    dailyFor,
  };

  const saved = await updateStudentStats(
    ctx.admin,
    ctx.profileId,
    (s) => {
      s.activeAttempt = state;
    },
    { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
  );
  if (!saved.ok) return fail(saved.reason, saved.message, saved.reason === 'not_found' ? 404 : 503);

  return { ok: true, attempt: toPublicAttempt(state), stats: publicPuzzleStats(saved.stats, today) };
}

function publicOf(p: ResolvedPuzzle): PublicPuzzle {
  return {
    id: p.id,
    rating: p.rating,
    fen: p.fen,
    startFen: p.fen,
    sideToMove: p.sideToMove,
    category: p.category,
    source: p.source,
    title: p.title,
    opponentMove: p.opponentMove,
    movesToFind: Math.ceil(p.solution.length / 2),
  };
}

// ─── Resume (after a page refresh) ───────────────────────────────────────────

export async function resumeAttempt(
  ctx: Ctx
): Promise<{ ok: true; attempt: PublicAttempt | null; stats: PublicPuzzleStats } | Failure> {
  const read = await readStudentStats(ctx.admin, ctx.profileId);
  if (!read) return fail('profile_not_found', 'Student profile not found.', 404);
  const today = dayKey(nowOf(ctx));
  let a = read.stats.activeAttempt;
  if (a && a.finished) {
    // a finished puzzle whose result was never applied: apply it now, then there is nothing to resume
    await finalizeAttempt(ctx, a.id);
    const again = await readStudentStats(ctx.admin, ctx.profileId);
    return { ok: true, attempt: null, stats: publicPuzzleStats(again?.stats ?? read.stats, today) };
  }
  return { ok: true, attempt: a ? toPublicAttempt(a) : null, stats: publicPuzzleStats(read.stats, today) };
}

// ─── Moves ───────────────────────────────────────────────────────────────────

type Verdict =
  | { kind: 'illegal' }
  /** A pawn reached the last rank and no piece was named. Not a move yet: nothing is counted. */
  | { kind: 'promotion_needed' }
  | { kind: 'wrong'; san: string; move: MoveOut; chancesLeft: number; finished?: 'failed' }
  | { kind: 'correct'; san: string; move: MoveOut; reply: MoveOut | null; finished?: 'solved' };

function evaluateMove(a: ActiveAttemptState, raw: string): Verdict {
  const g = positionAt(a);
  const test = String(raw ?? '').trim();
  if (!test || test.length > 12) return { kind: 'illegal' };

  // The student chooses the promotion piece. "e7e8" with no piece is asked for again, never guessed
  // (and never completed from the solution, which would hand over an under-promotion).
  if (isBarePromotion(g, test)) return { kind: 'promotion_needed' };

  const m = findMatchingLegalMove(g, test);
  if (!m) return { kind: 'illegal' };
  const played: MoveOut = { from: m.from, to: m.to, promotion: m.promotion, uci: m.uci, san: m.san, captured: m.captured };

  const expected = (a.solution[a.step] || '').toLowerCase();
  const positionFen = g.fen();

  let correct = m.uci === expected;
  let matedInstead = false;
  // Checkmate ends the game, so ANY checkmating move solves the puzzle — on the last step or earlier.
  if (!correct && deliversCheckmate(positionFen, m.uci)) {
    correct = true;
    matedInstead = true;
  }

  if (correct) {
    g.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
    a.step += 1;
    if (matedInstead || a.step >= a.solution.length) {
      a.step = a.solution.length;
      a.finished = 'solved';
      return { kind: 'correct', san: m.san, move: played, reply: null, finished: 'solved' };
    }
    const reply = moveOut(g, a.solution[a.step]);
    a.step += 1;
    if (a.step >= a.solution.length) a.finished = 'solved';
    return { kind: 'correct', san: m.san, move: played, reply, finished: a.finished === 'solved' ? 'solved' : undefined };
  }

  a.wrongMoves += 1;
  const chancesLeft = Math.max(0, MAX_CHANCES - a.wrongMoves);
  if (chancesLeft <= 0) a.finished = 'failed';
  return { kind: 'wrong', san: m.san, move: played, chancesLeft, finished: a.finished === 'failed' ? 'failed' : undefined };
}

export type MoveResult =
  | { ok: true; verdict: 'illegal' }
  | { ok: true; verdict: 'promotion_needed' }
  | { ok: true; verdict: 'wrong'; san: string; move: MoveOut; chancesLeft: number; finish?: FinishPayload; stats: PublicPuzzleStats }
  | { ok: true; verdict: 'correct'; san: string; move: MoveOut; reply: MoveOut | null; solved: boolean; finish?: FinishPayload; stats: PublicPuzzleStats }
  | { ok: true; verdict: 'finished'; finish: FinishPayload; stats: PublicPuzzleStats }
  | Failure;

export async function submitMove(ctx: Ctx, input: { attemptId: string; move: string }): Promise<MoveResult> {
  const box: { v?: Verdict; notFound?: boolean; pending?: boolean } = {};

  const up = await updateStudentStats(
    ctx.admin,
    ctx.profileId,
    (s) => {
      box.v = undefined;
      box.notFound = false;
      box.pending = false;
      const a = s.activeAttempt;
      if (!a || a.id !== input.attemptId) {
        box.notFound = true;
        return NO_CHANGE;
      }
      if (a.finished) {
        box.pending = true;
        return NO_CHANGE;
      }
      const v = evaluateMove(a, input.move);
      box.v = v;
      return v.kind === 'illegal' || v.kind === 'promotion_needed' ? NO_CHANGE : undefined;
    },
    { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
  );
  if (!up.ok) return fail(up.reason, up.message, up.reason === 'not_found' ? 404 : 503);

  const today = dayKey(nowOf(ctx));

  if (box.notFound) {
    // A retried request for an attempt that already ended returns the same answer.
    const last = up.stats.lastAttemptResult;
    if (last && last.attemptId === input.attemptId) {
      return { ok: true, verdict: 'finished', finish: payloadFromLast(last), stats: publicPuzzleStats(up.stats, today) };
    }
    return fail('attempt_not_found', 'This puzzle is no longer active. Please start a new one.', 404);
  }

  if (box.pending) {
    const fin = await finalizeAttempt(ctx, input.attemptId);
    if (!fin.ok) return fin;
    return { ok: true, verdict: 'finished', finish: fin.payload, stats: fin.stats };
  }

  const v = box.v!;
  if (v.kind === 'illegal') return { ok: true, verdict: 'illegal' };
  if (v.kind === 'promotion_needed') return { ok: true, verdict: 'promotion_needed' };

  let finish: FinishPayload | undefined;
  let stats = publicPuzzleStats(up.stats, today);
  if (v.finished) {
    const fin = await finalizeAttempt(ctx, input.attemptId);
    if (!fin.ok) return fin;
    finish = fin.payload;
    stats = fin.stats;
  }

  if (v.kind === 'wrong') return { ok: true, verdict: 'wrong', san: v.san, move: v.move, chancesLeft: v.chancesLeft, finish, stats };
  return { ok: true, verdict: 'correct', san: v.san, move: v.move, reply: v.reply, solved: v.finished === 'solved', finish, stats };
}

// ─── Hints ───────────────────────────────────────────────────────────────────

const PIECE_NAMES: Record<string, string> = { p: 'pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };

function clueText(a: ActiveAttemptState, level: 1 | 2): string {
  const g = positionAt(a);
  const expected = a.solution[a.step] || '';
  const from = expected.substring(0, 2);
  const to = expected.substring(2, 4);
  const piece = from ? g.get(from as any) : null;
  const pieceName = piece ? PIECE_NAMES[piece.type] || 'piece' : 'piece';

  if (level === 2) return `Look closely at your ${pieceName} on ${from}.`;
  if (a.hint1) return a.hint1;

  const themes = (a.themes || []).map((t) => t.toLowerCase());
  if (themes.some((t) => t.includes('mate'))) {
    return `Notice the enemy King's limited escape routes. Look for a forcing check that sets up a mating net or exploits a trapped back rank!`;
  }
  if (themes.includes('fork')) return `Search for a double attack (fork) where your ${pieceName} can attack two vulnerable enemy pieces at the same time!`;
  if (themes.includes('pin')) return `Look for an enemy piece that is pinned to their King or Queen and cannot move without fatal loss.`;
  if (themes.includes('skewer')) return `Notice high-value enemy pieces aligned on the same file, rank, or diagonal. Can you attack the front piece to win the piece behind it?`;
  if (themes.includes('discoveredattack')) return `Moving your ${pieceName} creates an ambush — look for the piece hidden behind it that delivers a discovered threat!`;
  if (themes.includes('hangingpiece')) return `Scan the board for loose, undefended enemy pieces. One of their pieces has zero defenders!`;
  if (themes.includes('sacrifice')) return `Consider a bold sacrifice to break open opponent's shelter and initiate a decisive breakthrough.`;
  let isCapture = false;
  try {
    isCapture = !!g.get(to as any);
  } catch {}
  return isCapture
    ? `Look for a tactical capture with your ${pieceName} that eliminates an essential defender or wins key material.`
    : `Examine forcing checks and active maneuvers with your ${pieceName} that create unstoppable threats.`;
}

export type HintResult = { ok: true; hint: string; level: number; chancesLeft: number } | Failure;

export async function requestHint(ctx: Ctx, input: { attemptId: string }): Promise<HintResult> {
  const box: { text?: string; level?: number; chancesLeft?: number; state?: 'ok' | 'missing' | 'done' | 'maxed' } = {};
  const up = await updateStudentStats(
    ctx.admin,
    ctx.profileId,
    (s) => {
      box.state = 'ok';
      const a = s.activeAttempt;
      if (!a || a.id !== input.attemptId) {
        box.state = 'missing';
        return NO_CHANGE;
      }
      if (a.finished) {
        box.state = 'done';
        return NO_CHANGE;
      }
      const level = (a.hintLevel || 0) + 1;
      if (level > 2) {
        // both hints already used — repeat the last one for free
        box.state = 'maxed';
        box.level = 2;
        box.text = clueText(a, 2);
        box.chancesLeft = Math.max(0, MAX_CHANCES - a.wrongMoves);
        return NO_CHANGE;
      }
      a.hintLevel = level;
      a.hintsUsed = level;
      box.level = level;
      box.text = clueText(a, level as 1 | 2);
      box.chancesLeft = Math.max(0, MAX_CHANCES - a.wrongMoves);
      return undefined;
    },
    { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
  );
  if (!up.ok) return fail(up.reason, up.message, up.reason === 'not_found' ? 404 : 503);
  if (box.state === 'missing') return fail('attempt_not_found', 'This puzzle is no longer active. Please start a new one.', 404);
  if (box.state === 'done') return fail('already_finished', 'This puzzle is already finished.', 409);
  return { ok: true, hint: box.text!, level: box.level!, chancesLeft: box.chancesLeft! };
}

// ─── Give up ─────────────────────────────────────────────────────────────────

export type FinishResult = { ok: true; finish: FinishPayload; stats: PublicPuzzleStats } | Failure;

export async function giveUp(ctx: Ctx, input: { attemptId: string }): Promise<FinishResult> {
  const marked = await markFinished(ctx, input.attemptId, 'failed', true);
  if (!marked.ok) return marked;
  const fin = await finalizeAttempt(ctx, input.attemptId);
  if (!fin.ok) return fin;
  return { ok: true, finish: fin.payload, stats: fin.stats };
}

async function markFinished(
  ctx: Ctx,
  attemptId: string,
  how: 'solved' | 'failed',
  forfeit: boolean
): Promise<{ ok: true } | Failure> {
  const box: { missing?: boolean } = {};
  const up = await updateStudentStats(
    ctx.admin,
    ctx.profileId,
    (s) => {
      box.missing = false;
      const a = s.activeAttempt;
      if (!a || a.id !== attemptId) {
        box.missing = true;
        return NO_CHANGE;
      }
      if (a.finished) return NO_CHANGE;
      a.finished = how;
      a.forfeit = forfeit;
      return undefined;
    },
    { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
  );
  if (!up.ok) return fail(up.reason, up.message, up.reason === 'not_found' ? 404 : 503);
  if (box.missing) {
    // already ended and applied — a retried "give up" is fine
    const last = up.stats.lastAttemptResult;
    if (last && last.attemptId === attemptId) return { ok: true };
    return fail('attempt_not_found', 'This puzzle is no longer active. Please start a new one.', 404);
  }
  return { ok: true };
}

// ─── Finishing a puzzle: history → result row → award (retry-safe) ──────────

function payloadFromLast(last: NonNullable<StudentStats['lastAttemptResult']>): FinishPayload {
  return {
    result: last.view?.solved ? 'solved' : 'failed',
    forfeit: !!last.reveal?.forfeit,
    view: last.view,
    reveal: last.reveal,
  };
}

export async function finalizeAttempt(
  ctx: Ctx,
  attemptId: string
): Promise<{ ok: true; payload: FinishPayload; stats: PublicPuzzleStats } | Failure> {
  const today = dayKey(nowOf(ctx));
  const read = await readStudentStats(ctx.admin, ctx.profileId);
  if (!read) return fail('profile_not_found', 'Student profile not found.', 404);

  const a = read.stats.activeAttempt;
  if (!a || a.id !== attemptId) {
    const last = read.stats.lastAttemptResult;
    if (last && last.attemptId === attemptId) {
      return { ok: true, payload: payloadFromLast(last), stats: publicPuzzleStats(read.stats, today) };
    }
    return fail('attempt_not_found', 'This puzzle is no longer active. Please start a new one.', 404);
  }
  if (!a.finished) return fail('not_finished', 'This puzzle is not finished yet.', 409);
  const solved = a.finished === 'solved';

  // 1. What is this student's history with this puzzle? (decided once, then remembered)
  let cls: Classification | undefined = a.cls;
  if (!cls) {
    const hist = await readPuzzleHistory(ctx.admin, ctx.profileId, a.puzzleId);
    if (!hist.success) {
      return fail('history_unavailable', 'Your puzzle history could not be read, so this result was not counted yet. Please try again.', 503);
    }
    const inQueue = normalizeQueue(read.stats).some((q) => q.id === a.puzzleId);
    const decided: Classification = { firstAttempt: hist.data.rows === 0 && !inQueue, everSolved: hist.data.everSolved };
    const kept = await updateStudentStats(
      ctx.admin,
      ctx.profileId,
      (s) => {
        const x = s.activeAttempt;
        if (!x || x.id !== attemptId) return NO_CHANGE;
        if (x.cls) {
          cls = x.cls;
          return NO_CHANGE;
        }
        x.cls = decided;
        cls = decided;
        return undefined;
      },
      { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
    );
    if (!kept.ok) return fail(kept.reason, kept.message, 503);
    cls = cls ?? decided;
  }

  // 2. The result row (history for the coach, the leaderboard and "solved before").
  if (!a.rowSaved) {
    const saved = await saveResultRow(
      ctx.admin,
      ctx.profileId,
      {
        puzzleId: a.puzzleId,
        puzzleSource: a.source === 'ACADEMY' ? 'chesshub' : 'lichess',
        puzzleRating: a.puzzleRating,
        puzzleThemes: a.themes,
        solved,
        attempts: a.wrongMoves + 1,
        timeSeconds: Math.max(1, Math.round((nowOf(ctx) - a.startedAt) / 1000)),
        accuracy: attemptAccuracy(solved, a.wrongMoves),
      },
      new Date(nowOf(ctx))
    );
    if (!saved.success) {
      return fail('save_failed', 'Your result could not be saved yet. Please try again.', 503);
    }
    await updateStudentStats(
      ctx.admin,
      ctx.profileId,
      (s) => {
        const x = s.activeAttempt;
        if (!x || x.id !== attemptId || x.rowSaved) return NO_CHANGE;
        x.rowSaved = true;
        return undefined;
      },
      { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
    );
  }

  // 3. Award once, and clear the attempt in the same write.
  const box: { payload?: FinishPayload } = {};
  const up = await updateStudentStats(
    ctx.admin,
    ctx.profileId,
    (s) => {
      box.payload = undefined;
      const x = s.activeAttempt;
      if (!x || x.id !== attemptId) return NO_CHANGE; // somebody else finished it first
      const view = applyAttemptOutcome(
        s,
        { puzzleId: x.puzzleId, puzzleRating: x.puzzleRating, wrongMoves: x.wrongMoves, hintsUsed: x.hintsUsed, dailyFor: x.dailyFor },
        solved,
        cls as Classification,
        today
      );
      const reveal = {
        puzzleId: x.puzzleId,
        startFen: x.fen,
        solution: x.solution,
        themes: x.themes,
        title: x.title,
        explanation: x.explanation,
        forfeit: !!x.forfeit,
        mode: x.mode,
        durationSeconds: Math.max(1, Math.round((nowOf(ctx) - x.startedAt) / 1000)),
        wrongMoves: x.wrongMoves,
        accuracy: attemptAccuracy(solved, x.wrongMoves),
      };
      s.activeAttempt = null;
      s.lastAttemptResult = { attemptId, finishedAt: nowOf(ctx), view, reveal };
      box.payload = { result: solved ? 'solved' : 'failed', forfeit: !!x.forfeit, fresh: true, view, reveal };
      return undefined;
    },
    { beforeWrite: ctx.beforeWrite, retryDelayMs: 0 }
  );
  if (!up.ok) return fail('save_failed', 'Your result could not be saved yet. Please try again.', 503);

  if (box.payload) return { ok: true, payload: box.payload, stats: publicPuzzleStats(up.stats, today) };

  // Lost the race to a parallel request: it already applied the result — return that one.
  const last = up.stats.lastAttemptResult;
  if (last && last.attemptId === attemptId) {
    return { ok: true, payload: payloadFromLast(last), stats: publicPuzzleStats(up.stats, today) };
  }
  return fail('attempt_not_found', 'This puzzle is no longer active. Please start a new one.', 404);
}

// ─── Stats view ──────────────────────────────────────────────────────────────

export async function getStatsView(ctx: Ctx): Promise<{ ok: true; stats: PublicPuzzleStats } | Failure> {
  const read = await readStudentStats(ctx.admin, ctx.profileId);
  if (!read) return fail('profile_not_found', 'Student profile not found.', 404);
  return { ok: true, stats: publicPuzzleStats(read.stats, dayKey(nowOf(ctx))) };
}

export async function getAnalyticsView(
  ctx: Ctx
): Promise<{ ok: true; stats: PublicPuzzleStats; analytics: StudentPuzzleAnalytics } | Failure> {
  const read = await readStudentStats(ctx.admin, ctx.profileId);
  if (!read) return fail('profile_not_found', 'Student profile not found.', 404);
  const res = await getStudentPuzzleAnalytics(ctx.admin, ctx.profileId);
  if (!res.success) return fail('analytics_unavailable', 'Could not load puzzle analytics right now.', 503);
  return { ok: true, stats: publicPuzzleStats(read.stats, dayKey(nowOf(ctx))), analytics: res.data };
}
