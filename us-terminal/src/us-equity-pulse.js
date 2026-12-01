#!/usr/bin/env node
/**
 * US Equity Pulse daemon
 * Quotes: Finnhub REST primary for SPY/QQQ when FINNHUB_API_KEY is set;
 *         Yahoo fallback (and for SPX/^GSPC, VIX — Finnhub free tier has no indices).
 * Bars:   Yahoo chart API (best-effort; recycle previous on failure).
 *
 * Usage:
 *   node src/us-equity-pulse.js            # one-shot
 *   node src/us-equity-pulse.js --daemon   # every POLL_MS (default 60s)
 *
 * Env:
 *   FINNHUB_API_KEY   free key from https://finnhub.io — prefer via .env.local or Cursor secret
 *   FINNHUB_API_BASE  default https://finnhub.io/api/v1
 *   YAHOO_CHART_BASE  default https://query1.finance.yahoo.com
 *                     try https://query2.finance.yahoo.com if query1 is blocked
 *   HTTPS_PROXY / HTTP_PROXY  system proxy (Node fetch respects these on recent Node)
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkLogger, writeJsonAtomic, readJsonSafe, sleep, loadEnvFiles } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'data', 'us_equity_pulse.json');
const LOG = join(ROOT, 'data', 'us-equity-pulse.log');
const log = mkLogger(LOG);

loadEnvFiles(ROOT);

const POLL_MS = Number(process.env.POLL_MS || 60_000);
const YAHOO_UA = process.env.YAHOO_UA || 'Mozilla/5.0';
const YAHOO_CHART_BASE = (
  process.env.YAHOO_CHART_BASE || 'https://query1.finance.yahoo.com'
).replace(/\/$/, '');
const FINNHUB_API_KEY = (process.env.FINNHUB_API_KEY || '').trim();
const FINNHUB_API_BASE = (
  process.env.FINNHUB_API_BASE || 'https://finnhub.io/api/v1'
).replace(/\/$/, '');
const HAS_FINNHUB = Boolean(FINNHUB_API_KEY);

/** Display key → Yahoo / Finnhub symbols */
const SYMBOLS = [
  {
    key: 'SPY',
    yahoo: 'SPY',
    finnhub: 'SPY',
    label: 'SPDR S&P 500 ETF',
    kind: 'etf',
  },
  {
    key: 'SPX',
    yahoo: '^GSPC',
    finnhub: null, // free Finnhub: indices not supported
    label: 'S&P 500 Index',
    kind: 'index',
  },
  {
    key: 'QQQ',
    yahoo: 'QQQ',
    finnhub: 'QQQ',
    label: 'Invesco QQQ Trust',
    kind: 'etf',
  },
  {
    key: 'VIX',
    yahoo: '^VIX',
    finnhub: null, // free Finnhub: indices not supported
    label: 'Cboe Volatility Index',
    kind: 'index',
    optional: true,
  },
];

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

  if (triedFinnhub && !HAS_FINNHUB) {
    /* unreachable */
  }

  if (networkish && triedYahoo && !triedFinnhub) {
    return {
      error: 'yahoo_unreachable',
      errorDetail: `${msg}${code ? ` (${code})` : ''}`,
      messageZh: HAS_FINNHUB
        ? 'Yahoo 不可达；已配置 FINNHUB_API_KEY 时应优先走 Finnhub。请查看日志或运行 npm run doctor。'
        : '无法连接 Yahoo（国内网络常见 403/阻断）。请在 us-terminal/.env.local 设置 FINNHUB_API_KEY（勿贴到聊天），或设 HTTPS_PROXY / YAHOO_CHART_BASE=https://query2.finance.yahoo.com。',
    };
  }

  if (networkish && triedFinnhub) {
    return {
      error: 'quote_unreachable',
      errorDetail: `${msg}${code ? ` (${code})` : ''}`,
      messageZh:
        '行情源不可达（Finnhub/Yahoo）。检查 FINNHUB_API_KEY、网络，以及可选的 HTTPS_PROXY。详见 README。',
    };
  }

  return {
    error: 'quote_fetch_failed',
    errorDetail: msg,
    messageZh: '行情拉取失败。请查看 data/us-equity-pulse.log，或运行 npm run doctor。',
  };
}

