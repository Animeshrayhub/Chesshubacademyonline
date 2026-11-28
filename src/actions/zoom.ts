'use server';

import { checkRole } from '@/lib/permissions';

import { revalidatePath } from 'next/cache';
import * as zoomService from '@/lib/zoom';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';

/**
 * Creates a Zoom meeting link and assigns it to a scheduled class.
 */
export async function createZoomMeetingAction(classId: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false, error: { message: auth.message } };
  }
  const result = await zoomService.createZoomMeeting(classId);
  if (result.success) {
    revalidatePath('/dashboard/admin/classes');
  }
  return JSON.parse(JSON.stringify(result));
}

/**
 * Syncs a Zoom recording to Google Drive and updates the class status.
 */
export async function syncClassRecordingToDriveAction(classId: string, durationSeconds?: number) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false, error: { message: auth.message } };
  }
  const result = await zoomService.syncClassRecordingToDrive(classId, undefined, durationSeconds);
  if (result.success) {
    revalidatePath('/dashboard/admin/classes');
  }
  return JSON.parse(JSON.stringify(result));
}

/**
 * Generates a Zoom SDK JWT signature for Component View integration.
 * Performs strict server-side authorization:
 * - Verifies user authentication and class membership.
 * - For Coach/Host (role === 1), fetches ZAK token for no-login host authorization.
 * - For Student (role === 0), issues only attendee JWT signature (no ZAK token).
 */
export async function getZoomSignatureAction(classId: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized. Please log in to ChessHub.' } };
    }

    const admin = createSupabaseAdmin();

    // 1. Fetch Class details
    const { data: cls, error: clsErr } = await admin
      .from('classes')
      .select('*')
      .eq('id', classId)
      .is('archived_at', null)
      .maybeSingle();

    if (clsErr || !cls) {
      return { success: false, error: { message: 'Class session not found.' } };
    }

    // SECURITY: only the class's coach, its enrolled students and admins may get a join signature.
    const { isUserClassMember } = await import('@/lib/classes/membership');
    if (!(await isUserClassMember(user.id, user.role, classId))) {
      return { success: false, error: { message: 'You do not have access to this class.' } };
    }

    // 2. Determine and sanitize meeting number
    const meetingNumberFromUrl = (cls.zoom_join_url || '').match(/\/j\/(\d+)/)?.[1] || '';
    const rawMeetingNumber = (cls.zoom_meeting_id || meetingNumberFromUrl || '').trim();
    const cleanMn = rawMeetingNumber.replace(/[^0-9]/g, '');

    if (!cleanMn || cleanMn.length < 9) {
      return {
        success: false,
        error: { message: 'The meeting number was not found or unprovisioned for this class session. Please schedule a Zoom meeting for this class.' },
      };
    }

    // 3. Verify that the Zoom meeting exists on Zoom Cloud via Server-to-Server OAuth API
    const verifyRes = await zoomService.verifyZoomMeeting(cleanMn);
    if (!verifyRes.success) {
      return {
        success: false,
        error: { message: verifyRes.error?.message || `Zoom meeting #${cleanMn} does not exist on Zoom Cloud or was deleted.` },
      };
    }

    // 4. Require explicit Meeting SDK credentials (NO fallback to S2S OAuth secret)
    const sdkKey = (process.env.ZOOM_MEETING_SDK_CLIENT_ID || '').trim();
    const sdkSecret = (process.env.ZOOM_MEETING_SDK_CLIENT_SECRET || '').trim();

    if (!sdkKey || !sdkSecret || sdkKey === 'dummy_sdk_key') {
      return {
        success: false,
        error: { message: 'Zoom Meeting SDK credentials (ZOOM_MEETING_SDK_CLIENT_ID / ZOOM_MEETING_SDK_CLIENT_SECRET) are missing or unconfigured in server environment.' },
      };
    }

    // 5. Fetch authenticated user role and resolve Zoom role / ZAK
    const { data: dbUser } = await admin
      .from('users')
      .select('role')
      .eq('id', user.id)
      .single();

    const userRole = (dbUser?.role || '').toLowerCase();
    const isCoachOrAdmin = userRole === 'admin' || userRole === 'coach';

    let zoomRole = 0; // 0 = attendee (student), 1 = host (coach/admin)
    let zakToken: string | undefined = undefined;

    if (isCoachOrAdmin) {
      zoomRole = 1;
      // Fetch ZAK token for Coach host start (uses explicit Zoom Host User ID)
      const hostUserId = (process.env.ZOOM_HOST_USER_ID || 'me').trim();
      const zakRes = await zoomService.getZoomHostZakToken(hostUserId);
      if (!zakRes.success || !zakRes.data) {
        return {
          success: false,
          error: { message: zakRes.error?.message || `ZOOM_HOST_USER_ID does not belong to the configured Zoom account or ZAK generation failed.` },
        };
      }
      zakToken = zakRes.data;
    } else {
      // Student attendee: no ZAK token
      zoomRole = 0;
    }

    // 6. Generate HMAC SHA256 Meeting SDK JWT Signature
    const crypto = await import('crypto');

    const iat = Math.floor(Date.now() / 1000) - 30; // 30s clock-skew buffer
    const exp = iat + 60 * 60 * 2; // 2 hours expiry
    const oHeader = { alg: 'HS256', typ: 'JWT' };

    const oPayload = {
      sdkKey: sdkKey,
      mn: cleanMn,
      role: zoomRole,
      iat: iat,
      exp: exp,
      appKey: sdkKey,
      tokenExp: exp,
    };

    const sHeader = Buffer.from(JSON.stringify(oHeader)).toString('base64url');
    const sPayload = Buffer.from(JSON.stringify(oPayload)).toString('base64url');

    const signature = crypto
      .createHmac('sha256', sdkSecret)
      .update(`${sHeader}.${sPayload}`)
      .digest('base64url');

    return {
      success: true,
      data: {
        signature: `${sHeader}.${sPayload}.${signature}`,
        sdkKey,
        zak: zakToken,
        meetingNumber: cleanMn,
        role: zoomRole,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: { message: err.message || 'Signature generation failed.' },
    };
  }
}

