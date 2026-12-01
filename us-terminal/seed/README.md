# Chart seed (daily OHLCV)

Committed ~1y daily bars for SPY / QQQ / SPX / VIX so the UI can render charts when Yahoo is blocked (common in CN) and Finnhub free has no candles.

- Loaded by `ensureSeededHistory()` into `data/history/` on first pulse
- Live Finnhub quotes merge into **today’s** bar; seed fills the rest
- Not secrets; regenerate anytime with Yahoo chart API when reachable
