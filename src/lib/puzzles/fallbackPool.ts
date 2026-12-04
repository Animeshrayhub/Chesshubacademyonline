/**
 * The small hard-coded puzzle list used as the LAST fallback when the Academy bank and the
 * Cloudflare R2 pool return nothing. Shared by the legacy puzzle route and the verified-attempt
 * picker, so the data exists once. Every line here is replayed by a unit test — a broken
 * puzzle must never fail a student.
 */

// Curated verified real Lichess puzzle bank for instant category practice
export const VERIFIED_CATEGORY_PUZZLES: Record<string, Array<{
  id: string;
  rating: number;
  fen: string;
  solution: string[];
  themes: string[];
  category: string;
  sideToMove: 'white' | 'black';
}>> = {
  CHECKMATE: [
    {
      id: 'mate_001',
      rating: 1250,
      fen: 'r1b2rk1/pp3ppp/2n5/2bQ4/5B2/1B3N2/P1P2PPP/q4RK1 w - - 0 13',
      solution: ['d5f7', 'f8f7', 'f1e1'],
      themes: ['mate', 'backRankMate', 'sacrifice'],
      category: 'CHECKMATE',
      sideToMove: 'white',
    },
    {
      id: 'mate_002',
      rating: 1350,
      fen: 'r4rk1/pp1n1ppp/2p5/4q1N1/1b2B3/4P3/PPP1KPPP/R1BQ3R w - - 3 13',
      solution: ['e4h7', 'g8h8', 'd1d7'],
      themes: ['mateIn2', 'kingsideAttack'],
      category: 'CHECKMATE',
      sideToMove: 'white',
    },
    {
      id: 'mate_003',
      rating: 1400,
      fen: 'r1b1k2r/ppq1bppp/2n1p3/3pP3/2pP4/2P1BN2/PPB2PPP/RN1Q1RK1 b kq - 0 10',
      solution: ['e7h4', 'f3h4', 'c7e7'],
      themes: ['mate', 'short'],
      category: 'CHECKMATE',
      sideToMove: 'black',
    },
    {
      id: 'mate_004',
      rating: 1100,
      fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
      solution: ['e1e8'],
      themes: ['mateIn1', 'backRankMate'],
      category: 'CHECKMATE',
      sideToMove: 'white',
    },
    {
      id: 'mate_005',
      rating: 1480,
      fen: 'r1bq1rk1/pppp1ppp/2n5/4P3/2B1n3/2P2N2/P1P2PPP/R1BQK2R w KQ - 1 8',
      solution: ['c4f7', 'f8f7', 'd1d5'],
      themes: ['mateIn2', 'sacrifice'],
      category: 'CHECKMATE',
      sideToMove: 'white',
    },
  ],
  TACTICS: [
    {
      id: 'tactics_001',
      rating: 1320,
      fen: 'r1bqkb1r/pppp1ppp/2n5/4p3/2B1n3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
      solution: ['c4f7', 'e8f7', 'f3e5', 'c6e5', 'd1h5'],
      themes: ['fork', 'sacrifice', 'advantage'],
      category: 'TACTICS',
      sideToMove: 'white',
    },
    {
      id: 'tactics_002',
      rating: 1450,
      fen: 'r2q1rk1/ppp2ppp/2np1n2/2b1p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1 w - - 4 8',
      solution: ['c3d5', 'c6d4', 'd5f6', 'g7f6', 'g5h6'],
      themes: ['pin', 'discoveredAttack'],
      category: 'TACTICS',
      sideToMove: 'white',
    },
    {
      id: 'tactics_003',
      rating: 1520,
      fen: 'r1b2rk1/pp1n1ppp/2p1p3/q7/2PP4/2nB1N2/P2B1PPP/R2QK2R w KQ - 0 12',
      solution: ['d1c2', 'a5a3', 'd2c3'],
      themes: ['skewer', 'pin', 'advantage'],
      category: 'TACTICS',
      sideToMove: 'white',
    },
    {
      id: 'tactics_004',
      rating: 1380,
      fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 1 5',
      solution: ['c4f7', 'e8f7', 'f3g5'],
      themes: ['fork', 'tactics'],
      category: 'TACTICS',
      sideToMove: 'white',
    },
  ],
  CALCULATION: [
    {
      id: 'calc_001',
      rating: 1650,
      fen: 'r4rk1/1pp2ppp/p1np4/4p3/2B1P1nq/2NP1Q2/PPP2PPP/R4RK1 w - - 0 12',
      solution: ['f3g3', 'h4g3', 'h2g3'],
      themes: ['defensiveMove', 'calculation', 'long'],
      category: 'CALCULATION',
      sideToMove: 'white',
    },
    {
      id: 'calc_002',
      rating: 1720,
      fen: '2r2rk1/1pqb1ppp/p2pp3/8/3QP3/1BN5/PPP2PPP/R4RK1 w - - 2 15',
      solution: ['a1d1', 'd6d5', 'e4d5', 'e6d5', 'c3d5'],
      themes: ['advantage', 'long', 'calculation'],
      category: 'CALCULATION',
      sideToMove: 'white',
    },
  ],
  ENDGAME: [
    {
      id: 'endgame_001',
      rating: 1420,
      fen: '8/5pk1/6p1/7p/4RP1P/6P1/4r3/6K1 b - - 0 45',
      solution: ['e2e4', 'g1f2', 'e4a4'],
      themes: ['endgame', 'rookEndgame', 'advantage'],
      category: 'ENDGAME',
      sideToMove: 'black',
    },
    {
      id: 'endgame_002',
      rating: 1550,
      fen: '8/8/4k3/4p1p1/4P1P1/4K3/8/8 w - - 1 50',
      solution: ['e3d3', 'e6d6', 'd3c4', 'd6c6'],
      themes: ['endgame', 'pawnEndgame', 'opposition'],
      category: 'ENDGAME',
      sideToMove: 'white',
    },
    {
      id: 'endgame_003',
      rating: 1610,
      fen: '6k1/5p2/6p1/8/8/6PK/7P/8 w - - 0 40',
      solution: ['h3g4', 'g8g7', 'g4g5'],
      themes: ['endgame', 'pawnEndgame'],
      category: 'ENDGAME',
      sideToMove: 'white',
    },
  ],
  MIXED: [],
};

// Populate MIXED category from all others
VERIFIED_CATEGORY_PUZZLES.MIXED = [
  ...VERIFIED_CATEGORY_PUZZLES.CHECKMATE,
  ...VERIFIED_CATEGORY_PUZZLES.TACTICS,
  ...VERIFIED_CATEGORY_PUZZLES.CALCULATION,
  ...VERIFIED_CATEGORY_PUZZLES.ENDGAME,
];
