/**
 * Attendance: Present, Late, Absent, Left early and Excused must all save, read back, and count
 * correctly — and a failure must be REPORTED, never swallowed.
 *
 * The original `class_attendance` table only accepts PRESENT / ABSENT. Every save path used to ignore the
 * database's refusal, so "Late" silently lost the student's row and feedback. These tests run the real
 * code against an in-memory database that can enforce that constraint (or not).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { db } from './_fakeDb';

const session: { user: any } = { user: null };
const deduct = vi.fn(async (_a: any) => ({ success: true, deducted: true }));

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => session.user, resolveTrustedRole: (r: any) => r }));
vi.mock('@/lib/permissions', () => ({
  assertCoach: async () => session.user,
  assertAdmin: async () => session.user,
  assertAdminOrCoach: async () => session.user,
  checkRole: async () => ({ ok: true, user: session.user }),
}));
vi.mock('@/lib/payment/entitlements', () => ({ deductStudentSessionForAttendance: (a: any) => deduct(a) }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: async () => true }));
vi.mock('@/lib/classroom-v2/audit', () => ({ logClassroomAudit: async () => {} }));
vi.mock('@/lib/classroom-v2/timeline', () => ({ logClassroomTimelineEvent: async () => {} }));

import {
  ATTENDANCE_STATUSES,
  isAttended,
  attendanceLabel,
  toLegacyRow,
  decodeStoredAttendance,
  isStatusCheckViolation,
  describeAttendanceError,
  describeAttendanceFailures,
  saveClassAttendance,
} from '@/lib/classes/attendance';
import { endClassroomSession } from '@/lib/classroom-v2/server';
import { markClassAttendance } from '@/lib/coaches';
import { completeClassSession } from '@/lib/classes';

const CLASS = 'class-1';
const REPORT = 'report-1';

/** Production as the migrations define it: only PRESENT / ABSENT are accepted. */
const NARROW = (row: any) =>
  ['PRESENT', 'ABSENT'].includes(row.status)
    ? null
    : { code: '23514', message: 'new row for relation "class_attendance" violates check constraint "class_attendance_status_check"' };

function seed() {
  db.seed('classes', [{ id: CLASS, coach_id: 'cp-1', status: 'LIVE', scheduled_start: new Date().toISOString() }]);
  db.seed('coach_profiles', [{ id: 'cp-1', user_id: 'coach-user' }]);
  db.seed('student_profiles', [1, 2, 3, 4, 5].map((n) => ({ id: `sp-${n}`, user_id: `u-${n}` })));
  db.seed('class_students', [1, 2, 3, 4, 5].map((n) => ({ id: `cs-${n}`, class_id: CLASS, student_id: `sp-${n}`, archived_at: null })));
  db.seed('class_reports', [{ id: REPORT, class_id: CLASS, coach_id: 'cp-1', notes: 'n' }]);
  db.seed('class_attendance', []);
}
const rows = () => db.tables['class_attendance'];
const rowFor = (studentId: string) => rows().filter((r) => r.student_id === studentId);
const real = (studentId: string) => {
  const r = rowFor(studentId)[0];
  return r ? decodeStoredAttendance(r.status, r.feedback) : null;
};

