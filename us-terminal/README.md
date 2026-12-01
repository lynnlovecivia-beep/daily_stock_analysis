# US Equity Terminal (v1)

Self-hosted mini terminal for **SPY / SPX (^GSPC) / QQQ** (+ optional **^VIX**).

Inspired by [TradeBobbyTerminal](https://github.com/SoCloseSociety/TradeBobbyTerminal):

```
Yahoo chart API → Node daemon → atomic JSON snapshot → Express UI (localhost)
```

No API keys required for the Yahoo path.

## Requirements

- **Node.js 18+** (tested on Node 22)
- Outbound HTTPS to `query1.finance.yahoo.com`

## Install

```bash
cd us-terminal
npm install
```

## Run

### One command (daemon + UI)

```bash
npm start
```

Then open **http://127.0.0.1:3847**

### Separate processes

```bash
# Terminal A — poll Yahoo every 60s, write data/us_equity_pulse.json
npm run pulse:daemon

# Terminal B — local web UI
npm run server
```

### One-shot fetch (no daemon)

```bash
npm run pulse
```

## Config (env)

| Variable   | Default       | Meaning                          |
|------------|---------------|----------------------------------|
| `HOST`     | `127.0.0.1`   | Bind address (localhost only)    |
| `PORT`     | `3847`        | Web UI port                      |
| `POLL_MS`  | `60000`       | Daemon poll interval             |
| `YAHOO_UA` | `Mozilla/5.0` | User-Agent for Yahoo requests    |

## What works in v1

- Last price, change, day OHLC/volume for SPY, SPX, QQQ
- Optional VIX quote in the same snapshot
- Daily OHLCV (~1y) + intraday 5m bars in JSON
- Atomic write (`*.tmp` → rename)
- Failure carries previous frame with `stale: true`
- UI: quote tiles, simple daily line chart, recent bars table
- Server binds **localhost only**

## Snapshot schema

`data/us_equity_pulse.json`:

```json
{
  "timestamp": "…",
  "source": "yahoo",
  "symbols": {
    "SPY": { "price": 0, "changePct": 0, "stale": false, "…": "…" }
  },
  "bars": { "SPY": { "interval": "1d", "ohlcv": [] } },
  "barsIntraday": { "SPY": { "interval": "5m", "ohlcv": [] } }
}
```

## Out of scope (v1)

TradingView MCP, ICT/SMC, crypto orderflow, broker APIs, auth, public deploy.

## Next

- Finnhub WS stub / near-real-time quotes (needs free API key)
- FRED macro side panel
- Optional `yahoo-finance2` path if chart API throttles
