import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { recordStudentActivity } from '@/lib/activity';
import {
  getAnalyticsView,
  getStatsView,
  giveUp,
  requestHint,
  resumeAttempt,
  startAttempt,
  submitMove,
  type Failure,
  type StartInput,
} from '@/lib/puzzles/attempts';

export const dynamic = 'force-dynamic';

/**
 * POST /api/puzzles/attempt — the server-checked puzzle flow.
 *
 * Body: { action: 'start' | 'move' | 'hint' | 'giveup' | 'resume' | 'stats', ... }
 *   start  { mode, category?, theme?, tier?, rating?, exclude?, index?, puzzleId? }
 *   move   { attemptId, move }          move = UCI ("e2e4") or SAN ("Nf3")
 *   hint   { attemptId }
 *   giveup { attemptId }
 *   resume {}                           continue the puzzle that was open before a refresh
 *   stats  {}
 *
 * The solution never appears in any response while a puzzle is open. Rating, XP, streak and the
 * review list are decided here, from the moves the server checked itself.
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };

const MODES = ['daily', 'unlimited', 'theme', 'rating', 'mistakes'] as const;

/**
 * The activity feed (coach summaries, login-streak days) used to be written by the browser, which
 * could claim any puzzle result. The SERVER now records it, once, when it has applied a result.
 */
async function logPuzzleActivity(userId: string, finish: any) {
  try {
    if (!finish?.fresh) return;
    const rv = finish.reveal || {};
    await recordStudentActivity({
      studentId: userId,
      activityType: rv.mode === 'daily' ? 'DAILY_PUZZLE' : 'PUZZLE',
      activityId: rv.puzzleId,
      durationSeconds: rv.durationSeconds || 0,
      result: finish.result === 'solved' ? 'SOLVED' : 'FAILED',
      accuracy: rv.accuracy ?? (finish.result === 'solved' ? 100 : 0),
      metadata: {
        attempts: (rv.wrongMoves ?? 0) + 1,
        themes: rv.themes || [],
        forfeit: !!finish.forfeit,
        kind: finish.view?.kind,
      },
    } as any);
  } catch (e) {
    console.warn('[puzzles/attempt] could not record activity:', e);
  }
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function failure(f: Failure) {
  return json({ success: false, code: f.code, error: f.message }, f.status);
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) return json({ success: false, code: 'unauthorized', error: 'Please sign in to practise puzzles.' }, 401);

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (!profile) {
      return json({ success: false, code: 'not_a_student', error: 'Only students can practise rated puzzles.' }, 403);
    }
    const ctx = { admin, profileId: profile.id as string };

    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ success: false, code: 'bad_request', error: 'Invalid request.' }, 400);
    }
    const action = typeof body?.action === 'string' ? body.action : '';
    const attemptId = typeof body?.attemptId === 'string' ? body.attemptId.slice(0, 80) : '';

    switch (action) {
      case 'start': {
        if (!MODES.includes(body.mode)) return json({ success: false, code: 'bad_request', error: 'Unknown practice mode.' }, 400);
        const input: StartInput = {
          mode: body.mode,
          category: typeof body.category === 'string' ? body.category.slice(0, 20) : undefined,
          theme: typeof body.theme === 'string' ? body.theme.slice(0, 40) : undefined,
          tier: typeof body.tier === 'string' ? body.tier.slice(0, 20) : undefined,
          rating: typeof body.rating === 'number' ? body.rating : undefined,
          minRating: typeof body.minRating === 'number' ? body.minRating : undefined,
          maxRating: typeof body.maxRating === 'number' ? body.maxRating : undefined,
          exclude: Array.isArray(body.exclude) ? body.exclude : undefined,
          index: typeof body.index === 'number' ? body.index : undefined,
          puzzleId: typeof body.puzzleId === 'string' ? body.puzzleId.slice(0, 80) : undefined,
        };
        const r = await startAttempt(ctx, input);
        if (!r.ok) return failure(r);
        return json({ success: true, ...r });
      }
      case 'move': {
        if (!attemptId || typeof body.move !== 'string') return json({ success: false, code: 'bad_request', error: 'Missing move.' }, 400);
        const r = await submitMove(ctx, { attemptId, move: body.move });
        if (!r.ok) return failure(r);
        await logPuzzleActivity(user.id, (r as any).finish);
        return json({ success: true, ...r });
      }
      case 'hint': {
        if (!attemptId) return json({ success: false, code: 'bad_request', error: 'Missing puzzle.' }, 400);
        const r = await requestHint(ctx, { attemptId });
        if (!r.ok) return failure(r);
        return json({ success: true, ...r });
      }
      case 'giveup': {
        if (!attemptId) return json({ success: false, code: 'bad_request', error: 'Missing puzzle.' }, 400);
        const r = await giveUp(ctx, { attemptId });
        if (!r.ok) return failure(r);
        await logPuzzleActivity(user.id, r.finish);
        return json({ success: true, ...r });
      }
      case 'resume': {
        const r = await resumeAttempt(ctx);
        if (!r.ok) return failure(r);
        return json({ success: true, ...r });
      }
      case 'stats': {
        const r = await getStatsView(ctx);
        if (!r.ok) return failure(r);
        return json({ success: true, ...r });
      }
      case 'analytics': {
        const r = await getAnalyticsView(ctx);
        if (!r.ok) return failure(r);
        return json({ success: true, ...r });
      }
      default:
        return json({ success: false, code: 'bad_request', error: 'Unknown action.' }, 400);
    }
  } catch (err) {
    console.error('[/api/puzzles/attempt] error:', err);
    return json({ success: false, code: 'server_error', error: 'Something went wrong. Please try again.' }, 500);
  }
}
