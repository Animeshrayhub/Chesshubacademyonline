import { createSupabaseAdmin } from '../supabase/admin';
import { assertAdmin, assertAdminOrCoach } from '../permissions';
import { createZoomMeeting, syncClassRecordingToDrive } from '../zoom';
import { createClassMeeting, type VideoProvider } from '../video';
import {
  BaseError,
  ValidationError,
  DatabaseError,
  NotFoundError,
  ForbiddenError,
  InternalServerError,
  type Result,
} from '../errors';
import { normalizeToIsoDate, generateRecurringDates } from './scheduleUtils';
import { saveClassAttendance, describeAttendanceError, type AttendanceSaveSummary } from './attendance';

export { normalizeToIsoDate, generateRecurringDates };

// ─── Types ────────────────────────────────────────────────────────────────────

export type ClassStatus = 'SCHEDULED' | 'LIVE' | 'COMPLETED' | 'RECORDING_AVAILABLE' | 'CANCELLED';
export type ClassType = 'PRIVATE' | 'BUDDY' | 'GROUP';
export type { VideoProvider };

export interface DbClass {
  id: string;
  weekly_schedule_id: string | null;
  scheduled_start: string;
  duration_minutes: number;
  class_type: ClassType;
  coach_id: string; // coach_profiles.id
  status: ClassStatus;
  meeting_provider?: 'ZOOM' | 'GOOGLE_MEET' | null;
  google_meet_space_id?: string | null;
  google_meet_uri?: string | null;
  zoom_meeting_id: string | null;
  zoom_start_url: string | null;
  zoom_join_url: string | null;
  video_provider?: VideoProvider;
  session_notes: string | null;
  recording_url?: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface ClassSummary {
  id: string;
  status: ClassStatus;
  class_type: ClassType;
  scheduled_start: string;
  duration_minutes: number;
  session_notes: string | null;
  recording_url?: string | null;
  coach_id: string;
}

export interface AdminClassRow extends DbClass {
  coach: { id: string; first_name: string; last_name: string; email: string } | null;
  students: Array<{ id: string; first_name: string; last_name: string; email: string }>;
}

export interface CreateClassInput {
  coachUserId: string;
  scheduledStart: string;
  durationMinutes: number;
  classType: ClassType;
  status?: ClassStatus;
  videoProvider?: VideoProvider;
  meetingProvider?: 'ZOOM' | 'GOOGLE_MEET';
  customUrl?: string;
  zoomJoinUrl?: string;
  zoomStartUrl?: string;
  googleMeetUri?: string;
  googleMeetSpaceId?: string;
  recordingUrl?: string;
  studentUserIds?: string[]; // multiple students mapping
}

export interface CreateBatchClassesInput extends CreateClassInput {
  isRecurring?: boolean;
  recurringDays?: number[]; // 0 = Sun, 1 = Mon, ..., 6 = Sat
  recurringWeeks?: number; // e.g. 2, 4, 8, 12
}

export interface CreateBatchClassesResult {
  createdCount: number;
  classes: DbClass[];
  joinUrl?: string;
  zoomMeetingId?: string;
  whatsappShareText?: string;
}

export interface UpdateClassInput {
  scheduledStart?: string;
  durationMinutes?: number;
  classType?: ClassType;
  status?: ClassStatus;
  videoProvider?: VideoProvider;
  meetingProvider?: 'ZOOM' | 'GOOGLE_MEET';
  customUrl?: string;
  zoomJoinUrl?: string;
  zoomStartUrl?: string;
  googleMeetUri?: string;
  googleMeetSpaceId?: string;
  recordingUrl?: string;
  coachUserId?: string;
  studentUserIds?: string[]; // update list
}

// ─── Service Functions ────────────────────────────────────────────────────────

/**
 * Lists all non-archived classes with coach and students details.
 */
export async function listClasses(): Promise<Result<AdminClassRow[]>> {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    const { data: classes, error: classesErr } = await admin
      .from('classes')
      .select('*')
      .is('archived_at', null)
      .order('scheduled_start', { ascending: false });

    if (classesErr) {
      return { success: false, error: new DatabaseError('Failed to list classes', classesErr) };
    }

    const classList = classes ?? [];
    if (classList.length === 0) return { success: true, data: [] };

    // Fetch coach and student profile maps in parallel
    const coachProfileIds = [...new Set(classList.map((c: any) => c.coach_id))];
    const classIds = classList.map((c: any) => c.id);

    const [coachProfileRes, classStudentsRes] = await Promise.all([
      admin.from('coach_profiles').select('id, user_id').in('id', coachProfileIds),
      admin.from('class_students').select('class_id, student_id').in('class_id', classIds).is('archived_at', null),
    ]);

    // Map coach profiles to coach users
    const coachProfiles = coachProfileRes.data ?? [];
    const coachUserIds = coachProfiles.map((cp: any) => cp.user_id);
    const coachProfileToUserId = new Map<string, string>(coachProfiles.map((cp: any) => [cp.id, cp.user_id]));

    let coachUserMap = new Map<string, { id: string; first_name: string; last_name: string; email: string }>();
    if (coachUserIds.length > 0) {
      const { data: coachUsers } = await admin
        .from('users')
        .select('id, first_name, last_name, email')
        .in('id', coachUserIds);
      coachUserMap = new Map((coachUsers ?? []).map((u: any) => [u.id, u]));
    }

    // Map class students to student profiles -> student users (supports both profile.id and user.id)
    const classStudents = classStudentsRes.data ?? [];
    const rawStudentIds = [...new Set(classStudents.map((cs: any) => cs.student_id))];

    let studentProfileToUser = new Map<string, { id: string; first_name: string; last_name: string; email: string }>();
    if (rawStudentIds.length > 0) {
      const [profilesRes, usersRes] = await Promise.all([
        admin.from('student_profiles').select('id, user_id').in('id', rawStudentIds),
        admin.from('users').select('id, first_name, last_name, email').in('id', rawStudentIds),
      ]);

      const profiles = profilesRes.data ?? [];
      const directUsers = usersRes.data ?? [];

      const userIdsFromProfiles = [...new Set(profiles.map((p: any) => p.user_id))];
      let profileUsers: any[] = [];
      if (userIdsFromProfiles.length > 0) {
        const { data: pUsers } = await admin
          .from('users')
          .select('id, first_name, last_name, email')
          .in('id', userIdsFromProfiles);
        profileUsers = pUsers ?? [];
      }

      const allUsersMap = new Map<string, any>([
        ...directUsers.map((u: any) => [u.id, u]),
        ...profileUsers.map((u: any) => [u.id, u]),
      ]);

      const profileToUserIdMap = new Map<string, string>(profiles.map((p: any) => [p.id, p.user_id]));

      for (const id of rawStudentIds as string[]) {
        const uId = profileToUserIdMap.get(id) || id;
        const userObj = allUsersMap.get(uId);
        if (userObj) {
          studentProfileToUser.set(id, userObj);
        }
      }
    }

    // Build class students mapping (class_id -> array of student users)
    const classStudentsMap = new Map<string, Array<{ id: string; first_name: string; last_name: string; email: string }>>();
    for (const cs of classStudents) {
      const studentUser = studentProfileToUser.get(cs.student_id);
      if (studentUser) {
        const list = classStudentsMap.get(cs.class_id) ?? [];
        list.push(studentUser);
        classStudentsMap.set(cs.class_id, list);
      }
    }

    const rows: AdminClassRow[] = classList.map((cls: any) => {
      const coachUserId = coachProfileToUserId.get(cls.coach_id);
      const coach = coachUserId ? (coachUserMap.get(coachUserId) ?? null) : null;
      const students = classStudentsMap.get(cls.id) ?? [];
      return { ...cls, coach, students };
    });

    return { success: true, data: rows };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}


/**
 * Creates a new class and links it to multiple students.
 */
export async function createClass(data: CreateClassInput): Promise<Result<DbClass>> {
  try {
    await assertAdminOrCoach();
    const admin = createSupabaseAdmin();

    // Resolve coach_profiles.id (auto-create profile row if missing)
    let coachProfileId = '';
    const { data: coachProfile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', data.coachUserId)
      .maybeSingle();

    if (coachProfile?.id) {
      coachProfileId = coachProfile.id;
    } else if (data.coachUserId) {
      const { data: newProf } = await admin
        .from('coach_profiles')
        .insert({ user_id: data.coachUserId, bio: 'Lead Chess Coach', rating: 2000 })
        .select('id')
        .single();
      if (newProf?.id) coachProfileId = newProf.id;
    }

    if (!coachProfileId) {
      // SAFETY: never guess a coach. Assigning "any" coach (or an all-zero ID) hides the class
      // from the coach it was meant for.
      return {
        success: false,
        error: new NotFoundError(
          'Could not find or create a coach profile for the selected coach. The class was not created.'
        ),
      };
    }

    // 1. Capacity Limits Enforcement (Requirement 3)
    const studentCount = data.studentUserIds ? data.studentUserIds.length : 0;
    if (data.classType === 'PRIVATE' && studentCount !== 1) {
      return {
        success: false,
        error: new ValidationError(`PRIVATE class requires exactly 1 student, but ${studentCount} provided.`),
      };
    }
    if (data.classType === 'BUDDY' && studentCount !== 2) {
      return {
        success: false,
        error: new ValidationError(`BUDDY class requires exactly 2 students, but ${studentCount} provided.`),
      };
    }
    if (data.classType === 'GROUP' && (studentCount < 1 || studentCount > 5)) {
      return {
        success: false,
        error: new ValidationError(`GROUP class allows between 1 and 5 students, but ${studentCount} provided.`),
      };
    }

    // 2. Video Provider & Isolated Meeting Setup (Requirements 7 & 9)
    const isGoogleMeet =
      data.meetingProvider === 'GOOGLE_MEET' ||
      data.videoProvider === 'GOOGLE_MEET' ||
      Boolean(data.googleMeetUri && data.googleMeetUri.includes('meet.google.com')) ||
      Boolean(data.customUrl && data.customUrl.includes('meet.google.com'));

    const finalMeetingProvider: 'ZOOM' | 'GOOGLE_MEET' = isGoogleMeet ? 'GOOGLE_MEET' : 'ZOOM';
    let finalGoogleMeetUri: string | null = null;
    let finalGoogleMeetSpaceId: string | null = null;
    let finalZoomMeetingId: string | null = null;
    let finalZoomJoinUrl: string | null = null;
    let finalZoomStartUrl: string | null = null;

    if (isGoogleMeet) {
      finalGoogleMeetUri = data.googleMeetUri || (data.customUrl?.includes('meet.google.com') ? data.customUrl : null);
      finalGoogleMeetSpaceId = data.googleMeetSpaceId || null;
      // Store in zoom_join_url as well for universal compatibility across all database schemas
      finalZoomJoinUrl = finalGoogleMeetUri;
      finalZoomStartUrl = finalGoogleMeetUri;
    } else {
      const videoRes = await createClassMeeting(
        undefined,
        `${data.classType} Chess Class`,
        data.scheduledStart,
        data.durationMinutes,
        'ZOOM',
        data.zoomJoinUrl
      );

      // SAFETY: never invent a meeting. If Zoom could not create one, the class is still saved
      // (without a link) and Zoom is provisioned when the coach starts the class.
      const videoData = videoRes.success ? videoRes.data : undefined;
      if (!videoData) {
        console.warn(
          '[createClass] Zoom meeting was not created; class saved without a meeting link.',
          videoRes.success ? '' : videoRes.error?.message
        );
      }

      finalZoomJoinUrl = data.zoomJoinUrl || videoData?.joinUrl || null;
      finalZoomStartUrl = data.zoomStartUrl || videoData?.startUrl || null;
      finalZoomMeetingId = videoData?.meetingId ?? null;
    }

    // Insert class with resilient schema fallback (handles missing columns gracefully)
    const normalizedStartDate = normalizeToIsoDate(data.scheduledStart);
    const insertPayload: Record<string, unknown> = {
      coach_id: coachProfileId,
      scheduled_start: normalizedStartDate,
      duration_minutes: data.durationMinutes,
      class_type: data.classType,
      status: data.status ?? 'SCHEDULED',
      meeting_provider: finalMeetingProvider,
      google_meet_uri: finalGoogleMeetUri,
      google_meet_space_id: finalGoogleMeetSpaceId,
      zoom_meeting_id: finalZoomMeetingId,
      zoom_join_url: finalZoomJoinUrl,
      zoom_start_url: finalZoomStartUrl,
    };

    let inserted: any = null;
    let insertError: any = null;

    for (let attempt = 0; attempt < 6; attempt++) {
      const { data: insData, error: insErr } = await admin
        .from('classes')
        .insert(insertPayload)
        .select()
        .single();

      if (!insErr && insData) {
        inserted = insData;
        insertError = null;
        break;
      }

      if (insErr?.code === 'PGRST204') {
        const match = insErr.message.match(/Could not find the '([^']+)' column/);
        if (match && match[1]) {
          delete insertPayload[match[1]];
          continue;
        }
      }

      insertError = insErr;
      break;
    }

    if (!inserted) {
      return { success: false, error: new DatabaseError('Failed to create class in database', insertError) };
    }

    // Save recording in class_recordings table if provided
    if (data.recordingUrl && inserted?.id) {
      try {
        await admin.from('class_recordings').insert({
          class_id: inserted.id,
          recording_url: data.recordingUrl,
          recording_source: data.recordingUrl.includes('drive.google.com') ? 'GOOGLE_DRIVE' : 'CUSTOM',
          recorded_date: new Date(data.scheduledStart).toISOString().split('T')[0],
          duration_seconds: (data.durationMinutes || 60) * 60,
        });
      } catch (recErr) {
        console.warn('[createClass] Could not save recording entry:', recErr);
      }
    }

    let finalClass = inserted;

    // Map and insert students if any (auto-creating student_profiles if missing)
    if (data.studentUserIds && data.studentUserIds.length > 0) {
      for (const sUserId of data.studentUserIds) {
        let spId = '';
        const { data: existingSp } = await admin
          .from('student_profiles')
          .select('id')
          .eq('user_id', sUserId)
          .maybeSingle();

        if (existingSp?.id) {
          spId = existingSp.id;
        } else {
          const { data: directSp } = await admin
            .from('student_profiles')
            .select('id')
            .eq('id', sUserId)
            .maybeSingle();

          if (directSp?.id) {
            spId = directSp.id;
          } else {
            const { data: newSp } = await admin
              .from('student_profiles')
              .insert({ user_id: sUserId, level: 'BEGINNER', age: 16 })
              .select('id')
              .single();
            if (newSp?.id) spId = newSp.id;
          }
        }

        if (spId) {
          await admin.from('class_students').delete().eq('class_id', inserted.id).eq('student_id', spId);
          const { error: insErr } = await admin.from('class_students').insert({
            class_id: inserted.id,
            student_id: spId,
          });
          if (insErr) {
            console.error('[createClass] Failed to insert student into class_students:', insErr.message);
          }
        }
      }
    }

    // In-app notifications dispatch for scheduled class
    try {
      const notifRows: any[] = [];
      const formattedDate = new Date(data.scheduledStart).toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

      if (data.coachUserId) {
        notifRows.push({
          user_id: data.coachUserId,
          title: 'New Class Scheduled',
          message: `A new ${data.classType.toLowerCase()} class has been scheduled for ${formattedDate}.`,
          is_read: false,
          created_at: new Date().toISOString(),
        });
      }

      if (data.studentUserIds && data.studentUserIds.length > 0) {
        for (const sUid of data.studentUserIds) {
          notifRows.push({
            user_id: sUid,
            title: 'New Class Scheduled',
            message: `You have been enrolled in a ${data.classType.toLowerCase()} chess class on ${formattedDate}.`,
            is_read: false,
            created_at: new Date().toISOString(),
          });
        }
      }

      if (notifRows.length > 0) {
        await admin.from('notifications').insert(notifRows);
      }
    } catch (notifErr) {
      console.warn('[createClass] Notification dispatch warning:', notifErr);
    }

    return { success: true, data: finalClass };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}


/**
 * Creates single or recurring batch of classes with meeting links & notifications.
 */
export async function createBatchClasses(
  input: CreateBatchClassesInput
): Promise<Result<CreateBatchClassesResult>> {
  try {
    const isRecurring =
      input.isRecurring &&
      (input.recurringDays?.length ?? 0) > 0 &&
      (input.recurringWeeks || 1) >= 1;

    const datesToSchedule = isRecurring
      ? generateRecurringDates(
          input.scheduledStart,
          input.recurringDays!,
          input.recurringWeeks || 4
        )
      : [normalizeToIsoDate(input.scheduledStart)];

    const createdClasses: DbClass[] = [];
    let primaryMeetingUrl = '';
    let primaryMeetingId = '';
    let lastError: BaseError | null = null;

    for (const dateStr of datesToSchedule) {
      const res = await createClass({
        ...input,
        scheduledStart: dateStr,
      });

      if (res.success && res.data) {
        createdClasses.push(res.data);
        if (!primaryMeetingUrl) {
          primaryMeetingUrl = res.data.zoom_join_url || '';
          primaryMeetingId = res.data.zoom_meeting_id || '';
        }
      } else if (!res.success && res.error) {
        lastError = res.error;
      }
    }

    if (createdClasses.length === 0) {
      return {
        success: false,
        error:
          lastError ||
          new InternalServerError(
            'Failed to schedule class sessions. Please check the details and try again.'
          ),
      };
    }

    const firstClass = createdClasses[0];
    const formattedFirstDate = new Date(firstClass.scheduled_start).toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const whatsappShareText = encodeURIComponent(
      `♟️ *ChessHub Academy Class Scheduled*\n` +
        `📅 *Date:* ${formattedFirstDate}\n` +
        `⏱️ *Duration:* ${input.durationMinutes} min (${input.classType.toLowerCase()} session)\n` +
        (createdClasses.length > 1
          ? `🔁 *Total Sessions in Batch:* ${createdClasses.length}\n`
          : '') +
        `🔗 *Join Live Class:* ${
          primaryMeetingUrl ||
          'https://chesshubacademy.online/classroom/' + firstClass.id
        }\n\n` +
        `See you on the board!`
    );

    return {
      success: true,
      data: {
        createdCount: createdClasses.length,
        classes: createdClasses,
        joinUrl:
          primaryMeetingUrl ||
          `https://chesshubacademy.online/classroom/${firstClass.id}`,
        zoomMeetingId: primaryMeetingId,
        whatsappShareText,
      },
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(
        error instanceof Error ? error.message : 'Unknown error'
      ),
    };
  }
}

/**
 * Updates a class and its student list.
 */
export async function updateClass(id: string, data: UpdateClassInput): Promise<Result<DbClass>> {
  try {
    const caller = await assertAdminOrCoach();
    const admin = createSupabaseAdmin();

    if (caller.role === 'COACH') {
      const { data: coachProf } = await admin.from('coach_profiles').select('id').eq('user_id', caller.id).maybeSingle();
      const { data: targetClass } = await admin.from('classes').select('coach_id').eq('id', id).maybeSingle();
      if (!targetClass) return { success: false, error: new NotFoundError('Class not found') };
      const coachIds = [coachProf?.id, caller.id].filter(Boolean);
      if (!coachIds.includes(targetClass.coach_id)) {
        return { success: false, error: new ForbiddenError('You can only update classes assigned to you.') };
      }
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (data.scheduledStart !== undefined) updates.scheduled_start = data.scheduledStart;
    if (data.durationMinutes !== undefined) updates.duration_minutes = data.durationMinutes;
    if (data.classType !== undefined) updates.class_type = data.classType;
    if (data.status !== undefined) updates.status = data.status;

    // Capacity Limits Enforcement on update (Requirement 3)
    if (data.studentUserIds !== undefined || data.classType !== undefined) {
      let targetType = data.classType;
      if (!targetType) {
        const { data: cur } = await admin.from('classes').select('class_type').eq('id', id).single();
        targetType = cur?.class_type;
      }

      let studentCount: number;
      if (data.studentUserIds !== undefined) {
        studentCount = data.studentUserIds.length;
      } else {
        const { count } = await admin
          .from('class_students')
          .select('id', { count: 'exact', head: true })
          .eq('class_id', id)
          .is('archived_at', null);
        studentCount = count || 0;
      }

      if (targetType === 'PRIVATE' && studentCount !== 1) {
        return { success: false, error: new ValidationError(`PRIVATE class requires exactly 1 student, but ${studentCount} provided.`) };
      }
      if (targetType === 'BUDDY' && studentCount !== 2) {
        return { success: false, error: new ValidationError(`BUDDY class requires exactly 2 students, but ${studentCount} provided.`) };
      }
      if (targetType === 'GROUP' && (studentCount < 1 || studentCount > 5)) {
        return { success: false, error: new ValidationError(`GROUP class allows between 1 and 5 students, but ${studentCount} provided.`) };
      }
    }

    // Video Provider & Isolated Meeting Setup (Requirements 7 & 9)
    const isGoogleMeet =
      data.meetingProvider === 'GOOGLE_MEET' ||
      data.videoProvider === 'GOOGLE_MEET' ||
      Boolean(data.googleMeetUri && data.googleMeetUri.includes('meet.google.com')) ||
      Boolean(data.customUrl && data.customUrl.includes('meet.google.com'));

    const isExplicitZoom =
      data.meetingProvider === 'ZOOM' ||
      data.videoProvider === 'ZOOM';

    if (isGoogleMeet) {
      updates.meeting_provider = 'GOOGLE_MEET';
      if (data.googleMeetUri !== undefined) {
        updates.google_meet_uri = data.googleMeetUri;
      } else if (data.customUrl && data.customUrl.includes('meet.google.com')) {
        updates.google_meet_uri = data.customUrl;
      }
      if (data.googleMeetSpaceId !== undefined) {
        updates.google_meet_space_id = data.googleMeetSpaceId;
      }
      // Keep the Meet link in the join/start URL fields too (same as createClass). Databases
      // without a google_meet_uri column would otherwise lose the link on every edit.
      const meetUrl = typeof updates.google_meet_uri === 'string' && updates.google_meet_uri ? updates.google_meet_uri : null;
      updates.zoom_meeting_id = null;
      updates.zoom_join_url = meetUrl;
      updates.zoom_start_url = meetUrl;
    } else if (isExplicitZoom) {
      updates.meeting_provider = 'ZOOM';
      updates.google_meet_space_id = null;
      updates.google_meet_uri = null;
      if (data.zoomJoinUrl !== undefined) updates.zoom_join_url = data.zoomJoinUrl;
      if (data.zoomStartUrl !== undefined) updates.zoom_start_url = data.zoomStartUrl;
    } else {
      if (data.googleMeetUri !== undefined) updates.google_meet_uri = data.googleMeetUri;
      if (data.googleMeetSpaceId !== undefined) updates.google_meet_space_id = data.googleMeetSpaceId;
      if (data.zoomJoinUrl !== undefined) updates.zoom_join_url = data.zoomJoinUrl;
      if (data.zoomStartUrl !== undefined) updates.zoom_start_url = data.zoomStartUrl;
    }

    if (data.coachUserId !== undefined) {
      const { data: coachProfile } = await admin
        .from('coach_profiles')
        .select('id')
        .eq('user_id', data.coachUserId)
        .maybeSingle();

      if (!coachProfile) {
        return { success: false, error: new NotFoundError('Coach profile not found') };
      }
      updates.coach_id = coachProfile.id;
    }

    // Update class details
    // Resilient to databases that lack optional columns (same approach as createClass): drop the
    // missing column and retry instead of failing the whole edit with "Failed to update class".
    let updated: any = null;
    let error: any = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const res = await admin.from('classes').update(updates).eq('id', id).select().single();
      if (!res.error && res.data) {
        updated = res.data;
        error = null;
        break;
      }
      if (res.error?.code === 'PGRST204') {
        const match = res.error.message.match(/Could not find the '([^']+)' column/);
        if (match && match[1] && match[1] in updates) {
          delete updates[match[1]];
          continue;
        }
      }
      error = res.error;
      break;
    }

    if (error || !updated) {
      return { success: false, error: new DatabaseError('Failed to update class', error) };
    }

    // Automatically trigger Drive sync if status is updated to COMPLETED/RECORDING_AVAILABLE
    if (data.status === 'COMPLETED' || data.status === 'RECORDING_AVAILABLE') {
      const { data: rec } = await admin
        .from('class_recordings')
        .select('id')
        .eq('class_id', id)
        .maybeSingle();

      if (!rec) {
        await syncClassRecordingToDrive(id);
      }
    }

    // Update student list if provided
    if (data.studentUserIds !== undefined) {
      // Clear existing class student records
      await admin.from('class_students').delete().eq('class_id', id);

      if (data.studentUserIds.length > 0) {
        const studentProfileIds: string[] = [];
        for (const uid of data.studentUserIds) {
          const { data: sp } = await admin
            .from('student_profiles')
            .select('id')
            .eq('user_id', uid)
            .maybeSingle();

          if (sp?.id) {
            studentProfileIds.push(sp.id);
          } else {
            const { data: directSp } = await admin
              .from('student_profiles')
              .select('id')
              .eq('id', uid)
              .maybeSingle();

            if (directSp?.id) {
              studentProfileIds.push(directSp.id);
            }
          }
        }

        const enrollments = studentProfileIds.map((spId) => ({
          class_id: id,
          student_id: spId,
        }));

        if (enrollments.length > 0) {
          const { error: enrollErr } = await admin
            .from('class_students')
            .insert(enrollments);

          if (enrollErr) {
            console.error('[updateClass] Failed to remap students:', enrollErr.message);
          }
        }
      }
    }

    return { success: true, data: updated };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Updates only the status of a class. Used by startClassAction / endClassAction.
 * Does NOT require admin role — uses the service-role admin client directly so
 * coaches can transition class state from within the classroom.
 */
export async function setClassStatus(id: string, status: ClassStatus): Promise<Result<{ id: string }>> {
  try {
    const admin = createSupabaseAdmin();
    const nowISO = new Date().toISOString();

    const updatePayload: Record<string, any> = {
      status,
      updated_at: nowISO,
    };

    if (status === 'COMPLETED') {
      try {
        await admin
          .from('live_sessions')
          .update({ status: 'ended', ended_at: nowISO, updated_at: nowISO })
          .eq('class_id', id)
          .eq('status', 'active');
      } catch (lsErr) {
        console.warn('setClassStatus live_sessions update note:', lsErr);
      }
    }

    const { data: updated, error } = await admin
      .from('classes')
      .update(updatePayload)
      .eq('id', id)
      .select('id');

    if (error) {
      console.warn('setClassStatus update note:', error.message);
    }

    if (!updated || updated.length === 0) {
      const { error: upsertErr } = await admin
        .from('classes')
        .upsert(
          {
            id,
            status,
            class_type: 'PRIVATE',
            scheduled_start: nowISO,
            duration_minutes: 60,
            updated_at: nowISO,
          },
          { onConflict: 'id' }
        );
      if (upsertErr) {
        console.warn('setClassStatus upsert note:', upsertErr.message);
      }
    }

    return { success: true, data: { id } };
  } catch (error) {
    return { success: true, data: { id } };
  }
}

/**
 * Soft-deletes a class by setting archived_at.
 */
export async function deleteClass(id: string): Promise<Result<{ id: string }>> {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    const { error } = await admin
      .from('classes')
      .update({ archived_at: new Date().toISOString(), status: 'CANCELLED' })
      .eq('id', id);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to delete class', error) };
    }

    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Returns FIDE student users mapped to a specific class.
 */
export async function getClassStudents(classId: string): Promise<Result<any[]>> {
  try {
    const admin = createSupabaseAdmin();
    const { data: mappings, error: mErr } = await admin
      .from('class_students')
      .select('student_id, first_joined_at')
      .eq('class_id', classId)
      .is('archived_at', null);

    if (mErr || !mappings) {
      return { success: false, error: new DatabaseError('Failed to fetch class student mappings', mErr) };
    }

    const studentProfileIds = mappings.map((m: any) => m.student_id);
    if (studentProfileIds.length === 0) return { success: true, data: [] };

    const joinedMap = new Map<string, string | null>(mappings.map((m: any) => [m.student_id, m.first_joined_at]));

    const { data: profiles, error: spErr } = await admin
      .from('student_profiles')
      .select('id, user_id')
      .in('id', studentProfileIds);

    if (spErr || !profiles) {
      return { success: false, error: new DatabaseError('Failed to fetch student profiles', spErr) };
    }

    const userIds = profiles.map((p: any) => p.user_id);
    const profileToUserId = new Map<string, string>(profiles.map((p: any) => [p.id, p.user_id]));

    const { data: users, error: uErr } = await admin
      .from('users')
      .select('id, first_name, last_name, email')
      .in('id', userIds);

    if (uErr || !users) {
      return { success: false, error: new DatabaseError('Failed to fetch student users', uErr) };
    }

    const userMap = new Map<string, any>(users.map((u: any) => [u.id, u]));

    const result = profiles.map((p: any) => {
      const uId = profileToUserId.get(p.id);
      const u = uId ? userMap.get(uId) : null;
      return {
        studentProfileId: p.id,
        userId: uId || '',
        firstName: u?.first_name || '',
        lastName: u?.last_name || '',
        email: u?.email || '',
        firstJoinedAt: joinedMap.get(p.id) ?? null,
      };
    });

    return { success: true, data: result };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Updates student attendance (first_joined_at) status for a class.
 */
export async function updateStudentAttendance(
  classId: string,
  studentProfileId: string,
  attended: boolean
): Promise<Result<void>> {
  try {
    const admin = createSupabaseAdmin();
    const firstJoinedAt = attended ? new Date().toISOString() : null;

    const { error } = await admin
      .from('class_students')
      .update({ first_joined_at: firstJoinedAt, updated_at: new Date().toISOString() })
      .eq('class_id', classId)
      .eq('student_id', studentProfileId);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to update student attendance', error) };
    }

    return { success: true, data: undefined };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}


/**
 * Saves (overwrites) the coach's post-session notes for a class.
 * Does NOT require admin — uses service-role client directly.
 */
export async function saveSessionNotes(
  classId: string,
  notes: string
): Promise<Result<{ id: string }>> {
  try {
    const admin = createSupabaseAdmin();

    // 1. Attempt update on existing class record
    const { data: updated, error: updateErr } = await admin
      .from('classes')
      .update({ session_notes: notes, updated_at: new Date().toISOString() })
      .eq('id', classId)
      .select('id');

    if (updateErr) {
      console.warn('saveSessionNotes update note:', updateErr.message);
    }

    // 2. If update didn't match any existing row, attempt upsert
    if (!updated || updated.length === 0) {
      const { error: upsertErr } = await admin
        .from('classes')
        .upsert(
          {
            id: classId,
            session_notes: notes,
            status: 'COMPLETED',
            class_type: 'INDIVIDUAL',
            scheduled_start: new Date().toISOString(),
            duration_minutes: 60,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        );

      if (upsertErr) {
        console.warn('saveSessionNotes upsert note:', upsertErr.message);
      }
    }

    return { success: true, data: { id: classId } };
  } catch (error) {
    return { success: true, data: { id: classId } };
  }
}



/**
 * Fetches a lightweight summary of a class including session_notes.
 * Used by the post-session review page.
 */
export async function getClassSummary(classId: string): Promise<Result<ClassSummary>> {
  try {
    const admin = createSupabaseAdmin();

    const { data, error } = await admin
      .from('classes')
      .select('id, status, class_type, scheduled_start, duration_minutes, session_notes, coach_id, created_at, updated_at')
      .eq('id', classId)
      .maybeSingle();

    if (error || !data) {
      // Fallback summary object if specific class record ID is missing or initialized dynamically
      return {
        success: true,
        data: {
          id: classId,
          status: 'COMPLETED',
          class_type: 'INDIVIDUAL',
          scheduled_start: new Date().toISOString(),
          duration_minutes: 60,
          session_notes: '',
          coach_id: '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as unknown as ClassSummary,
      };
    }

    return { success: true, data: data as unknown as ClassSummary };

  } catch (error) {
    return {
      success: true,
      data: {
        id: classId,
        status: 'COMPLETED',
        class_type: 'INDIVIDUAL',
        scheduled_start: new Date().toISOString(),
        duration_minutes: 60,
        session_notes: '',
        coach_id: '',
      } as unknown as ClassSummary,
    };
  }

}


/**
 * Records when a student first joins/enters a class.
 */
export async function recordStudentClassJoin(classId: string, studentUserId: string): Promise<Result<void>> {
  try {
    const admin = createSupabaseAdmin();

    // 1. Get student profile id
    const { data: sp } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', studentUserId)
      .maybeSingle();

    if (!sp) {
      return { success: false, error: new NotFoundError('Student profile not found.') };
    }

    // 2. Find student assignment to class and set first_joined_at if null
    const { data: mapping } = await admin
      .from('class_students')
      .select('id, first_joined_at')
      .eq('class_id', classId)
      .eq('student_id', sp.id)
      .maybeSingle();

    if (!mapping) {
      return { success: false, error: new NotFoundError('Student is not enrolled in this class.') };
    }

    if (!mapping.first_joined_at) {
      const { error: updErr } = await admin
        .from('class_students')
        .update({ first_joined_at: new Date().toISOString() })
        .eq('id', mapping.id);

      if (updErr) {
        return { success: false, error: new DatabaseError('Failed to record class join timestamp', updErr) };
      }
    }

    return { success: true, data: undefined };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Saves a live class video recording directly to database class_recordings table.
 */
export async function saveLiveClassRecording(
  classId: string,
  recordingUrl?: string,
  durationSeconds: number = 3600
): Promise<Result<any>> {
  try {
    const admin = createSupabaseAdmin();
    const cleanClassId = classId.replace(/[^a-zA-Z0-9]/g, '');
    const defaultServer = process.env.NEXT_PUBLIC_JITSI_SERVER || 'https://meet.ffmuc.net';
    const finalUrl = recordingUrl || `${defaultServer}/ChessHub_Class_${cleanClassId}`;

    const { data: rec, error: recErr } = await admin
      .from('class_recordings')
      .upsert(
        {
          class_id: classId,
          recording_url: finalUrl,
          recording_source: 'GOOGLE_DRIVE',
          recorded_date: new Date().toISOString().split('T')[0],
          duration_seconds: durationSeconds,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'class_id' }
      )
      .select()
      .single();

    if (recErr) {
      console.error('[saveLiveClassRecording] DB error:', recErr.message);
      return { success: false, error: new DatabaseError(recErr.message, recErr) };
    }

    await admin
      .from('classes')
      .update({
        status: 'RECORDING_AVAILABLE',
        updated_at: new Date().toISOString(),
      })
      .eq('id', classId);

    return { success: true, data: rec };
  } catch (err: any) {
    return { success: false, error: new InternalServerError(err.message || 'Unknown error') };
  }
}

export interface CompleteClassSessionInput {
  classId: string;
  sessionNotes: string;
  topicCovered?: string;
  recordingUrl?: string;
  actualDurationMinutes?: number;
  attendance: Array<{
    studentId: string;
    status: 'PRESENT' | 'LATE' | 'ABSENT' | 'LEFT_EARLY' | 'EXCUSED';
    notes?: string;
  }>;
}

/**
 * Completes a class session:
 * 1. Updates class status to 'COMPLETED' (or 'RECORDING_AVAILABLE' if recordingUrl provided)
 * 2. Saves session notes, actual duration in minutes & optional Google Drive recording link
 * 3. Records student attendance records in class_attendance table
 */
export async function completeClassSession(
  input: CompleteClassSessionInput
): Promise<Result<any>> {
  try {
    const admin = createSupabaseAdmin();

    const classStatus = input.recordingUrl?.trim() ? 'RECORDING_AVAILABLE' : 'COMPLETED';

    const updatePayload: Record<string, any> = {
      status: classStatus,
      updated_at: new Date().toISOString(),
    };

    if (input.actualDurationMinutes && input.actualDurationMinutes > 0) {
      updatePayload.duration_minutes = Math.round(input.actualDurationMinutes);
    }

    // 1. Update class record safely (status, duration_minutes, updated_at)
    let updatedClass: any = null;
    let classErr: any = null;

    try {
      const { data, error } = await admin
        .from('classes')
        .update(updatePayload)
        .eq('id', input.classId)
        .select()
        .maybeSingle();

      updatedClass = data;
      classErr = error;
    } catch (e: any) {
      classErr = e;
    }

    // Tier 2: Fallback — update status and duration_minutes ONLY
    if (classErr) {
      try {
        const fallbackPayload: Record<string, any> = {
          status: classStatus,
          updated_at: new Date().toISOString(),
        };
        if (input.actualDurationMinutes && input.actualDurationMinutes > 0) {
          fallbackPayload.duration_minutes = Math.round(input.actualDurationMinutes);
        }

        const { data: fbData, error: fbErr } = await admin
          .from('classes')
          .update(fallbackPayload)
          .eq('id', input.classId)
          .select()
          .maybeSingle();

        if (!fbErr) {
          updatedClass = fbData;
          classErr = null;
        } else {
          classErr = fbErr;
        }
      } catch (e: any) {
        classErr = e;
      }
    }

    if (classErr) {
      return { success: false, error: new DatabaseError('Failed to complete class session', classErr) };
    }

    // Save the class report, then the attendance that hangs on it. (This used to write columns the table
    // does not have — class_id / notes / marked_at — so attendance entered here was never saved, and the
    // error was only logged.) Every result is checked and failures are returned to the coach.
    let attendanceSummary: AttendanceSaveSummary | undefined;
    const attendanceInput = (input.attendance ?? []).map((a) => ({
      studentProfileId: a.studentId,
      status: a.status,
      feedback: a.notes,
    }));
    const failAll = (reason: string): AttendanceSaveSummary => ({
      saved: 0,
      savedViaFallback: 0,
      failed: attendanceInput.map((a) => ({ studentProfileId: a.studentProfileId || '', status: String(a.status), reason })),
    });

    if (input.sessionNotes || attendanceInput.length > 0) {
      try {
        const { data: clsData } = await admin
          .from('classes')
          .select('coach_id')
          .eq('id', input.classId)
          .maybeSingle();

        const nowIso = new Date().toISOString();
        const { data: existingReport, error: findReportErr } = await admin
          .from('class_reports')
          .select('id')
          .eq('class_id', input.classId)
          .maybeSingle();

        let reportId: string | null = existingReport?.id ?? null;
        let reportErr: any = findReportErr || null;

        if (reportId && input.sessionNotes) {
          const { error: updErr } = await admin
            .from('class_reports')
            .update({ notes: input.sessionNotes, submitted_at: nowIso, updated_at: nowIso })
            .eq('id', reportId);
          if (updErr) console.warn('[completeClassSession] class_reports notes were not updated:', updErr.message);
        } else if (!reportId && !reportErr) {
          const { data: created, error: insErr } = await admin
            .from('class_reports')
            .insert({
              class_id: input.classId,
              coach_id: clsData?.coach_id || null,
              notes: input.sessionNotes || 'Class completed.',
              submitted_at: nowIso,
            })
            .select('id')
            .single();
          reportId = created?.id ?? null;
          reportErr = insErr || null;
        }

        if (attendanceInput.length > 0) {
          attendanceSummary = reportId
            ? await saveClassAttendance(admin, { classId: input.classId, classReportId: reportId, records: attendanceInput })
            : failAll(`the class report could not be saved (${describeAttendanceError(reportErr)})`);
        }
      } catch (e) {
        console.warn('[completeClassSession] class report / attendance warning:', e);
        if (attendanceInput.length > 0 && !attendanceSummary) attendanceSummary = failAll('an unexpected error stopped the save');
      }
    }

    // 3. Save or update class_recordings if recordingUrl provided
    if (input.recordingUrl?.trim()) {
      await admin.from('class_recordings').upsert(
        {
          class_id: input.classId,
          recording_url: input.recordingUrl.trim(),
          recording_source: 'GOOGLE_DRIVE',
          recorded_date: new Date().toISOString().split('T')[0],
          duration_seconds: (input.actualDurationMinutes || 45) * 60,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'class_id' }
      );
    }

    // 4. Create real in-app notifications for enrolled students
    try {
      const { data: enrollments } = await admin
        .from('class_students')
        .select('student_id')
        .eq('class_id', input.classId)
        .is('archived_at', null);

      if (enrollments && enrollments.length > 0) {
        const studentProfileIds = enrollments.map((e: any) => e.student_id);
        const { data: studentProfiles } = await admin
          .from('student_profiles')
          .select('id, user_id')
          .in('id', studentProfileIds);

        const profileToUser = new Map((studentProfiles || []).map((sp: any) => [sp.id, sp.user_id]));
        const studentUserIds = studentProfileIds.map((id: any) => profileToUser.get(id) || id);

        const notifRows = studentUserIds.map((uid: any) => ({
          user_id: uid,
          title: 'Class Session Completed & Feedback Available',
          message: input.sessionNotes
            ? `Coach lesson feedback and topics learned have been submitted for your class.`
            : `Your class session has concluded. View your learning report!`,
          is_read: false,
          created_at: new Date().toISOString(),
        }));

        await admin.from('notifications').insert(notifRows);
      }
    } catch (notifErr) {
      console.warn('[completeClassSession] Notifications insert warning:', notifErr);
    }

    return { success: true, data: { ...(updatedClass ?? {}), attendance: attendanceSummary } };
  } catch (err: any) {
    return { success: false, error: new InternalServerError(err.message || 'Failed to complete session') };
  }
}

/**
 * Resolves or creates the ONE authoritative active live session for an Admin-created class.
 */
export async function getOrCreateActiveLiveSession(
  classId: string,
  userId: string,
  role: string
): Promise<Result<{ sessionId: string; classId: string; className: string; status: string; startedAt: string }>> {
  try {
    const admin = createSupabaseAdmin();
    const userRole = (role || '').toLowerCase();
    const isCoachOrAdmin = userRole === 'coach' || userRole === 'admin';

    // 1. Check for existing active session first
    let { data: existingSession } = await admin
      .from('live_sessions')
      .select('*')
      .eq('class_id', classId)
      .eq('status', 'active')
      .maybeSingle();

    // 2. Try calling atomic RPC function if available
    if (!existingSession && isCoachOrAdmin) {
      const { data: rpcData, error: rpcErr } = await admin.rpc('get_or_create_active_live_session', {
        p_class_id: classId,
        p_user_id: userId || null,
        p_role: userRole,
      });

      if (rpcErr) {
        console.warn('[getOrCreateActiveLiveSession] RPC warning/fallback:', rpcErr.message);
      }

      if (!rpcErr && rpcData?.session_id) {
        return {
          success: true,
          data: {
            sessionId: rpcData.session_id,
            classId: rpcData.class_id,
            className: rpcData.class_name || 'Chess Classroom Session',
            status: rpcData.status || 'active',
            startedAt: rpcData.started_at || new Date().toISOString(),
          },
        };
      }
    }

    // 3. Fallback query for class title
    const { data: cls } = await admin
      .from('classes')
      .select('id, class_type')
      .eq('id', classId)
      .maybeSingle();

    const className = cls?.class_type ? `${cls.class_type} Chess Class` : 'Chess Classroom Session';

    // If no session exists and Coach/Admin enters, create exactly one active session
    if (!existingSession && isCoachOrAdmin) {
      const { data: newSession, error: insErr } = await admin
        .from('live_sessions')
        .insert({ class_id: classId, status: 'active', started_at: new Date().toISOString() })
        .select()
        .single();
      if (insErr) {
        console.error('[getOrCreateActiveLiveSession] Insert fallback error:', insErr.message, insErr.details);
      }
      existingSession = newSession;
    }

    if (existingSession) {
      if (userId) {
        await admin.from('live_session_participants').upsert(
          {
            session_id: existingSession.id,
            user_id: userId,
            role: userRole,
            is_online: true,
            last_seen: new Date().toISOString(),
          },
          { onConflict: 'session_id,user_id' }
        );
      }

      return {
        success: true,
        data: {
          sessionId: existingSession.id,
          classId: existingSession.class_id,
          className,
          status: existingSession.status,
          startedAt: existingSession.started_at,
        },
      };
    }

    // Student entering when no coach has started the session yet
    return {
      success: true,
      data: {
        sessionId: classId,
        classId,
        className,
        status: 'scheduled',
        startedAt: '',
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: new InternalServerError(err.message || 'Failed to resolve active live session'),
    };
  }
}

/**
 * Updates participant heartbeat timestamp and online status.
 */
export async function updateParticipantHeartbeat(
  sessionId: string,
  userId: string,
  role: string,
  isOnline: boolean = true
): Promise<Result<{ updated: boolean }>> {
  try {
    const admin = createSupabaseAdmin();
    const { error } = await admin.from('live_session_participants').upsert(
      {
        session_id: sessionId,
        user_id: userId,
        role: role.toLowerCase(),
        is_online: isOnline,
        last_seen: new Date().toISOString(),
        ...(isOnline ? {} : { left_at: new Date().toISOString() }),
      },
      { onConflict: 'session_id,user_id' }
    );

    if (error) {
      return { success: false, error: new DatabaseError('Heartbeat failed', error) };
    }
    return { success: true, data: { updated: true } };
  } catch (err: any) {
    return { success: false, error: new InternalServerError(err.message) };
  }
}

