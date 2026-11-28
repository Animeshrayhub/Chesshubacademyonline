/**
 * Classroom V2 — pure decisions the browser makes about realtime events.
 * Kept free of React so they can be unit-tested.
 */

import { type MoveData } from './types';
import { validateChessMove } from './validation';

export interface LocalBoardView {
  fen: string;
  currentMoveIndex: number;
}

export interface IncomingMove {
  move?: Pick<MoveData, 'from' | 'to' | 'promotion'> | null;
  fen?: string;
  currentMoveIndex?: number;
}

export type IncomingMoveDecision =
  /** Show it. `needsReconcile` is set when we missed earlier moves and must fetch the canonical state. */
  | { action: 'apply'; needsReconcile: boolean }
  /** Already have it, or it is older than what we show. Do nothing. */
  | { action: 'ignore'; reason: 'older' | 'duplicate' }
  /** Not a legal continuation of OUR position (illegal, out of turn, or a conflicting move at the same index). Do not show it; fetch the canonical state. */
  | { action: 'reject'; reason: string };

/** Board position without halfmove/fullmove counters. */
function position(fen: string | undefined | null): string {
  return (fen || '').trim().split(/\s+/).slice(0, 4).join(' ');
}

/**
 * Decides what to do with a move another participant broadcast.
 *
 * Moves are shown the instant they arrive (before the server has judged them), so the
 * receiver must not trust them blindly: a move is only applied if it really is the next
 * move from the position this browser is showing.
 */
export function evaluateIncomingMove(
  local: LocalBoardView,
  incoming: IncomingMove,
  allowIllegalMoves = false
): IncomingMoveDecision {
  const idx = incoming.currentMoveIndex;
  if (typeof idx !== 'number' || !incoming.move || !incoming.fen) {
    return { action: 'reject', reason: 'Malformed move event.' };
  }

  if (idx < local.currentMoveIndex) return { action: 'ignore', reason: 'older' };

  if (idx === local.currentMoveIndex) {
    // The same move we already show is a duplicate; a different move at this index is a conflict.
    return position(incoming.fen) === position(local.fen)
      ? { action: 'ignore', reason: 'duplicate' }
      : { action: 'reject', reason: 'Conflicting move at the same position.' };
  }

  if (idx > local.currentMoveIndex + 1) {
    // We missed one or more moves, so we cannot check it against our position. Show it (the
    // sender is up to date) and fetch the canonical state to fill the hole.
    return { action: 'apply', needsReconcile: true };
  }

  // Exactly the next move: it must be legal on the position we are showing.
  const result = validateChessMove(
    local.fen,
    { from: incoming.move.from, to: incoming.move.to, promotion: incoming.move.promotion },
    allowIllegalMoves
  );
  if (!result.valid || !result.newFen) {
    return { action: 'reject', reason: result.error || 'Illegal move.' };
  }
  if (position(result.newFen) !== position(incoming.fen)) {
    return { action: 'reject', reason: 'Move does not produce the announced position.' };
  }
  return { action: 'apply', needsReconcile: false };
}
