import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/utils/supabaseServer';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { fetchLichessUserRecentGames, getLichessConnectionStatus } from '@/lib/lichess/user';
import { saveSavedGame } from '@/lib/games';

export const dynamic = 'force-dynamic';

/**
 * GET /api/lichess/import?username=...&limit=...
 * Lists recent games available on Lichess for preview/selection.
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: 'Student profile not found' }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    let username = searchParams.get('username');
    const limit = parseInt(searchParams.get('limit') || '5', 10);

    // If no username provided, check for connected account
    let accessToken: string | undefined;
    if (!username) {
      const conn = await getLichessConnectionStatus(profile.id);
      if (conn.connected && conn.username) {
        username = conn.username;
        // Fetch server-side token if exists
        const { data: fullConn } = await admin
          .from('student_lichess_connections')
          .select('access_token')
          .eq('student_id', profile.id)
          .maybeSingle();
        accessToken = fullConn?.access_token || undefined;
      }
    }

    if (!username) {
      return NextResponse.json({ error: 'Please specify a Lichess username or connect your account.' }, { status: 400 });
    }

    const games = await fetchLichessUserRecentGames(username, limit, accessToken);
    return NextResponse.json({ success: true, username, games });
  } catch (error: any) {
    console.error('[/api/lichess/import] GET Error:', error);
    return NextResponse.json({ error: 'Failed to retrieve games from Lichess.' }, { status: 500 });
  }
}

/**
 * POST /api/lichess/import
 * Imports a selected game into the student's ChessHub saved games.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: 'Student profile not found' }, { status: 404 });
    }

    const body = await req.json();
    const { pgn, title, lichessUrl, opponent, result } = body;

    if (!pgn) {
      return NextResponse.json({ error: 'Game PGN is required for import.' }, { status: 400 });
    }

    const gameTitle = title || (opponent ? `Lichess vs ${opponent}` : 'Imported Lichess Game');
    const saved = await saveSavedGame(profile.id, gameTitle, pgn, lichessUrl || null, {
      result: result || '*',
      status: 'completed',
    });

    if (!saved.success) {
      return NextResponse.json({ error: saved.error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, game: saved.data }, { status: 201 });
  } catch (error: any) {
    console.error('[/api/lichess/import] POST Error:', error);
    return NextResponse.json({ error: 'Failed to import game.' }, { status: 500 });
  }
}
