// Stands in for `@/lib/supabase/auth`: the "logged-in" student is whoever the harness server set
// for the request being handled (it reads this synchronously, before any await, so requests
// cannot swap it under each other).
export const session: { user: { id: string; role: string } | null } = { user: { id: 'u-s1', role: 'STUDENT' } };

export async function getCurrentUser() {
  return session.user;
}
