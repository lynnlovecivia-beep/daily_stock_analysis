import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';

const MAX_LOG_BYTES = 1_000_000;
const KEEP_LOG_LINES = 1000;

/**
 * Load KEY=VALUE pairs from .env / .env.local without overwriting existing env.
 * Never logs values. Used for FINNHUB_API_KEY etc.
 */
export function loadEnvFiles(rootDir, filenames = ['.env.local', '.env']) {
  const loaded = [];
  for (const name of filenames) {
    const path = join(rootDir, name);
    if (!existsSync(path)) continue;
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    let count = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
      count++;
    }
    if (count > 0) loaded.push(name);
  }
  return loaded;
}

export function mkLogger(path) {
  return function log(message) {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${line}\n`);
      if (existsSync(path) && statSync(path).size > MAX_LOG_BYTES) {
        const tail = readFileSync(path, 'utf8').split('\n').slice(-KEEP_LOG_LINES).join('\n');
        writeFileSync(path, tail);
      }
    } catch {
      // ignore log IO errors
    }
  };
}

/** Atomic JSON write: temp file then rename (TradeBobby style). */
export function writeJsonAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, path);
}

export function readJsonSafe(path, fallback = null) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
