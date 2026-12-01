const PRIMARY = ['SPY', 'SPX', 'QQQ', 'VIX'];
let state = null;
let active = 'SPY';

const el = {
  quotes: document.getElementById('quotes'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  tabs: document.getElementById('symbol-tabs'),
  chart: document.getElementById('chart'),
  chartTitle: document.getElementById('chart-title'),
  chartHint: document.getElementById('chart-hint'),
  barsBody: document.getElementById('bars-body'),
  banner: document.getElementById('banner'),
};

function fmt(n, digits = 2) {
  if (n == null || Number.isNaN(n)) return '—';
  return Number(n).toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtVol(n) {
  if (n == null) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

function fmtDate(unixSec) {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

function showBanner(html, kind = 'warn') {
  if (!html) {
    el.banner.classList.add('hidden');
    el.banner.classList.remove('err', 'warn', 'ok');
    el.banner.innerHTML = '';
    return;
  }
  el.banner.classList.remove('hidden', 'err', 'warn', 'ok');
  el.banner.classList.add(kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : 'warn');
  el.banner.innerHTML = html;
}

function isFreshQuote(q) {
  return Boolean(q && !q.stale && q.price != null);
}

/** Hard outage only when SPY/QQQ have no fresh quotes — Finnhub-only success is OK/partial. */
function resolveUiStatus(data) {
  const symbols = data.symbols || {};
  const freshPrimary = ['SPY', 'QQQ'].filter((k) => isFreshQuote(symbols[k]));
  const finnhubPrimary = freshPrimary.filter(
    (k) => (data.quoteSources?.[k] || symbols[k]?.quoteSource) === 'finnhub'
  );

  if (data.status === 'ok' || data.status === 'partial' || data.status === 'error') {
    // Trust pulse status, but never hard-fail if fresh primary quotes exist
    if (freshPrimary.length > 0 && data.status === 'error') {
      return { level: 'partial', freshPrimary, finnhubPrimary };
    }
    return { level: data.status, freshPrimary, finnhubPrimary };
  }

  if (freshPrimary.length > 0) {
    const partial =
      data.partial ||
      data.warning ||
      ['SPX', 'VIX'].some((k) => !symbols[k] || symbols[k].stale) ||
      freshPrimary.some((k) => !(data.bars?.[k]?.ohlcv?.length > 0));
    return { level: partial ? 'partial' : 'ok', freshPrimary, finnhubPrimary };
  }

  if (data.ok === false || data.error) {
    return { level: 'error', freshPrimary, finnhubPrimary };
  }
  return { level: 'ok', freshPrimary, finnhubPrimary };
}

function renderQuotes(symbols) {
  const keys = PRIMARY.filter((k) => symbols[k]);
  if (!keys.length) {
    el.quotes.innerHTML =
      '<article class="quote"><div class="sym"><strong>—</strong></div><div class="px">无报价</div><div class="chg">等待 Finnhub / Yahoo 数据</div></article>';
    return;
  }
  el.quotes.innerHTML = keys
    .map((key) => {
      const q = symbols[key];
      const up = (q.changePct ?? 0) >= 0;
      const chgClass = q.changePct == null ? '' : up ? 'up' : 'down';
      const chgSign = q.changePct != null && q.changePct >= 0 ? '+' : '';
      const stale = q.stale ? '<span class="badge">stale</span>' : '';
      const approx = q.approx ? '<span class="badge">approx</span>' : '';
      const src = q.quoteSource ? `<span class="badge">${q.quoteSource}</span>` : '';
      const symHint = q.yahoo || q.finnhub || '';
      return `
        <article class="quote" data-sym="${key}">
          <div class="sym"><strong>${key}</strong>${stale}${approx}${src}<span>${symHint}</span></div>
          <div class="px">${fmt(q.price)}</div>
          <div class="chg ${chgClass}">
            ${chgSign}${fmt(q.change)} · ${chgSign}${fmt(q.changePct)}%
          </div>
        </article>`;
    })
    .join('');

  el.quotes.querySelectorAll('.quote').forEach((node) => {
    node.addEventListener('click', () => {
      active = node.dataset.sym;
      renderTabs();
      renderChart();
      renderTable();
    });
  });
}

function renderTabs() {
  if (!state?.symbols) return;
  const keys = PRIMARY.filter((k) => state.symbols[k]);
  if (!keys.includes(active) && keys.length) active = keys[0];
  el.tabs.innerHTML = keys
    .map(
      (k) =>
        `<button type="button" class="${k === active ? 'active' : ''}" data-sym="${k}">${k}</button>`
    )
    .join('');
  el.tabs.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      active = btn.dataset.sym;
      renderTabs();
      renderChart();
      renderTable();
    });
  });
}

