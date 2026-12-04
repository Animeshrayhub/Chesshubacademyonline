/**
 * One command: build the browser app, start the local puzzle harness server, run every scenario in
 * Chromium, stop the server. Nothing leaves 127.0.0.1 and no Supabase project is contacted.
 *
 *   npm run test:puzzles
 */
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const PORT = process.env.HARNESS_PORT || '4320';

execFileSync(process.execPath, [path.join(here, 'build.mjs')], { cwd: root, stdio: 'inherit' });

const server = spawn(
  process.execPath,
  [path.join(root, 'node_modules/vite-node/vite-node.mjs'), '--config', path.join(here, 'vite.config.ts'), path.join(here, 'server.ts')],
  { cwd: root, env: { ...process.env, HARNESS_PORT: PORT }, stdio: ['ignore', 'pipe', 'inherit'] }
);
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('harness server did not start')), 90000);
  server.stdout.on('data', (d) => {
    process.stdout.write(d);
    if (String(d).includes('HARNESS_READY')) {
      clearTimeout(t);
      resolve();
    }
  });
  server.on('exit', (c) => reject(new Error(`harness server exited (${c})`)));
});

let code = 1;
try {
  const run = spawn(process.execPath, [path.join(here, 'run.mjs')], { cwd: root, env: { ...process.env, HARNESS_URL: `http://127.0.0.1:${PORT}` }, stdio: 'inherit' });
  code = await new Promise((resolve) => run.on('exit', resolve));
} finally {
  server.kill();
}
process.exit(code ?? 1);
