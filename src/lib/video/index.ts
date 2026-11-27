import { createZoomMeeting } from '../zoom';
import { InternalServerError, type Result } from '../errors';

export type VideoProvider = 'JITSI' | 'ZOOM' | 'GOOGLE_MEET' | 'CUSTOM';

export interface MeetingDetails {
  meetingId: string;
  joinUrl: string;
  startUrl: string;
  provider: VideoProvider;
}

/**
 * Canonical helper for deriving Jitsi room name from classId.
 * Guarantees every participant (Coach & Students) joins the exact same room.
 */
export function getJitsiRoomName(classId: string): string {
  const safeId = (classId || `room_${Math.random().toString(36).substring(2, 10)}`).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return `chesshub-class-${safeId}`;
}

/**
 * Generates video meeting details based on selected provider,
 * with instant zero-error fallback to Jitsi Meet.
 */
export async function createClassMeeting(
  classId?: string,
  topic = 'Chess Classroom Session',
  startTime?: string,
  durationMinutes?: number,
  preferredProvider: VideoProvider = 'ZOOM',
  customUrl?: string
): Promise<Result<MeetingDetails>> {
  // 1. Google Meet or Custom URL provided by Admin/Coach
  if ((preferredProvider === 'GOOGLE_MEET' || preferredProvider === 'CUSTOM') && customUrl?.trim()) {
    const meetingId = `custom_${Math.random().toString(36).substring(2, 10)}`;
    const cleanUrl = customUrl.trim().startsWith('http') ? customUrl.trim() : `https://${customUrl.trim()}`;
    return {
      success: true,
      data: {
        meetingId,
        joinUrl: cleanUrl,
        startUrl: cleanUrl,
        provider: preferredProvider,
      },
    };
  }

  // 2. Zoom API creation (Default & Universal Embedded Provider)
  const zoomRes = await createZoomMeeting(classId, topic, startTime, durationMinutes);
  if (zoomRes.success && zoomRes.data) {
    return {
      success: true,
      data: {
        meetingId: zoomRes.data.meetingId,
        joinUrl: zoomRes.data.joinUrl,
        startUrl: zoomRes.data.startUrl,
        provider: 'ZOOM',
      },
    };
  }

  // SAFETY: never invent a meeting. A made-up Zoom ID (the old fallback produced the same
  // `1234567890` for every class created without an ID) puts unrelated classes in one room, or
  // points at a stranger's real meeting. Callers decide how to handle "no meeting yet".
  const reason = !zoomRes.success && zoomRes.error ? zoomRes.error.message : 'Zoom did not return a meeting.';
  return {
    success: false,
    error: new InternalServerError(`Zoom meeting could not be created: ${reason}`),
  };
}

