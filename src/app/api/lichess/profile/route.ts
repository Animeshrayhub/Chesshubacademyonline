import { NextRequest, NextResponse } from 'next/server';
import { fetchLichessPublicProfile } from '@/lib/lichess/user';

export const dynamic = 'force-dynamic';

/**
 * GET /api/lichess/profile?username=...
 * Performs official public profile lookup on Lichess without authentication or token requirements.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const username = searchParams.get('username');

    if (!username || !username.trim()) {
      return NextResponse.json({ error: 'Lichess username is required.' }, { status: 400 });
    }

    const profile = await fetchLichessPublicProfile(username);
    if (!profile) {
      return NextResponse.json(
        { error: `Lichess user "${username}" was not found or public data is unavailable.` },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: profile });
  } catch (error: any) {
    console.error('[/api/lichess/profile] Error:', error);
    return NextResponse.json(
      { error: 'Failed to retrieve Lichess profile data.' },
      { status: 500 }
    );
  }
}
