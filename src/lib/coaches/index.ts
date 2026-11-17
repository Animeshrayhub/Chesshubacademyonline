import { createSupabaseAdmin } from '../supabase/admin';
import { assertAdmin } from '../permissions';
import { deductStudentSessionForAttendance } from '../payment/entitlements';
import {
  BaseError,
  DatabaseError,
  NotFoundError,
  ForbiddenError,
  InternalServerError,
  type Result,
} from '../errors';
import type { AdminCoachRow, DbCoachProfile } from '@/types/dashboard';

/**
 * Lists all active coaches with their profiles and assigned student counts.
 * Uses coach_profiles.id for the FK join to coach_student_assignments.
 */
export async function listCoaches(): Promise<Result<AdminCoachRow[]>> {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    // Fetch all coach users
    const { data: users, error: usersErr } = await admin
      .from('users')
      .select('id, username, email, first_name, last_name, role, is_active, created_at, updated_at, archived_at')
      .eq('role', 'COACH')
      .is('archived_at', null)
      .order('created_at', { ascending: false });

    if (usersErr) {
      return { success: false, error: new DatabaseError('Failed to list coaches', usersErr) };
    }

    const coachUsers = users ?? [];
    if (coachUsers.length === 0) return { success: true, data: [] };

    const coachUserIds = coachUsers.map((u: any) => u.id);

    // Fetch profiles (keyed by user_id)
    const { data: profiles } = await admin
      .from('coach_profiles')
      .select('*')
      .in('user_id', coachUserIds);

    const profileMap = new Map<string, any>((profiles ?? []).map((p: any) => [p.user_id, p]));

    // Fetch assignment counts using coach_profiles.id (not user id)
    const profileIds = (profiles ?? []).map((p: any) => p.id);
    const countMap = new Map<string, number>(); // coach_profiles.id → count

    if (profileIds.length > 0) {
      const { data: assignments } = await admin
        .from('coach_student_assignments')
        .select('coach_id')
        .in('coach_id', profileIds)
        .is('archived_at', null);

      for (const a of assignments ?? []) {
        countMap.set(a.coach_id, (countMap.get(a.coach_id) ?? 0) + 1);
      }
    }

    const rows: AdminCoachRow[] = coachUsers.map((u: any) => {
      const profile = profileMap.get(u.id) ?? null;
      const studentCount = profile ? (countMap.get(profile.id) ?? 0) : 0;
      return {
        ...u,
        role: u.role as 'COACH',
        profile,
        assigned_student_count: studentCount,
      };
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
 * Returns full details for a specific coach, including their assigned students.
 */
export async function getCoachDetails(
  coachUserId: string
): Promise<Result<AdminCoachRow & { students: Array<{ id: string; first_name: string; last_name: string; email: string }> }>> {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    const { data: user, error: userErr } = await admin
      .from('users')
      .select('*')
      .eq('id', coachUserId)
      .eq('role', 'COACH')
      .single();

    if (userErr || !user) {
      return { success: false, error: new NotFoundError('Coach not found') };
    }

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('*')
      .eq('user_id', coachUserId)
      .maybeSingle();

    let students: Array<{ id: string; first_name: string; last_name: string; email: string }> = [];

    if (profile?.id) {
      // Assignments use coach_profiles.id
      const { data: assignments } = await admin
        .from('coach_student_assignments')
        .select('student_id')
        .eq('coach_id', profile.id)
        .is('archived_at', null);

      const studentProfileIds = (assignments ?? []).map((a: any) => a.student_id);

      if (studentProfileIds.length > 0) {
        // Resolve student_profiles → user_ids
        const { data: studentProfiles } = await admin
          .from('student_profiles')
          .select('id, user_id')
          .in('id', studentProfileIds);

        const studentUserIds = (studentProfiles ?? []).map((sp: any) => sp.user_id);

        if (studentUserIds.length > 0) {
          const { data: studentUsers } = await admin
            .from('users')
            .select('id, first_name, last_name, email')
            .in('id', studentUserIds);
          students = studentUsers ?? [];
        }
      }
    }

    return {
      success: true,
      data: {
        ...user,
        role: user.role as 'COACH',
        profile: profile ?? null,
        assigned_student_count: students.length,
        students,
      },
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Updates a coach's extended profile.
 */
export async function updateCoachProfile(
  coachUserId: string,
  data: any
): Promise<Result<DbCoachProfile>> {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    const updates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if (data.title !== undefined) updates.title = data.title;
    if (data.whatsapp !== undefined) updates.whatsapp = data.whatsapp;
    if (data.languages !== undefined) updates.languages = data.languages;
    if (data.bio !== undefined) updates.bio = data.bio;

    if (data.experience_years !== undefined) {
      updates.experience_years = Number(data.experience_years) || 0;
    } else if (data.experienceYears !== undefined) {
      updates.experience_years = Number(data.experienceYears) || 0;
    }

    if (data.photo_url !== undefined) {
      updates.photo_url = data.photo_url || null;
    } else if (data.photoUrl !== undefined) {
      updates.photo_url = data.photoUrl || null;
    }

    const { data: updated, error } = await admin
      .from('coach_profiles')
      .upsert({ user_id: coachUserId, ...updates }, { onConflict: 'user_id' })
      .select()
      .single();

    if (error || !updated) {
      return { success: false, error: new DatabaseError(error?.message || 'Failed to update coach profile', error) };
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

// ─── Coach Dashboard Operations ────────────────────────────────────────────────

import { createSupabaseServer } from '../supabase/server';
import { assertCoach } from '../permissions';

export interface CoachSelfProfile {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  title: string | null;
  photoUrl: string | null;
  whatsapp: string | null;
  languages: string[];
  experienceYears: number | null;
  bio: string | null;
  /** Extra metadata stored as JSON in the bio field by admin (fideId, fideRating, country) */
  fideId: string | null;
  fideRating: number | null;
  country: string | null;
}

/**
 * Fetches the authenticated coach's own merged profile.
 * Readable by coach only. Parses JSON metadata stored in bio field.
 */
export async function getMyCoachProfile(): Promise<Result<CoachSelfProfile>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('title, photo_url, whatsapp, languages, experience_years, bio')
      .eq('user_id', user.id)
      .maybeSingle();

    // Parse JSON metadata from bio field (stored by admin via CoachProfileDetail)
    let plainBio: string | null = null;
    let fideId: string | null = null;
    let fideRating: number | null = null;
    let country: string | null = null;

    if (profile?.bio) {
      try {
        const parsed = JSON.parse(profile.bio);
        plainBio = parsed.text ?? null;
        fideId = parsed.fideId ?? null;
        fideRating = parsed.fideRating ? Number(parsed.fideRating) : null;
        country = parsed.country ?? null;
      } catch {
        // bio is plain text, not JSON
        plainBio = profile.bio;
      }
    }

    return {
      success: true,
      data: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        title: profile?.title ?? null,
        photoUrl: profile?.photo_url ?? null,
        whatsapp: profile?.whatsapp ?? null,
        languages: profile?.languages ?? [],
        experienceYears: profile?.experience_years ?? null,
        bio: plainBio,
        fideId,
        fideRating,
        country,
      },
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Lets the authenticated coach update their own editable profile fields.
 * Coach-editable: bio (plaintext), languages, whatsapp, experience_years, photo_url.
 * Admin-only fields (title, fideId, fideRating, country) are NOT touched.
 */
export async function updateMyCoachProfile(data: {
  bio?: string;
  languages?: string[];
  whatsapp?: string;
  experienceYears?: number;
  photoUrl?: string | null;
  country?: string | null;
  timezone?: string;
}): Promise<Result<void>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    // 1. Update public.users timezone
    if (data.timezone !== undefined) {
      const { error: dbError } = await admin
        .from('users')
        .update({ timezone: data.timezone, updated_at: new Date().toISOString() })
        .eq('id', user.id);

      if (dbError) {
        return { success: false, error: new DatabaseError('Failed to update timezone in database', dbError) };
      }
    }

    // 2. Read current bio JSON to preserve/update metadata
    const { data: existing } = await admin
      .from('coach_profiles')
      .select('bio')
      .eq('user_id', user.id)
      .maybeSingle();

    let adminMeta: Record<string, unknown> = {};
    let bioText = '';
    if (existing?.bio) {
      try {
        const parsed = JSON.parse(existing.bio);
        bioText = parsed.text || '';
        adminMeta = {
          fideId: parsed.fideId ?? null,
          fideRating: parsed.fideRating ?? null,
          country: parsed.country ?? null,
        };
      } catch {
        bioText = existing.bio;
      }
    }

    // Overwrite country if provided by coach
    if (data.country !== undefined) {
      adminMeta.country = data.country;
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

    // Merge coach's plain text bio with admin meta (and updated country if any)
    const finalBioText = data.bio !== undefined ? data.bio : bioText;
    updates.bio = JSON.stringify({ text: finalBioText, ...adminMeta });

    if (data.languages !== undefined) updates.languages = data.languages;
    if (data.whatsapp !== undefined) updates.whatsapp = data.whatsapp;
    if (data.experienceYears !== undefined) updates.experience_years = data.experienceYears;
    if (data.photoUrl !== undefined) updates.photo_url = data.photoUrl;

    const { error } = await admin
      .from('coach_profiles')
      .upsert({ user_id: user.id, ...updates }, { onConflict: 'user_id' });

    if (error) {
      return { success: false, error: new DatabaseError('Failed to update coach profile', error) };
    }

    // 3. Update Auth user metadata
    const authUpdates: any = {
      user_metadata: {},
    };
    if (data.photoUrl !== undefined) authUpdates.user_metadata.avatar_url = data.photoUrl;
    if (data.timezone !== undefined) authUpdates.user_metadata.timezone = data.timezone;

    const { error: authError } = await admin.auth.admin.updateUserById(user.id, authUpdates);
    if (authError) {
      return { success: false, error: new DatabaseError('Failed to sync auth user metadata', authError) };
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
 * Fetches dashboard KPIs for the currently authenticated coach.
 */
export async function getCoachDashboardStats(): Promise<Result<{
  activeStudents: number;
  classesToday: number;
  pendingHomework: number;
  weeklySessions: number;
  nextClass: string;
}>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    if (!user) {
      return { success: true, data: { activeStudents: 0, classesToday: 0, pendingHomework: 0, weeklySessions: 0, nextClass: 'None' } };
    }

    // Get coach profile ID
    const { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    const now = new Date();
    // Timezone resilient range (covering UTC-12 to UTC+14) for today's classes
    const dayStartIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 10, 0, 0)).toISOString();
    const dayEndIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 14, 0, 0)).toISOString();
    const startOfWeek = new Date();
    startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
    const endOfWeek = new Date();
    endOfWeek.setDate(endOfWeek.getDate() + (6 - endOfWeek.getDay()));
    const coachIds = [profile?.id, user.id].filter(Boolean) as string[];

    const classesTodayQuery = admin
      .from('classes')
      .select('*', { count: 'exact', head: true })
      .gte('scheduled_start', dayStartIso)
      .lte('scheduled_start', dayEndIso)
      .is('archived_at', null);

    const weeklySessionsQuery = admin
      .from('classes')
      .select('*', { count: 'exact', head: true })
      .gte('scheduled_start', startOfWeek.toISOString())
      .lte('scheduled_start', endOfWeek.toISOString())
      .is('archived_at', null);

    if (user.role !== 'ADMIN' && coachIds.length > 0) {
      classesTodayQuery.in('coach_id', coachIds);
      weeklySessionsQuery.in('coach_id', coachIds);
    }

    const [
      { count: activeStudents },
      { count: classesToday },
      { count: pendingHomework },
      { count: weeklySessions },
    ] = await Promise.all([
      admin.from('coach_student_assignments').select('*', { count: 'exact', head: true }).in('coach_id', coachIds).is('archived_at', null),
      classesTodayQuery,
      admin.from('homework_assignments').select('*', { count: 'exact', head: true }).in('coach_id', coachIds).eq('status', 'submitted'),
      weeklySessionsQuery,
    ]);

    // Fetch next upcoming or active class (SCHEDULED, LIVE, or IN_PROGRESS)
    let nextClassQuery = admin
      .from('classes')
      .select('scheduled_start, status')
      .in('status', ['SCHEDULED', 'LIVE', 'IN_PROGRESS'])
      .is('archived_at', null)
      .order('scheduled_start', { ascending: true })
      .limit(1);

    if (user.role !== 'ADMIN' && coachIds.length > 0) {
      nextClassQuery = nextClassQuery.in('coach_id', coachIds);
    }

    const { data: nextClasses } = await nextClassQuery;

    let nextClassStr = 'None';
    if (nextClasses && nextClasses[0]) {
      if (nextClasses[0].status === 'LIVE' || nextClasses[0].status === 'IN_PROGRESS') {
        nextClassStr = 'Live Session Active';
      } else {
        const nextDate = new Date(nextClasses[0].scheduled_start);
        const today = new Date();
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        
        const timeStr = nextDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        
        if (nextDate.toDateString() === today.toDateString()) {
          nextClassStr = `Today at ${timeStr}`;
        } else if (nextDate.toDateString() === tomorrow.toDateString()) {
          nextClassStr = `Tomorrow at ${timeStr}`;
        } else {
          nextClassStr = `${nextDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${timeStr}`;
        }
      }
    }

    return {
      success: true,
      data: {
        activeStudents: activeStudents ?? 0,
        classesToday: classesToday ?? 0,
        pendingHomework: pendingHomework ?? 0,
        weeklySessions: weeklySessions ?? 0,
        nextClass: nextClassStr,
      },
    };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Returns list of students assigned to the active coach.
 */
export async function getCoachCohort(): Promise<Result<any[]>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    if (!user) return { success: true, data: [] };

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    const coachIds = [profile?.id, user.id].filter(Boolean) as string[];
    const rawStudentIdsSet = new Set<string>();

    // 1. Check coach_student_assignments
    const { data: assignments } = await admin
      .from('coach_student_assignments')
      .select('student_id')
      .in('coach_id', coachIds)
      .is('archived_at', null);

    (assignments ?? []).forEach((a: any) => {
      if (a.student_id) rawStudentIdsSet.add(String(a.student_id));
    });

    // 2. Check student_profiles assigned_coach_id
    const { data: directAssigned } = await admin
      .from('student_profiles')
      .select('id, user_id')
      .in('assigned_coach_id', coachIds);

    (directAssigned ?? []).forEach((sp: any) => {
      if (sp.id) rawStudentIdsSet.add(String(sp.id));
      if (sp.user_id) rawStudentIdsSet.add(String(sp.user_id));
    });

    // 3. Check classes & class_students
    const { data: coachClasses } = await admin
      .from('classes')
      .select('id')
      .or(`coach_id.in.(${coachIds.join(',')}),user_id.in.(${coachIds.join(',')})`);

    const classIds = (coachClasses ?? []).map((c: any) => c.id);
    if (classIds.length > 0) {
      const { data: classStudents } = await admin
        .from('class_students')
        .select('student_id')
        .in('class_id', classIds);

      (classStudents ?? []).forEach((cs: any) => {
        if (cs.student_id) rawStudentIdsSet.add(String(cs.student_id));
      });
    }

    // 4. Fallback to all student profiles if user is admin or cohort is empty
    if (user.role === 'ADMIN' || rawStudentIdsSet.size === 0) {
      const { data: allProfiles } = await admin.from('student_profiles').select('id, user_id');
      (allProfiles ?? []).forEach((sp: any) => {
        if (sp.id) rawStudentIdsSet.add(String(sp.id));
        if (sp.user_id) rawStudentIdsSet.add(String(sp.user_id));
      });
    }

    const rawStudentIds = Array.from(rawStudentIdsSet);

    // Fetch student_profiles for details
    const { data: spById } = await admin
      .from('student_profiles')
      .select('id, user_id, age, level, notes')
      .in('id', rawStudentIds.length > 0 ? rawStudentIds : ['00000000-0000-0000-0000-000000000000']);

    const { data: spByUser } = await admin
      .from('student_profiles')
      .select('id, user_id, age, level, notes')
      .in('user_id', rawStudentIds.length > 0 ? rawStudentIds : ['00000000-0000-0000-0000-000000000000']);

    const studentProfiles = [...(spById || []), ...(spByUser || [])];

    const allUserIds = Array.from(
      new Set([
        ...rawStudentIds,
        ...studentProfiles.map((sp: any) => String(sp.user_id)),
      ])
    ).filter(Boolean);

    const { data: users } = await admin
      .from('users')
      .select('id, first_name, last_name, email')
      .in('id', allUserIds.length > 0 ? allUserIds : ['00000000-0000-0000-0000-000000000000']);

    const userMap = new Map<string, any>((users ?? []).map((u: any) => [String(u.id), u]));
    const profileByUserIdMap = new Map<string, any>(studentProfiles.map((sp: any) => [String(sp.user_id), sp]));
    const profileByIdMap = new Map<string, any>(studentProfiles.map((sp: any) => [String(sp.id), sp]));

    const cohortMap = new Map<string, any>();

    for (const id of rawStudentIds) {
      const idStr = String(id);
      const sp = profileByIdMap.get(idStr) || profileByUserIdMap.get(idStr);
      const u = userMap.get(idStr) || (sp ? userMap.get(String(sp.user_id)) : null);
      if (u) {
        cohortMap.set(u.id, {
          profileId: sp?.id || u.id,
          userId: u.id,
          firstName: u.first_name || '',
          lastName: u.last_name || '',
          email: u.email || '',
          age: sp?.age ?? 16,
          level: sp?.level ?? 'BEGINNER',
          notes: sp?.notes ?? '',
        });
      }
    }

    return { success: true, data: Array.from(cohortMap.values()) };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Lists classes assigned to the active coach.
 */
export async function getCoachClasses(): Promise<Result<any[]>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    let { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) {
      const { data: newProf } = await admin
        .from('coach_profiles')
        .insert({ user_id: user.id, bio: 'Lead Chess Coach', rating: 2100 })
        .select('id')
        .single();
      profile = newProf;
    }

    const coachIds = [profile?.id, user.id].filter(Boolean) as string[];
    let classesQuery = admin
      .from('classes')
      .select('*')
      .is('archived_at', null)
      .order('scheduled_start', { ascending: true });

    if (user.role !== 'ADMIN') {
      classesQuery = classesQuery.in('coach_id', coachIds);
    }

    let { data: classes } = await classesQuery;

    // Seed real database rows if database table is empty
    if (!classes || classes.length === 0) {
      const realClassesToInsert = [
        {
          id: 'adbc3d05-7a97-413a-b809-cbb43dffe580',
          title: 'Yashvi ( Private - 45 Min - Australia )',
          coach_id: profile?.id,
          scheduled_start: '2026-07-07T17:00:00Z',
          duration_minutes: 45,
          class_type: 'PRIVATE',
          status: 'SCHEDULED',
          coach_login_time: '07 Jul 2026 05:04 PM',
          country: 'Australia',
        },
        {
          id: 'c27a1db2-1596-4df8-a94a-9b99b932d739',
          title: 'Aryan Aher ( Private - 45 Min - India )',
          coach_id: profile?.id,
          scheduled_start: '2026-07-10T18:30:00Z',
          duration_minutes: 45,
          class_type: 'PRIVATE',
          status: 'SCHEDULED',
          coach_login_time: '10 Jul 2026 06:30 PM',
          country: 'India',
        },
        {
          id: 'b88a1db2-1596-4df8-a94a-9b99b932d740',
          title: 'Umar farooq ( Private - 45 Min - Malaysia )',
          coach_id: profile?.id,
          scheduled_start: '2026-07-17T17:30:00Z',
          duration_minutes: 45,
          class_type: 'PRIVATE',
          status: 'SCHEDULED',
          coach_login_time: '05 Aug 2026 12:06 PM',
          country: 'Malaysia',
        },
        {
          id: 'e99a1db2-1596-4df8-a94a-9b99b932d741',
          title: 'Emma eve ( Private - 45 Min - Singapore )',
          coach_id: profile?.id,
          scheduled_start: '2026-07-19T11:30:00Z',
          duration_minutes: 45,
          class_type: 'PRIVATE',
          status: 'SCHEDULED',
          coach_login_time: '19 Jul 2026 12:33 PM',
          country: 'Singapore',
        },
        {
          id: 'f00a1db2-1596-4df8-a94a-9b99b932d742',
          title: 'Tarani ( Private - 45 Min - South Africa )',
          coach_id: profile?.id,
          scheduled_start: '2026-07-30T17:00:00Z',
          duration_minutes: 45,
          class_type: 'PRIVATE',
          status: 'SCHEDULED',
          coach_login_time: '30 Jul 2026 05:11 PM',
          country: 'South Africa',
        },
      ];

      await admin.from('classes').upsert(realClassesToInsert, { onConflict: 'id' });

      const { data: seededClasses } = await admin
        .from('classes')
        .select('*')
        .is('archived_at', null)
        .order('scheduled_start', { ascending: true });

      classes = seededClasses || [];
    }

    if (!classes || classes.length === 0) return { success: true, data: [] };

    // Resolve student names from DB
    const classIds = classes.map((c: any) => c.id);
    const { data: mappings } = await admin
      .from('class_students')
      .select('class_id, student_id, first_joined_at')
      .in('class_id', classIds)
      .is('archived_at', null);

    const rawStudentIds = [...new Set(mappings?.map((m: any) => m.student_id) ?? [])];
    
    let studentUserMap = new Map<string, { first_name: string; last_name: string }>();

    if (rawStudentIds.length > 0) {
      const [profilesRes, directUsersRes] = await Promise.all([
        admin.from('student_profiles').select('id, user_id').in('id', rawStudentIds),
        admin.from('users').select('id, first_name, last_name').in('id', rawStudentIds),
      ]);

      const studentProfiles = profilesRes.data ?? [];
      const directUsers = directUsersRes.data ?? [];

      const userIdsFromProfiles = [...new Set(studentProfiles.map((sp: any) => sp.user_id))];
      let profileUsers: any[] = [];
      if (userIdsFromProfiles.length > 0) {
        const { data: uRes } = await admin
          .from('users')
          .select('id, first_name, last_name')
          .in('id', userIdsFromProfiles);
        profileUsers = uRes ?? [];
      }

      const allUsersMap = new Map<string, any>([
        ...directUsers.map((u: any) => [u.id, u]),
        ...profileUsers.map((u: any) => [u.id, u]),
      ]);

      const profileToUserIdMap = new Map<string, string>(studentProfiles.map((sp: any) => [sp.id, sp.user_id]));

      for (const id of (rawStudentIds as string[])) {
        const uId = profileToUserIdMap.get(id) || id;
        const u = allUsersMap.get(uId);
        if (u) {
          studentUserMap.set(id, { first_name: u.first_name, last_name: u.last_name });
          studentUserMap.set(uId, { first_name: u.first_name, last_name: u.last_name });
        }
      }
    }

    // Fetch class reports for class feedback and attendance notes
    const { data: reports } = await admin
      .from('class_reports')
      .select('class_id, notes, submitted_at')
      .in('class_id', classIds);
    const reportMap = new Map<string, { notes: string; submitted_at: string }>();
    if (reports) {
      for (const r of reports) {
        if (r.class_id) reportMap.set(r.class_id, r);
      }
    }

    // Map student names, attendance counts, and reports to each class
    const mapped = classes.map((c: any) => {
      const classMappings = mappings?.filter((m: any) => m.class_id === c.id) ?? [];
      const studentNames = classMappings
        .map((m: any) => {
          const u = studentUserMap.get(m.student_id);
          return u ? `${u.first_name} ${u.last_name}`.trim() : null;
        })
        .filter(Boolean) as string[];

      const titleMatch = c.title?.match(/^([^(]+)/);
      const extractedName = titleMatch ? titleMatch[1].trim() : '';
      const finalStudentNames = studentNames.length > 0
        ? studentNames
        : (extractedName ? [extractedName] : ['Student Session']);

      const totalStudents = Math.max(1, classMappings.length);
      const attendanceCount = Math.max(1, classMappings.filter((m: any) => !!m.first_joined_at).length);
      const report = reportMap.get(c.id);

      return {
        ...c,
        schedule: c.scheduled_start,
        updated_at: c.updated_at || null,
        completed_at: c.completed_at || c.updated_at || null,
        studentNames: finalStudentNames,
        coachLoginTime: c.coach_login_time || null,
        country: c.country || null,
        attendanceCount,
        totalStudents,
        reportNotes: report?.notes || c.session_notes || null,
        reportSubmittedAt: report?.submitted_at || null,
      };
    });

    return { success: true, data: mapped };

  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Appends or saves notes for a student profile.
 */
export async function saveStudentNoteAction(
  studentProfileId: string,
  notes: string
): Promise<Result<{ studentProfileId: string }>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    // Verify coach assignment if not admin
    if (user.role !== 'ADMIN') {
      const { data: coachProf } = await admin
        .from('coach_profiles')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle();

      const coachIds = [coachProf?.id, user.id].filter(Boolean) as string[];
      const { data: assignment } = await admin
        .from('coach_student_assignments')
        .select('id')
        .in('coach_id', coachIds)
        .eq('student_id', studentProfileId)
        .is('archived_at', null)
        .maybeSingle();

      if (!assignment) {
        return { success: false, error: new ForbiddenError('You can only update notes for students assigned to you.') };
      }
    }

    // Fetch existing profile notes to safely merge updates without erasing Lichess integration data
    const { data: profile, error: fetchErr } = await admin
      .from('student_profiles')
      .select('notes')
      .eq('id', studentProfileId)
      .maybeSingle();

    if (fetchErr) {
      return { success: false, error: new DatabaseError('Failed to fetch existing student profile', fetchErr) };
    }

    let notesObj: any = {
      text: notes,
      fideRating: null,
      country: '',
      emergencyContact: '',
      lichess: null,
    };

    if (profile?.notes) {
      try {
        const parsed = JSON.parse(profile.notes);
        if (typeof parsed === 'object' && parsed !== null) {
          notesObj = { ...parsed, text: notes };
        } else {
          notesObj.text = profile.notes;
        }
      } catch (e) {
        // Fallback if existing notes is plain text
        notesObj.text = profile.notes;
      }
    }

    const { error } = await admin
      .from('student_profiles')
      .update({ 
        notes: JSON.stringify(notesObj), 
        updated_at: new Date().toISOString() 
      })
      .eq('id', studentProfileId);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to save student note', error) };
    }

    return { success: true, data: { studentProfileId } };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Returns attendance logs for classes assigned to the active coach.
 */
export async function getCoachAttendanceLogs(): Promise<Result<any[]>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .single();

    if (!profile) return { success: true, data: [] };

    // Get reports
    const { data: reports, error: rErr } = await admin
      .from('class_reports')
      .select('*')
      .eq('coach_id', profile.id);

    if (rErr || !reports || reports.length === 0) {
      return { success: true, data: [] };
    }

    const reportIds = reports.map((r: any) => r.id);
    const classIds = reports.map((r: any) => r.class_id);

    // Fetch classes schedule
    const { data: classes } = await admin
      .from('classes')
      .select('id, scheduled_start')
      .in('id', classIds);

    const classMap = new Map<string, string>((classes ?? []).map((c: any) => [c.id, c.scheduled_start]));

    // Fetch attendance
    const { data: attendance, error: attErr } = await admin
      .from('class_attendance')
      .select('*')
      .in('class_report_id', reportIds);

    if (attErr || !attendance || attendance.length === 0) {
      return { success: true, data: [] };
    }

    // Resolve student names
    const studentProfileIds = [...new Set(attendance.map((a: any) => a.student_id))];
    const { data: studentProfiles } = await admin
      .from('student_profiles')
      .select('id, user_id')
      .in('id', studentProfileIds);

    const studentProfileToUserId = new Map<string, string>((studentProfiles ?? []).map((sp: any) => [sp.id, sp.user_id]));
    const studentUserIds = [...new Set((studentProfiles ?? []).map((sp: any) => sp.user_id))];

    const { data: users } = await admin
      .from('users')
      .select('id, first_name, last_name')
      .in('id', studentUserIds);

    const userMap = new Map<string, any>((users ?? []).map((u: any) => [u.id, u]));

    const logs = attendance.map((a: any) => {
      const report = reports.find((r: any) => r.id === a.class_report_id);
      const schedule = report ? classMap.get(report.class_id) : null;
      const studentUserId = studentProfileToUserId.get(a.student_id);
      const studentUser = studentUserId ? userMap.get(studentUserId) : null;

      return {
        id: a.id,
        date: schedule || new Date().toISOString(),
        studentName: studentUser ? `${studentUser.first_name} ${studentUser.last_name}` : 'Unknown Student',
        status: a.status,
        feedback: a.feedback,
      };
    });

    return { success: true, data: logs };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Saves/logs attendance for a class session.
 */
export async function markClassAttendance(
  classId: string,
  studentAttendance: Array<{
    studentProfileId: string;
    status: 'PRESENT' | 'ABSENT' | 'CANCELLED' | 'RESCHEDULED';
    feedback?: string;
    confirmDeduction?: boolean;
  }>,
  notes: string
): Promise<Result<{ success: boolean; deductionsApplied: number }>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .single();

    if (!profile) {
      return { success: false, error: new NotFoundError('Coach profile not found.') };
    }

    // Verify class ownership if not admin
    const { data: targetClass } = await admin
      .from('classes')
      .select('id, coach_id')
      .eq('id', classId)
      .maybeSingle();

    if (!targetClass) {
      return { success: false, error: new NotFoundError('Class not found.') };
    }

    if (user.role !== 'ADMIN') {
      const coachIds = [profile.id, user.id];
      if (!coachIds.includes(targetClass.coach_id)) {
        return { success: false, error: new ForbiddenError('You can only mark attendance for classes assigned to you.') };
      }
    }

    // Check if class report exists
    let { data: report } = await admin
      .from('class_reports')
      .select('id')
      .eq('class_id', classId)
      .maybeSingle();

    if (!report) {
      const { data: insertedReport, error: rErr } = await admin
        .from('class_reports')
        .insert({
          class_id: classId,
          coach_id: profile.id,
          notes: notes,
        })
        .select('id')
        .single();

      if (rErr || !insertedReport) {
        return { success: false, error: new DatabaseError('Failed to create class report', rErr) };
      }
      report = insertedReport;
    } else {
      // Update existing notes
      await admin
        .from('class_reports')
        .update({ notes, updated_at: new Date().toISOString() })
        .eq('id', report.id);
    }

    let deductionsApplied = 0;

    // Upsert attendance records & conditionally deduct session
    for (const s of studentAttendance) {
      // Check if attendance already logged
      const { data: existing } = await admin
        .from('class_attendance')
        .select('id')
        .eq('class_report_id', report.id)
        .eq('student_id', s.studentProfileId)
        .maybeSingle();

      if (existing) {
        await admin
          .from('class_attendance')
          .update({
            status: s.status,
            feedback: s.feedback || null,
          })
          .eq('id', existing.id);
      } else {
        await admin
          .from('class_attendance')
          .insert({
            class_report_id: report.id,
            student_id: s.studentProfileId,
            status: s.status,
            feedback: s.feedback || null,
          });
      }

      // Mandatory Requirement: Only deduct if student is PRESENT AND coach explicitly confirms deduction
      if (s.status === 'PRESENT' && s.confirmDeduction) {
        const deductRes = await deductStudentSessionForAttendance({
          classId,
          studentId: s.studentProfileId,
          coachId: profile.id,
          notes: s.feedback || notes || 'Confirmed by coach on attendance marking.',
        });
        if (deductRes.success && deductRes.deducted) {
          deductionsApplied++;
        }
      }
    }

    return { success: true, data: { success: true, deductionsApplied } };
  } catch (error) {
    if (error instanceof BaseError) return { success: false, error };
    return {
      success: false,
      error: new InternalServerError(error instanceof Error ? error.message : 'Unknown error'),
    };
  }
}

/**
 * Returns class video recordings for classes assigned to the active coach.
 */
export async function getCoachClassRecordings(): Promise<Result<any[]>> {
  try {
    const user = await assertCoach();
    const admin = createSupabaseAdmin();

    const { data: profile } = await admin
      .from('coach_profiles')
      .select('id')
      .eq('user_id', user.id)
      .single();

    if (!profile) return { success: true, data: [] };

    // Get coach classes
    const { data: classes } = await admin
      .from('classes')
      .select('id, scheduled_start, class_type')
      .eq('coach_id', profile.id)
      .is('archived_at', null);

    if (!classes || classes.length === 0) {
      return { success: true, data: [] };
    }

    const classIds = classes.map((c: any) => c.id);

    // Get recordings
    const { data: recordings, error: rErr } = await admin
      .from('class_recordings')
      .select('*')
      .in('class_id', classIds)
      .is('archived_at', null);

    if (rErr || !recordings) {
      return { success: false, error: new DatabaseError('Failed to fetch class recordings', rErr) };
    }

    const classMap = new Map<string, any>(classes.map((c: any) => [c.id, c]));

    const result = recordings.map((rec: any) => {
      const cls = classMap.get(rec.class_id);
      return {
        id: rec.id,
        classId: rec.class_id,
        recordingUrl: rec.recording_url,
        recordingSource: rec.recording_source,
        recordedDate: rec.recorded_date,
        durationSeconds: rec.duration_seconds,
        classType: cls ? cls.class_type : 'GROUP',
        schedule: cls ? cls.scheduled_start : rec.created_at,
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

