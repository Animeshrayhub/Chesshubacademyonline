/**
 * Centralized Puzzle Configuration
 *
 * Single source of truth for:
 *  - Configurable difficulty tiers and their exact rating ranges
 *  - Official Lichess puzzle theme identifiers (verified against puzzles_dist/manifest.json)
 *  - Rating band mapping helpers for Cloudflare R2 & Academy/Fallback filtering
 */

export type DifficultyTierId = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT';
export type DifficultySelection = DifficultyTierId | 'AUTO' | 'ALL';

export interface DifficultyLevelConfig {
  id: DifficultyTierId;
  label: string;
  shortLabel: string;
  rangeLabel: string;
  minRating: number;
  maxRating: number;
  targetRating: number;
  description: string;
  icon: string;
}

/**
 * Configurable difficulty levels.
 * Changing minRating/maxRating here automatically updates UI labels,
 * R2 band selection, Academy DB queries, and fallback filtering.
 */
export const DIFFICULTY_LEVELS: readonly DifficultyLevelConfig[] = [
  {
    id: 'BEGINNER',
    label: 'Beginner',
    shortLabel: 'Beginner',
    rangeLabel: '0–1000',
    minRating: 0,
    maxRating: 1000,
    targetRating: 850,
    description: 'Foundational tactics, 1-move mates & hanging pieces',
    icon: '🌱',
  },
  {
    id: 'INTERMEDIATE',
    label: 'Intermediate',
    shortLabel: 'Intermediate',
    rangeLabel: '1001–1600',
    minRating: 1001,
    maxRating: 1600,
    targetRating: 1300,
    description: 'Multi-move combinations, pins, forks & skewers',
    icon: '⚔️',
  },
  {
    id: 'ADVANCED',
    label: 'Advanced',
    shortLabel: 'Advanced',
    rangeLabel: '1601–2200',
    minRating: 1601,
    maxRating: 2200,
    targetRating: 1900,
    description: 'Deep calculation, sacrifices, deflections & endgames',
    icon: '🔥',
  },
  {
    id: 'EXPERT',
    label: 'Expert',
    shortLabel: 'Expert',
    rangeLabel: '2201+',
    minRating: 2201,
    maxRating: 3500,
    targetRating: 2350,
    description: 'Master-level calculation, quiet moves & zugzwang',
    icon: '👑',
  },
] as const;

export const DIFFICULTY_BY_ID: Record<DifficultyTierId, DifficultyLevelConfig> = {
  BEGINNER: DIFFICULTY_LEVELS[0],
  INTERMEDIATE: DIFFICULTY_LEVELS[1],
  ADVANCED: DIFFICULTY_LEVELS[2],
  EXPERT: DIFFICULTY_LEVELS[3],
};

export interface RatingRange {
  min: number;
  max: number;
}

export function getDifficultyRange(tier?: string | null): RatingRange | null {
  if (!tier) return null;
  const key = tier.toUpperCase() as DifficultyTierId;
  const cfg = DIFFICULTY_BY_ID[key];
  return cfg ? { min: cfg.minRating, max: cfg.maxRating } : null;
}

export function getDifficultyForRating(rating: number): DifficultyLevelConfig {
  for (const lvl of DIFFICULTY_LEVELS) {
    if (rating >= lvl.minRating && rating <= lvl.maxRating) return lvl;
  }
  return rating <= 1000 ? DIFFICULTY_LEVELS[0] : DIFFICULTY_LEVELS[3];
}

export function ratingInRange(rating: number, range?: RatingRange | null): boolean {
  if (!range) return true;
  return rating >= range.min && rating <= range.max;
}

/** R2 canonical rating band definitions matching puzzles_dist/manifest.json */
export const R2_RATING_BANDS: ReadonlyArray<{ key: string; min: number; max: number }> = [
  { key: 'band_0400_0799', min: 0, max: 799 },
  { key: 'band_0800_0999', min: 800, max: 999 },
  { key: 'band_1000_1199', min: 1000, max: 1199 },
  { key: 'band_1200_1399', min: 1200, max: 1399 },
  { key: 'band_1400_1599', min: 1400, max: 1599 },
  { key: 'band_1600_1799', min: 1600, max: 1799 },
  { key: 'band_1800_1999', min: 1800, max: 1999 },
  { key: 'band_2000_2199', min: 2000, max: 2199 },
  { key: 'band_2200_2399', min: 2200, max: 2399 },
  { key: 'band_2400_plus', min: 2400, max: 4000 },
];

