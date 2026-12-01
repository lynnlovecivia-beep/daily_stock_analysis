#!/usr/bin/env node
/**
 * US Equity Pulse daemon
 *
 * Quotes:
 *   SPY/QQQ — Finnhub REST primary (FINNHUB_API_KEY), Yahoo fallback
 *   SPX    — Yahoo → Finnhub index attempt → FRED SP500 → Stooq → SPY×ratio proxy
 *   VIX    — Yahoo → FRED VIXCLS (optional)
 *
 * Bars:
 *   Yahoo (query1+query2) → Finnhub candle (paid; soft-fail) → Stooq CSV →
 *   FRED (SPX) → local quote history (always accumulates when quotes work)
 *
 * Env (never logged as values):
 *   FINNHUB_API_KEY, FRED_API_KEY, STOOQ_API_KEY
 *   YAHOO_CHART_BASE, POLL_MS, HTTPS_PROXY
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkLogger, writeJsonAtomic, readJsonSafe, sleep, loadEnvFiles } from './lib.js';
import {
  recordQuoteSample,
  seedDailyBars,
  loadHistoryBars,
  ensureSeededHistory,
  barsFromQuoteFallback,
  updateSpxSpyRatio,
  readSpxSpyRatio,
} from './history.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'data', 'us_equity_pulse.json');
const LOG = join(ROOT, 'data', 'us-equity-pulse.log');
const HISTORY_DIR = join(ROOT, 'data', 'history');
const SEED_DIR = join(ROOT, 'seed');
const RATIO_PATH = join(ROOT, 'data', 'spx_spy_ratio.json');
const log = mkLogger(LOG);

loadEnvFiles(ROOT);

const YAHOO_UA = process.env.YAHOO_UA || 'Mozilla/5.0';
const FINNHUB_API_BASE = (
  process.env.FINNHUB_API_BASE || 'https://finnhub.io/api/v1'
).replace(/\/$/, '');
const FRED_API_BASE = (
  process.env.FRED_API_BASE || 'https://api.stlouisfed.org/fred'
).replace(/\/$/, '');
const STOOQ_BASE = (process.env.STOOQ_BASE || 'https://stooq.com').replace(/\/$/, '');

const SYMBOLS = [
  { key: 'SPY', yahoo: 'SPY', finnhub: 'SPY', stooq: 'spy.us', label: 'SPDR S&P 500 ETF', kind: 'etf' },
  {
    key: 'SPX',
    yahoo: '^GSPC',
    // Free Finnhub usually rejects indices; do NOT use equity ticker "SPX".
    finnhub: ['^GSPC'],
    stooq: '^spx',
    fred: 'SP500',
    label: 'S&P 500 Index',
    kind: 'index',
  },
  { key: 'QQQ', yahoo: 'QQQ', finnhub: 'QQQ', stooq: 'qqq.us', label: 'Invesco QQQ Trust', kind: 'etf' },
  {
    key: 'VIX',
    yahoo: '^VIX',
    finnhub: null,
    fred: 'VIXCLS',
    label: 'Cboe Volatility Index',
    kind: 'index',
    optional: true,
  },
];

const PRIMARY_QUOTE_KEYS = ['SPY', 'QQQ'];
const INDEX_KEYS = ['SPX', 'VIX'];

function envKey(name) {
  return (process.env[name] || '').trim();
}

function pollMs() {
  // Finnhub-primary path is fast — default 15s so UI seq/age visibly moves
  const n = Number(process.env.POLL_MS || (envKey('FINNHUB_API_KEY') ? 15_000 : 60_000));
  return Number.isFinite(n) && n >= 5_000 ? n : 15_000;
}

function yahooTimeoutMs() {
  // CN: Yahoo often hangs until AbortSignal fires. Keep short when Finnhub is primary
  // so quote refresh is not blocked for minutes.
  if (process.env.YAHOO_TIMEOUT_MS) {
    const n = Number(process.env.YAHOO_TIMEOUT_MS);
    if (Number.isFinite(n) && n >= 500) return n;
  }
  return envKey('FINNHUB_API_KEY') ? 2_500 : 12_000;
}

function yahooBases() {
  const preferred = (process.env.YAHOO_CHART_BASE || '').replace(/\/$/, '');
  // Prefer query2 first when Finnhub is on (CN often blocks query1 harder)
  const list = envKey('FINNHUB_API_KEY')
    ? [preferred, 'https://query2.finance.yahoo.com', 'https://query1.finance.yahoo.com']
    : [preferred, 'https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  return [...new Set(list.filter(Boolean))];
}

/** When Finnhub is primary, skip Yahoo most ticks (it can hang ~minutes in CN). */
function shouldProbeYahoo(pulseSeq) {
  if (process.env.YAHOO_FORCE === '1') return true;
  if (!envKey('FINNHUB_API_KEY')) return true;
  const every = Math.max(2, Number(process.env.YAHOO_PROBE_EVERY || 10));
  // Never probe on the first tick — users need an immediate snapshot.
  // Probe on every Nth tick afterwards (10, 20, …).
  return pulseSeq > 1 && pulseSeq % every === 0;
}

