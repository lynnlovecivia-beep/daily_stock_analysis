import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'fs';
import { dirname } from 'path';

const MAX_LOG_BYTES = 1_000_000;
const KEEP_LOG_LINES = 1000;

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
