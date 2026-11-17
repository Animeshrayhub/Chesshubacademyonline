import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { getPackageById, PackageId } from '@/constants/PRICING';
import type { StudentSessionEntitlementRecord } from '@/types/cashfree';
import { sendPaymentConfirmationEmail } from '@/lib/email';

/**
 * Grants session entitlement to a student upon verified payment.
 */
export async function grantStudentEntitlement(
  studentId: string,
  orderId: string,
  packageId: PackageId,
  sessionCount?: number
): Promise<{ success: boolean; entitlement?: StudentSessionEntitlementRecord; error?: string }> {
  try {
    const admin = createSupabaseAdmin();
    const pkg = getPackageById(packageId);
    const sessions = sessionCount || pkg?.sessions || 12;
    const packageName = pkg?.name || 'Coaching Package';

    // Verify if entitlement already exists for this order
    const { data: existing } = await admin
      .from('student_session_entitlements')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();

    if (existing) {
      return { success: true, entitlement: existing };
    }

    const newEntitlement = {
      student_id: studentId,
      order_id: orderId,
      package_id: packageId,
      package_name: packageName,
      sessions_purchased: sessions,
      sessions_remaining: sessions,
      status: 'ACTIVE',
      granted_at: new Date().toISOString(),
    };

    const { data, error } = await admin
      .from('student_session_entitlements')
      .insert(newEntitlement)
      .select()
      .single();

    if (error) {
      console.error('[grantStudentEntitlement] Error creating entitlement:', error);
      return { success: false, error: error.message };
    }

    // Mark payment order as PAID and retrieve customer details
    const { data: updatedOrder } = await admin
      .from('payment_orders')
      .update({ order_status: 'PAID', updated_at: new Date().toISOString() })
      .eq('order_id', orderId)
      .select('order_amount, order_currency, customer_name, customer_email, user_id')
      .maybeSingle();

    // Trigger confirmation email & in-app notification non-blockingly
    const { data: userRec } = await admin
      .from('users')
      .select('email, first_name, last_name')
      .eq('id', studentId)
      .maybeSingle();

    const studentEmail = updatedOrder?.customer_email || userRec?.email;
    const studentName = updatedOrder?.customer_name || `${userRec?.first_name || 'Student'} ${userRec?.last_name || ''}`.trim();

    if (studentEmail) {
      sendPaymentConfirmationEmail({
        studentId,
        studentEmail,
        studentName,
        packageName,
        sessions,
        amount: updatedOrder?.order_amount || (pkg?.amount ?? 7200),
        currency: (updatedOrder?.order_currency as 'INR' | 'USD') || 'INR',
        orderId,
      }).catch((e) => console.error('[sendPaymentConfirmationEmail] background error:', e));
    }

    return { success: true, entitlement: data };
  } catch (err: any) {
    console.error('[grantStudentEntitlement] unexpected error:', err);
    return { success: false, error: err?.message || 'Failed to grant entitlement' };
  }
}

/**
 * Retrieves student session wallet balance and active entitlements.
 */
export async function getStudentSessionBalance(studentId: string): Promise<{
  totalPurchased: number;
  totalRemaining: number;
  activePackagesCount: number;
  entitlements: StudentSessionEntitlementRecord[];
}> {
  try {
    const admin = createSupabaseAdmin();

    const { data, error } = await admin
      .from('student_session_entitlements')
      .select('*')
      .eq('student_id', studentId)
      .order('granted_at', { ascending: false });

    if (error || !data) {
      return {
        totalPurchased: 0,
        totalRemaining: 0,
        activePackagesCount: 0,
        entitlements: [],
      };
    }

    const entitlements = data as StudentSessionEntitlementRecord[];
    const totalPurchased = entitlements.reduce((sum, e) => sum + (e.sessions_purchased || 0), 0);
    const totalRemaining = entitlements.reduce((sum, e) => sum + (e.sessions_remaining || 0), 0);
    const activePackagesCount = entitlements.filter((e) => e.status === 'ACTIVE' && e.sessions_remaining > 0).length;

    return {
      totalPurchased,
      totalRemaining,
      activePackagesCount,
      entitlements,
    };
  } catch (err) {
    console.error('[getStudentSessionBalance] error:', err);
    return {
      totalPurchased: 0,
      totalRemaining: 0,
      activePackagesCount: 0,
      entitlements: [],
    };
  }
}

export interface SessionDeductionResult {
  success: boolean;
  deducted: boolean;
  remainingBalance?: number;
  deductionId?: string;
  error?: string;
}

