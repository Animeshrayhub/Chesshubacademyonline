import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/utils/supabaseServer';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { saveSavedGame, getStudentSavedGames, validatePgn } from '@/lib/games';

/**
 * GET /api/games
 * Returns list of saved games for the authenticated student with optional search/filter.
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
    const search = searchParams.get('search') || undefined;
    const result = searchParams.get('result') || undefined;
    const opponent = searchParams.get('opponent') || undefined;
    const opening = searchParams.get('opening') || undefined;
    const status = searchParams.get('status') || undefined;

    const queryResult = await getStudentSavedGames(profile.id, {
      search,
      result,
      opponent,
      opening,
      status,
    });

    if (!queryResult.success) {
      return NextResponse.json({ error: queryResult.error.message }, { status: 500 });
    }

    return NextResponse.json(queryResult.data);
  } catch (error) {
    console.error('[/api/games] GET Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * POST /api/games
 * Saves a new PGN or game record with validation and ownership enforcement.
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
    const { title, pgn, lichessUrl, white_player, black_player, result, status, opening, time_control } = body;

    if (!title && !pgn) {
      return NextResponse.json({ error: 'Game title or PGN content is required' }, { status: 400 });
    }

    // Validate PGN if provided
    if (pgn) {
      const validation = validatePgn(pgn);
      if (!validation.valid) {
        return NextResponse.json(
          { error: `Invalid PGN: ${validation.error || 'Parsing error'}` },
          { status: 422 }
        );
      }
    }

    const saveResult = await saveSavedGame(
      profile.id,
      title || 'Saved Game',
      pgn || null,
      lichessUrl || null,
      {
        white_player,
        black_player,
        result,
        status,
        opening,
        time_control,
      }
    );

    if (!saveResult.success) {
      return NextResponse.json({ error: saveResult.error.message }, { status: 500 });
    }

    return NextResponse.json(saveResult.data, { status: 201 });
  } catch (error) {
    console.error('[/api/games] POST Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
