'use server';

import { checkRole } from '@/lib/permissions';

import { revalidatePath } from 'next/cache';
import * as studentsService from '@/lib/students';

export async function updateStudentProfileAction(studentId: string, data: any) {
  const result = await studentsService.updateStudentProfile(studentId, data);
  if (result.success) {
    revalidatePath(`/dashboard/admin/students/${studentId}`);
    revalidatePath('/dashboard/admin/students');
  }
  return JSON.parse(JSON.stringify(result));
}

export async function transferStudentAction(studentId: string, newCoachId: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false, error: { message: auth.message } };
  }
  const result = await studentsService.assignCoach(studentId, newCoachId);
  if (result.success) {
    revalidatePath('/dashboard/admin/students');
    revalidatePath(`/dashboard/admin/students/${studentId}`);
    revalidatePath(`/dashboard/admin/coaches/${newCoachId}`);
  }
  return JSON.parse(JSON.stringify(result));
}

export async function updateMyStudentProfileAction(data: {
  photoUrl?: string | null;
  timezone?: string;
  phone?: string;
}) {
  const result = await studentsService.updateMyStudentProfile(data);
  if (result.success) {
    revalidatePath('/dashboard/student/settings');
    revalidatePath('/dashboard/student/settings/profile');
  }
  return JSON.parse(JSON.stringify(result));
}

export async function getStudentEnrollmentsAction() {
  const result = await studentsService.getStudentEnrollments();
  return JSON.parse(JSON.stringify(result));
}

export async function buyCompanionGearAction(gearId: string, costXp: number) {
  try {
    const { getCurrentUser } = await import('@/lib/supabase/auth');
    const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
    const { updateStudentStats, NO_CHANGE } = await import('@/lib/students/statsStore');

    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Unauthorized' };
    // SECURITY: the price comes from the client, so at minimum it must be a positive
    // whole number (0 or negative values would grant free gear or add XP).
    if (!Number.isInteger(costXp) || costXp <= 0 || costXp > 100000) {
      return { success: false, error: 'Invalid item price.' };
    }

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) return { success: false, error: 'Student profile not found' };

    // Conflict-safe: XP earned from a puzzle at the same moment is never overwritten by the purchase.
    let alreadyOwned = false;
    let shortOfXp: number | null = null;
    const upd = await updateStudentStats(admin, profile.id, (stats) => {
      alreadyOwned = false;
      shortOfXp = null;
      const unlocked = stats.unlockedGear || ['none'];

      if (unlocked.includes(gearId)) {
        // Already unlocked! Just equip
        alreadyOwned = true;
        stats.equippedGear = gearId;
        return undefined;
      }
      if (stats.xp < costXp) {
        shortOfXp = stats.xp;
        return NO_CHANGE;
      }
      // Deduct real XP
      stats.xp = Math.max(0, stats.xp - costXp);
      stats.unlockedGear = Array.from(new Set([...unlocked, gearId]));
      stats.equippedGear = gearId;
      return undefined;
    });

    if (!upd.ok) return { success: false, error: 'Failed to update student profile.' };

    if (shortOfXp !== null) {
      return {
        success: false,
        error: `Insufficient XP! You have ${shortOfXp} XP, but this gear costs ${costXp} XP. Solve more puzzles or minigames to earn XP!`,
      };
    }

    revalidatePath('/dashboard/student');
    const stats = upd.stats;
    if (alreadyOwned) {
      return {
        success: true,
        alreadyOwned: true,
        data: { xp: stats.xp, equippedGear: stats.equippedGear, unlockedGear: stats.unlockedGear },
      };
    }
    return {
      success: true,
      data: {
        xp: stats.xp,
        equippedGear: stats.equippedGear,
        unlockedGear: stats.unlockedGear,
      },
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Server error buying gear' };
  }
}