function classifyFetchError(err, { triedFinnhub = false, triedYahoo = false } = {}) {
  const msg = String(err?.message || err || '');
  const cause = err?.cause;
  const code = cause?.code || err?.code || '';
  const networkish =
    code === 'ENOTFOUND' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    /fetch failed|network|timeout|aborted|ENOTFOUND|ECONNREFUSED|HTTP 403|HTTP 429/i.test(msg);

  if (networkish && triedYahoo && !triedFinnhub) {
    return {
      error: 'yahoo_unreachable',
      errorDetail: `${msg}${code ? ` (${code})` : ''}`,
      messageZh: envKey('FINNHUB_API_KEY')
        ? 'Yahoo 不可达。已配置 Finnhub 时应仍有 SPY/QQQ；请重启 npm start 并看 doctor。'
        : '无法连接 Yahoo（国内常见 403）。请在 .env.local 设置 FINNHUB_API_KEY（勿贴聊天）。',
    };
  }
  if (networkish && triedFinnhub) {
    return {
      error: 'quote_unreachable',
      errorDetail: `${msg}${code ? ` (${code})` : ''}`,
      messageZh: '行情源不可达。检查 FINNHUB_API_KEY / 网络 / HTTPS_PROXY。',
    };
  }
  return {
    error: 'quote_fetch_failed',
    errorDetail: msg,
    messageZh: '行情拉取失败。见 data/us-equity-pulse.log 或 npm run doctor。',
  };
}

async function fetchYahooChart(yahooSymbol, { range = '1d', interval = '5m' } = {}) {
  let lastErr = null;
  const timeoutMs = yahooTimeoutMs();
  const bases = yahooBases();
  // With Finnhub primary, only try one host per tick to avoid stacking timeouts
  const tryBases = envKey('FINNHUB_API_KEY') ? bases.slice(0, 1) : bases;
  for (const base of tryBases) {
    try {
      const encoded = encodeURIComponent(yahooSymbol);
      const url = `${base}/v8/finance/chart/${encoded}?range=${range}&interval=${interval}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': YAHOO_UA, Accept: 'application/json', 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} @ ${base}`);
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result?.meta) throw new Error(`No chart meta @ ${base}`);
      result.__yahooBase = base;
      return result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Yahoo failed for ${yahooSymbol}`);
}

function quoteFromYahooMeta(meta) {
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
    quoteSource: 'yahoo',
  };
}

function barsFromChart(result, interval, source = 'yahoo') {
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
  return { interval, source, ohlcv };
}

async function fetchFinnhubQuote(finnhubSymbol) {
  const key = envKey('FINNHUB_API_KEY');
  if (!key) throw new Error('FINNHUB_API_KEY not set');
  // cache-buster so intermediaries cannot stick a stale quote body
  const url =
    `${FINNHUB_API_BASE}/quote?symbol=${encodeURIComponent(finnhubSymbol)}` +
    `&token=${encodeURIComponent(key)}&_=${Date.now()}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 120);
    } catch {
      /* ignore */
    }
    throw new Error(`Finnhub HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const q = await res.json();
  if (q?.error) throw new Error(`Finnhub: ${q.error}`);
  if (q == null || (q.c === 0 && q.pc === 0 && q.t === 0)) {
    throw new Error(`Finnhub empty quote for ${finnhubSymbol}`);
  }
  const price = q.c ?? null;
  const prevClose = q.pc ?? null;
  const change =
    q.d != null
      ? Number(Number(q.d).toFixed(4))
      : price != null && prevClose != null
        ? Number((price - prevClose).toFixed(4))
        : null;
  const changePct =
    q.dp != null
      ? Number(Number(q.dp).toFixed(4))
      : price != null && prevClose != null && prevClose !== 0
        ? Number((((price - prevClose) / prevClose) * 100).toFixed(4))
        : null;
  return {
    price,
    prevClose,
    open: q.o ?? null,
    high: q.h ?? null,
    low: q.l ?? null,
    volume: null,
    change,
    changePct,
    asOf: q.t ?? Math.floor(Date.now() / 1000),
    currency: 'USD',
    exchange: null,
    stale: false,
    quoteSource: 'finnhub',
  };
}

/** Finnhub candles — usually paid for US; soft-fail on free. */
async function fetchFinnhubCandles(symbol, resolution = 'D', days = 365) {
  const key = envKey('FINNHUB_API_KEY');
  if (!key) throw new Error('no finnhub key');
  const to = Math.floor(Date.now() / 1000);
  const from = to - days * 86400;
  const url =
    `${FINNHUB_API_BASE}/stock/candle?symbol=${encodeURIComponent(symbol)}` +
    `&resolution=${resolution}&from=${from}&to=${to}&token=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Finnhub candle HTTP ${res.status}`);
  const j = await res.json();
  if (j?.s !== 'ok' || !Array.isArray(j.t) || !j.t.length) {
    throw new Error(`Finnhub candle unavailable (${j?.s || j?.error || 'empty'})`);
  }
  const ohlcv = j.t.map((t, i) => ({
    t,
    o: j.o?.[i] ?? null,
    h: j.h?.[i] ?? null,
    l: j.l?.[i] ?? null,
    c: j.c?.[i] ?? null,
    v: j.v?.[i] ?? null,
  }));
  return { interval: resolution === 'D' ? '1d' : resolution, source: 'finnhub', ohlcv };
}

async function fetchFredSeries(seriesId, limit = 260) {
  const key = envKey('FRED_API_KEY');
  if (!key) throw new Error('FRED_API_KEY not set');
  const url =
    `${FRED_API_BASE}/series/observations?series_id=${encodeURIComponent(seriesId)}` +
    `&api_key=${encodeURIComponent(key)}&file_type=json&sort_order=desc&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`FRED HTTP ${res.status}`);
  const j = await res.json();
  const obs = (j?.observations || []).filter((o) => o.value != null && o.value !== '.');
  if (!obs.length) throw new Error(`FRED empty ${seriesId}`);
  // newest first → reverse for bars
  const ohlcv = obs
    .slice()
    .reverse()
    .map((o) => {
      const c = Number(o.value);
      const t = Math.floor(Date.parse(`${o.date}T20:00:00Z`) / 1000);
      return { t, o: c, h: c, l: c, c, v: null };
    });
  const last = ohlcv[ohlcv.length - 1];
  const prev = ohlcv.length > 1 ? ohlcv[ohlcv.length - 2] : null;
  const quote = {
    price: last.c,
    prevClose: prev?.c ?? null,
    open: last.o,
    high: last.h,
    low: last.l,
    volume: null,
    change: prev ? Number((last.c - prev.c).toFixed(4)) : null,
    changePct:
      prev && prev.c
        ? Number((((last.c - prev.c) / prev.c) * 100).toFixed(4))
        : null,
    asOf: last.t,
    currency: 'USD',
    exchange: 'FRED',
    stale: false,
    quoteSource: 'fred',
  };
  return { quote, barsDaily: { interval: '1d', source: 'fred', ohlcv } };
}

