#!/usr/bin/env node
/**
 * Boot daemon + local web UI together (Windows / macOS / Linux).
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
    ? '  Quotes: Finnhub primary (SPY/QQQ) · Yahoo for SPX/VIX/bars'
    : '  Quotes: Yahoo (set FINNHUB_API_KEY in .env.local for CN)'
);
console.log('  Keep this window open. Ctrl+C to stop.');
console.log('══════════════════════════════════════════════');
console.log('');

const children = [];

function spawnNode(scriptArgs, label) {
  const child = spawn(process.execPath, scriptArgs, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
    // Windows: do not use detached; keep children in the same console tree
    windowsHide: false,
  });
  child.on('error', (err) => {
    console.error(`[us-terminal] failed to start ${label}: ${err.message}`);
  });
  children.push({ child, label });
  return child;
}

const pulseDaemon = spawnNode(
  [join(ROOT, 'src', 'us-equity-pulse.js'), '--daemon'],
  'pulse'
);
const server = spawnNode([join(ROOT, 'src', 'server.js')], 'server');

function killChild(child) {
  if (!child || child.killed) return;
  try {
    if (IS_WIN) {
      // SIGINT is unreliable on Windows child processes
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

let shuttingDown = false;
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[us-terminal] shutting down (${reason})`);
  for (const { child } of children) killChild(child);
  setTimeout(() => process.exit(0), IS_WIN ? 800 : 200).unref?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
if (IS_WIN) {
  // Extra: when console window is closed
  process.on('SIGHUP', () => shutdown('SIGHUP'));
}

pulseDaemon.on('exit', (code, signal) => {
  if (shuttingDown) return;
  if (signal === 'SIGINT' || signal === 'SIGTERM') return;
  // Daemon may exit(0) never in --daemon mode; non-zero = real failure
  if (code !== 0 && code != null) {
    console.error(
      `[us-terminal] pulse daemon exited (code=${code}). UI stays up; data may be stale/empty.`
    );
    console.error(
      '  CN tip: set FINNHUB_API_KEY in .env.local (or Cursor secret). Yahoo optional via proxy — see README.'
    );
  }
});

server.on('exit', (code, signal) => {
  if (shuttingDown) return;
  if (signal === 'SIGINT' || signal === 'SIGTERM') {
    shutdown('server-signal');
    return;
  }
  console.error(`[us-terminal] web server exited (code=${code}).`);
  if (code === 1) {
    console.error('  Common cause: port in use. Try:  set PORT=3848 && npm start');
  }
  killChild(pulseDaemon);
  process.exit(code ?? 1);
});