function barsForActive() {
  const barMeta = state?.bars?.[active] || {};
  let bars = barMeta.ohlcv || [];
  let barSrc = barMeta.source || '—';
  if (bars.length) return { bars, barSrc, interval: barMeta.interval || '1d' };

  // Fallback: intraday samples
  const intra = state?.barsIntraday?.[active] || {};
  if (intra.ohlcv?.length) {
    return { bars: intra.ohlcv, barSrc: intra.source || 'intraday', interval: intra.interval || 'sample' };
  }

  // Last resort: synthesize from live quote so UI never shows empty when price exists
  const q = state?.symbols?.[active];
  if (q?.price != null) {
    const t = q.asOf || Math.floor(Date.now() / 1000);
    const synth = [];
    if (q.prevClose != null) {
      synth.push({ t: t - 86400, o: q.prevClose, h: q.prevClose, l: q.prevClose, c: q.prevClose, v: null });
    }
    synth.push({
      t,
      o: q.open ?? q.price,
      h: q.high ?? q.price,
      l: q.low ?? q.price,
      c: q.price,
      v: q.volume ?? null,
    });
    return { bars: synth, barSrc: 'quote-fallback', interval: '1d' };
  }
  return { bars: [], barSrc: '—', interval: '1d' };
}

function renderChart() {
  const canvas = el.chart;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 960;
  const cssH = 320;
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const { bars, barSrc, interval } = barsForActive();
  el.chartTitle.textContent = `${active || '—'} · ${interval === '1d' ? 'daily close' : interval} · ${barSrc}`;
  if (!bars.length) {
    el.chartHint.textContent =
      '暂无 K 线。请确认已 git pull 含 seed/ 的分支并重启 npm start；或配置 FRED/STOOQ/Yahoo 代理。';
    ctx.fillStyle = '#8fa0b8';
    ctx.font = '14px sans-serif';
    ctx.fillText('No chart data — missing seed/history', 20, 40);
    return;
  }

  const closes = bars.map((b) => b.c).filter((v) => v != null);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const pad = 24;
  const w = cssW - pad * 2;
  const h = cssH - pad * 2;
  const span = max - min || 1;

  ctx.strokeStyle = '#243149';
  ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) {
    const y = pad + (h * i) / 3;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(pad + w, y);
    ctx.stroke();
  }

  const first = closes[0];
  const last = closes[closes.length - 1];
  ctx.strokeStyle = last >= first ? '#3dd68c' : '#ff6b7a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  closes.forEach((c, i) => {
    const x = pad + (w * i) / Math.max(closes.length - 1, 1);
    const y = pad + h - ((c - min) / span) * h;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#8fa0b8';
  ctx.font = '12px ui-monospace, monospace';
  ctx.fillText(fmt(max), 4, pad + 4);
  ctx.fillText(fmt(min), 4, pad + h);

  const n = bars.length;
  el.chartHint.textContent = `${n} bars (${barSrc}) · ${fmtDate(bars[0].t)} → ${fmtDate(bars[n - 1].t)}`;
}

function renderTable() {
  const { bars } = barsForActive();
  const rows = bars.slice(-12).reverse();
  el.barsBody.innerHTML = rows
    .map(
      (b) => `
      <tr>
        <td>${fmtDate(b.t)}</td>
        <td>${fmt(b.o)}</td>
        <td>${fmt(b.h)}</td>
        <td>${fmt(b.l)}</td>
        <td>${fmt(b.c)}</td>
        <td>${fmtVol(b.v)}</td>
      </tr>`
    )
    .join('');
}

function ageLabel(data) {
  const ms = data.fetchedAt ? Date.now() - data.fetchedAt : null;
  if (ms == null || !Number.isFinite(ms)) return '';
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 120 ? `${sec}s ago` : `${Math.round(sec / 60)}m ago`;
}