/**
 * Server-side operation to terminate a live Zoom meeting for all participants.
 * Strictly verifies Coach/Admin authorization before making the API call.
 * Does NOT mark class COMPLETED if Zoom end API call fails.
 */
export async function endZoomMeetingAction(classId: string, meetingNumber?: string) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized. Please log in to ChessHub.' } };
    }

    const admin = createSupabaseAdmin();
    const { data: dbUser } = await admin
      .from('users')
      .select('role')
      .eq('id', user.id)
      .single();

    const userRole = (dbUser?.role || '').toLowerCase();
    if (userRole !== 'admin' && userRole !== 'coach') {
      return { success: false, error: { message: 'Only coaches or admins can end the class.' } };
    }

    // SECURITY: a coach may only end THEIR OWN class's meeting (admins: any class).
    const { isUserClassMember } = await import('@/lib/classes/membership');
    if (!(await isUserClassMember(user.id, userRole.toUpperCase() as 'ADMIN' | 'COACH', classId))) {
      return { success: false, error: { message: 'You do not have access to this class.' } };
    }

    const { data: cls } = await admin
      .from('classes')
      .select('zoom_meeting_id, zoom_join_url')
      .eq('id', classId)
      .maybeSingle();

    // SECURITY: the meeting to end always comes from the class record. A meeting number supplied
    // by the browser is never trusted (it would let a coach end any other class's meeting).
    const meetingIdToUse = cls?.zoom_meeting_id || (cls?.zoom_join_url || '').match(/\/j\/(\d+)/)?.[1] || '';
    void meetingNumber; // kept for call compatibility; intentionally ignored

    // Call Zoom API to end meeting
    const endRes = await zoomService.endZoomMeeting(meetingIdToUse);
    if (!endRes.success) {
      return {
        success: false,
        error: { message: 'Unable to end the video meeting. Please try again.' },
      };
    }

    // Update class status to COMPLETED
    await admin
      .from('classes')
      .update({ status: 'COMPLETED', ended_at: new Date().toISOString() })
      .eq('id', classId);

    revalidatePath('/dashboard/coach/classes');
    revalidatePath('/dashboard/student/classes');
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: { message: err.message || 'Unable to end the video meeting. Please try again.' },
    };
  }
}

/**
 * Server action to control Zoom Cloud Recording (start/stop) for a live classroom.
 */
export async function toggleZoomCloudRecordingAction(classId: string, action: 'start' | 'stop') {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: { message: 'Unauthorized.' } };
    }

    const admin = createSupabaseAdmin();
    const { data: dbUser } = await admin
      .from('users')
      .select('role')
      .eq('id', user.id)
      .single();

    const userRole = (dbUser?.role || '').toLowerCase();
    if (userRole !== 'admin' && userRole !== 'coach') {
      return { success: false, error: { message: 'Only coaches or admins can control recording.' } };
    }

    // SECURITY: only the class's own coach (or an admin) may control its recording.
    const { isUserClassMember } = await import('@/lib/classes/membership');
    if (!(await isUserClassMember(user.id, userRole.toUpperCase() as 'ADMIN' | 'COACH', classId))) {
      return { success: false, error: { message: 'You do not have access to this class.' } };
    }

    const { data: cls } = await admin
      .from('classes')
      .select('zoom_meeting_id, zoom_join_url')
      .eq('id', classId)
      .maybeSingle();

    const meetingIdToUse = cls?.zoom_meeting_id || (cls?.zoom_join_url || '').match(/\/j\/(\d+)/)?.[1] || '';
    if (!meetingIdToUse) {
      return { success: false, error: { message: 'Meeting ID not found for recording control.' } };
    }

    const recRes = await zoomService.toggleZoomCloudRecording(meetingIdToUse, action);
    if (!recRes.success) {
      return { success: false, error: { message: recRes.error?.message || `Failed to ${action} Zoom Cloud recording.` } };
    }

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: { message: err.message || `Unable to ${action} recording.` },
    };
  }
}

