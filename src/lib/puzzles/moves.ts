/**
 * Move helpers shared by the server (which decides whether a move is right) and the trainer
 * screen (which only draws the board). Pure chess.js — no database, no browser APIs.
 */
import { Chess } from 'chess.js';

export interface MatchedMove {
  from: string;
  to: string;
  promotion?: string;
  san: string;
  uci: string;
  captured?: string;
}

/**
 * Robustly matches any move representation (SAN like "Nd6+", "O-O", "Nxc8" or UCI like "f5d6",
 * "e7e8q") against the legal moves of the current board position. (Moved here unchanged from the
 * trainer so existing puzzle data — authored in either notation — keeps matching.)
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

export function isValidFen(fen: unknown): fen is string {
  if (typeof fen !== 'string' || !fen.trim()) return false;
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
}

export interface NormalizedLine {
  ok: boolean;
  /** The solution as UCI, one entry per ply, student first. */
  uci: string[];
  /** Why it is unusable (first illegal ply). */
  error?: string;
}

/**
 * Turns a stored solution (UCI and/or SAN, authored by a coach or imported) into plain UCI and
 * proves every ply is legal from `fen`. A puzzle whose line does not replay is NOT served —
 * a student must never be failed by a broken puzzle.
 */
export function normalizeSolutionLine(fen: string, solution: unknown): NormalizedLine {
  if (!Array.isArray(solution) || solution.length === 0) return { ok: false, uci: [], error: 'No solution' };
  let game: Chess;
  try {
    game = new Chess(fen);
  } catch {
    return { ok: false, uci: [], error: 'Invalid position' };
  }
  const out: string[] = [];
  for (let i = 0; i < solution.length; i++) {
    const s = solution[i];
    if (typeof s !== 'string') return { ok: false, uci: out, error: `Ply ${i + 1} is not text` };
    const m = findMatchingLegalMove(game, s);
    if (!m) return { ok: false, uci: out, error: `Ply ${i + 1} ("${s}") is not legal` };
    try {
      game.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
    } catch {
      return { ok: false, uci: out, error: `Ply ${i + 1} ("${s}") could not be played` };
    }
    out.push(m.uci);
  }
  return { ok: true, uci: out };
}

/** Does playing `uci` from `fen` checkmate the opponent? (Any mating move is accepted — Lichess rule.) */
export function deliversCheckmate(fen: string, uci: string): boolean {
  try {
    const g = new Chess(fen);
    const m = findMatchingLegalMove(g, uci);
    if (!m) return false;
    g.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
    return g.isCheckmate();
  } catch {
    return false;
  }
}

export function sideToMove(fen: string): 'white' | 'black' {
  try {
    return new Chess(fen).turn() === 'w' ? 'white' : 'black';
  } catch {
    return 'white';
  }
}

/** FENs after each ply of a UCI line, starting with `fen` itself (for step-by-step review). */
export function lineFens(fen: string, uciLine: string[]): string[] {
  const fens = [fen];
  try {
    const g = new Chess(fen);
    for (const u of uciLine) {
      const m = findMatchingLegalMove(g, u);
      if (!m) break;
      g.move({ from: m.from as any, to: m.to as any, promotion: m.promotion as any });
      fens.push(g.fen());
    }
  } catch {}
  return fens;
}
