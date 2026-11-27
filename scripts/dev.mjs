import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function launch(label, cwd, scriptArgs) {
  const child = spawn(process.execPath, scriptArgs, {
    cwd,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (line.trim()) console.log(`[${label}] ${line}`);
    }
  });

  child.stderr?.on('data', (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (line.trim()) console.error(`[${label}] ${line}`);
    }
  });

  return child;
}

const tsxCli = path.join(rootDir, 'node_modules/tsx/dist/cli.mjs');
const viteCli = path.join(rootDir, 'node_modules/vite/bin/vite.js');

const serverProc = launch('SERVER', path.join(rootDir, 'apps/server'), [
  '--no-warnings',
  tsxCli,
  'watch',
  'src/index.ts',
]);
const webProc = launch('G2-APP', path.join(rootDir, 'apps/g2-app'), [
  viteCli,
  '--port',
  '5173',
  '--host',
]);

const shutdown = () => {
  serverProc.kill('SIGINT');
  webProc.kill('SIGINT');
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
