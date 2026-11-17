import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Unit and SQL tests only. Playwright end-to-end specs (playwright/tests/*.spec.ts)
// are excluded so the two runners never pick up each other's files.
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // Never let a unit test reach a real Supabase project.
    env: {
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'unit-test-anon-key-not-real-0000000000',
      SUPABASE_SERVICE_ROLE_KEY: 'unit-test-service-key-not-real-000000000',
    },
    restoreMocks: true,
  },
});
