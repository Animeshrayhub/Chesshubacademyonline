import React from 'react';
import { redirect } from 'next/navigation';
import PageHeader from '@/components/dashboard/ui/PageHeader';
import { getCurrentUser } from '@/lib/supabase/auth';
import { getAcademyLeaderboard, emptyLeaderboard } from '@/lib/students/leaderboard';
import StudentLeaderboardHub from '@/features/student/StudentLeaderboardHub';

export const dynamic = 'force-dynamic';

export default async function StudentLeaderboardPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login?redirectTo=/dashboard/student/leaderboard');
  }

  const res = await getAcademyLeaderboard(user.id);
  // If the data cannot be loaded, show an honest empty board — never invented students.
  const data = res.success && res.data ? res.data : emptyLeaderboard();

  return (
    <div className="space-y-6">
      <StudentLeaderboardHub
        initialData={data}
        currentUserId={user.id}
      />
    </div>
  );
}
