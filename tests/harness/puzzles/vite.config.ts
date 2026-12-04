/**
 * Used only by `vite-node` to run the puzzle harness server. It points the REAL puzzle routes and
 * engine at an in-memory database and a fake login, so nothing can reach a real Supabase project.
 */
import { defineConfig } from 'vite';
import path from 'node:path';

const here = __dirname;
const src = path.resolve(here, '../../..', 'src');

export default defineConfig({
  resolve: {
    alias: [
      { find: /^(?:.*\/)?supabase\/admin$/, replacement: path.join(here, 'fakeAdmin.ts') },
      { find: /^(?:.*\/)?supabase\/auth$/, replacement: path.join(here, 'fakeAuth.ts') },
      { find: /^@\//, replacement: src + '/' },
    ],
  },
});
