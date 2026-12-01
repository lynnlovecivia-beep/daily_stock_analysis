/**
 * Finnhub WebSocket stub (optional near-real-time upgrade).
 *
 * REST quotes for SPY/QQQ are already wired in us-equity-pulse.js when
 * FINNHUB_API_KEY is set. This stub is for a future WS last-trade path.
 *
 * SPX / VIX: free Finnhub typically does NOT support index symbols — keep Yahoo.
 *
 * Env: FINNHUB_API_KEY  (via .env.local or Cursor Dashboard secret — never commit)
 * Docs: https://finnhub.io/docs/api/websocket-trades
 *
 * Expected flow when enabled:
 *   1. Connect wss://ws.finnhub.io?token=…
 *   2. Subscribe { type: 'subscribe', symbol: 'SPY' } / 'QQQ'
 *   3. Keep last trade in memory; still flush JSON periodically for cold start
 *   4. Fall back to REST Finnhub / Yahoo on disconnect
 */

export const FINNHUB_WS_STUB = {
  enabled: false,
  reason:
    'v1 uses Finnhub REST for SPY/QQQ quotes when FINNHUB_API_KEY is set; WS not wired yet',
  symbols: ['SPY', 'QQQ'],
  urlTemplate: 'wss://ws.finnhub.io?token=${FINNHUB_API_KEY}',
};

export function createFinnhubWsStub() {
  return {
    ...FINNHUB_WS_STUB,
    start() {
      console.warn('[finnhub-ws.stub] WebSocket not implemented; REST path is in us-equity-pulse.js');
    },
    stop() {},
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(FINNHUB_WS_STUB, null, 2));
}
