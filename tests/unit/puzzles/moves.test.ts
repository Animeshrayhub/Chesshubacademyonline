import { describe, it, expect } from 'vitest';
import { Chess } from 'chess.js';
import {
  findMatchingLegalMove,
  normalizeSolutionLine,
  deliversCheckmate,
  isValidFen,
  sideToMove,
  lineFens,
} from '@/lib/puzzles/moves';
import { VERIFIED_CATEGORY_PUZZLES } from '@/lib/puzzles/fallbackPool';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('move matching', () => {
  it('accepts the same move written as UCI or SAN', () => {
    const g = new Chess(START);
    expect(findMatchingLegalMove(g, 'e2e4')?.san).toBe('e4');
    expect(findMatchingLegalMove(g, 'e4')?.uci).toBe('e2e4');
    expect(findMatchingLegalMove(g, 'Nf3')?.uci).toBe('g1f3');
  });
  it('rejects an illegal move', () => {
    expect(findMatchingLegalMove(new Chess(START), 'e2e5')).toBeNull();
    expect(findMatchingLegalMove(new Chess(START), '')).toBeNull();
  });
});

describe('solution lines', () => {
  it('normalises a mixed SAN/UCI line to UCI and proves it is legal', () => {
    const r = normalizeSolutionLine(START, ['e4', 'e7e5', 'Nf3']);
    expect(r).toEqual({ ok: true, uci: ['e2e4', 'e7e5', 'g1f3'] });
  });
  it('refuses a line with an illegal ply, naming which one', () => {
    const r = normalizeSolutionLine(START, ['e2e4', 'e7e4']);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Ply 2/);
  });
  it('refuses an empty or missing line and a bad position', () => {
    expect(normalizeSolutionLine(START, []).ok).toBe(false);
    expect(normalizeSolutionLine(START, undefined).ok).toBe(false);
    expect(normalizeSolutionLine('not a fen', ['e2e4']).ok).toBe(false);
  });
});

describe('checkmate detection (any mating move is accepted)', () => {
  // back-rank: Ra8# is mate; Rb8+ is only check
  const fen = '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1';
  it('recognises a mating move and not a plain check', () => {
    expect(deliversCheckmate(fen, 'a1a8')).toBe(true);
    expect(deliversCheckmate(fen, 'a1b1')).toBe(false);
    expect(deliversCheckmate(fen, 'a1a9')).toBe(false);
  });
});

describe('helpers', () => {
  it('validates fens, reads the side to move and lists the position after each ply', () => {
    expect(isValidFen(START)).toBe(true);
    expect(isValidFen('nope')).toBe(false);
    expect(sideToMove(START)).toBe('white');
    const fens = lineFens(START, ['e2e4', 'e7e5']);
    expect(fens).toHaveLength(3);
    expect(sideToMove(fens[1])).toBe('black');
  });
});

describe('the hard-coded fallback puzzles', () => {
  const all = Object.entries(VERIFIED_CATEGORY_PUZZLES).flatMap(([cat, list]) =>
    cat === 'MIXED' ? [] : list.map((p) => ({ cat, p }))
  );

  it('has puzzles to check', () => {
    expect(all.length).toBeGreaterThan(10);
  });

  it.each(all.map(({ cat, p }) => [`${cat}/${p.id}`, p] as const))(
    '%s replays legally from its starting position',
    (_name, p) => {
      expect(isValidFen(p.fen)).toBe(true);
      const line = normalizeSolutionLine(p.fen, p.solution);
      expect(line.error ?? '').toBe('');
      expect(line.ok).toBe(true);
    }
  );

  it.each(all.map(({ cat, p }) => [`${cat}/${p.id}`, p] as const))(
    '%s names the correct side to move',
    (_name, p) => {
      expect(sideToMove(p.fen)).toBe(p.sideToMove);
    }
  );
});
