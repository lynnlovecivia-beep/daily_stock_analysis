#!/usr/bin/env node
/**
 * Boot daemon + local web UI together.
 */

import { spawn } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const pulseDaemon = spawn(
  process.execPath,
  [join(ROOT, 'src', 'us-equity-pulse.js'), '--daemon'],
  { cwd: ROOT, env: process.env, stdio: 'inherit' }
);

const server = spawn(process.execPath, [join(ROOT, 'src', 'server.js')], {
  cwd: ROOT,
  env: process.env,
  stdio: 'inherit',
});

function shutdown(signal) {
  console.log(`[us-terminal] shutting down (${signal})`);
  try {
    pulseDaemon.kill(signal);
  } catch {
    /* ignore */
  }
  try {
    server.kill(signal);
  } catch {
    /* ignore */
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

pulseDaemon.on('exit', (code, signal) => {
  if (signal === 'SIGINT' || signal === 'SIGTERM') return;
  if (code !== 0 && code != null) {
    console.error('[us-terminal] daemon died; stopping server');
    server.kill();
    process.exit(code);
  }
});

server.on('exit', (code, signal) => {
  if (signal === 'SIGINT' || signal === 'SIGTERM') {
    pulseDaemon.kill();
    process.exit(0);
  }
  pulseDaemon.kill();
  process.exit(code ?? 0);
});
