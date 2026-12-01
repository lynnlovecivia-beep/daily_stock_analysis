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

function showBanner(html) {
  if (!html) {
    el.banner.classList.add('hidden');
    el.banner.innerHTML = '';
    return;
  }
  el.banner.classList.remove('hidden');
  el.banner.innerHTML = html;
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
      const src = q.quoteSource ? `<span class="badge">${q.quoteSource}</span>` : '';
      const symHint = q.yahoo || q.finnhub || '';
      return `
        <article class="quote" data-sym="${key}">
          <div class="sym"><strong>${key}</strong>${stale}${src}<span>${symHint}</span></div>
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

  const bars = state?.bars?.[active]?.ohlcv || [];
  el.chartTitle.textContent = `${active || '—'} · daily close`;
  if (!bars.length) {
    el.chartHint.textContent = 'No bars yet.';
    ctx.fillStyle = '#8fa0b8';
    ctx.font = '14px sans-serif';
    ctx.fillText('No chart data', 20, 40);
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
  el.chartHint.textContent = `${n} daily bars · ${fmtDate(bars[0].t)} → ${fmtDate(bars[n - 1].t)}`;
}

function renderTable() {
  const bars = state?.bars?.[active]?.ohlcv || [];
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

function applyPulse(data) {
  state = data;
  const keys = Object.keys(data.symbols || {});
  const ts = data.timestamp ? new Date(data.timestamp).toLocaleString() : '—';

  if (data.ok === false || data.error) {
    el.statusDot.className = 'dot err';
    el.statusText.textContent = `${data.error || 'error'} · ${ts}`;
    showBanner(
      `<strong>行情不可用 / 降级</strong><br>` +
        `${data.messageZh || data.errorDetail || data.error || '行情拉取失败'}<br>` +
        `国内推荐在 <code>us-terminal/.env.local</code> 设置 <code>FINNHUB_API_KEY</code>（勿贴到聊天；也可在 Cursor Dashboard Secrets 配置）。` +
        `Yahoo 可选：<code>YAHOO_CHART_BASE</code> / <code>HTTPS_PROXY</code>。诊断：<code>npm run doctor</code>`
    );
  } else if (keys.some((k) => data.symbols[k]?.stale)) {
    el.statusDot.className = 'dot ok';
    el.statusText.textContent = `stale · ${data.source || '—'} · ${ts}`;
    showBanner(
      `<strong>部分数据为上一帧（stale）</strong><br>本轮部分源失败，界面仍显示上次成功快照。`
    );
  } else {
    el.statusDot.className = 'dot ok';
    el.statusText.textContent = `${data.source || '—'} · ${ts}`;
    const noFh = data.finnhubConfigured === false;
    const yahooOnlyHint =
      noFh &&
      `<strong>未配置 Finnhub</strong><br>国内 Yahoo 常 403。请在 <code>.env.local</code> 或 Cursor Secrets 设置 <code>FINNHUB_API_KEY</code>（不要粘贴到聊天）。`;
    showBanner(yahooOnlyHint || '');
  }

  renderQuotes(data.symbols || {});
  renderTabs();
  renderChart();
  renderTable();
}

async function refresh() {
  try {
    const res = await fetch('/api/pulse', { cache: 'no-store' });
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

window.addEventListener('resize', () => {
  if (state) renderChart();
});

refresh();
setInterval(refresh, 15_000);
