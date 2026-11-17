import { createClient as originalCreateClient } from '@supabase/supabase-js';
import { getMockSupabaseClient } from './mockClient';
import { env } from '../env';

export function createClient(supabaseUrl: string, supabaseKey: string, options?: any) {
  // SECURITY: the in-memory mock client (with hard-coded demo accounts) is a local
  // development tool. It must never replace real Supabase in a production build,
  // even if NEXT_PUBLIC_MOCK_AUTH is set by mistake.
  const isMock =
    process.env.NODE_ENV !== 'production' &&
    (process.env.NEXT_PUBLIC_MOCK_AUTH === 'true' || env.NEXT_PUBLIC_MOCK_AUTH === 'true');
  
  if (isMock) {
    return getMockSupabaseClient(options);
  }
  
  return originalCreateClient(supabaseUrl, supabaseKey, options);
}
