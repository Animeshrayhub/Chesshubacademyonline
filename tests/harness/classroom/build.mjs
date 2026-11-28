/**
 * Builds the browser app for the classroom harness: the REAL ClassroomStateProvider / ClassroomShell /
 * chat / board, with the server actions, Supabase client, Zoom and Stockfish swapped for stand-ins.
 *   node tests/harness/classroom/build.mjs
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
// SRC_ROOT/OUT/PREFIX let the same harness build a different checkout (e.g. the code before a change).
const srcRoot = process.env.SRC_ROOT ? path.resolve(process.env.SRC_ROOT) : root;
const dist = process.env.OUT ? path.resolve(process.env.OUT) : path.join(here, 'dist');
const prefix = process.env.PREFIX || '';
fs.mkdirSync(dist, { recursive: true });

const stub = (f) => path.join(here, 'client', f);
const exact = {
  '@/actions/classroom': stub('clientActions.ts'),
  '@/actions/puzzles': stub('misc.ts'),
  '@/actions/curriculum': stub('misc.ts'),
  '@/actions/homework': stub('misc.ts'),
  '@/actions/classes': stub('misc.ts'),
  '@/lib/supabase/client': stub('fakeSupabaseClient.ts'),
  '@/components/classroom/ZoomClassroomVideo': stub('ZoomStub.tsx'),
  '@/components/dashboard/ui/ClassroomEnginePanel': stub('EngineStub.tsx'),
  'next/navigation': stub('misc.ts'),
};
const exts = ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'];

const plugin = {
  name: 'harness-resolve',
  setup(b) {
    // react-chessboard v5 calls React's `use()`, which the Next.js App Router's vendored React provides
    // but plain React 18.3 does not. Provide it for the harness bundle only (context + promise forms).
    b.onLoad({ filter: /node_modules[\\/]react[\\/]index\.js$/ }, (args) => ({
      contents:
        fs.readFileSync(args.path, 'utf8') +
        '\n;if (!module.exports.use) module.exports.use = function use(x){ if (x && typeof x.then === "function") { throw x; } return module.exports.useContext(x); };',
      loader: 'js',
    }));
    b.onResolve({ filter: /^(@\/|next\/navigation$)/ }, (args) => {
      if (exact[args.path]) return { path: exact[args.path] };
      const base = path.join(srcRoot, 'src', args.path.slice(2));
      for (const e of ['', ...exts]) if (fs.existsSync(base + e) && fs.statSync(base + e).isFile()) return { path: base + e };
      return { errors: [{ text: `cannot resolve ${args.path}` }] };
    });
  },
};

await build({
  entryPoints: [path.join(here, 'client/main.tsx')],
  outfile: path.join(dist, 'app.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  sourcemap: false,
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"development"', 'process.env.NEXT_PUBLIC_SUPABASE_URL': '"http://127.0.0.1"', 'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': '"x"', 'process.env.NEXT_PUBLIC_MOCK_AUTH': '"false"' },
  plugins: [plugin],
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
  nodePaths: [path.join(root, 'node_modules')],
  absWorkingDir: root,
});

execFileSync(process.execPath, [path.join(root, 'node_modules/tailwindcss/lib/cli.js'), '-c', path.join(srcRoot, 'tailwind.config.js'), '-i', path.join(srcRoot, 'src/app/globals.css'), '-o', path.join(dist, 'app.css')], { cwd: srcRoot, stdio: 'inherit' });

fs.writeFileSync(
  path.join(dist, 'index.html'),
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Classroom harness</title><link rel="stylesheet" href="${prefix}/app.css"></head><body><div id="root"></div><script src="${prefix}/app.js"></script></body></html>`
);
console.log('built', dist);
