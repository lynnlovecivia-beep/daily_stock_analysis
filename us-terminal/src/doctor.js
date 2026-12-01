#!/usr/bin/env node
/** Quick local diagnostics for "打不开" on Windows / CN networks. */

import { createConnection } from 'net';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readJsonSafe, loadEnvFiles } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
loadEnvFiles(ROOT);

const PORT = Number(process.env.PORT || 3847);
const BASE = (process.env.YAHOO_CHART_BASE || 'https://query1.finance.yahoo.com').replace(
  /\/$/,
  ''
);
const FINNHUB_API_KEY = (process.env.FINNHUB_API_KEY || '').trim();
const FINNHUB_API_BASE = (process.env.FINNHUB_API_BASE || 'https://finnhub.io/api/v1').replace(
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

  if (existsSync(join(ROOT, '.env.local'))) ok('.env.local present (keys not printed)');
  else if (existsSync(join(ROOT, '.env'))) ok('.env present (keys not printed)');
  else info('no .env.local — create from .env.local.example for FINNHUB_API_KEY');

  if (FINNHUB_API_KEY) ok('FINNHUB_API_KEY is set (value hidden)');
  else {
    bad('FINNHUB_API_KEY not set');
    info('CN 推荐：在 Cursor Dashboard → Secrets 或 us-terminal/.env.local 配置（勿粘贴到聊天）');
    info('  注册免费 key: https://finnhub.io/register');
  }

  const snap = join(ROOT, 'data', 'us_equity_pulse.json');
  const data = readJsonSafe(snap);
  if (data?.symbols && Object.keys(data.symbols).length) {
    const status = data.status || (data.ok === false ? 'error' : data.partial ? 'partial' : 'ok');
    ok(
      `snapshot present (${Object.keys(data.symbols).join(', ')}) status=${status} source=${data.source || '?'} pulseSeq=${data.pulseSeq ?? '—'} ok=${data.ok !== false}`
    );
    if (data.statusLabel) info(`statusLabel: ${data.statusLabel}`);
    if (data.fetchedAt) {
      info(`fetchedAt age: ${Math.round((Date.now() - data.fetchedAt) / 1000)}s · pollMs=${data.pollMs || '?'}`);
    }
    if (data.quoteSources) info(`quoteSources: ${JSON.stringify(data.quoteSources)}`);
    for (const [k, q] of Object.entries(data.symbols)) {
      const bars = data.bars?.[k];
      const n = bars?.ohlcv?.length ?? 0;
      info(
        `${k}: quoteSource=${q.quoteSource || data.quoteSources?.[k] || '?'} price=${q.price ?? '—'} stale=${Boolean(q.stale)} bars=${n}(${bars?.source || '—'})`
      );
      if (['SPY', 'QQQ', 'SPX'].includes(k)) {
        if (n >= 30) ok(`${k} chart bars ok (${n})`);
        else bad(`${k} chart bars thin (${n}) — need seed/ or FRED/STOOQ/Yahoo`);
      }
    }
    const seedSpy = join(ROOT, 'seed', 'SPY.json');
    if (existsSync(seedSpy)) ok('seed/SPY.json present (offline chart bootstrap)');
    else bad('seed/SPY.json missing — pull latest PR branch');
    if (data.finnhubOk) ok('finnhub ok · snapshot has fresh SPY/QQQ via Finnhub');
    else if (data.finnhubConfigured) info('snapshot finnhubOk=false (key configured but no fresh Finnhub quotes)');
    if (data.symbols?.SPX) {
      ok(`SPX present via ${data.symbols.SPX.quoteSource}${data.symbols.SPX.approx ? ' (approx)' : ''}`);
    } else {
      bad('SPX missing in snapshot');
    }
    if (data.warning) info(`snapshot warning: ${data.warning} — ${data.warningZh || data.messageZh || ''}`);
    if (data.error && status === 'error') {
      info(`snapshot error: ${data.error} — ${data.messageZh || data.errorDetail}`);
    } else if (data.error) {
      info(`ignoring legacy error field while status=${status}: ${data.error}`);
    }
  } else if (existsSync(snap)) {
    bad('snapshot file exists but has no symbols (all quote sources failed)');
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

  if (FINNHUB_API_KEY) {
    info('probing Finnhub quote: SPY (token hidden)');
    try {
      const res = await fetch(
        `${FINNHUB_API_BASE}/quote?symbol=SPY&token=${encodeURIComponent(FINNHUB_API_KEY)}`,
        { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
      );
      if (res.ok) {
        const q = await res.json();
        if (q?.c != null && !(q.c === 0 && q.t === 0)) {
          ok(`finnhub ok · SPY c=${q.c}`);
        } else {
          bad('Finnhub HTTP OK but empty quote — check plan/symbol');
        }
      } else {
        bad(`Finnhub HTTP ${res.status} (key not printed)`);
      }
    } catch (err) {
      bad(`Finnhub unreachable: ${err.message}`);
    }
  }

  info(`probing Yahoo chart: ${BASE}/v8/finance/chart/SPY?range=1d&interval=1d`);
  try {
    const res = await fetch(`${BASE}/v8/finance/chart/SPY?range=1d&interval=1d`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) ok(`Yahoo reachable (HTTP ${res.status})`);
    else bad(`Yahoo HTTP ${res.status} — SPY/QQQ quotes can still use Finnhub; SPX/VIX/bars need Yahoo or proxy`);
  } catch (err) {
    bad(`Yahoo unreachable: ${err.message}`);
    info('CN: prefer FINNHUB_API_KEY for SPY/QQQ; for SPX/VIX/bars set HTTPS_PROXY or YAHOO_CHART_BASE=query2');
  }

  console.log('');
  console.log(`Open UI: http://127.0.0.1:${PORT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
