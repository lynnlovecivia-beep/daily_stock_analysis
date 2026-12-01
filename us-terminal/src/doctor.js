#!/usr/bin/env node
/** Quick local diagnostics for "打不开" on Windows / CN networks. */

import { createConnection } from 'net';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readJsonSafe } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = Number(process.env.PORT || 3847);
const BASE = (process.env.YAHOO_CHART_BASE || 'https://query1.finance.yahoo.com').replace(
  /\/$/,
  ''
);

function ok(msg) {
  console.log(`  OK   ${msg}`);
}
function bad(msg) {
  console.log(`  FAIL ${msg}`);
}
function info(msg) {
  console.log(`  ·    ${msg}`);
}

function canConnect(host, port, ms = 800) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const t = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, ms);
    socket.on('connect', () => {
      clearTimeout(t);
      socket.end();
      resolve(true);
    });
    socket.on('error', () => {
      clearTimeout(t);
      resolve(false);
    });
  });
}

async function main() {
  console.log('US Equity Terminal doctor');
  console.log('-------------------------');

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 18) ok(`Node ${process.version}`);
  else bad(`Node ${process.version} — need 18+`);

  if (existsSync(join(ROOT, 'package.json'))) ok('us-terminal/package.json found');
  else bad('package.json missing — wrong folder or still on main without us-terminal');

  if (existsSync(join(ROOT, 'node_modules', 'express'))) ok('express installed');
  else bad('node_modules missing — run: npm install');

  const snap = join(ROOT, 'data', 'us_equity_pulse.json');
  const data = readJsonSafe(snap);
  if (data?.symbols && Object.keys(data.symbols).length) {
    ok(`snapshot present (${Object.keys(data.symbols).join(', ')}) ok=${data.ok !== false}`);
    if (data.error) info(`snapshot error: ${data.error} — ${data.messageZh || data.errorDetail}`);
  } else if (existsSync(snap)) {
    bad('snapshot file exists but has no symbols (Yahoo likely blocked/failed)');
    if (data?.messageZh) info(data.messageZh);
  } else {
    info('no snapshot yet — normal before first successful pulse');
  }

  const local = await canConnect('127.0.0.1', PORT);
  if (local) ok(`server accepts TCP on 127.0.0.1:${PORT}`);
  else {
    bad(`nothing listening on 127.0.0.1:${PORT}`);
    info('ECONNREFUSED in browser usually means server is NOT running — run npm start / start.cmd');
    info('If you opened localhost and it failed, retry http://127.0.0.1:' + PORT);
  }

  info(`probing Yahoo chart: ${BASE}/v8/finance/chart/SPY?range=1d&interval=1d`);
  try {
    const res = await fetch(`${BASE}/v8/finance/chart/SPY?range=1d&interval=1d`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) ok(`Yahoo reachable (HTTP ${res.status})`);
    else bad(`Yahoo HTTP ${res.status}`);
  } catch (err) {
    bad(`Yahoo unreachable: ${err.message}`);
    info('CN workaround: set HTTPS_PROXY to your proxy, or try:');
    info('  set YAHOO_CHART_BASE=https://query2.finance.yahoo.com');
  }

  console.log('');
  console.log(`Open UI: http://127.0.0.1:${PORT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
