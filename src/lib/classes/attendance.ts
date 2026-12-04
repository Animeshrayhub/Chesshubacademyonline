/**
 * Attendance: the one place that knows the five statuses, how to save them without ever losing a
 * student's row silently, and how to read them back.
 *
 *   PRESENT · LATE · LEFT_EARLY  → the student attended
 *   ABSENT  · EXCUSED            → the student did not attend
 *
 * The original `class_attendance` table only accepts PRESENT and ABSENT (a CHECK constraint). Every
 * save path used to ignore the database's refusal, so a coach who marked someone "Late" lost that
 * student's row and written feedback while the class still showed as successfully ended.
 *
 *  - Saving always tries the real status first.
 *  - If the database refuses it because of that constraint, the row is stored as PRESENT / ABSENT with
 *    the real status written at the start of the feedback — "[LATE] arrived 10 min in" — so nothing is
 *    lost and the class still works before the database is updated. Once the constraint is widened
 *    (docs/proposed-migrations/…class_attendance_status_values.sql) rows are stored natively.
 *  - `decodeStoredAttendance` reads both forms identically, so every screen and report agrees.
 *  - Anything that still cannot be saved is RETURNED (never swallowed) so the UI can tell the coach.
 */

export const ATTENDANCE_STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'LEFT_EARLY', 'EXCUSED'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/** The two values the original table accepts. */
const ORIGINAL_STATUSES: ReadonlyArray<string> = ['PRESENT', 'ABSENT'];

/** Statuses that count as the student having attended the class. */
export const ATTENDED_STATUSES: ReadonlyArray<AttendanceStatus> = ['PRESENT', 'LATE', 'LEFT_EARLY'];

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  PRESENT: 'Present',
  LATE: 'Late',
  ABSENT: 'Absent',
  LEFT_EARLY: 'Left early',
  EXCUSED: 'Excused',
};

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === 'string' && (ATTENDANCE_STATUSES as ReadonlyArray<string>).includes(value);
}

/** Did the student attend? (Late and left-early students still attended.) */
export function isAttended(status: string | null | undefined): boolean {
  return ATTENDED_STATUSES.includes(String(status ?? '').toUpperCase() as AttendanceStatus);
}

/** Human label for any stored or sent status; "—" when there is none. */
export function attendanceLabel(status: string | null | undefined): string {
  const s = String(status ?? '').toUpperCase();
  return isAttendanceStatus(s) ? ATTENDANCE_LABELS[s] : s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '—';
}

// ── Encoding for a database that only accepts PRESENT / ABSENT ────────────────────────────────

const TAG = /^\[(LATE|LEFT_EARLY|EXCUSED)\]\s*/;

/** The closest value the original table accepts, with the real status kept at the start of the note. */
export function toLegacyRow(
  status: AttendanceStatus,
  feedback?: string | null
): { status: 'PRESENT' | 'ABSENT'; feedback: string | null } {
  const note = (feedback ?? '').trim();
  if (status === 'PRESENT' || status === 'ABSENT') return { status, feedback: note || null };
  return {
    status: status === 'EXCUSED' ? 'ABSENT' : 'PRESENT',
    feedback: `[${status}]${note ? ` ${note}` : ''}`,
  };
}

/** Reads a stored row — native or encoded — back into the real status and the coach's own note. */
export function decodeStoredAttendance(
  status: string | null | undefined,
  feedback: string | null | undefined
): { status: string; feedback: string | null } {
  const raw = String(status ?? '').toUpperCase();
  const fb = feedback ?? null;
  if (fb) {
    const m = TAG.exec(fb);
    if (m) {
      const tagged = m[1] as AttendanceStatus;
      const consistent = tagged === 'EXCUSED' ? raw === 'ABSENT' : raw === 'PRESENT';
      if (consistent) return { status: tagged, feedback: fb.slice(m[0].length).trim() || null };
    }
  }
  return { status: raw, feedback: fb };
}

// ── Database errors ───────────────────────────────────────────────────────────────────────────

/** True when the database refused the row because of the `status` CHECK constraint. */
export function isStatusCheckViolation(error: any): boolean {
  if (!error) return false;
  const text = `${error.message ?? ''} ${error.details ?? ''}`.toLowerCase();
  return error.code === '23514' || (text.includes('check constraint') && text.includes('status'));
}

/** A reason a coach can read. Never includes ids or row contents. */
export function describeAttendanceError(error: any): string {
  if (!error) return 'unknown error';
  if (isStatusCheckViolation(error)) return 'the database does not accept this status yet';
  if (error.code === '23503') return 'the student record was not found';
  if (error.code === '23505') return 'a duplicate attendance row exists';
  if (error.code === '42501') return 'permission denied';
  if (error.code === '23502') return 'a required value was missing';
  const msg = String(error.message ?? 'unknown error');
  return msg.length > 120 ? `${msg.slice(0, 117)}…` : msg;
}

// ── Saving ────────────────────────────────────────────────────────────────────────────────────

export interface AttendanceInput {
  studentProfileId: string;
  status: string;
  feedback?: string | null;
}

export interface AttendanceFailure {
  studentProfileId: string;
  status: string;
  reason: string;
}

