import { NextRequest, NextResponse } from 'next/server';
import { assertAdmin } from '@/lib/permissions';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { grantStudentEntitlement } from '@/lib/payment/entitlements';
import type { PackageId } from '@/constants/PRICING';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/payments/manual-upi
 * Lists all manual UPI payment submissions.
 */
export async function GET(req: NextRequest) {
  try {
    await assertAdmin();
    const admin = createSupabaseAdmin();

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || undefined;

    let query = admin
      .from('manual_upi_payments')
      .select('*, student_profiles(user_id, rating), users:user_id(email, first_name, last_name)')
      .order('created_at', { ascending: false });

    if (status) {
      query = query.eq('status', status.toUpperCase());
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, data });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Unauthorized or error' }, { status: 403 });
  }
}

/**
 * POST /api/admin/payments/manual-upi
 * Approves or rejects a manual UPI submission.
 * On approval: atomically creates entitlement and grants session credits exactly once.
 */
export async function POST(req: NextRequest) {
  try {
    const adminUser = await assertAdmin();
    const admin = createSupabaseAdmin();

    const body = await req.json();
    const { submissionId, action, rejectionReason } = body;

    if (!submissionId || !['APPROVE', 'REJECT'].includes(action)) {
      return NextResponse.json({ error: 'Valid submissionId and action (APPROVE or REJECT) are required.' }, { status: 400 });
    }

    const { data: submission, error: fetchErr } = await admin
      .from('manual_upi_payments')
      .select('*')
      .eq('id', submissionId)
      .single();

    if (fetchErr || !submission) {
      return NextResponse.json({ error: 'Manual UPI submission not found.' }, { status: 404 });
    }

    if (submission.status !== 'PENDING') {
      return NextResponse.json({
        error: `Submission has already been processed (Current status: ${submission.status}).`,
      }, { status: 400 });
    }

    if (action === 'REJECT') {
      await admin
        .from('manual_upi_payments')
        .update({
          status: 'REJECTED',
          admin_notes: rejectionReason || 'Payment verification failed',
          approved_by: adminUser.id,
          approved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', submissionId);

      return NextResponse.json({ success: true, message: 'Submission marked as REJECTED.' });
    }

    // Action === 'APPROVE'
    // 1. Create unique order reference for entitlement grant idempotency
    const syntheticOrderId = `manual_upi_${submission.upi_reference}`;

    // 2. Grant session entitlement exactly once
    const grantResult = await grantStudentEntitlement(
      submission.student_id,
      syntheticOrderId,
      submission.package_id as PackageId,
      submission.session_count
    );

    if (!grantResult.success) {
      return NextResponse.json({ error: grantResult.error || 'Failed to grant entitlement.' }, { status: 500 });
    }

    // 3. Mark submission as APPROVED
    await admin
      .from('manual_upi_payments')
      .update({
        status: 'APPROVED',
        approved_by: adminUser.id,
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', submissionId);

    return NextResponse.json({
      success: true,
      message: `Manual UPI payment verified! ${submission.session_count} coaching sessions credited to student.`,
      entitlement: grantResult.entitlement,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Admin action failed' }, { status: 500 });
  }
}