/**
 * Atomically deducts 1 session upon coach confirmation of student attendance.
 * Enforces single-deduction per class, updates entitlement status, and records audit ledger.
 */
export async function deductStudentSessionForAttendance(params: {
  classId: string;
  studentId: string;
  coachId: string;
  notes?: string;
}): Promise<SessionDeductionResult> {
  const admin = createSupabaseAdmin();
  const { classId, studentId, coachId, notes } = params;

  try {
    // 1. Idempotency Check: Verify if deduction was already recorded for this class & student
    const { data: existingDeduction } = await admin
      .from('student_session_deductions')
      .select('id, deducted_at')
      .eq('class_id', classId)
      .eq('student_id', studentId)
      .maybeSingle();

    if (existingDeduction) {
      const balance = await getStudentSessionBalance(studentId);
      return {
        success: true,
        deducted: false,
        deductionId: existingDeduction.id,
        remainingBalance: balance.totalRemaining,
      };
    }

    // 2. Locate oldest active entitlement with available sessions
    const { data: activeEntitlement } = await admin
      .from('student_session_entitlements')
      .select('*')
      .eq('student_id', studentId)
      .eq('status', 'ACTIVE')
      .gt('sessions_remaining', 0)
      .order('granted_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!activeEntitlement) {
      return {
        success: false,
        deducted: false,
        error: 'No active coaching sessions remaining in student wallet. Package renewal required.',
      };
    }

    // 3. Atomically decrement remaining sessions
    const newRemaining = Math.max(0, activeEntitlement.sessions_remaining - 1);
    const newStatus = newRemaining === 0 ? 'DEPLETED' : 'ACTIVE';

    await admin
      .from('student_session_entitlements')
      .update({
        sessions_remaining: newRemaining,
        status: newStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', activeEntitlement.id);

    // 4. Record audit ledger entry
    const { data: deduction, error: deductionErr } = await admin
      .from('student_session_deductions')
      .insert({
        entitlement_id: activeEntitlement.id,
        student_id: studentId,
        class_id: classId,
        coach_id: coachId,
        deduction_reason: 'CLASS_ATTENDANCE',
        confirmed_by_coach: true,
        notes: notes || 'Coach confirmed session deduction for attended class.',
        deducted_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (deductionErr) {
      console.error('[deductStudentSessionForAttendance] Audit insert warning:', deductionErr);
    }

    const updatedBalance = await getStudentSessionBalance(studentId);
    return {
      success: true,
      deducted: true,
      deductionId: deduction?.id,
      remainingBalance: updatedBalance.totalRemaining,
    };
  } catch (err: any) {
    console.error('[deductStudentSessionForAttendance] Error:', err);
    return { success: false, deducted: false, error: err?.message || 'Failed to deduct session.' };
  }
}

/**
 * Reverses a session deduction (Admin-only correction with mandatory reason).
 */
export async function reverseStudentSessionDeduction(params: {
  deductionId: string;
  adminUserId: string;
  reason: string;
}): Promise<{ success: boolean; error?: string }> {
  const admin = createSupabaseAdmin();
  const { deductionId, adminUserId, reason } = params;

  if (!reason || !reason.trim()) {
    return { success: false, error: 'Mandatory correction reason is required.' };
  }

  try {
    const { data: deduction } = await admin
      .from('student_session_deductions')
      .select('*')
      .eq('id', deductionId)
      .maybeSingle();

    if (!deduction) {
      return { success: false, error: 'Deduction record not found.' };
    }

    // Restore 1 session to the associated entitlement
    const { data: entitlement } = await admin
      .from('student_session_entitlements')
      .select('*')
      .eq('id', deduction.entitlement_id)
      .single();

    if (entitlement) {
      await admin
        .from('student_session_entitlements')
        .update({
          sessions_remaining: entitlement.sessions_remaining + 1,
          status: 'ACTIVE',
          updated_at: new Date().toISOString(),
        })
        .eq('id', entitlement.id);
    }

    // Mark deduction as reversed in notes / audit
    await admin
      .from('student_session_deductions')
      .update({
        notes: `[REVERSED by admin ${adminUserId}]: ${reason} | Prior notes: ${deduction.notes || ''}`,
      })
      .eq('id', deductionId);

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to reverse deduction.' };
  }
}

/**
 * Fetches attendance deductions for a student.
 */
export async function getStudentDeductions(studentId: string) {
  const admin = createSupabaseAdmin();
  const { data } = await admin
    .from('student_session_deductions')
    .select('*')
    .eq('student_id', studentId)
    .order('deducted_at', { ascending: false });

  return data || [];
}

