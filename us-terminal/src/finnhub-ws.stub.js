/**
 * Finnhub WebSocket stub (not wired in v1).
 *
 * Later: near-real-time last trade for SPY/QQQ.
 * SPX is typically not on the free equity WS feed — keep Yahoo for the index.
 *
 * Env: FINNHUB_API_KEY
 * Docs: https://finnhub.io/docs/api/websocket-trades
 *
 * Expected flow when enabled:
 *   1. Connect wss://ws.finnhub.io?token=…
 *   2. Subscribe { type: 'subscribe', symbol: 'SPY' } / 'QQQ'
 *   3. Keep last trade in memory; still flush JSON periodically for cold start
 *   4. Fall back to Yahoo on disconnect
 */

export const FINNHUB_WS_STUB = {
  enabled: false,
  reason: 'v1 uses Yahoo only; set FINNHUB_API_KEY and wire this module later',
  symbols: ['SPY', 'QQQ'],
  urlTemplate: 'wss://ws.finnhub.io?token=${FINNHUB_API_KEY}',
};

export function createFinnhubWsStub() {
  return {
    ...FINNHUB_WS_STUB,
    start() {
      console.warn('[finnhub-ws.stub] not implemented in v1');
    },
    stop() {},
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(FINNHUB_WS_STUB, null, 2));
}
