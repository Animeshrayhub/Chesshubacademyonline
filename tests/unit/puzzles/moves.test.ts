import { describe, it, expect } from 'vitest';
import { Chess } from 'chess.js';
import {
  findMatchingLegalMove,
  isBarePromotion,
  isPromotionMove,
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

describe('move matching never guesses between two legal moves', () => {
  // The bishop on d2 and the b2 pawn can BOTH capture the knight on c3: "Bxc3" and "bxc3".
  const TWO_CAPTURES = '4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1';
  const g = () => new Chess(TWO_CAPTURES);

  it('reads Bxc3 as the bishop and bxc3 as the pawn (case matters)', () => {
    expect(findMatchingLegalMove(g(), 'Bxc3')?.uci).toBe('d2c3');
    expect(findMatchingLegalMove(g(), 'bxc3')?.uci).toBe('b2c3');
    expect(findMatchingLegalMove(g(), 'Bxc3+')?.uci).toBe('d2c3');
  });
  it('reads UCI exactly', () => {
    expect(findMatchingLegalMove(g(), 'd2c3')?.san).toBe('Bxc3');
    expect(findMatchingLegalMove(g(), 'b2c3')?.san).toBe('bxc3');
  });
  it('refuses a sloppy spelling that fits both moves instead of picking one', () => {
    expect(findMatchingLegalMove(g(), 'bc3')).toBeNull();
    expect(findMatchingLegalMove(g(), 'Bc3')).toBeNull(); // no x: still fits both once lower-cased
  });
  it('still accepts a sloppy spelling when only one move fits', () => {
    const start = new Chess(START);
    expect(findMatchingLegalMove(start, 'nf3')?.uci).toBe('g1f3');
    expect(findMatchingLegalMove(start, 'e2-e4')?.uci).toBe('e2e4');
    expect(findMatchingLegalMove(start, 'Ng1f3')?.uci).toBe('g1f3');
    expect(findMatchingLegalMove(start, 'Ngf3')?.uci).toBe('g1f3'); // over-specified, only one knight can go
  });
  it('refuses a move that two pieces can make when no one is named', () => {
    // knights on b1 and f3 can both go to d2
    const two = new Chess('4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1');
    expect(findMatchingLegalMove(two, 'Nd2')?.uci).toBeUndefined();
    expect(findMatchingLegalMove(two, 'Nbd2')?.uci).toBe('b1d2');
    expect(findMatchingLegalMove(two, 'Nfd2')?.uci).toBe('f3d2');
  });
  it('reads castling written with letters or zeros', () => {
    const c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(findMatchingLegalMove(c, 'O-O')?.uci).toBe('e1g1');
    expect(findMatchingLegalMove(c, '0-0-0')?.uci).toBe('e1c1');
  });
});

describe('promotion: the piece has to be named', () => {
  const PROMO = '8/4P1k1/8/8/8/8/8/6K1 w - - 0 1';
  it('a pawn move to the last rank with no piece is not a move', () => {
    const g = new Chess(PROMO);
    expect(findMatchingLegalMove(g, 'e7e8')).toBeNull();
    expect(isBarePromotion(g, 'e7e8')).toBe(true);
    expect(isBarePromotion(g, 'e7e8q')).toBe(false);
    expect(isBarePromotion(g, 'g1g2')).toBe(false);
  });
  it('knows which board moves need a piece chosen', () => {
    const g = new Chess(PROMO);
    expect(isPromotionMove(g, 'e7', 'e8')).toBe(true);
    expect(isPromotionMove(g, 'g1', 'g2')).toBe(false);
    expect(isPromotionMove(g, 'e7', 'e6')).toBe(false);
  });
  it('accepts every piece when it is named, in UCI or SAN', () => {
    const g = new Chess(PROMO);
    for (const [text, promotion] of [['e7e8q', 'q'], ['e7e8r', 'r'], ['e7e8b', 'b'], ['e7e8n', 'n'], ['e8=N', 'n'], ['e8Q', 'q'], ['e7e8=R', 'r']] as const) {
      expect(findMatchingLegalMove(g, text)?.promotion).toBe(promotion);
    }
  });
  it('a coach-written solution that leaves the piece out is read as a queen', () => {
    expect(normalizeSolutionLine(PROMO, ['e7e8'])).toEqual({ ok: true, uci: ['e7e8q'] });
    expect(normalizeSolutionLine(PROMO, ['e7e8n'])).toEqual({ ok: true, uci: ['e7e8n'] });
  });
  it('a solution written in SAN keeps the bishop capture and the pawn capture apart', () => {
    const f = '4k3/8/8/8/8/2n5/1P1B4/4K3 w - - 0 1';
    expect(normalizeSolutionLine(f, ['Bxc3'])).toEqual({ ok: true, uci: ['d2c3'] });
    expect(normalizeSolutionLine(f, ['bxc3'])).toEqual({ ok: true, uci: ['b2c3'] });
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
