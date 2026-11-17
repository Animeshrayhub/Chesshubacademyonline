import React from 'react';
import { redirect } from 'next/navigation';
import PageHeader from '@/components/dashboard/ui/PageHeader';
import { getCurrentUser } from '@/lib/supabase/auth';
import { createSupabaseAdmin } from '@/lib/supabase/admin';
import { getStudentSavedGames } from '@/lib/games';
import { getStudentSessionBalance } from '@/lib/payment/entitlements';
import PlayChessHub from '@/features/student/PlayChessHub';
import DashboardIcon from '@/components/dashboard/ui/DashboardIcon';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Play Chess & 15-Level Bot Training | ChessHub Academy',
  description: 'Interactive Play Chess center, 15-level progressive bot training, PGN library, game analysis, and coaching sessions.',
};

export default async function StudentGamesPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login?redirectTo=/dashboard/student/games');
  }

  const admin = createSupabaseAdmin();

  // Resolve student profile or auto-provision
  let studentProfile = null;
  const { data: existingProfile } = await admin
    .from('student_profiles')
    .select('id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (existingProfile) {
    studentProfile = existingProfile;
  } else {
    const { data: newProfile } = await admin
      .from('student_profiles')
      .insert({ user_id: user.id, rating: 1200 })
      .select('id')
      .single();
    studentProfile = newProfile || { id: user.id };
  }

  // Fetch student saved games
  const gamesRes = await getStudentSavedGames(studentProfile.id);
  const games = gamesRes.success && gamesRes.data ? gamesRes.data : [];

  // Fetch student coaching session balance
  const balance = await getStudentSessionBalance(studentProfile.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <PageHeader
          title="Play Chess & Training Center"
          subtitle="Challenge 15 Progressive AI Bots, Replay Saved Games, Analyze with Stockfish, Connect Lichess & Manage Coaching"
        />
        <Link
          href="/dashboard/student"
          className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-primary font-semibold transition-colors"
        >
          <DashboardIcon iconKey="arrowLeft" className="w-3.5 h-3.5" />
          Back to Overview
        </Link>
      </div>

      <PlayChessHub
        initialGames={games}
        studentProfileId={studentProfile.id}
        initialBalance={{
          totalRemaining: balance.totalRemaining,
          totalPurchased: balance.totalPurchased,
          activePackagesCount: balance.activePackagesCount,
        }}
      />
    </div>
  );
}
