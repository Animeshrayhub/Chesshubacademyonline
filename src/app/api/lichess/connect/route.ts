import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/utils/supabaseServer';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import {
  saveLichessConnection,
  getLichessConnectionStatus,
  disconnectLichess,
} from '@/lib/lichess/user';

export const dynamic = 'force-dynamic';

async function resolveStudentProfileId() {
  const supabase = createServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: 'Unauthorized', status: 401 };
  }

  const admin = createSupabaseAdmin();
  const { data: profile } = await admin
    .from('student_profiles')
    .select('id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (!profile) {
    return { error: 'Student profile not found', status: 404 };
  }

  return { studentProfileId: profile.id, user };
}

/**
 * GET /api/lichess/connect
 * Returns connection status without token.
 */
export async function GET() {
  const auth = await resolveStudentProfileId();
  if ('error' in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const status = await getLichessConnectionStatus(auth.studentProfileId);
  return NextResponse.json({ success: true, data: status });
}

/**
 * POST /api/lichess/connect
 * Connects an authorized or verified Lichess account (stores token only server-side).
 */
export async function POST(req: NextRequest) {
  const auth = await resolveStudentProfileId();
  if ('error' in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json();
    const { username, accessToken } = body;

    if (!username || !username.trim()) {
      return NextResponse.json({ error: 'Lichess username is required.' }, { status: 400 });
    }

    const res = await saveLichessConnection(auth.studentProfileId, username, accessToken);
    if (!res.success) {
      return NextResponse.json({ error: res.error || 'Failed to save connection.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: 'Lichess account successfully linked.',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Connection failed.' }, { status: 500 });
  }
}

/**
 * DELETE /api/lichess/connect
 * Disconnects the student's Lichess account and purges stored credentials.
 */
export async function DELETE() {
  const auth = await resolveStudentProfileId();
  if ('error' in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const ok = await disconnectLichess(auth.studentProfileId);
  if (!ok) {
    return NextResponse.json({ error: 'Failed to disconnect account.' }, { status: 500 });
  }

  return NextResponse.json({ success: true, message: 'Lichess account disconnected.' });
}
