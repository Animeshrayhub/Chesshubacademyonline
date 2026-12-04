'use client';

import { useEffect } from 'react';

/**
 * Shown instead of the generic "Application error" screen when something in the classroom page fails.
 * It names the problem, lets the coach or student try again without losing their place, and always
 * offers a way back to the dashboard.
 */
export default function ClassroomError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[Classroom] the page failed to load:', error);
  }, [error]);

  const detail = [error?.message, error?.digest ? `ref ${error.digest}` : ''].filter(Boolean).join(' · ');

  return (
    <div className="min-h-screen bg-[#0B0F19] text-white flex items-center justify-center p-6 text-center select-none font-sans">
      <div role="alert" className="max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-2xl">
          ♟️
        </div>
        <h1 className="text-xl font-bold mb-2">We couldn&apos;t open the classroom</h1>
        <p className="text-xs text-slate-400 leading-relaxed">
          Something went wrong while loading the live class. Your class has not been affected — try again, or reload the page.
        </p>
        {detail && (
          <p className="text-[11px] text-slate-500 font-mono leading-relaxed break-words bg-slate-950 border border-slate-800 rounded-xl p-2.5 select-text">
            {detail}
          </p>
        )}
        <div className="flex items-center justify-center gap-2 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="py-2.5 px-5 rounded-xl font-bold text-xs bg-blue-600 hover:bg-blue-500 text-white transition-all shadow-md"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="py-2.5 px-5 rounded-xl font-bold text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 transition-all"
          >
            Reload page
          </button>
          <a
            href="/dashboard"
            className="py-2.5 px-5 rounded-xl font-bold text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 transition-all"
          >
            Dashboard
          </a>
        </div>
      </div>
    </div>
  );
}