function applyPulse(data) {
  // Skip identical seq to reduce flicker, but always accept newer
  if (
    state &&
    data.pulseSeq != null &&
    state.pulseSeq === data.pulseSeq &&
    state.fetchedAt === data.fetchedAt
  ) {
    return;
  }
  state = data;
  const keys = Object.keys(data.symbols || {});
  const ts = data.timestamp ? new Date(data.timestamp).toLocaleString() : '—';
  const { level, freshPrimary, finnhubPrimary } = resolveUiStatus(data);
  const label =
    data.statusLabel ||
    (finnhubPrimary.length
      ? `${finnhubPrimary.join('/')} · Finnhub`
      : freshPrimary.length
        ? `${freshPrimary.join('/')} · ${data.source || 'quote'}`
        : data.source || '—');
  const seq = data.pulseSeq != null ? `#${data.pulseSeq}` : '';
  const age = ageLabel(data);
  const statusTail = [seq, age, ts].filter(Boolean).join(' · ');

  if (level === 'error') {
    el.statusDot.className = 'dot err';
    el.statusText.textContent = `${data.error || 'error'} · ${statusTail}`;
    showBanner(
      `<strong>行情不可用</strong><br>` +
        `${data.messageZh || data.errorDetail || data.error || 'SPY/QQQ 均无可用报价'}<br>` +
        `国内请在 <code>us-terminal/.env.local</code> 配置 <code>FINNHUB_API_KEY</code>（勿贴到聊天），然后重启 <code>npm start</code>。` +
        `诊断：<code>npm run doctor</code>`,
      'err'
    );
  } else if (level === 'partial') {
    el.statusDot.className = 'dot ok';
    el.statusText.textContent = `partial · ${label} · ${statusTail}`;
    showBanner(
      `<strong>${label}</strong> · 自动刷新约 ${data.pollMs ? Math.round(data.pollMs / 1000) + 's' : '15s'}（状态栏 <code>#seq</code> / <code>Ns ago</code> 应持续变化）<br>` +
        `${data.warningZh || data.messageZh || '主报价可用；部分指数/K 线降级。'}<br>` +
        `若 <code>#seq</code> 长期不变：确认用 <code>npm start</code>（需同时跑 pulse+server），硬刷新页面，看终端 heartbeat。`,
      'warn'
    );
  } else if (keys.some((k) => data.symbols[k]?.stale)) {
    el.statusDot.className = 'dot ok';
    el.statusText.textContent = `stale · ${label} · ${statusTail}`;
    showBanner(
      `<strong>部分数据为上一帧（stale）</strong><br>本轮部分源失败，界面仍显示上次成功快照。`,
      'warn'
    );
  } else {
    el.statusDot.className = 'dot ok';
    el.statusText.textContent = `${label} · ${statusTail}`;
    if (data.finnhubConfigured === false) {
      showBanner(
        `<strong>未配置 Finnhub</strong><br>国内 Yahoo 常 403。请在 <code>.env.local</code> 设置 <code>FINNHUB_API_KEY</code>（不要粘贴到聊天），然后重启。`,
        'warn'
      );
    } else {
      showBanner('');
    }
  }

  renderQuotes(data.symbols || {});
  renderTabs();
  renderChart();
  renderTable();
}

async function refresh() {
  try {
    const res = await fetch(`/api/pulse?t=${Date.now()}`, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      el.statusDot.className = 'dot err';
      el.statusText.textContent = body.error || `HTTP ${res.status}`;
      showBanner(
        `<strong>没有快照</strong><br>` +
          `${body.messageZh || body.hint || '请先在本机运行 npm start / start.cmd，并保持窗口开启。'}<br>` +
          `浏览器若提示 <code>ERR_CONNECTION_REFUSED</code>：服务没起来，不是网页坏了。`
      );
      return;
    }
    applyPulse(body);
  } catch (err) {
    el.statusDot.className = 'dot err';
    el.statusText.textContent = `connection failed (${err.message})`;
    showBanner(
      `<strong>连不上本机服务</strong><br>` +
        `这通常表示 <code>npm start</code> / <code>start.cmd</code> 没有在跑，或端口不对。<br>` +
        `请打开 <code>http://127.0.0.1:3847</code>（Windows 不要只依赖 localhost），并运行 <code>npm run doctor</code>。`
    );
  }
}

function startSse() {
  if (!window.EventSource) return;
  try {
    const es = new EventSource('/sse/pulse');
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && data.symbols) applyPulse(data);
      } catch {
        /* ignore bad frames */
      }
    };
    es.onerror = () => {
      // Browser will retry; polling remains as backup
    };
  } catch {
    /* SSE optional */
  }
}

window.addEventListener('resize', () => {
  if (state) renderChart();
});

refresh();
startSse();
setInterval(refresh, 5_000);
// Keep age label fresh even if pulseSeq unchanged
setInterval(() => {
  if (state?.fetchedAt && el.statusText.textContent) {
    const { level, freshPrimary, finnhubPrimary } = resolveUiStatus(state);
    const label =
      state.statusLabel ||
      (finnhubPrimary.length
        ? `${finnhubPrimary.join('/')} · Finnhub`
        : freshPrimary.length
          ? `${freshPrimary.join('/')} · ${state.source || 'quote'}`
          : state.source || '—');
    const seq = state.pulseSeq != null ? `#${state.pulseSeq}` : '';
    const age = ageLabel(state);
    const ts = state.timestamp ? new Date(state.timestamp).toLocaleString() : '—';
    const prefix =
      level === 'error'
        ? state.error || 'error'
        : level === 'partial'
          ? `partial · ${label}`
          : label;
    el.statusText.textContent = [prefix, seq, age, ts].filter(Boolean).join(' · ');
  }
}, 1_000);
