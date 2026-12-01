#!/usr/bin/env node
/**
 * Local-only Express UI for US equity terminal.
 * Binds loopback only (127.0.0.1 and ::1) — does not expose publicly.
 */

import express from 'express';
import http from 'http';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { readJsonSafe } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DATA = join(ROOT, 'data', 'us_equity_pulse.json');
const PUBLIC = join(ROOT, 'public');

const PORT = Number(process.env.PORT || 3847);
/** Comma-separated loopback hosts. Default covers Windows localhost→::1 vs 127.0.0.1. */
const HOSTS = String(process.env.HOST || '127.0.0.1,::1')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

if (HOSTS.some((h) => h === '0.0.0.0' || h === '::' || h === '*')) {
  console.error(
    '[us-terminal] Refusing public bind. Use HOST=127.0.0.1 (or omit). Do not set 0.0.0.0 / ::'
  );
  process.exit(1);
}

const app = express();
app.use(express.static(PUBLIC));

function snapshotStatus() {
  const data = readJsonSafe(DATA);
  return {
    hasSnapshot: existsSync(DATA) && !!data,
    symbolCount: data?.symbols ? Object.keys(data.symbols).length : 0,
    ok: data?.ok !== false && !!(data?.symbols && Object.keys(data.symbols).length),
    error: data?.error || null,
    errorDetail: data?.errorDetail || null,
    timestamp: data?.timestamp || null,
    source: data?.source || null,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hosts: HOSTS,
    port: PORT,
    url: `http://127.0.0.1:${PORT}`,
    snapshot: snapshotStatus(),
  });
});

app.get('/api/status', (_req, res) => {
  res.json({
    hosts: HOSTS,
    port: PORT,
    url: `http://127.0.0.1:${PORT}`,
    snapshotPath: DATA,
    snapshot: snapshotStatus(),
    tips: [
      'Open http://127.0.0.1:' + PORT + ' (prefer 127.0.0.1 over localhost on Windows)',
      'CN: set FINNHUB_API_KEY in .env.local or Cursor Dashboard secret for SPY/QQQ quotes',
      'Yahoo optional for SPX/VIX/bars: YAHOO_CHART_BASE or HTTPS_PROXY — see README',
    ],
  });
});

app.get('/api/pulse', (_req, res) => {
  const data = readJsonSafe(DATA);
  if (!data) {
    res.status(404).json({
      error: 'snapshot_missing',
      messageZh:
        '还没有行情快照。请先在本机运行 npm start 或 npm run pulse（保持终端窗口不要关）。',
      hint: 'Run: npm start   (or npm run pulse then npm run server)',
      path: DATA,
    });
    return;
  }
  res.json(data);
});

app.get('/api/pulse/:symbol', (req, res) => {
  const data = readJsonSafe(DATA);
  if (!data) {
    res.status(404).json({ error: 'snapshot_missing' });
    return;
  }
  const key = String(req.params.symbol || '').toUpperCase();
  const quote = data.symbols?.[key];
  if (!quote) {
    res.status(404).json({ error: 'symbol_not_found', symbol: key });
    return;
  }
  res.json({
    timestamp: data.timestamp,
    source: data.source,
    symbol: key,
    quote,
    bars: data.bars?.[key] || null,
    barsIntraday: data.barsIntraday?.[key] || null,
  });
});

function listenOne(host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.once('error', (err) => {
      reject(Object.assign(err, { host }));
    });
    server.listen(PORT, host, () => {
      console.log(`[us-terminal] listening on http://${host === '::1' ? '[::1]' : host}:${PORT}`);
      resolve(server);
    });
  });
}

async function main() {
  const servers = [];
  try {
    for (const host of HOSTS) {
      servers.push(await listenOne(host));
    }
  } catch (err) {
    for (const s of servers) {
      try {
        s.close();
      } catch {
        /* ignore */
      }
    }
    if (err.code === 'EADDRINUSE') {
      console.error('');
      console.error(`[us-terminal] Port ${PORT} is already in use (host ${err.host || HOSTS[0]}).`);
      console.error('  Fix: close the other process, or set a free port, e.g.');
      console.error('    set PORT=3848');
      console.error('    npm start');
      console.error('  Windows check:  netstat -ano | findstr :' + PORT);
      console.error('');
      process.exit(1);
    }
    if (err.code === 'EADDRNOTAVAIL' || err.code === 'EINVAL') {
      console.error(`[us-terminal] Cannot bind ${err.host}: ${err.message}`);
      console.error('  Try: set HOST=127.0.0.1');
      process.exit(1);
    }
    console.error(`[us-terminal] listen failed: ${err.message}`);
    process.exit(1);
  }

  console.log(`[us-terminal] Open → http://127.0.0.1:${PORT}`);
  console.log(`[us-terminal] snapshot: ${DATA}`);
  console.log('[us-terminal] Tip: on Windows prefer 127.0.0.1 (not only "localhost").');
}

main();