beforeEach(() => {
  db.reset();
  seed();
  deduct.mockClear();
  session.user = { id: 'coach-user', role: 'COACH', isActive: true, status: 'ACTIVE' };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ALL_FIVE = [
  { studentProfileId: 'sp-1', status: 'PRESENT', feedback: 'great focus' },
  { studentProfileId: 'sp-2', status: 'LATE', feedback: 'arrived 10 min in' },
  { studentProfileId: 'sp-3', status: 'LEFT_EARLY', feedback: 'had to leave' },
  { studentProfileId: 'sp-4', status: 'ABSENT', feedback: '' },
  { studentProfileId: 'sp-5', status: 'EXCUSED', feedback: 'sick' },
];

describe('the five statuses (pure helpers)', () => {
  it('knows exactly five, and Late / Left early still count as attended', () => {
    expect([...ATTENDANCE_STATUSES].sort()).toEqual(['ABSENT', 'EXCUSED', 'LATE', 'LEFT_EARLY', 'PRESENT']);
    expect(['PRESENT', 'LATE', 'LEFT_EARLY'].every(isAttended)).toBe(true);
    expect(['ABSENT', 'EXCUSED', '', null, undefined, 'CANCELLED'].some(isAttended)).toBe(false);
    expect(isAttended('late')).toBe(true); // case-insensitive
  });

  it('labels every status for people, and shows "—" when there is none', () => {
    expect(attendanceLabel('LEFT_EARLY')).toBe('Left early');
    expect(attendanceLabel('PRESENT')).toBe('Present');
    expect(attendanceLabel(null)).toBe('—');
  });

  it('every status survives being stored in the old PRESENT/ABSENT form and read back', () => {
    for (const status of ATTENDANCE_STATUSES) {
      const stored = toLegacyRow(status, 'a note');
      expect(['PRESENT', 'ABSENT']).toContain(stored.status);
      expect(decodeStoredAttendance(stored.status, stored.feedback)).toEqual({ status, feedback: 'a note' });
    }
    // a late student with no note
    const s = toLegacyRow('LATE', '');
    expect(decodeStoredAttendance(s.status, s.feedback)).toEqual({ status: 'LATE', feedback: null });
  });

  it('a coach\'s own "[LATE]" text on a normal row is not mistaken for the tag', () => {
    // tag says EXCUSED but the row is PRESENT → contradictory, so it is left exactly as written
    expect(decodeStoredAttendance('PRESENT', '[EXCUSED] x')).toEqual({ status: 'PRESENT', feedback: '[EXCUSED] x' });
    expect(decodeStoredAttendance('ABSENT', 'Late 10m')).toEqual({ status: 'ABSENT', feedback: 'Late 10m' });
  });

  it('recognises the database refusing a status, and explains it without ids', () => {
    expect(isStatusCheckViolation({ code: '23514' })).toBe(true);
    expect(isStatusCheckViolation({ message: 'violates check constraint "x_status_check"' })).toBe(true);
    expect(isStatusCheckViolation({ code: '23503' })).toBe(false);
    expect(describeAttendanceError({ code: '23503', message: 'Key (student_id)=(abc) ...' })).not.toContain('abc');
  });
});

describe('saveClassAttendance — database that accepts all five (after the migration)', () => {
  it('stores each status natively with its note', async () => {
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    expect(r).toEqual({ saved: 5, savedViaFallback: 0, failed: [] });
    expect(rowFor('sp-2')[0].status).toBe('LATE');
    expect(rowFor('sp-3')[0].status).toBe('LEFT_EARLY');
    expect(rowFor('sp-5')[0].status).toBe('EXCUSED');
    expect(rowFor('sp-2')[0].feedback).toBe('arrived 10 min in');
  });
});

describe('saveClassAttendance — database that still only accepts PRESENT / ABSENT (today)', () => {
  beforeEach(() => {
    db.checks['class_attendance'] = NARROW;
  });

  it('LOSES NOTHING: Late, Left early and Excused are saved, with their notes, and read back as themselves', async () => {
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    expect(r.failed).toEqual([]);
    expect(r.saved).toBe(5);
    expect(r.savedViaFallback).toBe(3);
    expect(rows()).toHaveLength(5);
    expect(real('sp-1')).toEqual({ status: 'PRESENT', feedback: 'great focus' });
    expect(real('sp-2')).toEqual({ status: 'LATE', feedback: 'arrived 10 min in' });
    expect(real('sp-3')).toEqual({ status: 'LEFT_EARLY', feedback: 'had to leave' });
    expect(real('sp-4')).toEqual({ status: 'ABSENT', feedback: null });
    expect(real('sp-5')).toEqual({ status: 'EXCUSED', feedback: 'sick' });
    // and whoever attended is stored as PRESENT, so older reports count them as attended
    expect(rowFor('sp-2')[0].status).toBe('PRESENT');
    expect(rowFor('sp-5')[0].status).toBe('ABSENT');
  });

  it('changing a status later updates the same row (no duplicate)', async () => {
    await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: [{ studentProfileId: 'sp-2', status: 'PRESENT' }] });
    await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: [{ studentProfileId: 'sp-2', status: 'LATE', feedback: '10 min' }] });
    expect(rowFor('sp-2')).toHaveLength(1);
    expect(real('sp-2')).toEqual({ status: 'LATE', feedback: '10 min' });
  });

  it('saving twice is safe', async () => {
    await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    expect(rows()).toHaveLength(5);
  });
});

