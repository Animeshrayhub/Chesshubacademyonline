/**
 * Builds the browser app for the puzzle harness: the REAL StudentPuzzleTrainer (board, hints, replay,
 * mistakes list, give-up) with only `next/dynamic` swapped for a tiny equivalent.
 *   node tests/harness/puzzles/build.mjs
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const dist = path.join(here, 'dist');
fs.mkdirSync(dist, { recursive: true });

const exts = ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'];
const plugin = {
  name: 'harness-resolve',
  setup(b) {
    // react-chessboard v5 calls React's `use()` (provided by Next's vendored React, not by React 18.3).
    b.onLoad({ filter: /node_modules[\\/]react[\\/]index\.js$/ }, (args) => ({
      contents:
        fs.readFileSync(args.path, 'utf8') +
        '\n;if (!module.exports.use) module.exports.use = function use(x){ if (x && typeof x.then === "function") { throw x; } return module.exports.useContext(x); };',
      loader: 'js',
    }));
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: path.join(here, 'client/nextDynamic.tsx') }));
    b.onResolve({ filter: /^@\// }, (args) => {
      const base = path.join(root, 'src', args.path.slice(2));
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
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [plugin],
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
  nodePaths: [path.join(root, 'node_modules')],
  absWorkingDir: root,
});

execFileSync(
  process.execPath,
  [path.join(root, 'node_modules/tailwindcss/lib/cli.js'), '-c', path.join(root, 'tailwind.config.js'), '-i', path.join(root, 'src/app/globals.css'), '-o', path.join(dist, 'app.css')],
  { cwd: root, stdio: 'inherit' }
);

fs.writeFileSync(
  path.join(dist, 'index.html'),
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Puzzle harness</title><link rel="stylesheet" href="/app.css"></head><body class="bg-slate-950"><div id="root" class="p-4"></div><script>window.process = { env: { NODE_ENV: "development" } };</script><script src="/app.js"></script></body></html>`
);
console.log('built', dist);
