'use client';

import React, { useEffect } from 'react';

export type PromotionPiece = 'q' | 'r' | 'b' | 'n';

const CHOICES: Array<{ id: PromotionPiece; name: string; white: string; black: string }> = [
  { id: 'q', name: 'Queen', white: '♕', black: '♛' },
  { id: 'r', name: 'Rook', white: '♖', black: '♜' },
  { id: 'b', name: 'Bishop', white: '♗', black: '♝' },
  { id: 'n', name: 'Knight', white: '♘', black: '♞' },
];

/**
 * "Choose the piece": shown over a board when a pawn reaches the last rank. The student has to pick
 * (a puzzle can need a knight, or a rook to avoid stalemate), so nothing is chosen for them.
 * Esc or a click outside the panel cancels — the pawn goes back and nothing is counted.
 */
export default function PromotionPicker({
  color,
  onPick,
  onCancel,
}: {
  color: 'w' | 'b';
  onPick: (piece: PromotionPiece) => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      const hit = CHOICES.find((c) => c.id === e.key.toLowerCase());
      if (hit) onPick(hit.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPick, onCancel]);

  return (
    <div
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Choose the piece to promote to"
      data-testid="promotion-picker"
      onClick={onCancel}
    >
      <div
        className="rounded-2xl border border-amber-400/40 bg-slate-900 p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-2 text-center text-[11px] font-bold uppercase tracking-wide text-amber-300">Promote to…</p>
        <div className="flex gap-2">
          {CHOICES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onPick(c.id)}
              data-testid={`promote-${c.id}`}
              aria-label={c.name}
              title={`${c.name} (${c.id.toUpperCase()})`}
              className="flex h-16 w-16 flex-col items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-100 transition hover:border-amber-400 hover:bg-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-400"
            >
              <span className="text-3xl leading-none">{color === 'w' ? c.white : c.black}</span>
              <span className="mt-1 text-[10px] font-semibold text-slate-300">{c.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
