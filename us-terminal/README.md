# US Equity Terminal (v1)

Self-hosted mini terminal for **SPY / SPX (^GSPC) / QQQ** (+ optional **^VIX**).

```
Finnhub REST (SPY/QQQ)
  + SPX: Yahoo → FRED → Stooq → SPY×ratio (spy-proxy)
  + Bars: Yahoo (query1/2) → Finnhub candle → Stooq/FRED → local history
  → daemon (≈30s) → atomic JSON → Express UI + SSE
```

**CN note:** Yahoo often 403. With `FINNHUB_API_KEY`, SPY/QQQ quotes refresh without Yahoo. SPX can show as `spy-proxy` (approx). Charts grow via local quote history when candle APIs are unavailable (Finnhub free has no US candles).

## Requirements

- **Node.js 18+**
- **Recommended in CN:** Finnhub key — https://finnhub.io/register
- Optional: `FRED_API_KEY`, `STOOQ_API_KEY`, Yahoo proxy

## Secrets (do not paste into chat)

| Where | How |
|-------|-----|
| **Local** | Copy `.env.local.example` → `.env.local` (gitignored) |
| **Cursor Dashboard** | Secrets named `FINNHUB_API_KEY` (and optional FRED/STOOQ) |

## Windows

```bat
cd us-terminal
copy .env.local.example .env.local
REM set FINNHUB_API_KEY= in .env.local
npm.cmd install
npm.cmd start
```

Open **http://127.0.0.1:3847**. Keep the window open. After changing `.env.local`, restart.

```bat
npm.cmd run doctor
```

## macOS / Linux

```bash
cd us-terminal
cp .env.local.example .env.local
npm install && npm start
```

## Config (env)

| Variable | Default | Meaning |
|----------|---------|---------|
| `FINNHUB_API_KEY` | — | SPY/QQQ quotes (primary in CN) |
| `FRED_API_KEY` | — | Optional SPX (`SP500`) / VIX (`VIXCLS`) daily |
| `STOOQ_API_KEY` | — | Optional daily CSV for spy.us / qqq.us / ^spx |
| `POLL_MS` | `15000` if Finnhub else `60000` | Daemon interval (min 5000) |
| `YAHOO_TIMEOUT_MS` | `2500` if Finnhub else `12000` | Yahoo abort timeout |
| `YAHOO_PROBE_EVERY` | `10` | With Finnhub, only every Nth tick probes Yahoo bars |
| `YAHOO_FORCE` | — | `1` = probe Yahoo every tick (slow in CN) |
| `YAHOO_CHART_BASE` | query1 | Also auto-tries query2 |
| `HTTPS_PROXY` | — | When Yahoo is blocked |

## Refresh

- Daemon reloads `.env.local` each tick; writes `pulseSeq` + `fetchedAt`
- With Finnhub: **fast ticks** (~1s) skip Yahoo; occasional Yahoo probe only
- UI: **SSE** `/sse/pulse` + 5s poll (`Cache-Control: no-store`)
- Status shows `#seq · Ns ago` — if `#seq` stuck, pulse daemon is not running
- `npm start` launches **both** pulse + server and auto-restarts pulse; look for `heartbeat pulse=up`

## Charts / SPX without Yahoo

| Need | Path |
|------|------|
| SPY/QQQ quote | Finnhub |
| SPX quote | Yahoo → FRED → Stooq → **spy-proxy** (SPY × learned/default ratio ≈10) |
| Daily bars | **`seed/` (~1y committed)** → local-history + live quote → Yahoo/Stooq/FRED when available |

After `npm start`, SPY/QQQ charts should show ~250 daily bars immediately (even offline Yahoo).

## Checklist

1. Wrong branch → checkout PR with `us-terminal/`  
2. No SPY/QQQ → set `FINNHUB_API_KEY`, **restart**, `npm run doctor`  
3. SPX shows `spy-proxy` / approx → expected without Yahoo/FRED/Stooq  
4. Chart short at first → local history accumulates each poll; optional FRED/STOOQ for long history  
5. `pulseSeq` not increasing → daemon not running; use `npm start` / `pulse:daemon`

## Out of scope

TradingView MCP, broker APIs, auth, public deploy, Finnhub WebSocket (stub only).
