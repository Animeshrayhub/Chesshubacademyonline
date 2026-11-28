import { AsyncLocalStorage } from 'node:async_hooks';

export interface HarnessUser {
  id: string;
  role: 'ADMIN' | 'COACH' | 'STUDENT';
  firstName: string;
  lastName: string;
}

/** The "logged-in user" of the request currently being served (set by the harness server per request). */
export const userStore = new AsyncLocalStorage<HarnessUser | null>();

export async function getCurrentUser() {
  return userStore.getStore() ?? null;
}
