# US Equity Terminal (v1)

Self-hosted mini terminal for **SPY / SPX (^GSPC) / QQQ** (+ optional **^VIX**).

```
Yahoo chart API → Node daemon → atomic JSON snapshot → Express UI (localhost)
```

No API keys for the Yahoo path. Code lives in this folder — checkout the PR branch that contains `us-terminal/` (not necessarily `main`).

## Requirements

- **Node.js 18+** (https://nodejs.org)
- Outbound HTTPS to Yahoo chart hosts (may need proxy in CN)

## Windows (recommended)

```bat
cd us-terminal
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
| `HOST` | `127.0.0.1,::1` | Loopback only (both IPv4/IPv6). Public binds refused. |
| `PORT` | `3847` | Web UI port |
| `POLL_MS` | `60000` | Daemon poll interval |
| `YAHOO_CHART_BASE` | `https://query1.finance.yahoo.com` | Chart API root; try `query2` if blocked |
| `YAHOO_UA` | `Mozilla/5.0` | User-Agent |
| `HTTPS_PROXY` / `HTTP_PROXY` | — | Use your local proxy when Yahoo is blocked |

Windows CMD example when Yahoo is unreachable:

```bat
set YAHOO_CHART_BASE=https://query2.finance.yahoo.com
set HTTPS_PROXY=http://127.0.0.1:7890
npm.cmd start
```

## “Won’t open” checklist

1. Wrong branch / no `us-terminal` folder → checkout PR branch first  
2. Node missing → install Node 18+  
3. Browser `ERR_CONNECTION_REFUSED` → server not running (`npm start` / `start.cmd`)  
4. Port busy → `set PORT=3848` then restart  
5. Page loads but no quotes → Yahoo blocked; set proxy / `YAHOO_CHART_BASE`, run `npm run doctor`

## What works in v1

- Quotes + daily/intraday bars for SPY, SPX, QQQ, VIX  
- Atomic JSON write; stale carry on failure  
- Clear port-in-use / Yahoo-unreachable errors  
- UI banner (Chinese) when snapshot missing or Yahoo fails  
- Loopback-only bind  

## Out of scope

TradingView MCP, ICT/SMC, crypto orderflow, broker APIs, auth, public deploy, paid market-data APIs.