async function fetchYahooChart(yahooSymbol, { range = '1d', interval = '5m' } = {}) {
  const encoded = encodeURIComponent(yahooSymbol);
  const url = `${YAHOO_CHART_BASE}/v8/finance/chart/${encoded}?range=${range}&interval=${interval}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': YAHOO_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${yahooSymbol}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result?.meta) throw new Error(`No chart meta for ${yahooSymbol}`);
  return result;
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

/**
 * Finnhub /quote → { c,d,dp,h,l,o,pc,t }
 * Free tier: US equities/ETFs (SPY, QQQ). Indices (^GSPC, ^VIX) typically unsupported.
 */
async function fetchFinnhubQuote(finnhubSymbol) {
  if (!HAS_FINNHUB) throw new Error('FINNHUB_API_KEY not set');
  const url = `${FINNHUB_API_BASE}/quote?symbol=${encodeURIComponent(finnhubSymbol)}&token=${encodeURIComponent(FINNHUB_API_KEY)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {
      /* ignore */
    }
    throw new Error(`Finnhub HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const q = await res.json();
  if (q?.error) throw new Error(`Finnhub: ${q.error}`);
  // Empty / all-zero often means unknown symbol on free tier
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
    volume: null, // quote endpoint has no volume
    change,
    changePct,
    asOf: q.t ?? null,
    currency: 'USD',
    exchange: null,
    stale: false,
    quoteSource: 'finnhub',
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

async function fetchYahooBars(sym) {
  const intraday = await fetchYahooChart(sym.yahoo, { range: '1d', interval: '5m' });
  await sleep(150);
  const daily = await fetchYahooChart(sym.yahoo, { range: '1y', interval: '1d' });
  return {
    quoteFromChart: quoteFromYahooMeta(intraday.meta),
    barsDaily: barsFromChart(daily, '1d'),
    barsIntraday: barsFromChart(intraday, '5m'),
  };
}

async function fetchSymbol(sym) {
  const errors = [];
  let quote = null;
  let barsDaily = null;
  let barsIntraday = null;
  let triedFinnhub = false;
  let triedYahoo = false;

  const canFinnhub = HAS_FINNHUB && sym.finnhub;

  // Quotes: Finnhub primary when key + symbol supported; else Yahoo; cross-fallback.
  if (canFinnhub) {
    triedFinnhub = true;
    try {
      quote = await fetchFinnhubQuote(sym.finnhub);
      await sleep(80);
    } catch (err) {
      errors.push(`finnhub:${err.message}`);
      log(`  · ${sym.key} Finnhub quote failed: ${err.message}`);
    }
  }

  // Yahoo: bars always attempted; quote if Finnhub missing/failed
  triedYahoo = true;
  try {
    const y = await fetchYahooBars(sym);
    barsDaily = y.barsDaily;
    barsIntraday = y.barsIntraday;
    if (!quote) {
      quote = y.quoteFromChart;
    } else if (quote.volume == null && y.quoteFromChart.volume != null) {
      // Enrich Finnhub quote with Yahoo volume when Yahoo still works
      quote = { ...quote, volume: y.quoteFromChart.volume, exchange: quote.exchange || y.quoteFromChart.exchange };
    }
  } catch (err) {
    errors.push(`yahoo:${err.message}`);
    log(`  · ${sym.key} Yahoo failed: ${err.message}`);

    // Yahoo failed and we still have no quote — try Finnhub if not already (shouldn't happen
    // when key set + finnhub symbol, but covers "key set mid-run" / future wiring)
    if (!quote && canFinnhub && !triedFinnhub) {
      triedFinnhub = true;
      try {
        quote = await fetchFinnhubQuote(sym.finnhub);
      } catch (err2) {
        errors.push(`finnhub:${err2.message}`);
      }
    }
  }

  if (!quote) {
    const err = new Error(errors.join(' | ') || 'no quote');
    err.triedFinnhub = triedFinnhub;
    err.triedYahoo = triedYahoo;
    throw err;
  }

  quote = {
    ...quote,
    label: sym.label,
    kind: sym.kind,
    yahoo: sym.yahoo,
    finnhub: sym.finnhub,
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

const PRIMARY_QUOTE_KEYS = ['SPY', 'QQQ'];
const INDEX_KEYS = ['SPX', 'VIX'];

function isFreshQuote(q) {
  return Boolean(q && !q.stale && q.price != null);
}

/** Finalize ok / partial / error — Finnhub SPY/QQQ success must never look like total Yahoo outage. */
function finalizeStatus(payload, { lastErr, anyTriedFinnhub, anyTriedYahoo }) {
  const freshPrimary = PRIMARY_QUOTE_KEYS.filter((k) => isFreshQuote(payload.symbols[k]));
  const freshAny = Object.keys(payload.symbols).filter((k) => isFreshQuote(payload.symbols[k]));
  const finnhubPrimary = freshPrimary.filter(
    (k) => (payload.quoteSources[k] || payload.symbols[k]?.quoteSource) === 'finnhub'
  );

  const yahooBarsMissing = PRIMARY_QUOTE_KEYS.some(
    (k) => isFreshQuote(payload.symbols[k]) && !(payload.bars[k]?.ohlcv?.length > 0)
  );
  const indicesMissing = INDEX_KEYS.filter((k) => !payload.symbols[k]);
  const indicesStaleOnly = INDEX_KEYS.filter((k) => payload.symbols[k]?.stale);
  const yahooDegraded =
    yahooBarsMissing ||
    indicesMissing.length > 0 ||
    indicesStaleOnly.length > 0 ||
    Object.values(payload.fetchErrors).some((e) => /yahoo:/i.test(String(e)));

  payload.finnhubOk = finnhubPrimary.length > 0;
  payload.yahooOk = freshAny.some(
    (k) => (payload.quoteSources[k] || payload.symbols[k]?.quoteSource) === 'yahoo'
  ) && !yahooBarsMissing && indicesMissing.length === 0;
  payload.primaryQuotes = freshPrimary;
  payload.statusLabel =
    finnhubPrimary.length > 0
      ? `${finnhubPrimary.join('/')} · Finnhub`
      : freshPrimary.length > 0
        ? `${freshPrimary.join('/')} · ${summarizeSource(
            Object.fromEntries(freshPrimary.map((k) => [k, payload.quoteSources[k]]))
          )}`
        : null;

  // Hard failure only when no usable primary quotes (fresh SPY/QQQ)
  if (freshPrimary.length === 0) {
    const classified = classifyFetchError(lastErr || new Error('all symbols failed'), {
      triedFinnhub: anyTriedFinnhub,
      triedYahoo: anyTriedYahoo,
    });
    const hasStale = Object.keys(payload.symbols).length > 0;
    payload.status = 'error';
    payload.ok = hasStale; // stale-only still barely usable
    payload.partial = false;
    payload.error = classified.error;
    payload.errorDetail = classified.errorDetail;
    payload.warning = null;
    payload.warningZh = null;
    payload.messageZh = classified.messageZh;
    if (!hasStale) {
      payload.ok = false;
      log(`  ! ${classified.error}: ${classified.errorDetail}`);
      log(`  ! ${classified.messageZh}`);
    } else {
      log(`  ! no fresh SPY/QQQ; serving stale · ${classified.error}`);
    }
    return;
  }

  // Success path: clear any hard-error fields even if Yahoo/index side failed
  payload.error = null;
  payload.errorDetail = null;

  if (yahooDegraded) {
    payload.status = 'partial';
    payload.ok = true;
    payload.partial = true;
    payload.warning = 'yahoo_charts_or_indices_unavailable';
    const bits = [];
    if (yahooBarsMissing) bits.push('K线');
    if (indicesMissing.length) bits.push(indicesMissing.join('/'));
    if (indicesStaleOnly.length) bits.push(`${indicesStaleOnly.join('/')}(stale)`);
    payload.warningZh =
      `${payload.statusLabel || 'SPY/QQQ'} 报价正常。` +
      `Yahoo 侧暂不可用（${bits.join('、') || 'charts/SPX/VIX'}）——国内常见 403；` +
      `可稍后设 HTTPS_PROXY / YAHOO_CHART_BASE，不影响 Finnhub 报价。`;
    payload.messageZh = payload.warningZh; // UI soft path; not a hard outage
    log(`  ~ partial: ${payload.statusLabel} ok; Yahoo degraded (${bits.join(',') || 'yes'})`);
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
  const mode = HAS_FINNHUB
    ? `Finnhub primary (SPY/QQQ) + Yahoo bars/indices · ${FINNHUB_API_BASE}`
    : `Yahoo only · ${YAHOO_CHART_BASE}`;
  log(`Fetching US equity pulse (${mode})…`);
  if (!HAS_FINNHUB) {
    log(
      '  tip: set FINNHUB_API_KEY in us-terminal/.env.local (or Cursor Dashboard secret) for CN-friendly quotes'
    );
  }

  const payload = {
    timestamp: new Date().toISOString(),
    source: HAS_FINNHUB ? 'finnhub+yahoo' : 'yahoo',
    chartBase: YAHOO_CHART_BASE,
    finnhubConfigured: HAS_FINNHUB,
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

  for (const sym of SYMBOLS) {
    try {
      const data = await fetchSymbol(sym);
      // Always stamp quoteSource on the symbol object
      const quoteSource = data.quote.quoteSource || null;
      payload.symbols[sym.key] = { ...data.quote, quoteSource };
      payload.quoteSources[sym.key] = quoteSource;
      if (data.barsDaily) payload.bars[sym.key] = data.barsDaily;
      if (data.barsIntraday) payload.barsIntraday[sym.key] = data.barsIntraday;
      anyTriedFinnhub = anyTriedFinnhub || data.triedFinnhub;
      anyTriedYahoo = anyTriedYahoo || data.triedYahoo;
      if (data.partialErrors.length) {
        payload.fetchErrors[sym.key] = data.partialErrors.join(' | ');
      }
      const px = data.quote.price;
      const chg = data.quote.changePct;
      const src = quoteSource || '?';
      log(
        `  ✓ ${sym.key} [quoteSource=${src}] ${px != null ? px.toFixed(2) : '—'} ` +
          `(${chg != null ? (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%' : 'n/a'}) · ` +
          `daily bars=${data.barsDaily?.ohlcv?.length ?? 0}`
      );
    } catch (err) {
      lastErr = err;
      anyTriedFinnhub = anyTriedFinnhub || Boolean(err.triedFinnhub);
      anyTriedYahoo = anyTriedYahoo || Boolean(err.triedYahoo);
      payload.fetchErrors[sym.key] = String(err.message || err);
      log(`  ✗ ${sym.key} failed: ${err.message}`);
    }
    await sleep(180);
  }

  payload.source = summarizeSource(payload.quoteSources) || payload.source;

  const prev = readJsonSafe(OUT);
  if (prev?.symbols) {
    let carried = 0;
    for (const sym of SYMBOLS) {
      if (!payload.symbols[sym.key] && prev.symbols[sym.key]) {
        const quoteSource =
          prev.quoteSources?.[sym.key] || prev.symbols[sym.key].quoteSource || null;
        payload.symbols[sym.key] = {
          ...prev.symbols[sym.key],
          stale: true,
          quoteSource,
        };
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

  finalizeStatus(payload, { lastErr, anyTriedFinnhub, anyTriedYahoo });

  writeJsonAtomic(OUT, payload);
  const n = Object.keys(payload.symbols).length;
  log(
    `Wrote ${OUT} (${n} symbols, status=${payload.status}, source=${payload.source}, ok=${payload.ok})`
  );
  return payload;
}

const daemon = process.argv.includes('--daemon');

if (daemon) {
  log(
    `Daemon mode · poll every ${POLL_MS}ms · finnhub=${HAS_FINNHUB ? 'on' : 'off'} · yahoo=${YAHOO_CHART_BASE} · out=${OUT}`
  );
  const tick = () => runOnce().catch((e) => log(`run failed: ${e.message}`));
  tick();
  setInterval(tick, POLL_MS);
} else {
  runOnce()
    .then((payload) => {
      if (payload.status === 'error' && !payload.primaryQuotes?.length) {
        console.error(
          '[us-terminal] No SPY/QQQ quotes. Set FINNHUB_API_KEY in .env.local (recommended in CN) or fix Yahoo access. See messageZh / log.'
        );
        process.exitCode = 2;
      } else if (payload.status === 'partial') {
        console.log(
          `[us-terminal] partial ok: ${payload.statusLabel || 'SPY/QQQ'} — Yahoo charts/indices degraded (not a total outage).`
        );
      }
    })
    .catch((e) => {
      log(`fatal: ${e.message}`);
      process.exit(1);
    });
}