export interface AttendanceSaveSummary {
  /** Rows written (inserted or updated). */
  saved: number;
  /** Of `saved`: rows stored as PRESENT/ABSENT + a "[LATE]"-style note because the database refused the real status. */
  savedViaFallback: number;
  /** Students whose attendance could NOT be saved, and why. Empty means everything was saved. */
  failed: AttendanceFailure[];
}

type AdminLike = { from: (table: string) => any };

/**
 * Saves attendance for a class report. Every database result is checked.
 *
 * - Only students enrolled in `classId` are accepted (a browser-supplied id is never trusted);
 *   a user id sent in place of a student-profile id is translated.
 * - Unknown statuses are rejected up front instead of being sent to the database.
 * - One row per student per report (updates the existing row, otherwise inserts).
 */
export async function saveClassAttendance(
  admin: AdminLike,
  args: { classId: string; classReportId: string; records: AttendanceInput[] }
): Promise<AttendanceSaveSummary> {
  const summary: AttendanceSaveSummary = { saved: 0, savedViaFallback: 0, failed: [] };
  const records = (args.records ?? []).filter(Boolean);
  if (records.length === 0) return summary;

  const failAll = (reason: string) => {
    for (const r of records) summary.failed.push({ studentProfileId: r.studentProfileId || '', status: String(r.status ?? ''), reason });
    return summary;
  };

  // The class roster (everyone ever enrolled in THIS class) — also lets us translate user ids.
  const { data: roster, error: rosterErr } = await admin.from('class_students').select('student_id').eq('class_id', args.classId);
  if (rosterErr) return failAll(`the class roster could not be read (${describeAttendanceError(rosterErr)})`);
  const enrolled = new Set<string>((roster ?? []).map((r: any) => r.student_id).filter(Boolean));

  const userToProfile = new Map<string, string>();
  if (enrolled.size > 0) {
    const { data: profiles } = await admin.from('student_profiles').select('id, user_id').in('id', [...enrolled]);
    for (const p of profiles ?? []) if (p?.user_id) userToProfile.set(p.user_id, p.id);
  }

  // Normalise + validate. A later record for the same student replaces an earlier one.
  const accepted = new Map<string, { status: AttendanceStatus; feedback: string | null }>();
  for (const rec of records) {
    const sent = String(rec.studentProfileId ?? '');
    const status = String(rec.status ?? '').toUpperCase();
    if (!sent) {
      summary.failed.push({ studentProfileId: '', status, reason: 'no student was given' });
      continue;
    }
    if (!isAttendanceStatus(status)) {
      summary.failed.push({ studentProfileId: sent, status, reason: `"${status || 'empty'}" is not an attendance status` });
      continue;
    }
    const id = enrolled.has(sent) ? sent : userToProfile.get(sent) ?? sent;
    if (!enrolled.has(id)) {
      summary.failed.push({ studentProfileId: sent, status, reason: 'this student is not enrolled in this class' });
      continue;
    }
    accepted.set(id, { status, feedback: (rec.feedback ?? '').trim() || null });
  }

  const writeRow = async (studentId: string, status: string, feedback: string | null) => {
    const { data: existing, error: findErr } = await admin
      .from('class_attendance')
      .select('id')
      .eq('class_report_id', args.classReportId)
      .eq('student_id', studentId)
      .limit(1);
    if (findErr) return findErr;
    const current = Array.isArray(existing) ? existing[0] : existing;
    if (current?.id) {
      const { error } = await admin.from('class_attendance').update({ status, feedback }).eq('id', current.id);
      return error ?? null;
    }
    const { error } = await admin
      .from('class_attendance')
      .insert({ class_report_id: args.classReportId, student_id: studentId, status, feedback });
    return error ?? null;
  };

  for (const [studentId, rec] of accepted) {
    let error = await writeRow(studentId, rec.status, rec.feedback);

    if (error && isStatusCheckViolation(error) && !ORIGINAL_STATUSES.includes(rec.status)) {
      const legacy = toLegacyRow(rec.status, rec.feedback);
      error = await writeRow(studentId, legacy.status, legacy.feedback);
      if (!error) summary.savedViaFallback += 1;
    }

    if (error) summary.failed.push({ studentProfileId: studentId, status: rec.status, reason: describeAttendanceError(error) });
    else summary.saved += 1;
  }

  if (summary.savedViaFallback > 0) {
    console.warn(
      `[Attendance] ${summary.savedViaFallback} row(s) were stored as PRESENT/ABSENT with a "[STATUS]" note because the ` +
        'class_attendance CHECK constraint does not accept LATE / LEFT_EARLY / EXCUSED yet. ' +
        'Apply docs/proposed-migrations/20261128_class_attendance_status_values.sql to store them natively.'
    );
  }
  return summary;
}

/** One sentence for the coach about students whose attendance did not save. Empty when all saved. */
export function describeAttendanceFailures(
  summary: AttendanceSaveSummary | undefined | null,
  nameOf: (studentProfileId: string) => string | undefined
): string {
  if (!summary || summary.failed.length === 0) return '';
  const parts = summary.failed.slice(0, 5).map((f) => `${nameOf(f.studentProfileId) || 'a student'} (${f.reason})`);
  const more = summary.failed.length > 5 ? ` and ${summary.failed.length - 5} more` : '';
  return `Attendance was NOT saved for: ${parts.join('; ')}${more}.`;
}