describe('saveClassAttendance — nothing is swallowed', () => {
  it('a student who is not in this class is refused and reported, and no row is written', async () => {
    const r = await saveClassAttendance(db, {
      classId: CLASS,
      classReportId: REPORT,
      records: [{ studentProfileId: 'sp-1', status: 'PRESENT' }, { studentProfileId: 'someone-else', status: 'PRESENT' }],
    });
    expect(r.saved).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].studentProfileId).toBe('someone-else');
    expect(r.failed[0].reason).toMatch(/not enrolled/);
    expect(rows()).toHaveLength(1);
  });

  it('a user id sent in place of the student-profile id is translated, not lost', async () => {
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: [{ studentProfileId: 'u-3', status: 'LATE' }] });
    expect(r.failed).toEqual([]);
    expect(rowFor('sp-3')).toHaveLength(1);
  });

  it('an unknown status is rejected up front instead of being sent to the database', async () => {
    const r = await saveClassAttendance(db, {
      classId: CLASS,
      classReportId: REPORT,
      records: [{ studentProfileId: 'sp-1', status: 'CANCELLED' }, { studentProfileId: '', status: 'PRESENT' }],
    });
    expect(r.saved).toBe(0);
    expect(r.failed.map((f) => f.reason).join('|')).toMatch(/not an attendance status.*no student/);
    expect(rows()).toHaveLength(0);
  });

  it('a database error other than the status rule is reported for that student; the others still save', async () => {
    db.checks['class_attendance'] = (row) => (row.student_id === 'sp-2' ? { code: '23503', message: 'foreign key violation' } : null);
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    expect(r.saved).toBe(4);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ studentProfileId: 'sp-2', reason: 'the student record was not found' });
  });

  it('an unreadable roster fails closed and says so', async () => {
    db.selectErrors['class_students'] = { code: '42501', message: 'permission denied' };
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    expect(r.saved).toBe(0);
    expect(r.failed).toHaveLength(5);
    expect(rows()).toHaveLength(0);
  });

  it('turns failures into one readable sentence for the coach (names, not ids)', async () => {
    db.checks['class_attendance'] = (row) => (row.student_id === 'sp-2' ? { code: '23503', message: 'x' } : null);
    const r = await saveClassAttendance(db, { classId: CLASS, classReportId: REPORT, records: ALL_FIVE });
    const text = describeAttendanceFailures(r, (id) => (id === 'sp-2' ? 'Ravi Kumar' : undefined));
    expect(text).toContain('Attendance was NOT saved for: Ravi Kumar');
    expect(describeAttendanceFailures({ saved: 5, savedViaFallback: 0, failed: [] }, () => undefined)).toBe('');
  });
});

