# US Equity Terminal (v1)

Self-hosted mini terminal for **SPY / SPX (^GSPC) / QQQ** (+ optional **^VIX**).

```
Finnhub REST (SPY/QQQ quotes, when key set)
  + Yahoo chart (bars + SPX/VIX; Yahoo also quote fallback)
  → Node daemon → atomic JSON → Express UI (localhost)
```

**CN note:** Yahoo often returns HTTP 403. Set `FINNHUB_API_KEY` so SPY/QQQ quotes work without Yahoo. SPX/VIX and OHLCV bars still try Yahoo (optional / stale-carry).

Code lives in this folder — checkout the PR branch that contains `us-terminal/` (not necessarily `main`).

## Requirements

- **Node.js 18+** (https://nodejs.org)
- **Recommended in CN:** free Finnhub API key (https://finnhub.io/register)
- Optional: outbound HTTPS to Yahoo chart hosts (proxy may be needed in CN)

## Secrets (do not paste into chat)

| Where | How |
|-------|-----|
| **Local** | Copy `.env.local.example` → `us-terminal/.env.local`, set `FINNHUB_API_KEY=…` (gitignored) |
| **Cursor Dashboard** | Add secret named `FINNHUB_API_KEY` (Cloud Agents / environment secrets) |

Never commit keys. Never paste keys into chat or PR comments.

## Windows (recommended)

```bat
cd us-terminal
copy .env.local.example .env.local
REM edit .env.local and set FINNHUB_API_KEY=
npm.cmd install
npm.cmd start
```

Or double-click / run `start.cmd` (or `.\start.ps1` in PowerShell).

Open **http://127.0.0.1:3847** (prefer `127.0.0.1` over `localhost` on Windows). Keep the terminal window open.

Diagnose:

```bat
npm.cmd run doctor
```

## macOS / Linux

```bash
cd us-terminal
cp .env.local.example .env.local   # then edit FINNHUB_API_KEY
npm install
npm start
```

## Separate processes

```bash
npm run pulse:daemon
npm run server
```

## Config (env)

| Variable | Default | Meaning |
|----------|---------|---------|
| `FINNHUB_API_KEY` | — | **Preferred for quotes (SPY/QQQ)**. Free key from finnhub.io |
| `FINNHUB_API_BASE` | `https://finnhub.io/api/v1` | Finnhub REST root |
| `HOST` | `127.0.0.1,::1` | Loopback only (both IPv4/IPv6). Public binds refused. |
| `PORT` | `3847` | Web UI port |
| `POLL_MS` | `60000` | Daemon poll interval |
| `YAHOO_CHART_BASE` | `https://query1.finance.yahoo.com` | Chart/bars (+ SPX/VIX); try `query2` if blocked |
| `YAHOO_UA` | `Mozilla/5.0` | User-Agent |
| `HTTPS_PROXY` / `HTTP_PROXY` | — | Proxy when Yahoo is blocked |

Priority: **Finnhub quote when key set** → Yahoo quote/bars fallback. Free Finnhub does **not** support SPX/`^GSPC` or VIX indices — those stay Yahoo-optional.

## “Won’t open” checklist

1. Wrong branch / no `us-terminal` folder → checkout PR branch first  
2. Node missing → install Node 18+  
3. Browser `ERR_CONNECTION_REFUSED` → server not running (`npm start` / `start.cmd`)  
4. Port busy → `set PORT=3848` then restart  
5. Page loads but no SPY/QQQ → set `FINNHUB_API_KEY` in `.env.local`, run `npm run doctor`  
6. No SPX/VIX/bars → Yahoo blocked; set proxy / `YAHOO_CHART_BASE` (quotes can still show via Finnhub)

## What works in v1

- Finnhub REST quotes for SPY / QQQ when key present  
- Yahoo quotes/bars for SPY, SPX, QQQ, VIX (fallback / indices)  
- Atomic JSON write; stale carry on failure  
- Clear port-in-use / unreachable errors  
- UI banner (Chinese) when snapshot missing or sources fail  
- Loopback-only bind  

## Out of scope

TradingView MCP, ICT/SMC, crypto orderflow, broker APIs, auth, public deploy, Finnhub WebSocket (stub only).
