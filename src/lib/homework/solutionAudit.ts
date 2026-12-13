import { normalizeSolutionLine } from '../puzzles/moves';

export interface PuzzleRowForAudit {
  id: string;
  title?: string | null;
  fen: string;
  solution: unknown;
  theme?: string | null;
}

export interface BrokenPuzzle {
  id: string;
  title: string;
  reason: string;
  /** SAN-written lines that only need converting to UCI are not "broken" — they play fine now. */
  fixable: boolean;
  fixedSolution?: string[];
}

export interface AuditResult {
  checked: number;
  ok: number;
  /** Lines that were not plain UCI but replay correctly (they work now; saving once would tidy them). */
  notPlainUci: number;
  broken: BrokenPuzzle[];
}

const PLAIN_UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/**
 * Replays every stored homework solution from its position, the way the student's board and the
 * server check now do. Reads nothing and writes nothing: it only looks at the rows it is given.
 */
export function auditHomeworkSolutions(rows: PuzzleRowForAudit[]): AuditResult {
  const result: AuditResult = { checked: 0, ok: 0, notPlainUci: 0, broken: [] };
  for (const row of rows) {
    result.checked++;
    const line = normalizeSolutionLine(row.fen, row.solution);
    if (!line.ok) {
      result.broken.push({
        id: row.id,
        title: row.title || '(untitled)',
        reason: line.error || 'The solution does not replay',
        fixable: false,
      });
      continue;
    }
    result.ok++;
    const stored = Array.isArray(row.solution) ? (row.solution as unknown[]) : [];
    const changed = stored.length !== line.uci.length || stored.some((m, i) => m !== line.uci[i]);
    if (changed || stored.some((m) => typeof m !== 'string' || !PLAIN_UCI.test(m))) result.notPlainUci++;
  }
  return result;
}
