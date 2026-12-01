#!/usr/bin/env node
/**
 * US Equity Pulse daemon
 * Polls Yahoo Finance chart API for SPY, ^GSPC (SPX), QQQ (+ optional ^VIX).
 * Writes atomic JSON snapshot → data/us_equity_pulse.json
 *
 * Usage:
 *   node src/us-equity-pulse.js            # one-shot
 *   node src/us-equity-pulse.js --daemon   # every POLL_MS (default 60s)
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkLogger, writeJsonAtomic, readJsonSafe, sleep } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'data', 'us_equity_pulse.json');
const LOG = join(ROOT, 'data', 'us-equity-pulse.log');
const log = mkLogger(LOG);

const POLL_MS = Number(process.env.POLL_MS || 60_000);
const YAHOO_UA = process.env.YAHOO_UA || 'Mozilla/5.0';

/** Display key → Yahoo chart symbol */
const SYMBOLS = [
  { key: 'SPY', yahoo: 'SPY', label: 'SPDR S&P 500 ETF', kind: 'etf' },
  { key: 'SPX', yahoo: '^GSPC', label: 'S&P 500 Index', kind: 'index' },
  { key: 'QQQ', yahoo: 'QQQ', label: 'Invesco QQQ Trust', kind: 'etf' },
  { key: 'VIX', yahoo: '^VIX', label: 'Cboe Volatility Index', kind: 'index', optional: true },
];

async function fetchChart(yahooSymbol, { range = '1d', interval = '5m' } = {}) {
  const encoded = encodeURIComponent(yahooSymbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=${range}&interval=${interval}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': YAHOO_UA },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${yahooSymbol}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result?.meta) throw new Error(`No chart meta for ${yahooSymbol}`);
  return result;
}

function quoteFromMeta(meta) {
  const price = meta.regularMarketPrice ?? null;
  const prevClose = meta.chartPreviousClose ?? meta.previousClose ?? null;
  const change =
    price != null && prevClose != null ? Number((price - prevClose).toFixed(4)) : null;
  const changePct =
    price != null && prevClose != null && prevClose !== 0
      ? Number((((price - prevClose) / prevClose) * 100).toFixed(4))
      : null;
  return {
    price,
    prevClose,
    open: meta.regularMarketOpen ?? null,
    high: meta.regularMarketDayHigh ?? null,
    low: meta.regularMarketDayLow ?? null,
    volume: meta.regularMarketVolume ?? null,
    change,
    changePct,
    asOf: meta.regularMarketTime ?? null,
    currency: meta.currency ?? 'USD',
    exchange: meta.exchangeName ?? meta.fullExchangeName ?? null,
    stale: false,
  };
}

function barsFromChart(result, interval) {
  const ts = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};
  const ohlcv = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null && h == null && l == null && c == null) continue;
    ohlcv.push({
      t: ts[i],
      o: o ?? null,
      h: h ?? null,
      l: l ?? null,
      c: c ?? null,
      v: q.volume?.[i] ?? null,
    });
  }
  return { interval, ohlcv };
}

async function fetchSymbol(sym) {
  // Intraday quote + 5m bars
  const intraday = await fetchChart(sym.yahoo, { range: '1d', interval: '5m' });
  await sleep(150);
  // Daily OHLCV for chart (~1y)
  const daily = await fetchChart(sym.yahoo, { range: '1y', interval: '1d' });

  const quote = {
    ...quoteFromMeta(intraday.meta),
    label: sym.label,
    kind: sym.kind,
    yahoo: sym.yahoo,
  };

  return {
    quote,
    barsDaily: barsFromChart(daily, '1d'),
    barsIntraday: barsFromChart(intraday, '5m'),
  };
}

async function runOnce() {
  log('Fetching US equity pulse (Yahoo)…');
  const payload = {
    timestamp: new Date().toISOString(),
    source: 'yahoo',
    symbols: {},
    bars: {},
    barsIntraday: {},
  };

  for (const sym of SYMBOLS) {
    try {
      const data = await fetchSymbol(sym);
      payload.symbols[sym.key] = data.quote;
      payload.bars[sym.key] = data.barsDaily;
      payload.barsIntraday[sym.key] = data.barsIntraday;
      const px = data.quote.price;
      const chg = data.quote.changePct;
      log(
        `  ✓ ${sym.key} ${px != null ? px.toFixed(2) : '—'} ` +
          `(${chg != null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : 'n/a'}) · ` +
          `daily bars=${data.barsDaily.ohlcv.length}`
      );
    } catch (err) {
      log(`  ✗ ${sym.key} failed: ${err.message}`);
    }
    await sleep(180);
  }

  // Carry last-known-good on failure (stale: true)
  const prev = readJsonSafe(OUT);
  if (prev?.symbols) {
    let carried = 0;
    for (const sym of SYMBOLS) {
      if (!payload.symbols[sym.key] && prev.symbols[sym.key]) {
        payload.symbols[sym.key] = { ...prev.symbols[sym.key], stale: true };
        carried++;
      }
      if (!payload.bars[sym.key] && prev.bars?.[sym.key]) {
        payload.bars[sym.key] = prev.bars[sym.key];
      }
      if (!payload.barsIntraday[sym.key] && prev.barsIntraday?.[sym.key]) {
        payload.barsIntraday[sym.key] = prev.barsIntraday[sym.key];
      }
    }
    if (carried > 0) log(`  recycled ${carried} symbol(s) from previous snapshot`);
  }

  writeJsonAtomic(OUT, payload);
  const n = Object.keys(payload.symbols).length;
  log(`Wrote ${OUT} (${n} symbols)`);
  return payload;
}

const daemon = process.argv.includes('--daemon');

if (daemon) {
  log(`Daemon mode · poll every ${POLL_MS}ms · out=${OUT}`);
  const tick = () => runOnce().catch((e) => log(`run failed: ${e.message}`));
  tick();
  setInterval(tick, POLL_MS);
} else {
  runOnce().catch((e) => {
    log(`fatal: ${e.message}`);
    process.exit(1);
  });
}
