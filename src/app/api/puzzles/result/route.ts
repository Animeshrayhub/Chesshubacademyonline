import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { readStudentStats } from '@/lib/students/statsStore';
import { publicPuzzleStats } from '@/lib/puzzles/outcome';
import { dayKey } from '@/lib/puzzles/rules';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function studentProfileId(): Promise<{ profileId: string | null; signedIn: boolean }> {
  const user = await getCurrentUser();
  if (!user) return { profileId: null, signedIn: false };
  const admin = createSupabaseAdmin();
  const { data } = await admin.from('student_profiles').select('id').eq('user_id', user.id).maybeSingle();
  return { profileId: data?.id ?? null, signedIn: true };
}

/**
 * POST /api/puzzles/result  (legacy contract — kept so older open pages do not crash)
 *
 * This endpoint used to TRUST the browser: it took `solved`, `puzzleRating` and `hintsUsed` from
 * the request and paid out rating and XP, so anyone could award themselves rewards. Puzzles are
 * now checked move by move on the server (POST /api/puzzles/attempt), and ONLY that flow changes
 * rating, XP, streak or the review list.
 *
 * So this endpoint now saves nothing and rewards nothing. It answers in the old shape with the
 * student's real, current numbers, `verified: false` and a message, so an old page stays usable
 * until it is refreshed.
 */
export async function POST(_req: NextRequest) {
  try {
    const { profileId, signedIn } = await studentProfileId();
    if (!signedIn) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
    if (!profileId) return NextResponse.json({ error: 'Student profile not found' }, { status: 404, headers: NO_STORE });

    const read = await readStudentStats(createSupabaseAdmin(), profileId);
    const s = read ? publicPuzzleStats(read.stats, dayKey()) : null;

    return NextResponse.json(
      {
        id: null,
        verified: false,
        message: 'This page is out of date. Refresh it — puzzles are now checked by the server, and only that counts for rating and XP.',
        tacticalRating: s?.tacticalRating ?? 1200,
        ratingDelta: 0,
        xpGain: 0,
        alreadySolved: false,
        streak: s?.currentStreak ?? 0,
        puzzlesSolved: s?.totalSolved ?? 0,
        puzzlesAttempted: s?.totalAttempted ?? 0,
        reviewMistakes: s?.reviewMistakes ?? [],
      },
      { status: 200, headers: NO_STORE }
    );
  } catch (error) {
    console.error('[/api/puzzles/result] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

/**
 * GET /api/puzzles/result — the student's puzzle numbers. ONE source for everything that shows a
 * rating, streak or today's count (the practice hub, the dashboard widgets, the coach page), so
 * the screens can no longer disagree. Same keys as before, plus the new ones.
 */
export async function GET() {
  try {
    const { profileId, signedIn } = await studentProfileId();
    if (!signedIn) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });
    if (!profileId) return NextResponse.json({ success: true, stats: null }, { headers: NO_STORE });

    const read = await readStudentStats(createSupabaseAdmin(), profileId);
    if (!read) return NextResponse.json({ success: true, stats: null }, { headers: NO_STORE });

    return NextResponse.json({ success: true, stats: publicPuzzleStats(read.stats, dayKey()) }, { headers: NO_STORE });
  } catch (err: any) {
    console.error('[/api/puzzles/result] GET error:', err);
    return NextResponse.json({ success: false, error: 'Could not load your puzzle stats.' }, { status: 500, headers: NO_STORE });
  }
}
