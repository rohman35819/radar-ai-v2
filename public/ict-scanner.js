'use strict';
const $ = (selector) => document.querySelector(selector);
const TIMEFRAMES = ['5m', '15m', '1h', '4h', '1d', '1w'];
const LABELS = { '5m': '5 Menit', '15m': '15 Menit', '1h': '1 Jam', '4h': '4 Jam', '1d': '1 Hari', '1w': '1 Minggu' };
let payload = null, activeTimeframe = '5m', busy = false, search = '';
const number = (value) => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const price = (value) => {
  const n = number(value);
  if (n === null) return '—';
  return n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) :
    n >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 5 }) : n.toPrecision(5);
};
const compact = (value) => {
  const n = number(value);
  if (n === null) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(0);
};
const el = (tag, className, text) => {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
};
function setStatus(text) { $('#scan-status').textContent = text; $('#side-status').textContent = text; }
function renderStats() {
  const frames = Object.values(payload?.timeframes || {});
  const signals = frames.flatMap((frame) => frame.signals || []);
  $('#stat-scanned').textContent = payload?.universe?.scanned ?? '—';
  $('#stat-found').textContent = signals.length;
  $('#stat-confirmed').textContent = signals.filter((item) => item.status === 'CONFIRMED').length;
  $('#stat-updated').textContent = payload?.updatedAt ? new Date(payload.updatedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '—';
  $('#stat-errors').textContent = payload ? payload.errors + ' candle request gagal · ' + payload.universe.scanned + ' pair' : 'Menunggu data Binance';
}
function renderResults() {
  const frame = payload?.timeframes?.[activeTimeframe];
  const rows = (frame?.signals || []).filter((item) => !search || item.symbol.toLowerCase().includes(search));
  $('#results-count').textContent = frame ? rows.length + ' setup · ' + frame.scanned + ' pair dipindai pada ' + LABELS[activeTimeframe] : 'Belum ada hasil pemindaian';
  const target = $('#ict-results'); target.replaceChildren();
  if (!frame) {
    target.append(el('div', 'ict-empty', 'Belum ada data. Jalankan pemindaian terlebih dahulu.'));
    return;
  }
  if (!rows.length) {
    const empty = el('div', 'ict-empty');
    empty.append(el('b', '', search ? 'Pair tidak ditemukan pada timeframe ini' : 'Belum ada setup ICT pada timeframe ini'),
      el('span', '', search ? 'Coba kata pencarian lain atau hapus filter.' : 'Ini bukan error. Scanner hanya menampilkan pair yang memenuhi ambang deteksi.'));
    target.append(empty); return;
  }
  rows.forEach((item) => {
    const card = el('article', 'ict-card');
    const head = el('div', 'ict-card-head');
    const identity = el('div', 'ict-identity');
    identity.append(el('strong', '', item.symbol), el('small', '', LABELS[item.timeframe] + ' · Volume 24J ' + compact(item.quoteVolume24h)));
    const badges = el('div', 'ict-badges');
    badges.append(el('span', 'ict-pill ' + (item.direction === 'BULLISH' ? 'ict-bull' : 'ict-bear'), item.direction),
      el('span', 'ict-pill ' + (item.status === 'CONFIRMED' ? 'ict-confirmed' : item.status === 'DEVELOPING' ? 'ict-developing' : 'ict-watch'), item.status));
    head.append(identity, badges);
    const score = el('div', 'ict-score'); score.append(el('strong', '', String(item.score)), el('small', '', 'ICT CONFLUENCE SCORE / 100'));
    const bar = el('div', 'ict-scorebar'); const fill = el('span'); fill.style.width = Math.max(0, Math.min(100, item.score)) + '%'; bar.append(fill);
    const tags = el('div', 'ict-setup-tags');
    item.setupTypes.forEach((tag) => tags.append(el('span', '', tag.replaceAll('_', ' '))));
    const levels = el('div', 'ict-levels');
    const values = [
      ['Harga candle tutup', price(item.price)],
      ['Liquidity level', price(item.levels.liquidity)],
      ['BOS / structure', price(item.levels.structure)],
      ['Equilibrium', price(item.levels.equilibrium)],
      ['Zona ' + (item.levels.zone?.type || 'FVG / OB'), item.levels.zone ? price(item.levels.zone.lower) + ' – ' + price(item.levels.zone.upper) : 'Belum terbentuk'],
      ['Invalidation', price(item.levels.invalidation)]
    ];
    values.forEach(([label, value]) => { const cell = el('div'); cell.append(el('small', '', label), el('b', '', value)); levels.append(cell); });
    const foot = el('div', 'ict-card-foot');
    foot.append(el('small', '', 'Candle tutup ' + new Date(item.candleCloseTime).toLocaleString('id-ID')));
    const link = el('a', '', 'BUKA BINANCE ↗'); link.href = 'https://www.binance.com/en/futures/' + encodeURIComponent(item.symbol); link.target = '_blank'; link.rel = 'noopener noreferrer';
    foot.append(link);
    card.append(head, score, bar, tags, levels, foot);
    target.append(card);
  });
}
function render() {
  renderStats(); renderResults();
  document.querySelectorAll('[data-timeframe]').forEach((button) => {
    const active = button.dataset.timeframe === activeTimeframe;
    button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active));
  });
}
async function scan({ silent = false } = {}) {
  if (busy) return;
  busy = true; $('#scan-now').disabled = true; $('#scan-now').textContent = 'Memindai…';
  setStatus('Memindai pair Binance…');
  if (!silent) $('#ict-results').replaceChildren(el('div', 'ict-empty', 'Mengambil universe pair dan memeriksa 6 timeframe. Proses dapat memerlukan waktu.'));
  try {
    const limit = $('#universe-limit').value;
    const response = await fetch('/api/ict-scanner?limit=' + encodeURIComponent(limit) + '&timeframes=' + TIMEFRAMES.join(','), {
      cache: 'no-store', signal: AbortSignal.timeout(120000)
    });
    const result = await response.json();
    if (!response.ok || result.status !== 'success') throw new Error(result.message || result.code || 'ICT_SCANNER_FAILED');
    payload = result; render(); setStatus('Selesai · ' + new Date(result.updatedAt).toLocaleTimeString('id-ID'));
  } catch (error) {
    setStatus('Gagal memindai');
    if (!payload) {
      const empty = el('div', 'ict-empty'); empty.append(el('b', '', 'Data scanner belum tersedia'), el('span', '', error.message || 'Periksa koneksi Binance lalu coba lagi.'));
      $('#ict-results').replaceChildren(empty);
    } else {
      $('#results-count').textContent = 'Pemindaian terakhir dipertahankan; pembaruan gagal.';
    }
  } finally {
    busy = false; $('#scan-now').disabled = false; $('#scan-now').textContent = '⟳ Scan sekarang';
  }
}
document.querySelectorAll('[data-timeframe]').forEach((button) => button.addEventListener('click', () => {
  activeTimeframe = button.dataset.timeframe; renderResults();
  document.querySelectorAll('[data-timeframe]').forEach((item) => {
    const active = item.dataset.timeframe === activeTimeframe;
    item.classList.toggle('active', active); item.setAttribute('aria-selected', String(active));
  });
}));
$('#scan-now').addEventListener('click', () => scan());
$('#symbol-search').addEventListener('input', (event) => { search = event.target.value.trim().toUpperCase(); renderResults(); });
$('#menu-toggle').addEventListener('click', () => {
  const open = !$('#sidebar').classList.contains('open');
  $('#sidebar').classList.toggle('open', open); document.body.classList.toggle('sidebar-open', open);
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
});
$('#sidebar-backdrop').addEventListener('click', () => {
  $('#sidebar').classList.remove('open'); document.body.classList.remove('sidebar-open'); $('#menu-toggle').setAttribute('aria-expanded', 'false');
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { $('#sidebar').classList.remove('open'); document.body.classList.remove('sidebar-open'); $('#menu-toggle').setAttribute('aria-expanded', 'false'); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && payload && Date.now() - Date.parse(payload.updatedAt) > 180000) scan({ silent: true }); });
scan();
setInterval(() => { if (!document.hidden) scan({ silent: true }); }, 180000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
