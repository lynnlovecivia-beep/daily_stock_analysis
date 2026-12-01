/**
 * Local quote → OHLCV history so charts work when Yahoo/Finnhub candles unavailable.
 * Stores under data/history/{SYM}.json — never logs secrets.
 */

import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'fs';

const MAX_SAMPLES = 8_000;
const MAX_DAILY = 400;

function atomicWrite(path, data) {
  mkdirSync(dirnameSafe(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, path);
}

function dirnameSafe(path) {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? path.slice(0, i) : '.';
}

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

function dayKey(unixSec) {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

/**
 * Append a quote sample and return aggregated { barsDaily, barsIntraday }.
 */
export function recordQuoteSample(historyDir, symbolKey, quote) {
  if (!quote || quote.price == null) return null;
  const asOf =
    typeof quote.asOf === 'number' && quote.asOf > 1e9
      ? quote.asOf
      : Math.floor(Date.now() / 1000);

  mkdirSync(historyDir, { recursive: true });
  const path = join(historyDir, `${symbolKey}.json`);
  const state = readJson(path, { samples: [], daily: {} });

  const sample = {
    t: asOf,
    c: quote.price,
    o: quote.open ?? quote.price,
    h: quote.high ?? quote.price,
    l: quote.low ?? quote.price,
    v: quote.volume ?? null,
  };
  const last = state.samples[state.samples.length - 1];
  // Dedupe identical timestamps / unchanged within 5s
  if (!last || last.t !== sample.t) {
    if (!last || sample.t - last.t >= 5 || last.c !== sample.c) {
      state.samples.push(sample);
    } else {
      state.samples[state.samples.length - 1] = sample;
    }
  } else {
    state.samples[state.samples.length - 1] = sample;
  }
  if (state.samples.length > MAX_SAMPLES) {
    state.samples = state.samples.slice(-MAX_SAMPLES);
  }

  // Roll into daily OHLC
  const dk = dayKey(asOf);
  const d = state.daily[dk] || {
    t: Date.parse(`${dk}T20:00:00Z`) / 1000,
    o: sample.o,
    h: sample.h,
    l: sample.l,
    c: sample.c,
    v: sample.v,
  };
  d.h = Math.max(d.h ?? sample.h, sample.h ?? sample.c);
  d.l = Math.min(d.l ?? sample.l, sample.l ?? sample.c);
  d.c = sample.c;
  if (sample.v != null) d.v = (d.v || 0) + (typeof sample.v === 'number' ? 0 : 0) || sample.v;
  // Prefer session open once set
  if (d.o == null) d.o = sample.o;
  state.daily[dk] = d;

  // Prune old daily keys
  const days = Object.keys(state.daily).sort();
  if (days.length > MAX_DAILY) {
    for (const k of days.slice(0, days.length - MAX_DAILY)) delete state.daily[k];
  }

  atomicWrite(path, state);
  return barsFromHistoryState(state);
}

/** Merge external daily ohlcv into local history (Yahoo/Stooq/FRED seed). */
export function seedDailyBars(historyDir, symbolKey, ohlcv) {
  if (!Array.isArray(ohlcv) || !ohlcv.length) return null;
  mkdirSync(historyDir, { recursive: true });
  const path = join(historyDir, `${symbolKey}.json`);
  const state = readJson(path, { samples: [], daily: {} });
  for (const b of ohlcv) {
    if (b?.t == null || b.c == null) continue;
    const dk = dayKey(b.t);
    state.daily[dk] = {
      t: b.t,
      o: b.o ?? b.c,
      h: b.h ?? b.c,
      l: b.l ?? b.c,
      c: b.c,
      v: b.v ?? null,
    };
  }
  atomicWrite(path, state);
  return barsFromHistoryState(state);
}

export function loadHistoryBars(historyDir, symbolKey) {
  const path = join(historyDir, `${symbolKey}.json`);
  const state = readJson(path, null);
  if (!state) return null;
  return barsFromHistoryState(state);
}

function barsFromHistoryState(state) {
  const dailyKeys = Object.keys(state.daily || {}).sort();
  const ohlcv = dailyKeys.map((k) => state.daily[k]);
  const now = Math.floor(Date.now() / 1000);
  const dayStart = now - 24 * 3600;
  const intraday = (state.samples || [])
    .filter((s) => s.t >= dayStart)
    .map((s) => ({ t: s.t, o: s.o, h: s.h, l: s.l, c: s.c, v: s.v }));
  return {
    barsDaily: { interval: '1d', source: 'local-history', ohlcv },
    barsIntraday: { interval: 'sample', source: 'local-history', ohlcv: intraday },
  };
}

/** Persist SPX/SPY ratio when both quotes known. */
export function updateSpxSpyRatio(ratioPath, spxPrice, spyPrice) {
  if (!(spxPrice > 0) || !(spyPrice > 0)) return null;
  const ratio = spxPrice / spyPrice;
  if (!(ratio > 5) || !(ratio < 20)) return null; // sanity
  atomicWrite(ratioPath, {
    ratio,
    spx: spxPrice,
    spy: spyPrice,
    updatedAt: new Date().toISOString(),
  });
  return ratio;
}

export function readSpxSpyRatio(ratioPath, fallback = 10) {
  const data = readJson(ratioPath, null);
  if (data?.ratio > 5 && data.ratio < 20) return data.ratio;
  return fallback;
}
