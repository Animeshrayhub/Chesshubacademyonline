import { createSupabaseAdmin } from '@/lib/supabase/admin';

export type MemberRole = 'ADMIN' | 'COACH' | 'STUDENT';

/**
 * SECURITY: is this verified user allowed into this class?
 * Admins: always. Coaches: only the class's assigned coach (classes.coach_id may hold
 * either the coach's users.id or coach_profiles.id). Students: only if enrolled and not
 * archived (class_students.student_id may hold either student_profiles.id or users.id).
 * Mirrors the authorization in src/app/classroom/[classId]/page.tsx.
 *
 * Always pass an identity obtained from getCurrentUser(), never from the client.
 */
export async function isUserClassMember(userId: string, role: MemberRole, classId: string): Promise<boolean> {
  if (!userId || !classId) return false;
  if (role === 'ADMIN') return true;

  const admin = createSupabaseAdmin();
  const { data: cls } = await admin.from('classes').select('coach_id').eq('id', classId).maybeSingle();
  if (!cls) return false;

  if (role === 'COACH') {
    if (cls.coach_id === userId) return true;
    const { data: cp } = await admin.from('coach_profiles').select('id').eq('user_id', userId).maybeSingle();
    return !!cp?.id && cls.coach_id === cp.id;
  }

  const { data: sp } = await admin.from('student_profiles').select('id').eq('user_id', userId).maybeSingle();
  const ids = [userId, sp?.id].filter(Boolean) as string[];
  const { data: enrollment } = await admin
    .from('class_students')
    .select('id')
    .eq('class_id', classId)
    .in('student_id', ids)
    .is('archived_at', null)
    .limit(1);
  return !!enrollment && enrollment.length > 0;
}
