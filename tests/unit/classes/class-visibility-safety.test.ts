/**
 * Regression tests for the live-class safety fixes:
 *  - a coach only ever sees classes assigned to them (no seeding, no unfiltered re-query)
 *  - no meeting is ever invented when Zoom fails (the old fallback gave every class `1234567890`)
 *  - a class is never silently assigned to "any" coach
 *  - the Zoom join signature requires class membership
 *  - a missing optional table is remembered so hot paths stop calling it
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── shared fakes ─────────────────────────────────────────────────────────────────────────
type Q = { table: string; ops: string[]; inCols: string[]; payload?: unknown };
const queries: Q[] = [];
const tableData: Record<string, any> = {};
const tableErrors: Record<string, any> = {};
const insertResults: any[] = [];

function builder(table: string) {
  const q: Q = { table, ops: [], inCols: [] };
  queries.push(q);
  const b: any = {
    select: () => b,
    eq: () => b,
    is: () => b,
    order: () => b,
    limit: () => b,
    in: (col: string) => { q.inCols.push(col); return b; },
    upsert: (p: unknown) => { q.ops.push('upsert'); q.payload = p; return b; },
    insert: (p: unknown) => { q.ops.push('insert'); q.payload = p; return b; },
    update: (p: unknown) => { q.ops.push('update'); q.payload = p; return b; },
    delete: () => { q.ops.push('delete'); return b; },
    single: async () => ({ data: insertResults.length ? insertResults.shift() : (tableData[table] ?? null), error: tableErrors[table] ?? null }),
    maybeSingle: async () => ({ data: Array.isArray(tableData[table]) ? tableData[table][0] ?? null : tableData[table] ?? null, error: tableErrors[table] ?? null }),
    then: (res: any) => res({ data: tableData[table] ?? [], error: tableErrors[table] ?? null }),
  };
  return b;
}

const adminFake = { from: (t: string) => builder(t) };
const session: { user: any } = { user: null };
const zoom = { create: vi.fn(), verify: vi.fn(async () => ({ success: true, data: true })) };
const membership = vi.fn(async () => true);

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdmin: () => adminFake }));
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => session.user, resolveTrustedRole: (r: any) => r }));
vi.mock('@/lib/permissions', () => ({
  assertCoach: async () => session.user,
  assertAdmin: async () => session.user,
  assertAdminOrCoach: async () => session.user,
  checkRole: async () => ({ ok: true, user: session.user }),
}));
vi.mock('@/lib/payment/entitlements', () => ({ deductStudentSessionForAttendance: async () => ({ success: true }) }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: (...a: any[]) => (membership as any)(...a) }));
vi.mock('@/lib/zoom', () => ({
  createZoomMeeting: (...a: any[]) => zoom.create(...a),
  verifyZoomMeeting: (...a: any[]) => (zoom.verify as any)(...a),
  getZoomHostZakToken: async () => ({ success: true, data: 'zak' }),
}));

import { getCoachClasses } from '@/lib/coaches';
import { createClassMeeting } from '@/lib/video';
import { createClass } from '@/lib/classes';
import { getZoomSignatureAction } from '@/actions/zoom';
import { isMissingTableError, noteTableError, isTableKnownMissing, resetTableAvailability } from '@/lib/supabase/tableAvailability';
import { checkProcessedMutation } from '@/lib/classroom-v2/idempotency';

const coach = { id: 'coach-user-1', role: 'COACH', isActive: true, status: 'ACTIVE' };

beforeEach(() => {
  queries.length = 0;
  insertResults.length = 0;
  for (const k of Object.keys(tableData)) delete tableData[k];
  for (const k of Object.keys(tableErrors)) delete tableErrors[k];
  session.user = coach;
  zoom.create.mockReset();
  (zoom.verify as any).mockClear();
  membership.mockReset();
  membership.mockResolvedValue(true);
  resetTableAvailability();
});

describe('getCoachClasses', () => {
  it('returns an empty list for a coach with no classes — never seeds and never queries unfiltered', async () => {
    tableData.coach_profiles = { id: 'cp-1' };
    tableData.classes = []; // this coach has no classes

    const res = await getCoachClasses();

    expect(res.success).toBe(true);
    expect(res.data).toEqual([]);
    const classQueries = queries.filter((q) => q.table === 'classes');
    expect(classQueries).toHaveLength(1);                       // no second, unfiltered re-query
    expect(classQueries[0].inCols).toContain('coach_id');       // filtered by this coach
    expect(classQueries.some((q) => q.ops.includes('upsert'))).toBe(false); // no sample-class seeding
  });
});

describe('createClassMeeting', () => {
  it('does not invent a meeting when Zoom fails', async () => {
    zoom.create.mockResolvedValue({ success: false, error: new Error('no credentials') });
    const res = await createClassMeeting(undefined, 'PRIVATE Chess Class', '2026-12-01T10:00:00Z', 60, 'ZOOM');
    expect(res.success).toBe(false);
    expect(res.data).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain('1234567890');
  });

  it('still returns the real meeting when Zoom succeeds', async () => {
    zoom.create.mockResolvedValue({ success: true, data: { meetingId: '81234567890', joinUrl: 'https://zoom.us/j/81234567890', startUrl: 'https://zoom.us/s/x' } });
    const res = await createClassMeeting(undefined, 't', '2026-12-01T10:00:00Z', 60, 'ZOOM');
    expect(res.success).toBe(true);
    expect(res.data?.meetingId).toBe('81234567890');
  });
});

describe('createClass', () => {
  const base = {
    coachUserId: 'coach-user-1',
    scheduledStart: '2026-12-01T10:00:00Z',
    durationMinutes: 60,
    classType: 'PRIVATE' as const,
    studentUserIds: ['student-user-1'],
  };

  it('refuses to guess a coach when no coach profile can be found or created', async () => {
    session.user = { id: 'admin-1', role: 'ADMIN', isActive: true, status: 'ACTIVE' };
    tableData.coach_profiles = null;            // lookup finds nothing
    insertResults.push(null);                   // creating a profile yields nothing
    zoom.create.mockResolvedValue({ success: false, error: new Error('zoom down') });
    const res = await createClass(base as any);
    expect(res.success).toBe(false);
    expect(res.error?.message).toMatch(/coach profile/i); // refused for the RIGHT reason
    // and nothing was written to classes
    expect(queries.filter((q) => q.table === 'classes' && q.ops.includes('insert'))).toHaveLength(0);
  });

  it('saves the class WITHOUT a link (no fake Zoom id) when Zoom cannot create a meeting', async () => {
    session.user = { id: 'admin-1', role: 'ADMIN', isActive: true, status: 'ACTIVE' };
    tableData.coach_profiles = { id: 'cp-1' };
    zoom.create.mockResolvedValue({ success: false, error: new Error('zoom down') });
    insertResults.push({ id: 'new-class-1' }); // the classes insert
    await createClass(base as any);
    const insert = queries.find((q) => q.table === 'classes' && q.ops.includes('insert'));
    expect(insert).toBeTruthy();
    const payload = insert!.payload as Record<string, unknown>;
    expect(payload.coach_id).toBe('cp-1');
    expect(payload.zoom_meeting_id).toBeNull();
    expect(payload.zoom_join_url).toBeNull();
    expect(JSON.stringify(payload)).not.toContain('1234567890');
  });
});

describe('getZoomSignatureAction', () => {
  it('rejects a logged-in user who is not a member of the class, before touching Zoom', async () => {
    session.user = { id: 'stranger-1', role: 'STUDENT', isActive: true, status: 'ACTIVE' };
    tableData.classes = { id: 'c1', zoom_meeting_id: '81234567890', zoom_join_url: 'https://zoom.us/j/81234567890' };
    membership.mockResolvedValue(false);

    const res: any = await getZoomSignatureAction('c1');

    expect(res.success).toBe(false);
    expect(res.error.message).toMatch(/do not have access/i);
    expect(zoom.verify).not.toHaveBeenCalled();
  });
});

describe('missing optional tables', () => {
  it('recognises "table does not exist" errors only', () => {
    expect(isMissingTableError({ code: 'PGRST205' })).toBe(true);
    expect(isMissingTableError({ code: '42P01' })).toBe(true);
    expect(isMissingTableError({ message: "Could not find the table 'public.x' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
  });

  it('remembers a missing table for 5 minutes, then tries again', () => {
    vi.useFakeTimers();
    try {
      noteTableError('t', { code: 'PGRST205' });
      expect(isTableKnownMissing('t')).toBe(true);
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);
      expect(isTableKnownMissing('t')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('idempotency check stops calling the database once its table is known to be missing', async () => {
    tableErrors.classroom_idempotency_keys = { code: 'PGRST205', message: "Could not find the table 'public.classroom_idempotency_keys'" };
    await checkProcessedMutation('mut-1');
    const after1 = queries.filter((q) => q.table === 'classroom_idempotency_keys').length;
    await checkProcessedMutation('mut-2');
    await checkProcessedMutation('mut-3');
    const after3 = queries.filter((q) => q.table === 'classroom_idempotency_keys').length;
    expect(after1).toBe(1);
    expect(after3).toBe(1); // no further failing round trips
  });
});