describe('End Class (live classroom) saves all five statuses', () => {
  const end = (records: any[]) => endClassroomSession(CLASS, 'sess-1', 'coach-user', 'coach', records, 'lesson notes', 45);

  it('on today\'s database: the class ends and every student\'s attendance is saved and reported as saved', async () => {
    db.checks['class_attendance'] = NARROW;
    const res = await end(ALL_FIVE);
    expect(res.success).toBe(true);
    expect(res.attendance?.failed).toEqual([]);
    expect(res.attendance?.saved).toBe(5);
    expect(db.tables['classes'][0].status).toBe('COMPLETED');
    expect(real('sp-2')).toEqual({ status: 'LATE', feedback: 'arrived 10 min in' });
    expect(real('sp-3')?.status).toBe('LEFT_EARLY');
    expect(real('sp-5')?.status).toBe('EXCUSED');
  });

  it('after the migration: the same call stores them natively', async () => {
    const res = await end(ALL_FIVE);
    expect(res.attendance?.savedViaFallback).toBe(0);
    expect(rowFor('sp-3')[0].status).toBe('LEFT_EARLY');
  });

  it('when the class report cannot be created, EVERY student is reported as not saved (it used to vanish silently)', async () => {
    db.reset();
    seed();
    db.tables['class_reports'] = [];
    db.insertErrors['class_reports'] = { code: '23502', message: 'null value in column "coach_id"' };
    const res = await end(ALL_FIVE);
    expect(res.success).toBe(true); // the class itself still ended
    expect(res.attendance?.saved).toBe(0);
    expect(res.attendance?.failed).toHaveLength(5);
    expect(res.attendance?.failed[0].reason).toMatch(/class report could not be created/);
  });

  it('a student who is not enrolled is reported; enrolled students still save', async () => {
    const res = await end([...ALL_FIVE.slice(0, 2), { studentProfileId: 'intruder', status: 'PRESENT' }]);
    expect(res.attendance?.saved).toBe(2);
    expect(res.attendance?.failed.map((f) => f.studentProfileId)).toEqual(['intruder']);
  });

  it('ending with no attendance records still works and reports nothing', async () => {
    const res = await end([]);
    expect(res.success).toBe(true);
    expect(res.attendance).toBeUndefined();
  });
});

describe('the "mark later" Attendance page saves all five statuses', () => {
  it('stores them, charges a session only for students who attended AND were confirmed, and never for a row that failed', async () => {
    db.checks['class_attendance'] = (row) =>
      row.student_id === 'sp-3' ? { code: '23503', message: 'fk' } : NARROW(row);
    db.seed('coach_profiles', [{ id: 'cp-1', user_id: 'coach-user' }]);
    const res = await markClassAttendance(
      CLASS,
      ALL_FIVE.map((r) => ({ ...r, status: r.status as any, confirmDeduction: true })),
      'notes'
    );
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data.attendance?.failed.map((f) => f.studentProfileId)).toEqual(['sp-3']);
    const charged = deduct.mock.calls.map((c) => c[0].studentId).sort();
    // sp-1 present, sp-2 late → charged; sp-3 left early but FAILED to save → not charged; sp-4 absent / sp-5 excused → not charged
    expect(charged).toEqual(['sp-1', 'sp-2']);
    expect(real('sp-2')).toEqual({ status: 'LATE', feedback: 'arrived 10 min in' });
  });

  it('without the coach\'s explicit confirmation nobody is charged', async () => {
    await markClassAttendance(CLASS, ALL_FIVE.map((r) => ({ ...r, status: r.status as any })), 'notes');
    expect(deduct).not.toHaveBeenCalled();
  });
});

describe('the dashboard "complete class" form saves attendance (it never did)', () => {
  it('writes to the real columns and saves every status, on today\'s database', async () => {
    db.checks['class_attendance'] = NARROW;
    db.tables['class_reports'] = []; // no report yet
    const res = await completeClassSession({
      classId: CLASS,
      sessionNotes: 'Lucena position',
      actualDurationMinutes: 50,
      attendance: ALL_FIVE.map((r) => ({ studentId: r.studentProfileId, status: r.status as any, notes: r.feedback })),
    });
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect((res.data as any).attendance.failed).toEqual([]);
    expect(db.tables['class_reports']).toHaveLength(1);
    expect(db.tables['class_reports'][0].notes).toBe('Lucena position');
    expect(rows()).toHaveLength(5);
    expect(real('sp-2')?.status).toBe('LATE');
    expect(real('sp-5')?.status).toBe('EXCUSED');
    // none of the columns that do not exist were written
    expect(rows().every((r) => !('class_id' in r) && !('marked_at' in r) && !('notes' in r))).toBe(true);
  });

  it('reports students it could not save instead of logging and moving on', async () => {
    const res = await completeClassSession({
      classId: CLASS,
      sessionNotes: 'x',
      attendance: [{ studentId: 'not-in-class', status: 'PRESENT' }],
    });
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect((res.data as any).attendance.failed).toHaveLength(1);
  });
});
