'use client';

import React from 'react';

interface Props {
  /** What this wraps, e.g. "Video panel" — shown to the user and written to the console. */
  label: string;
  /** A way to carry on without the failed part, e.g. the meeting link for a failed video panel. */
  fallbackLinkUrl?: string;
  fallbackLinkText?: string;
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Keeps one failing part of the classroom from taking the whole page down.
 *
 * Without this, any exception while rendering (a video SDK problem, an odd piece of data, a browser
 * quirk) unmounts the entire classroom and the coach sees "Application error: a client-side exception
 * has occurred". With it, only the failed panel is replaced by a small notice with a retry button; the
 * board, chat and every other control keep working.
 */
export default class ClassroomErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Visible in the browser console so the real cause can be read and reported.
    console.error(`[Classroom] "${this.props.label}" failed and was replaced by a notice:`, error, info?.componentStack);
  }

  private retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        role="alert"
        className="w-full h-full min-h-[120px] flex flex-col items-center justify-center gap-2 p-4 text-center bg-slate-950/80 border border-amber-500/30 rounded-xl"
      >
        <p className="text-xs font-black text-amber-300">⚠️ {this.props.label} could not load</p>
        <p className="text-[11px] text-slate-400 leading-relaxed max-w-xs break-words">
          {error.message || 'Unexpected error'}. The rest of the classroom is still working.
        </p>
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={this.retry}
            className="px-3 py-1.5 rounded-lg text-[11px] font-black bg-blue-600 hover:bg-blue-500 text-white"
          >
            Try again
          </button>
          {this.props.fallbackLinkUrl && (
            <a
              href={this.props.fallbackLinkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg text-[11px] font-black bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
            >
              {this.props.fallbackLinkText || 'Open link'}
            </a>
          )}
        </div>
      </div>
    );
  }
}