export function getR2BandsForRange(min: number, max: number): string[] {
  return R2_RATING_BANDS.filter((b) => b.max >= min && b.min <= max).map((b) => b.key);
}

// ─── Official Lichess Themes ──────────────────────────────────────────────────

export type ThemeGroupId = 'TACTICAL' | 'MATE' | 'ENDGAME' | 'STRATEGY';

export interface LichessThemeConfig {
  /** Exact official Lichess theme identifier */
  id: string;
  label: string;
  group: ThemeGroupId;
  description: string;
  icon: string;
}

export const THEME_GROUPS: ReadonlyArray<{ id: ThemeGroupId; label: string }> = [
  { id: 'TACTICAL', label: 'Tactical Motifs' },
  { id: 'MATE', label: 'Checkmate Patterns' },
  { id: 'ENDGAME', label: 'Endgame Training' },
  { id: 'STRATEGY', label: 'Positional & Special' },
];

/**
 * Official Lichess theme identifiers verified against puzzles_dist/manifest.json.
 */
export const LICHESS_THEMES: readonly LichessThemeConfig[] = [
  // TACTICAL
  { id: 'pin', label: 'Pin', group: 'TACTICAL', description: 'Immobilize a piece against a higher-value target', icon: '📌' },
  { id: 'fork', label: 'Fork', group: 'TACTICAL', description: 'Attack two or more pieces simultaneously', icon: '🍴' },
  { id: 'skewer', label: 'Skewer', group: 'TACTICAL', description: 'Force a valuable piece to move and capture behind it', icon: '🍢' },
  { id: 'discoveredAttack', label: 'Discovered Attack', group: 'TACTICAL', description: 'Unleash a hidden attacker by moving another piece', icon: '🔍' },
  { id: 'doubleCheck', label: 'Double Check', group: 'TACTICAL', description: 'Check the king with two pieces at once', icon: '⚔️' },
  { id: 'hangingPiece', label: 'Hanging Piece', group: 'TACTICAL', description: 'Win an undefended or insufficiently defended piece', icon: '🎯' },
  { id: 'deflection', label: 'Deflection', group: 'TACTICAL', description: 'Lure a key defender away from its duty', icon: '🔀' },
  { id: 'attraction', label: 'Attraction', group: 'TACTICAL', description: 'Force an enemy piece onto an exposed square', icon: '🧲' },
  { id: 'clearance', label: 'Clearance', group: 'TACTICAL', description: 'Vacate a square, file, or diagonal for another piece', icon: '🧹' },
  { id: 'interference', label: 'Interference', group: 'TACTICAL', description: 'Block communication between enemy defenders', icon: '🛑' },
  { id: 'xRayAttack', label: 'X-Ray Attack', group: 'TACTICAL', description: 'Attack or defend through an intervening piece', icon: '🩻' },
  { id: 'intermezzo', label: 'Zwischenzug', group: 'TACTICAL', description: 'Play an unexpected intermediate move before recapturing', icon: '⚡' },
  { id: 'sacrifice', label: 'Sacrifice', group: 'TACTICAL', description: 'Give up material for a decisive attack or mate', icon: '💥' },
  { id: 'trappedPiece', label: 'Trapped Piece', group: 'TACTICAL', description: 'Corner and win an enemy piece with no safe squares', icon: '🕸️' },
  { id: 'capturingDefender', label: 'Remove the Defender', group: 'TACTICAL', description: 'Eliminate the piece guarding a key square or piece', icon: '🛡️' },

  // MATE
  { id: 'mateIn1', label: 'Mate in 1', group: 'MATE', description: 'Deliver checkmate in a single move', icon: '1️⃣' },
  { id: 'mateIn2', label: 'Mate in 2', group: 'MATE', description: 'Find a forced checkmate in two moves', icon: '2️⃣' },
  { id: 'mateIn3', label: 'Mate in 3', group: 'MATE', description: 'Calculate a three-move checkmate sequence', icon: '3️⃣' },
  { id: 'backRankMate', label: 'Back Rank Mate', group: 'MATE', description: 'Checkmate a king trapped behind its own pawns', icon: '🏰' },
  { id: 'anastasiaMate', label: "Anastasia's Mate", group: 'MATE', description: 'Knight and rook coordinate along the edge file', icon: '🐴' },
  { id: 'smotheredMate', label: 'Smothered Mate', group: 'MATE', description: 'Knight checkmates a king boxed in by its own pieces', icon: '🐎' },
  { id: 'arabianMate', label: 'Arabian Mate', group: 'MATE', description: 'Rook and knight mate a cornered king', icon: '🕌' },
  { id: 'bodenMate', label: "Boden's Mate", group: 'MATE', description: 'Two bishops crisscross to checkmate the king', icon: '✝️' },
  { id: 'hookMate', label: 'Hook Mate', group: 'MATE', description: 'Rook, knight, and pawn coordinate for mate', icon: '🪝' },

  // ENDGAME
  { id: 'pawnEndgame', label: 'Pawn Endgame', group: 'ENDGAME', description: 'Opposition, key squares, and pawn races', icon: '♟️' },
  { id: 'rookEndgame', label: 'Rook Endgame', group: 'ENDGAME', description: 'Lucena, Philidor, and rook activity tactics', icon: '♖' },
  { id: 'queenEndgame', label: 'Queen Endgame', group: 'ENDGAME', description: 'Perpetual checks, skewers, and pawn promotion', icon: '♕' },
  { id: 'bishopEndgame', label: 'Bishop Endgame', group: 'ENDGAME', description: 'Same/opposite-color bishop winning techniques', icon: '♗' },
  { id: 'knightEndgame', label: 'Knight Endgame', group: 'ENDGAME', description: 'Outposts, forks, and knight-vs-pawn calculation', icon: '♘' },
  { id: 'endgame', label: 'Endgame Tactics', group: 'ENDGAME', description: 'General tactical motifs in the endgame phase', icon: '🏁' },
  { id: 'queenRookEndgame', label: 'Queen & Rook Endgame', group: 'ENDGAME', description: 'Heavy-piece coordination in the endgame', icon: '♛' },

  // STRATEGY / SPECIAL
  { id: 'zugzwang', label: 'Zugzwang', group: 'STRATEGY', description: 'Every legal move worsens the opponent position', icon: '⏳' },
  { id: 'quietMove', label: 'Quiet Move', group: 'STRATEGY', description: 'A non-checking, non-capturing winning move', icon: '🤫' },
  { id: 'promotion', label: 'Promotion', group: 'STRATEGY', description: 'Push a pawn to the eighth rank', icon: '⬆️' },
  { id: 'underPromotion', label: 'Underpromotion', group: 'STRATEGY', description: 'Promote to knight, rook, or bishop to win', icon: '🦄' },
  { id: 'enPassant', label: 'En Passant', group: 'STRATEGY', description: 'Special pawn capture unlocking a tactic', icon: '💨' },
  { id: 'castling', label: 'Castling Tactic', group: 'STRATEGY', description: 'Use or prevent castling for tactical gain', icon: '🏯' },
  { id: 'kingsideAttack', label: 'Kingside Attack', group: 'STRATEGY', description: 'Break through against the castled kingside', icon: '🔥' },
  { id: 'queensideAttack', label: 'Queenside Attack', group: 'STRATEGY', description: 'Target the queenside or opposite-side castled king', icon: '⚡' },
  { id: 'attackingF2F7', label: 'Attacking f2 / f7', group: 'STRATEGY', description: 'Exploit the weakest starting square near the king', icon: '🎯' },
  { id: 'exposedKing', label: 'Exposed King', group: 'STRATEGY', description: 'Punish an uncastled or unprotected king', icon: '👑' },
  { id: 'defensiveMove', label: 'Defensive Move', group: 'STRATEGY', description: 'Find the only resource to save the position', icon: '🛡️' },
] as const;

export const LICHESS_THEME_MAP: Record<string, LichessThemeConfig> = Object.fromEntries(
  LICHESS_THEMES.map((t) => [t.id, t])
);

export function getThemeLabel(themeId: string): string {
  return LICHESS_THEME_MAP[themeId]?.label ?? themeId;
}

export function isOfficialTheme(themeId: string): boolean {
  return Object.prototype.hasOwnProperty.call(LICHESS_THEME_MAP, themeId);
}

