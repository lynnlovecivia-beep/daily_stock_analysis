#!/usr/bin/env node
/**
 * Local-only Express UI for US equity terminal.
 * Binds 127.0.0.1 — does not expose publicly.
 */

import express from 'express';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { readJsonSafe } from './lib.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DATA = join(ROOT, 'data', 'us_equity_pulse.json');
const PUBLIC = join(ROOT, 'public');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3847);

const app = express();
app.use(express.static(PUBLIC));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasSnapshot: existsSync(DATA),
    host: HOST,
    port: PORT,
  });
});

app.get('/api/pulse', (_req, res) => {
  const data = readJsonSafe(DATA);
  if (!data) {
    res.status(404).json({
      error: 'snapshot_missing',
      hint: 'Run: npm run pulse  (or npm start which boots the daemon)',
      path: DATA,
    });
    return;
  }
  res.json(data);
});

app.get('/api/pulse/:symbol', (req, res) => {
  const data = readJsonSafe(DATA);
  if (!data) {
    res.status(404).json({ error: 'snapshot_missing' });
    return;
  }
  const key = String(req.params.symbol || '').toUpperCase();
  const quote = data.symbols?.[key];
  if (!quote) {
    res.status(404).json({ error: 'symbol_not_found', symbol: key });
    return;
  }
  res.json({
    timestamp: data.timestamp,
    source: data.source,
    symbol: key,
    quote,
    bars: data.bars?.[key] || null,
    barsIntraday: data.barsIntraday?.[key] || null,
  });
});

app.listen(PORT, HOST, () => {
  console.log(`[us-terminal] http://${HOST}:${PORT}`);
  console.log(`[us-terminal] snapshot: ${DATA}`);
});
