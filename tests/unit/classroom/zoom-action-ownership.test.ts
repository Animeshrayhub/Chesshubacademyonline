/**
 * A coach may only end / record THEIR OWN class's Zoom meeting. These actions used to check only
 * the role, and `endZoomMeetingAction` even trusted a meeting number supplied by the browser —
 * so any coach could end any other class's live meeting.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from './_fakeDb';

const session: { user: any } = { user: null };
const membership = vi.fn(async (..._a: any[]) => false);
const zoom = { end: vi.fn(async (..._a: any[]) => ({ success: true })), rec: vi.fn(async (..._a: any[]) => ({ success: true })) };

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => session.user }));
vi.mock('@/lib/permissions', () => ({ checkRole: async () => ({ ok: true }) }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: (...a: any[]) => membership(...a) }));
vi.mock('@/lib/zoom', () => ({
  endZoomMeeting: (...a: any[]) => zoom.end(...a),
  toggleZoomCloudRecording: (...a: any[]) => zoom.rec(...a),
}));

import { endZoomMeetingAction, toggleZoomCloudRecordingAction } from '@/actions/zoom';

beforeEach(() => {
  db.reset();
  membership.mockReset();
  zoom.end.mockClear();
  zoom.rec.mockClear();
  db.seed('users', [{ id: 'coach-b', role: 'COACH' }, { id: 'coach-a', role: 'COACH' }]);
  db.seed('classes', [{ id: 'class-a', zoom_meeting_id: '111', status: 'LIVE' }, { id: 'class-b', zoom_meeting_id: '222', status: 'LIVE' }]);
  session.user = { id: 'coach-b', role: 'COACH' };
});

describe('endZoomMeetingAction', () => {
  it('refuses a coach who does not own the class and never calls Zoom', async () => {
    membership.mockResolvedValue(false);
    const r: any = await endZoomMeetingAction('class-a');
    expect(r.success).toBe(false);
    expect(zoom.end).not.toHaveBeenCalled();
    expect(db.tables['classes'].find((c) => c.id === 'class-a')!.status).toBe('LIVE');
  });

  it('ignores a meeting number supplied by the browser — the class record decides', async () => {
    membership.mockResolvedValue(true);
    const r: any = await endZoomMeetingAction('class-b', '111' /* class A's meeting */);
    expect(r.success).toBe(true);
    expect(zoom.end).toHaveBeenCalledWith('222');
  });
});

describe('toggleZoomCloudRecordingAction', () => {
  it('refuses a coach who does not own the class', async () => {
    membership.mockResolvedValue(false);
    const r: any = await toggleZoomCloudRecordingAction('class-a', 'start');
    expect(r.success).toBe(false);
    expect(zoom.rec).not.toHaveBeenCalled();
  });

  it('lets the owning coach record', async () => {
    membership.mockResolvedValue(true);
    expect(((await toggleZoomCloudRecordingAction('class-a', 'start')) as any).success).toBe(true);
    expect(zoom.rec).toHaveBeenCalledWith('111', 'start');
  });
});
