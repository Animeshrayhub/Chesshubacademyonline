import React from 'react';
import { redirect } from 'next/navigation';
import PageHeader from '@/components/dashboard/ui/PageHeader';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { getStudentSessionBalance, getStudentDeductions } from '@/lib/payment/entitlements';
import StudentCoachingHub from '@/features/student/StudentCoachingHub';
import DashboardIcon from '@/components/dashboard/ui/DashboardIcon';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'My Coaching & Prepaid Session Wallet | ChessHub Academy',
  description: 'Manage 1-on-1 prepaid coaching packages, attendance deductions, Cashfree checkout, and manual UPI submissions.',
};

export default async function StudentCoachingPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login?redirectTo=/dashboard/student/coaching');
  }

  const admin = createSupabaseAdmin();

  // Resolve student profile
  let studentProfileId = user.id;
  const { data: profile } = await admin
    .from('student_profiles')
    .select('id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (profile) {
    studentProfileId = profile.id;
  }

  // Fetch session balance and deductions ledger
  const balance = await getStudentSessionBalance(studentProfileId);
  const deductions = await getStudentDeductions(user.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <PageHeader
          title="My Coaching & Sessions"
          subtitle="Track your prepaid live 1-on-1 sessions, review attendance deductions, and top up packages"
        />
        <div className="flex items-center gap-3">
          <Link
            href="/dashboard/student/games"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white hover:border-slate-700 transition-all font-semibold"
          >
            <span>♟️</span>
            <span>Play Chess</span>
          </Link>
          <Link
            href="/dashboard/student"
            className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-primary font-semibold transition-colors"
          >
            <DashboardIcon iconKey="arrowLeft" className="w-3.5 h-3.5" />
            <span>Dashboard</span>
          </Link>
        </div>
      </div>

      <StudentCoachingHub
        initialBalance={balance}
        initialDeductions={deductions}
        studentProfileId={studentProfileId}
      />
    </div>
  );
}