async function fetchStooqDaily(stooqSymbol) {
  const key = envKey('STOOQ_API_KEY');
  let url = `${STOOQ_BASE}/q/d/l/?s=${encodeURIComponent(stooqSymbol)}&i=d`;
  if (key) url += `&apikey=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/csv,*/*' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const text = await res.text();
  if (!/^Date,/im.test(text)) throw new Error('Stooq returned non-CSV (key/captcha?)');
  const lines = text.trim().split(/\r?\n/).slice(1);
  const ohlcv = [];
  for (const line of lines) {
    const [date, o, h, l, c, v] = line.split(',');
    if (!date || !c || c === 'null') continue;
    const t = Math.floor(Date.parse(`${date}T20:00:00Z`) / 1000);
    if (!Number.isFinite(t)) continue;
    ohlcv.push({
      t,
      o: o === 'null' ? null : Number(o),
      h: h === 'null' ? null : Number(h),
      l: l === 'null' ? null : Number(l),
      c: Number(c),
      v: v === 'null' || v === undefined ? null : Number(v),
    });
  }
  if (!ohlcv.length) throw new Error('Stooq empty');
  const last = ohlcv[ohlcv.length - 1];
  const prev = ohlcv.length > 1 ? ohlcv[ohlcv.length - 2] : null;
  return {
    quote: {
      price: last.c,
      prevClose: prev?.c ?? null,
      open: last.o,
      high: last.h,
      low: last.l,
      volume: last.v,
      change: prev ? Number((last.c - prev.c).toFixed(4)) : null,
      changePct:
        prev?.c ? Number((((last.c - prev.c) / prev.c) * 100).toFixed(4)) : null,
      asOf: last.t,
      currency: 'USD',
      exchange: 'Stooq',
      stale: false,
      quoteSource: 'stooq',
    },
    barsDaily: { interval: '1d', source: 'stooq', ohlcv: ohlcv.slice(-260) },
  };
}

function syntheticBarsFromQuote(quote) {
  if (!quote?.price) return null;
  const t = quote.asOf || Math.floor(Date.now() / 1000);
  const prevT = t - 86400;
  const ohlcv = [];
  if (quote.prevClose != null) {
    ohlcv.push({
      t: prevT,
      o: quote.prevClose,
      h: quote.prevClose,
      l: quote.prevClose,
      c: quote.prevClose,
      v: null,
    });
  }
  ohlcv.push({
    t,
    o: quote.open ?? quote.price,
    h: quote.high ?? quote.price,
    l: quote.low ?? quote.price,
    c: quote.price,
    v: quote.volume ?? null,
  });
  return { interval: '1d', source: 'quote-synthetic', ohlcv };
}

function spyProxySpx(spyQuote) {
  if (!spyQuote?.price) throw new Error('no SPY for proxy');
  const ratio = readSpxSpyRatio(RATIO_PATH, 10);
  const price = Number((spyQuote.price * ratio).toFixed(2));
  const prevClose =
    spyQuote.prevClose != null ? Number((spyQuote.prevClose * ratio).toFixed(2)) : null;
  const open = spyQuote.open != null ? Number((spyQuote.open * ratio).toFixed(2)) : null;
  const high = spyQuote.high != null ? Number((spyQuote.high * ratio).toFixed(2)) : null;
  const low = spyQuote.low != null ? Number((spyQuote.low * ratio).toFixed(2)) : null;
  return {
    price,
    prevClose,
    open,
    high,
    low,
    volume: null,
    change: prevClose != null ? Number((price - prevClose).toFixed(4)) : spyQuote.change,
    changePct: spyQuote.changePct,
    asOf: spyQuote.asOf || Math.floor(Date.now() / 1000),
    currency: 'USD',
    exchange: 'SPY×ratio',
    stale: false,
    quoteSource: 'spy-proxy',
    approx: true,
    ratio,
  };
}

async function fetchYahooBarsBundle(sym) {
  const intraday = await fetchYahooChart(sym.yahoo, { range: '1d', interval: '5m' });
  await sleep(120);
  const daily = await fetchYahooChart(sym.yahoo, { range: '1y', interval: '1d' });
  return {
    quoteFromChart: quoteFromYahooMeta(intraday.meta),
    barsDaily: barsFromChart(daily, '1d', 'yahoo'),
    barsIntraday: barsFromChart(intraday, '5m', 'yahoo'),
    yahooBase: intraday.__yahooBase || daily.__yahooBase,
  };
}

function pickBestBars(candidates) {
  let best = null;
  for (const c of candidates) {
    if (!c?.ohlcv?.length) continue;
    if (!best || c.ohlcv.length > best.ohlcv.length) best = c;
  }
  return best;
}

async function resolveBars(sym, quote, { probeYahoo = true } = {}) {
  const errors = [];

  // 0) Always bootstrap committed seed + merge live quote into local history
  ensureSeededHistory(HISTORY_DIR, SEED_DIR, sym.key);
  let local = null;
  if (quote) {
    local = recordQuoteSample(HISTORY_DIR, sym.key, quote);
  }
  if (!local) local = loadHistoryBars(HISTORY_DIR, sym.key);
  // Re-ensure after quote sample so seed+today merge is complete
  const seeded = ensureSeededHistory(HISTORY_DIR, SEED_DIR, sym.key);

  // 1) Yahoo (optional — skipped most Finnhub ticks because CN timeouts stall refresh)
  if (probeYahoo) {
    try {
      const y = await fetchYahooBarsBundle(sym);
      seedDailyBars(HISTORY_DIR, sym.key, y.barsDaily.ohlcv);
      return { ...y, triedYahoo: true, partialErrors: errors };
    } catch (err) {
      errors.push(`yahoo-bars:${err.message}`);
    }
  } else {
    errors.push('yahoo-bars:skipped_fast_refresh');
  }

  // 2) Finnhub candles (often paid) — only on Yahoo-probe ticks
  const fhSym = Array.isArray(sym.finnhub) ? sym.finnhub[0] : sym.finnhub;
  if (probeYahoo && fhSym && envKey('FINNHUB_API_KEY')) {
    try {
      const daily = await fetchFinnhubCandles(fhSym, 'D', 365);
      seedDailyBars(HISTORY_DIR, sym.key, daily.ohlcv);
      return {
        barsDaily: daily,
        barsIntraday: null,
        quoteFromChart: null,
        triedYahoo: false,
        partialErrors: errors,
      };
    } catch (err) {
      errors.push(`finnhub-candle:${err.message}`);
    }
  }

  // 3) Stooq / FRED on probe ticks (optional keys / may 403 without)
  if (probeYahoo && sym.stooq) {
    try {
      const s = await fetchStooqDaily(sym.stooq);
      seedDailyBars(HISTORY_DIR, sym.key, s.barsDaily.ohlcv);
      return {
        barsDaily: s.barsDaily,
        barsIntraday: null,
        quoteFromChart: s.quote,
        triedYahoo: false,
        partialErrors: errors,
      };
    } catch (err) {
      errors.push(`stooq:${err.message}`);
    }
  }

  if (probeYahoo && sym.fred && envKey('FRED_API_KEY')) {
    try {
      const f = await fetchFredSeries(sym.fred, 260);
      seedDailyBars(HISTORY_DIR, sym.key, f.barsDaily.ohlcv);
      return {
        barsDaily: f.barsDaily,
        barsIntraday: null,
        quoteFromChart: f.quote,
        triedYahoo: false,
        partialErrors: errors,
      };
    } catch (err) {
      errors.push(`fred-bars:${err.message}`);
    }
  }

  // 4) Seeded local history / quote fallback — must never leave SPY/QQQ chart empty
  const bestDaily = pickBestBars([
    seeded?.barsDaily,
    local?.barsDaily,
    loadHistoryBars(HISTORY_DIR, sym.key)?.barsDaily,
    barsFromQuoteFallback(quote),
    syntheticBarsFromQuote(quote),
  ]);
  const bestIntra =
    seeded?.barsIntraday?.ohlcv?.length
      ? seeded.barsIntraday
      : local?.barsIntraday?.ohlcv?.length
        ? local.barsIntraday
        : null;

  if (bestDaily) {
    return {
      barsDaily: bestDaily,
      barsIntraday: bestIntra,
      quoteFromChart: null,
      triedYahoo: probeYahoo,
      partialErrors: errors,
    };
  }
  return {
    barsDaily: null,
    barsIntraday: null,
    quoteFromChart: null,
    triedYahoo: probeYahoo,
    partialErrors: errors,
  };
}

async function fetchSymbol(sym, ctx = {}) {
  const errors = [];
  let quote = null;
  let triedFinnhub = false;
  let triedYahoo = false;
  let yahooBundle = null;
  let fredBundle = null;
  let stooqBundle = null;
  const hasFh = Boolean(envKey('FINNHUB_API_KEY'));
  const probeYahoo = ctx.probeYahoo !== false;
  const fhList = Array.isArray(sym.finnhub)
    ? sym.finnhub
    : sym.finnhub
      ? [sym.finnhub]
      : [];

  // --- Quotes ---
  if (hasFh && fhList.length) {
    for (const fs of fhList) {
      triedFinnhub = true;
      try {
        quote = await fetchFinnhubQuote(fs);
        await sleep(40);
        break;
      } catch (err) {
        errors.push(`finnhub:${fs}:${err.message}`);
      }
    }
  }

  // SPX fast path: prefer spy-proxy over Yahoo hang when Finnhub primary
  if (!quote && sym.key === 'SPX' && hasFh && ctx.spyQuote && !probeYahoo) {
    try {
      quote = spyProxySpx(ctx.spyQuote);
      log(`  · SPX via SPY×ratio (${quote.ratio}) [fast]`);
    } catch (err) {
      errors.push(`spy-proxy:${err.message}`);
    }
  }

  if (!quote && probeYahoo) {
    triedYahoo = true;
    try {
      yahooBundle = await fetchYahooBarsBundle(sym);
      quote = yahooBundle.quoteFromChart;
    } catch (err) {
      errors.push(`yahoo:${err.message}`);
    }
  } else if (!quote && !probeYahoo) {
    errors.push('yahoo:skipped_fast_refresh');
  }

  if (!quote && sym.fred && envKey('FRED_API_KEY')) {
    try {
      fredBundle = await fetchFredSeries(sym.fred, 5);
      quote = fredBundle.quote;
    } catch (err) {
      errors.push(`fred:${err.message}`);
    }
  }

  if (!quote && probeYahoo && sym.stooq) {
    try {
      stooqBundle = await fetchStooqDaily(sym.stooq);
      quote = stooqBundle.quote;
    } catch (err) {
      errors.push(`stooq:${err.message}`);
    }
  }

  if (!quote && sym.key === 'SPX' && ctx.spyQuote) {
    try {
      quote = spyProxySpx(ctx.spyQuote);
      log(`  · SPX via SPY×ratio (${quote.ratio})`);
    } catch (err) {
      errors.push(`spy-proxy:${err.message}`);
    }
  }

  if (!quote) {
    const err = new Error(errors.join(' | ') || 'no quote');
    err.triedFinnhub = triedFinnhub;
    err.triedYahoo = triedYahoo;
    throw err;
  }

  // --- Bars ---
  let barsDaily = null;
  let barsIntraday = null;
  if (yahooBundle) {
    barsDaily = yahooBundle.barsDaily;
    barsIntraday = yahooBundle.barsIntraday;
    seedDailyBars(HISTORY_DIR, sym.key, barsDaily.ohlcv);
    if (quote.quoteSource === 'finnhub' && yahooBundle.quoteFromChart?.volume != null) {
      quote = {
        ...quote,
        volume: yahooBundle.quoteFromChart.volume,
        exchange: quote.exchange || yahooBundle.quoteFromChart.exchange,
      };
    }
  } else if (fredBundle?.barsDaily) {
    barsDaily = fredBundle.barsDaily;
    seedDailyBars(HISTORY_DIR, sym.key, barsDaily.ohlcv);
  } else if (stooqBundle?.barsDaily) {
    barsDaily = stooqBundle.barsDaily;
    seedDailyBars(HISTORY_DIR, sym.key, barsDaily.ohlcv);
  } else {
    const resolved = await resolveBars(sym, quote, { probeYahoo });
    barsDaily = resolved.barsDaily;
    barsIntraday = resolved.barsIntraday;
    triedYahoo = triedYahoo || resolved.triedYahoo;
    errors.push(...resolved.partialErrors);
    if (!quote.volume && resolved.quoteFromChart?.volume != null) {
      quote = { ...quote, volume: resolved.quoteFromChart.volume };
    }
  }

  const hist = recordQuoteSample(HISTORY_DIR, sym.key, quote);
  const seeded = ensureSeededHistory(HISTORY_DIR, SEED_DIR, sym.key);
  barsDaily = pickBestBars([
    barsDaily,
    seeded?.barsDaily,
    hist?.barsDaily,
    barsFromQuoteFallback(quote),
    syntheticBarsFromQuote(quote),
  ]);
  if (!barsIntraday?.ohlcv?.length && seeded?.barsIntraday?.ohlcv?.length) {
    barsIntraday = seeded.barsIntraday;
  } else if (!barsIntraday?.ohlcv?.length && hist?.barsIntraday?.ohlcv?.length) {
    barsIntraday = hist.barsIntraday;
  }

  quote = {
    ...quote,
    label: sym.label,
    kind: sym.kind,
    yahoo: sym.yahoo,
    finnhub: fhList[0] || null,
  };

  return {
    quote,
    barsDaily,
    barsIntraday,
    triedFinnhub,
    triedYahoo,
    partialErrors: errors,
  };
}

function summarizeSource(quoteSources) {
  const set = new Set(Object.values(quoteSources).filter(Boolean));
  if (set.size === 0) return 'none';
  if (set.size === 1) return [...set][0];
  return [...set].sort().join('+');
}

function isFreshQuote(q) {
  return Boolean(q && !q.stale && q.price != null);
}

function finalizeStatus(payload, { lastErr, anyTriedFinnhub, anyTriedYahoo }) {
  const freshPrimary = PRIMARY_QUOTE_KEYS.filter((k) => isFreshQuote(payload.symbols[k]));
  const freshAny = Object.keys(payload.symbols).filter((k) => isFreshQuote(payload.symbols[k]));
  const finnhubPrimary = freshPrimary.filter(
    (k) => (payload.quoteSources[k] || payload.symbols[k]?.quoteSource) === 'finnhub'
  );

  const yahooBarsMissing = PRIMARY_QUOTE_KEYS.some(
    (k) =>
      isFreshQuote(payload.symbols[k]) &&
      !(payload.bars[k]?.ohlcv?.length > 1) &&
      payload.bars[k]?.source === 'quote-synthetic'
  );
  const noRealBars = PRIMARY_QUOTE_KEYS.some(
    (k) => isFreshQuote(payload.symbols[k]) && !(payload.bars[k]?.ohlcv?.length > 0)
  );
  const indicesMissing = INDEX_KEYS.filter((k) => !payload.symbols[k]);
  const indicesStaleOnly = INDEX_KEYS.filter((k) => payload.symbols[k]?.stale);
  const spxProxy = payload.symbols.SPX?.quoteSource === 'spy-proxy';
  const yahooDegraded =
    yahooBarsMissing ||
    noRealBars ||
    indicesMissing.length > 0 ||
    indicesStaleOnly.length > 0 ||
    spxProxy ||
    Object.values(payload.fetchErrors).some((e) => /yahoo/i.test(String(e)));

  payload.finnhubOk = finnhubPrimary.length > 0;
  payload.yahooOk =
    freshAny.some(
      (k) => (payload.quoteSources[k] || payload.symbols[k]?.quoteSource) === 'yahoo'
    ) && !yahooDegraded;
  payload.primaryQuotes = freshPrimary;
  payload.statusLabel =
    finnhubPrimary.length > 0
      ? `${finnhubPrimary.join('/')} · Finnhub`
      : freshPrimary.length > 0
        ? `${freshPrimary.join('/')} · ${summarizeSource(
            Object.fromEntries(freshPrimary.map((k) => [k, payload.quoteSources[k]]))
          )}`
        : null;

  if (freshPrimary.length === 0) {
    const classified = classifyFetchError(lastErr || new Error('all symbols failed'), {
      triedFinnhub: anyTriedFinnhub,
      triedYahoo: anyTriedYahoo,
    });
    const hasStale = Object.keys(payload.symbols).length > 0;
    payload.status = 'error';
    payload.ok = hasStale;
    payload.partial = false;
    payload.error = classified.error;
    payload.errorDetail = classified.errorDetail;
    payload.warning = null;
    payload.warningZh = null;
    payload.messageZh = classified.messageZh;
    if (!hasStale) payload.ok = false;
    return;
  }

  payload.error = null;
  payload.errorDetail = null;

  if (yahooDegraded) {
    payload.status = 'partial';
    payload.ok = true;
    payload.partial = true;
    payload.warning = 'degraded_yahoo_or_proxy';
    const bits = [];
    if (spxProxy) bits.push('SPX≈SPY×ratio');
    if (indicesMissing.length) bits.push(`缺${indicesMissing.join('/')}`);
    if (yahooBarsMissing || noRealBars) bits.push('K线降级(本地历史/合成)');
    payload.warningZh =
      `${payload.statusLabel || 'SPY/QQQ'} 报价正常并持续刷新。` +
      `${bits.join('；') || '部分源降级'}。` +
      `可选 FRED_API_KEY / STOOQ_API_KEY / HTTPS_PROXY 增强 SPX 与长 K 线。`;
    payload.messageZh = payload.warningZh;
    return;
  }

  payload.status = 'ok';
  payload.ok = true;
  payload.partial = false;
  payload.warning = null;
  payload.warningZh = null;
  payload.messageZh = null;
}

async function runOnce() {
  loadEnvFiles(ROOT); // pick up .env.local changes without full process restart
  const hasFh = Boolean(envKey('FINNHUB_API_KEY'));
  const mode = hasFh
    ? `Finnhub primary + multi-fallback · poll=${pollMs()}ms`
    : `Yahoo/multi-fallback · poll=${pollMs()}ms`;
  log(`Fetching US equity pulse (${mode})…`);

  // Bootstrap charts from committed seed so CN (Yahoo 403) never starts empty
  for (const sym of SYMBOLS) {
    const seeded = ensureSeededHistory(HISTORY_DIR, SEED_DIR, sym.key);
    if (seeded?.barsDaily?.ohlcv?.length) {
      log(`  seed ${sym.key}: ${seeded.barsDaily.ohlcv.length} daily bars (${seeded.barsDaily.source})`);
    }
  }

  const prev = readJsonSafe(OUT);
  const pulseSeq = (prev?.pulseSeq || 0) + 1;

  const payload = {
    timestamp: new Date().toISOString(),
    fetchedAt: Date.now(),
    pulseSeq,
    pollMs: pollMs(),
    source: hasFh ? 'finnhub+fallback' : 'yahoo+fallback',
    chartBase: yahooBases()[0],
    finnhubConfigured: hasFh,
    status: 'ok',
    ok: true,
    partial: false,
    finnhubOk: false,
    yahooOk: false,
    primaryQuotes: [],
    statusLabel: null,
    error: null,
    errorDetail: null,
    warning: null,
    warningZh: null,
    messageZh: null,
    symbols: {},
    quoteSources: {},
    bars: {},
    barsIntraday: {},
    fetchErrors: {},
  };

  let lastErr = null;
  let anyTriedFinnhub = false;
  let anyTriedYahoo = false;
  const probeYahoo = shouldProbeYahoo(pulseSeq);
  const ctx = { spyQuote: null, probeYahoo };
  if (!probeYahoo) {
    log('  fast refresh (Finnhub quotes + local bars; Yahoo probe skipped this tick)');
  } else {
    log(`  yahoo probe tick (timeout=${yahooTimeoutMs()}ms)`);
  }

  // Fetch SPY first so SPX proxy can use it
  const ordered = [
    ...SYMBOLS.filter((s) => s.key === 'SPY'),
    ...SYMBOLS.filter((s) => s.key !== 'SPY'),
  ];

  for (const sym of ordered) {
    try {
      const data = await fetchSymbol(sym, ctx);
      const quoteSource = data.quote.quoteSource || null;
      payload.symbols[sym.key] = { ...data.quote, quoteSource };
      payload.quoteSources[sym.key] = quoteSource;
      if (sym.key === 'SPY') ctx.spyQuote = data.quote;
      if (data.barsDaily) payload.bars[sym.key] = data.barsDaily;
      if (data.barsIntraday) payload.barsIntraday[sym.key] = data.barsIntraday;
      anyTriedFinnhub = anyTriedFinnhub || data.triedFinnhub;
      anyTriedYahoo = anyTriedYahoo || data.triedYahoo;
      if (data.partialErrors.length) {
        payload.fetchErrors[sym.key] = data.partialErrors.join(' | ');
      }
      // Learn SPX/SPY ratio when both real
      if (
        sym.key === 'SPX' &&
        ctx.spyQuote?.price &&
        data.quote.price &&
        data.quote.quoteSource !== 'spy-proxy'
      ) {
        updateSpxSpyRatio(RATIO_PATH, data.quote.price, ctx.spyQuote.price);
      }
      const px = data.quote.price;
      const chg = data.quote.changePct;
      log(
        `  ✓ ${sym.key} [quoteSource=${quoteSource}] ${px != null ? px.toFixed(2) : '—'} ` +
          `(${chg != null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : 'n/a'}) · ` +
          `bars=${data.barsDaily?.ohlcv?.length ?? 0} (${data.barsDaily?.source || '—'})`
      );
    } catch (err) {
      lastErr = err;
      anyTriedFinnhub = anyTriedFinnhub || Boolean(err.triedFinnhub);
      anyTriedYahoo = anyTriedYahoo || Boolean(err.triedYahoo);
      payload.fetchErrors[sym.key] = String(err.message || err);
      log(`  ✗ ${sym.key} failed: ${err.message}`);
    }
    await sleep(150);
  }

  // If SPX still missing but SPY ok, force proxy
  if (!payload.symbols.SPX && ctx.spyQuote) {
    try {
      const q = spyProxySpx(ctx.spyQuote);
      payload.symbols.SPX = {
        ...q,
        label: 'S&P 500 Index',
        kind: 'index',
        yahoo: '^GSPC',
        finnhub: null,
        quoteSource: 'spy-proxy',
      };
      payload.quoteSources.SPX = 'spy-proxy';
      const hist = recordQuoteSample(HISTORY_DIR, 'SPX', q);
      if (hist?.barsDaily) payload.bars.SPX = hist.barsDaily;
      else payload.bars.SPX = syntheticBarsFromQuote(q);
      log(`  ✓ SPX [quoteSource=spy-proxy] ${q.price.toFixed(2)} (ratio=${q.ratio})`);
    } catch (err) {
      payload.fetchErrors.SPX = `spy-proxy:${err.message}`;
    }
  }

  payload.source = summarizeSource(payload.quoteSources) || payload.source;

  if (prev?.symbols) {
    let carried = 0;
    for (const sym of SYMBOLS) {
      if (!payload.symbols[sym.key] && prev.symbols[sym.key]) {
        const quoteSource =
          prev.quoteSources?.[sym.key] || prev.symbols[sym.key].quoteSource || null;
        payload.symbols[sym.key] = { ...prev.symbols[sym.key], stale: true, quoteSource };
        payload.quoteSources[sym.key] = quoteSource;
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

  // Guarantee SPY/QQQ(/SPX) charts are never empty in the snapshot
  for (const key of ['SPY', 'QQQ', 'SPX', 'VIX']) {
    const n = payload.bars[key]?.ohlcv?.length || 0;
    if (n >= 2) continue;
    const seeded = ensureSeededHistory(HISTORY_DIR, SEED_DIR, key);
    const q = payload.symbols[key];
    const fallback = pickBestBars([
      seeded?.barsDaily,
      barsFromQuoteFallback(q),
      syntheticBarsFromQuote(q),
      payload.bars[key],
    ]);
    if (fallback?.ohlcv?.length) {
      payload.bars[key] = fallback;
      if (!payload.barsIntraday[key] && seeded?.barsIntraday?.ohlcv?.length) {
        payload.barsIntraday[key] = seeded.barsIntraday;
      }
      log(`  chart-fill ${key}: ${fallback.ohlcv.length} bars (${fallback.source})`);
    }
  }

  finalizeStatus(payload, { lastErr, anyTriedFinnhub, anyTriedYahoo });
  writeJsonAtomic(OUT, payload);
  log(
    `Wrote ${OUT} (seq=${pulseSeq}, status=${payload.status}, source=${payload.source}, ok=${payload.ok})`
  );
  return payload;
}

const daemon = process.argv.includes('--daemon');

if (daemon) {
  log(`Daemon mode · finnhub=${Boolean(envKey('FINNHUB_API_KEY'))} · out=${OUT}`);
  let running = false;
  const tick = async () => {
    if (running) {
      log('  skip overlapping tick');
      return;
    }
    running = true;
    try {
      await runOnce();
    } catch (e) {
      log(`run failed: ${e.message}`);
    } finally {
      running = false;
    }
  };
  const loop = async () => {
    await tick();
    setTimeout(loop, pollMs());
  };
  loop();
} else {
  runOnce()
    .then((payload) => {
      if (payload.status === 'error' && !payload.primaryQuotes?.length) {
        console.error(
          '[us-terminal] No SPY/QQQ quotes. Set FINNHUB_API_KEY in .env.local or fix Yahoo. See log.'
        );
        process.exitCode = 2;
      } else if (payload.status === 'partial') {
        console.log(
          `[us-terminal] partial ok: ${payload.statusLabel || 'SPY/QQQ'} seq=${payload.pulseSeq}`
        );
      }
    })
    .catch((e) => {
      log(`fatal: ${e.message}`);
      process.exit(1);
    });
}
