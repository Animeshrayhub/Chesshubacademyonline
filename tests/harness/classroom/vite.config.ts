/**
 * Used only by `vite-node` to run the harness server. It points the REAL classroom server code at an
 * in-memory database and a header-based fake login, so nothing can reach a real Supabase project.
 */
import { defineConfig } from 'vite';
import path from 'node:path';

const here = __dirname;
// SRC_ROOT points the harness at another checkout (e.g. the code before a change) to prove a fix is real.
const src = path.resolve(process.env.SRC_ROOT || path.resolve(here, '../../..'), 'src');

export default defineConfig({
  resolve: {
    alias: [
      // `@/lib/supabase/admin`, `../supabase/admin`, `./supabase/admin` …
      { find: /^(?:.*\/)?supabase\/admin$/, replacement: path.join(here, 'fakeAdmin.ts') },
      { find: /^(?:.*\/)?supabase\/auth$/, replacement: path.join(here, 'fakeAuth.ts') },
      { find: /^@\//, replacement: src + '/' },
    ],
  },
});
