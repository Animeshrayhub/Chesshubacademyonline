import { NextResponse } from 'next/server';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { getCurrentUser } from '@/lib/supabase/auth';
import { isUserClassMember } from '@/lib/classes/membership';

export const dynamic = 'force-dynamic';

/**
 * GET /api/class-status/[classId]
 * Returns the authoritative database status of a class.
 * Provider-specific response format according to Architecture Specification:
 * - meetingProvider: 'ZOOM' | 'GOOGLE_MEET'
 * - zoomJoinUrl: string | null (only if ZOOM)
 * - googleMeetUri: string | null (only if GOOGLE_MEET)
 */
export async function GET(
  _req: Request,
  { params }: { params: { classId: string } }
) {
  try {
    // SECURITY: this response contains meeting join links, so only the class's coach,
    // its enrolled students and admins may read it.
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ status: 'UNAUTHORIZED', isLive: false }, { status: 401 });
    }
    if (!(await isUserClassMember(user.id, user.role, params.classId))) {
      return NextResponse.json({ status: 'FORBIDDEN', isLive: false }, { status: 403 });
    }

    const admin = createSupabaseAdmin();
    const { data: cls, error } = await admin
      .from('classes')
      .select('status, zoom_join_url')
      .eq('id', params.classId)
      .maybeSingle();

    if (error || !cls) {
      return NextResponse.json({ status: 'UNKNOWN', isLive: false }, { status: 404 });
    }

    const { data: activeSession } = await admin
      .from('live_sessions')
      .select('id, started_at')
      .eq('class_id', params.classId)
      .eq('status', 'active')
      .maybeSingle();

    const isLive = cls.status === 'LIVE' || cls.status === 'IN_PROGRESS' || Boolean(activeSession);

    const isGoogleMeet =
      Boolean(cls.zoom_join_url && cls.zoom_join_url.includes('meet.google.com')) ||
      (cls as any).meeting_provider === 'GOOGLE_MEET' ||
      Boolean((cls as any).google_meet_uri && (cls as any).google_meet_uri.includes('meet.google.com'));

    const activeMeetUri = isGoogleMeet ? (cls.zoom_join_url || (cls as any).google_meet_uri || null) : null;

    return NextResponse.json({
      status: cls.status,
      isLive,
      startedAt: activeSession?.started_at || null,
      meetingProvider: isGoogleMeet ? 'GOOGLE_MEET' : 'ZOOM',
      zoomJoinUrl: isGoogleMeet ? null : (cls.zoom_join_url || null),
      googleMeetUri: activeMeetUri,
    });
  } catch {
    return NextResponse.json({ status: 'ERROR', isLive: false }, { status: 500 });
  }
}