export async function equipCompanionGearAction(gearId: string) {
  try {
    const { getCurrentUser } = await import('@/lib/supabase/auth');
    const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
    const { updateStudentStats, NO_CHANGE } = await import('@/lib/students/statsStore');

    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Unauthorized' };

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) return { success: false, error: 'Student profile not found' };

    let notOwned = false;
    const upd = await updateStudentStats(admin, profile.id, (stats) => {
      notOwned = false;
      const unlocked = stats.unlockedGear || ['none'];
      if (gearId !== 'none' && !unlocked.includes(gearId)) {
        notOwned = true;
        return NO_CHANGE;
      }
      stats.equippedGear = gearId;
      return undefined;
    });
    if (notOwned) return { success: false, error: 'You do not own this gear yet!' };
    if (!upd.ok) return { success: false, error: 'Failed to equip gear' };

    revalidatePath('/dashboard/student');
    return { success: true, data: { equippedGear: gearId } };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to equip gear' };
  }
}

export async function equipCompanionPetAction(petId: string) {
  try {
    const { getCurrentUser } = await import('@/lib/supabase/auth');
    const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
    const { updateStudentStats } = await import('@/lib/students/statsStore');

    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Unauthorized' };

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) return { success: false, error: 'Student profile not found' };

    const upd = await updateStudentStats(admin, profile.id, (stats) => {
      stats.equippedPet = petId;
    });
    if (!upd.ok) return { success: false, error: 'Failed to switch pet' };

    revalidatePath('/dashboard/student');
    return { success: true, data: { equippedPet: petId } };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to switch pet' };
  }
}

export async function awardPlaygroundXpAction(xpAmount: number, challengeName: string) {
  try {
    const { getCurrentUser } = await import('@/lib/supabase/auth');
    const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
    const { updateStudentStats, NO_CHANGE } = await import('@/lib/students/statsStore');
    const { dayKey } = await import('@/lib/puzzles/rules');
    const { recordStudentActivity } = await import('@/lib/activity');

    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Unauthorized' };

    // SECURITY: the amount comes from the browser. Bound it (a NaN must not poison the stats) AND
    // cap what one student can earn from the playground per day, so it cannot be farmed by
    // calling this action in a loop.
    const requested = Number.isFinite(xpAmount) ? Math.floor(xpAmount) : 0;
    const safeXp = Math.min(50, Math.max(5, requested));
    const PLAYGROUND_DAILY_XP_CAP = 100;

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) return { success: false, error: 'Student profile not found' };

    let awarded = 0;
    const upd = await updateStudentStats(admin, profile.id, (stats) => {
      const today = dayKey();
      const used = stats.playgroundXpDate === today ? stats.playgroundXpToday || 0 : 0;
      awarded = Math.max(0, Math.min(safeXp, PLAYGROUND_DAILY_XP_CAP - used));
      if (awarded <= 0) return NO_CHANGE;
      stats.playgroundXpDate = today;
      stats.playgroundXpToday = used + awarded;
      stats.xp += awarded;
      return undefined;
    });
    if (!upd.ok) return { success: false, error: 'Could not save your XP. Please try again.' };

    if (awarded <= 0) {
      return {
        success: true,
        capped: true,
        data: { xp: upd.stats.xp, awarded: 0 },
        message: "You've earned today's playground XP. Come back tomorrow!",
      };
    }

    // Record activity
    await recordStudentActivity({
      studentId: user.id,
      activityType: 'PRACTICE',
      durationSeconds: 25,
      result: 'COMPLETED',
      score: awarded,
      metadata: { challenge: challengeName },
    });

    revalidatePath('/dashboard/student');
    return { success: true, data: { xp: upd.stats.xp, awarded } };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to award playground XP' };
  }
}

export async function recordDailyLoginAction() {
  try {
    const { getCurrentUser } = await import('@/lib/supabase/auth');
    const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
    const { calculateAndProtectStreak } = await import('@/lib/puzzles/properties');

    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Unauthorized' };

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) return { success: false, error: 'Student profile not found' };

    const streakData = await calculateAndProtectStreak(profile.id);
    revalidatePath('/dashboard/student');
    return { success: true, data: streakData };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to record daily login' };
  }
}

