#!/usr/bin/env node
/**
 * Boot daemon + local web UI together (Windows / macOS / Linux).
 * Restarts the pulse daemon if it exits so snapshots keep refreshing.
 */

import { spawn } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { loadEnvFiles } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const IS_WIN = process.platform === 'win32';

loadEnvFiles(ROOT);

const PORT = process.env.PORT || '3847';
const hasFinnhub = Boolean((process.env.FINNHUB_API_KEY || '').trim());

function die(msg, code = 1) {
  console.error(`[us-terminal] ${msg}`);
  process.exit(code);
}

if (!existsSync(join(ROOT, 'package.json'))) {
  die(
    'package.json missing. Checkout PR branch with us-terminal/, then: cd us-terminal'
  );
}

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 18) {
  die(`Need Node.js 18+. Current: ${process.version}. Install from https://nodejs.org`);
}

if (!existsSync(join(ROOT, 'node_modules', 'express'))) {
  die('Dependencies missing. Run:  npm install   (Windows: npm.cmd install)');
}

console.log('');
console.log('══════════════════════════════════════════════');
console.log('  US Equity Terminal');
console.log(`  Open:  http://127.0.0.1:${PORT}`);
console.log(
  hasFinnhub
    ? '  Quotes: Finnhub primary (SPY/QQQ) · refresh ~15s · SSE on'
    : '  Quotes: Yahoo (set FINNHUB_API_KEY in .env.local for CN)'
);
console.log('  Processes: pulse daemon + web server (both required)');
console.log('  Keep this window open. Ctrl+C to stop.');
console.log('══════════════════════════════════════════════');
console.log('');

const children = new Map(); // label -> child
let shuttingDown = false;
let pulseRestarts = 0;

function killChild(child) {
  if (!child || child.killed) return;
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}

function spawnNode(scriptArgs, label) {
  const child = spawn(process.execPath, scriptArgs, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
    windowsHide: false,
  });
  child.on('error', (err) => {
    console.error(`[us-terminal] failed to start ${label}: ${err.message}`);
  });
  children.set(label, child);
  return child;
}

function startPulse() {
  const child = spawnNode(
    [join(ROOT, 'src', 'us-equity-pulse.js'), '--daemon'],
    'pulse'
  );
  console.log(`[us-terminal] pulse daemon started (pid ${child.pid})`);
  child.on('exit', (code, signal) => {
    children.delete('pulse');
    if (shuttingDown) return;
    if (signal === 'SIGINT' || signal === 'SIGTERM') return;
    pulseRestarts += 1;
    const delay = Math.min(15_000, 1_000 * pulseRestarts);
    console.error(
      `[us-terminal] pulse daemon exited (code=${code}). restarting in ${delay}ms (#${pulseRestarts})…`
    );
    if (!hasFinnhub) {
      console.error(
        '  CN tip: set FINNHUB_API_KEY in .env.local (or Cursor secret), then restart.'
      );
    }
    setTimeout(() => {
      if (!shuttingDown) startPulse();
    }, delay);
  });
  return child;
}

function startServer() {
  const child = spawnNode([join(ROOT, 'src', 'server.js')], 'server');
  console.log(`[us-terminal] web server starting (pid ${child.pid})`);
  child.on('exit', (code, signal) => {
    children.delete('server');
    if (shuttingDown) return;
    if (signal === 'SIGINT' || signal === 'SIGTERM') {
      shutdown('server-signal');
      return;
    }
    console.error(`[us-terminal] web server exited (code=${code}).`);
    if (code === 1) {
      console.error('  Common cause: port in use. Try:  set PORT=3848 && npm start');
    }
    shutdown('server-exit');
    process.exit(code ?? 1);
  });
  return child;
}

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[us-terminal] shutting down (${reason})`);
  for (const child of children.values()) killChild(child);
  setTimeout(() => process.exit(0), IS_WIN ? 800 : 200).unref?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
if (IS_WIN) {
  process.on('SIGHUP', () => shutdown('SIGHUP'));
}

startPulse();
startServer();

// Parent heartbeat so users see both processes are meant to stay alive
setInterval(() => {
  if (shuttingDown) return;
  const pulse = children.get('pulse');
  const server = children.get('server');
  console.log(
    `[us-terminal] heartbeat pulse=${pulse && !pulse.killed ? 'up' : 'DOWN'} server=${server && !server.killed ? 'up' : 'DOWN'} restarts=${pulseRestarts}`
  );
}, 60_000).unref?.();
