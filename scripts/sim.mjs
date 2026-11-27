import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function waitForUrl(url, label, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

const devProc = spawn(process.execPath, [path.join(rootDir, 'scripts/dev.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

const extraArgs = process.argv.slice(2);
const simCli = path.join(rootDir, 'node_modules/@evenrealities/evenhub-simulator/bin/index.js');

try {
  await Promise.all([
    waitForUrl('http://localhost:8787/api/health', 'TapeEar Server'),
    waitForUrl('http://localhost:5173', 'TapeEar G2 WebView'),
  ]);

  console.log('[SIM] Both services ready. Launching @evenrealities/evenhub-simulator...');
  const simProc = spawn(
    process.execPath,
    [simCli, ...extraArgs, 'http://localhost:5173'],
    {
      cwd: path.join(rootDir, 'apps/g2-app'),
      stdio: 'inherit',
    }
  );

  simProc.on('exit', (code) => {
    devProc.kill('SIGINT');
    process.exit(code ?? 0);
  });
} catch (err) {
  console.error('[SIM] Failed:', err.message);
  devProc.kill('SIGINT');
  process.exit(1);
}

process.on('SIGINT', () => {
  devProc.kill('SIGINT');
  process.exit(0);
});
process.on('SIGTERM', () => {
  devProc.kill('SIGINT');
  process.exit(0);
});
