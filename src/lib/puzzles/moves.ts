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

const uciOf = (m: any): string => `${m.from}${m.to}${m.promotion || ''}`.toLowerCase();

const toMatched = (m: any): MatchedMove => ({
  from: m.from,
  to: m.to,
  promotion: m.promotion,
  san: m.san,
  uci: uciOf(m),
  captured: m.captured,
});

/** SAN with check / mate / annotation marks removed and "0-0" read as "O-O". Case is KEPT. */
const sanKey = (s: string): string => s.trim().replace(/[+#!?]/g, '').replace(/0/g, 'O');

/** Lenient form: case-insensitive, without x - = marks. Two different moves can collapse to one. */
const looseKey = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[\s\-#+!?=x]/g, '')
    .replace(/0/g, 'o');

/** "e7e8" — a pawn going to the last rank with the promotion piece left out. */
const BARE_FROM_TO = /^([a-h][1-8])[-\s]?([a-h][1-8])$/i;

function bareFromToIn(legal: any[], raw: string): boolean {
  const m = BARE_FROM_TO.exec(raw.trim());
  if (!m) return false;
  const from = m[1].toLowerCase();
  const to = m[2].toLowerCase();
  return legal.some((x) => x.from === from && x.to === to && !!x.promotion);
}

/** Would moving `from` → `to` be a pawn promotion (so the student has to choose the piece)? */
export function isPromotionMove(game: Chess, from: string, to: string): boolean {
  try {
    return game.moves({ verbose: true }).some((m: any) => m.from === from && m.to === to && !!m.promotion);
  } catch {
    return false;
  }
}

/** A move typed or dropped as "e7e8" when e7→e8 is a promotion: it is not a complete move yet. */
export function isBarePromotion(game: Chess, raw: string): boolean {
  try {
    return bareFromToIn(game.moves({ verbose: true }), String(raw ?? ''));
  } catch {
    return false;
  }
}

/**
 * "Ngf3", "R1a3", "Nd2", "exd5", "e8=Q": piece, optional from-file / from-rank, destination,
 * optional promotion. The piece letter must be a CAPITAL — a small "b" is the b-file, not a bishop.
 */
const SAN_PARTS = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([QRBNqrbn]))?$/;

/**
 * Matches any way of writing a move (SAN like "Nd6+", "O-O", "Nxc8" or UCI like "f5d6", "e7e8q")
 * against the LEGAL moves of the position, and returns it only when the text points at exactly one.
 *
 *  1. exact UCI                      "d2c3"
 *  2. exact SAN (case counts)        "Bxc3" is the bishop, "bxc3" is the pawn
 *  3. lenient spelling               "nf3", "e2-e4", "0-0" — only when it can mean just one move
 *  4. over-specified SAN             "Ngf3" when only one knight can reach f3 — same one-move rule
 *
 * A text that fits two different legal moves is refused (null), never guessed. A pawn move to the
 * last rank with no piece named ("e7e8") is not a move either: the piece has to be chosen.
 */
export function findMatchingLegalMove(game: Chess, moveStr: string): MatchedMove | null {
  if (!moveStr || !game) return null;
  const raw = String(moveStr).trim();
  if (!raw) return null;

  let legal: any[] = [];
  try {
    legal = game.moves({ verbose: true });
  } catch {
    return null;
  }

  if (bareFromToIn(legal, raw)) return null;

  // 1. exact UCI
  const rawLower = raw.toLowerCase();
  let hits = legal.filter((m) => uciOf(m) === rawLower);
  if (hits.length === 1) return toMatched(hits[0]);

  // 2. exact SAN — upper/lower case of the piece letter and the file letter both matter here
  const exact = sanKey(raw);
  hits = legal.filter((m) => sanKey(m.san) === exact);
  if (hits.length === 1) return toMatched(hits[0]);

  // 3. lenient spelling, as long as it cannot mean two moves
  const loose = looseKey(raw);
  hits = legal.filter((m) => looseKey(m.san) === loose || uciOf(m) === loose);
  if (hits.length === 1) return toMatched(hits[0]);
  if (hits.length > 1) return null;

  // 4. over-specified SAN
  const parts = SAN_PARTS.exec(raw.replace(/[+#!?]/g, ''));
  if (parts) {
    const [, pieceRaw, fromFile, fromRank, dest, promoRaw] = parts;
    const piece = pieceRaw ? pieceRaw.toLowerCase() : 'p';
    const promo = promoRaw ? promoRaw.toLowerCase() : undefined;
    hits = legal.filter(
      (m) =>
        m.piece === piece &&
        m.to === dest &&
        (!fromFile || m.from[0] === fromFile) &&
        (!fromRank || m.from[1] === fromRank) &&
        (m.promotion || undefined) === promo
    );
    if (hits.length === 1) return toMatched(hits[0]);
  }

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
    let m = findMatchingLegalMove(game, s);
    // A line WRITTEN by a person may say "e7e8" and mean a queen. (A student's move may not: they choose.)
    if (!m && isBarePromotion(game, s)) m = findMatchingLegalMove(game, `${s.trim().toLowerCase()}q`);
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
