import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/supabase/auth';
import { getAcademyLeaderboard } from '@/lib/students/leaderboard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/leaderboard — display name, rank and points only (see lib/students/leaderboard.ts).
 *
 * It used to be public and CDN-cacheable (`public, s-maxage=30`) while marking the caller's own
 * row (`isYou`): anyone on the internet could read student names, and the cache could hand one
 * student's "you" row to the next visitor. It now requires a signed-in user and is never cached.
 */
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: 'Please sign in to see the leaderboard.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
    }

    const result = await getAcademyLeaderboard(user.id);
    if (!result.success || !result.data) {
      return NextResponse.json({ error: 'Could not load the leaderboard right now.' }, { status: 500, headers: { 'Cache-Control': 'private, no-store' } });
    }

    return NextResponse.json(result.data, { status: 200, headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[API /api/leaderboard] Error:', error);
    return NextResponse.json({ error: 'Could not load the leaderboard right now.' }, { status: 500, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
