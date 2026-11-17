import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/utils/supabaseServer';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { getPackageById, isValidPackageId } from '@/constants/PRICING';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payment/manual-upi
 * Returns the authenticated student's manual UPI submissions.
 */
export async function GET() {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createSupabaseAdmin();
    const { data, error } = await admin
      .from('manual_upi_payments')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, data });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Internal error' }, { status: 500 });
  }
}

/**
 * POST /api/payment/manual-upi
 * Submits a new manual UPI transaction for admin verification.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createSupabaseAdmin();
    const { data: profile } = await admin
      .from('student_profiles')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: 'Student profile not found.' }, { status: 404 });
    }

    const body = await req.json();
    const { packageId, upiReference, proofUrl, notes } = body;

    if (!packageId || !isValidPackageId(packageId)) {
      return NextResponse.json({ error: 'Invalid coaching package selected.' }, { status: 400 });
    }

    if (!upiReference || !upiReference.trim()) {
      return NextResponse.json({ error: 'UPI Transaction Reference (UTR / Txn ID) is required.' }, { status: 400 });
    }

    const pkg = getPackageById(packageId);
    if (!pkg) {
      return NextResponse.json({ error: 'Package not found.' }, { status: 404 });
    }

    // Check if reference was already submitted
    const cleanRef = upiReference.trim().toUpperCase();
    const { data: existingRef } = await admin
      .from('manual_upi_payments')
      .select('id, status')
      .eq('upi_reference', cleanRef)
      .maybeSingle();

    if (existingRef) {
      return NextResponse.json(
        { error: `This UPI transaction reference (${cleanRef}) has already been submitted (Status: ${existingRef.status}).` },
        { status: 409 }
      );
    }

    const { data: submission, error: insertErr } = await admin
      .from('manual_upi_payments')
      .insert({
        student_id: profile.id,
        user_id: user.id,
        package_id: pkg.id,
        package_name: pkg.name,
        session_count: pkg.sessions,
        amount: pkg.amount,
        upi_reference: cleanRef,
        proof_url: proofUrl || null,
        status: 'PENDING',
        admin_notes: notes || null,
      })
      .select()
      .single();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: 'Payment reference submitted successfully. Our admin team will verify it shortly.',
      data: submission,
    }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Submission failed.' }, { status: 500 });
  }
}
