(() => {
  'use strict';
  const PROJECT_URL = 'https://zhvznjcsxrtybqcpbryu.supabase.co';
  const PUBLISHABLE_KEY = 'sb_publishable_-5cPA89hiblo_l4M15-j5A_crDNuBXK';
  const SESSION_KEY = 'radar-nexus-auth-session-v1';
  const TIMEFRAMES = ['M5','M15','H1','H4','D1','W1'];
  const LABELS = {
    M5:'5 MENIT', M15:'15 MENIT', H1:'1 JAM', H4:'4 JAM', D1:'1 HARI', W1:'1 MINGGU',
    BOS_BULLISH:'BOS bullish', BOS_BEARISH:'BOS bearish',
    CHOCH_BULLISH:'CHoCH bullish', CHOCH_BEARISH:'CHoCH bearish',
    SELL_SIDE_LIQUIDITY_SWEEP:'Sell-side liquidity sweep',
    BUY_SIDE_LIQUIDITY_SWEEP:'Buy-side liquidity sweep',
    BULLISH_FVG:'Bullish FVG', BEARISH_FVG:'Bearish FVG',
    BULLISH_ORDER_BLOCK:'Bullish order block', BEARISH_ORDER_BLOCK:'Bearish order block',
    DISCOUNT:'Discount', PREMIUM:'Premium', OTE_BULLISH:'OTE bullish', OTE_BEARISH:'OTE bearish',
    SIGNAL_READY:'SETUP ICT', NO_SIGNAL:'NO SIGNAL', BLOCKED:'DATA KURANG', STALE:'STALE', FAILED:'GAGAL', QUEUED:'ANTRIAN'
  };
  const $ = (selector) => document.querySelector(selector);
  let session = null;
  let activeTimeframe = 'M5';
  let showAll = true;
  let busy = false;

  function readSession() {
    try {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      return value && typeof value.access_token === 'string' && typeof value.refresh_token === 'string' ? value : null;
    } catch { return null; }
  }
  function saveSession(value) {
    session = value;
    localStorage.setItem(SESSION_KEY, JSON.stringify(value));
  }
  async function authRequest(path, body) {
    const response = await fetch(PROJECT_URL + '/auth/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: PUBLISHABLE_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.msg || result.message || result.error_description || 'NEXUS_AUTH_UNAVAILABLE');
      error.status = response.status;
      throw error;
    }
    return result;
  }
  async function refreshSession() {
    if (!session?.refresh_token) return null;
    try {
      const refreshed = await authRequest('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      if (!refreshed.access_token || !refreshed.refresh_token) throw new Error('NEXUS_SESSION_INVALID');
      saveSession(refreshed);
      return session;
    } catch (error) {
      if ([400,401,403].includes(error.status)) {
        localStorage.removeItem(SESSION_KEY);
        session = null;
        return null;
      }
      throw error;
    }
  }
  async function ensureSession() {
    session = readSession();
    if (session?.access_token) {
      if (Number(session.expires_at || 0) > Math.floor(Date.now() / 1000) + 60) return session;
      const refreshed = await refreshSession();
      if (refreshed) return refreshed;
    }
    const created = await authRequest('signup', { data: { app: 'radar-nexus' } });
    if (!created.access_token || !created.refresh_token || !created.user?.id) {
      throw new Error('SESI_ANONIM_NEXUS_BELUM_AKTIF');
    }
    saveSession(created);
    return session;
  }
  async function requestScanner(timeframe) {
    await ensureSession();
    const send = () => fetch(PROJECT_URL + '/functions/v1/nexus-chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token,
        'apikey': PUBLISHABLE_KEY
      },
      body: JSON.stringify({ action: 'quant_ict_scanner', timeframe, limit: 500 }),
      signal: AbortSignal.timeout(30000)
    });
    let response = await send();
    if (response.status === 401 && await refreshSession()) response = await send();
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'ICT_SCANNER_HTTP_' + response.status);
    return body.scanner;
  }
  async function requestHistory(timeframe) {
    await ensureSession();
    const send = () => fetch(PROJECT_URL + '/functions/v1/nexus-chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token,
        'apikey': PUBLISHABLE_KEY
      },
      body: JSON.stringify({ action: 'quant_ict_scan_history', timeframe, limit: 20 }),
      signal: AbortSignal.timeout(30000)
    });
    let response = await send();
    if (response.status === 401 && await refreshSession()) response = await send();
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'ICT_HISTORY_HTTP_' + response.status);
    return body.history;
  }
  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = String(text);
    return element;
  }
  function formatPrice(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0
      ? new Intl.NumberFormat('en-US', { maximumSignificantDigits: 9 }).format(number)
      : '—';
  }
  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
  }
  function renderCard(item) {
    const card = node('article', 'ict-card');
    const top = node('div', 'ict-card-top');
    const symbol = node('strong', 'ict-symbol', item.symbol);
    const direction = node('span', 'ict-direction ' + (item.bias === 'BULLISH' ? 'bullish' : item.bias === 'BEARISH' ? 'bearish' : 'neutral'),
      item.bias === 'BULLISH' ? 'BULLISH' : item.bias === 'BEARISH' ? 'BEARISH' : 'NETRAL');
    const state = node('span', 'ict-state ' + String(item.status || 'unknown').toLowerCase(), LABELS[item.status] || item.status || 'UNKNOWN');
    top.append(symbol, node('span', 'ict-chip', String(item.timeframe || activeTimeframe)), direction, state);
    const score = node('div', 'ict-score');
    score.append(node('b', '', Number(item.confluence_score || 0) + '/100'), node('small', '', 'KONFLUENSI · HEURISTIK'));
    const setups = node('div', 'ict-setups');
    (Array.isArray(item.setup_types) ? item.setup_types : []).forEach((setup) => setups.append(node('span', 'ict-chip', LABELS[setup] || setup)));
    if (!setups.childElementCount) setups.append(node('span', 'ict-muted', 'Belum ada setup terkonfirmasi'));
    const price = node('div', 'ict-price-row');
    price.append(node('span', '', 'Harga candle'), node('b', '', formatPrice(item.last_price)));
    const details = item.details && typeof item.details === 'object' ? item.details : {};
    const zone = details.entryZone || (details.oteZone ? { ...details.oteZone, source: 'OTE' } : null);
    if (zone && Number.isFinite(Number(zone.low)) && Number.isFinite(Number(zone.high))) {
      const zoneRow = node('div', 'ict-price-row');
      zoneRow.append(node('span', '', 'Zona ' + (zone.source || 'ICT')), node('b', '', formatPrice(zone.low) + ' – ' + formatPrice(zone.high)));
      card.append(top, score, setups, price, zoneRow);
    } else card.append(top, score, setups, price);
    const invalidation = details.invalidationReference;
    if (invalidation) {
      const invalidRow = node('div', 'ict-price-row');
      invalidRow.append(node('span', '', 'Referensi invalidasi'), node('b', '', formatPrice(invalidation)));
      card.append(invalidRow);
    }
    const structure = details.structure && typeof details.structure === 'object' ? details.structure : {};
    if (structure.dealingRange || structure.event) {
      const parts = [];
      if (structure.dealingRange?.location) parts.push(String(structure.dealingRange.location));
      if (structure.event?.kind) parts.push(String(structure.event.kind));
      if (parts.length) card.append(node('small', 'ict-card-time', 'Struktur: ' + parts.join(' · ')));
    }
    if (['STALE', 'FAILED', 'BLOCKED'].includes(String(item.status)) && details.reason) {
      card.append(node('small', 'ict-reason', 'Alasan data: ' + String(details.reason)));
    }
    card.append(node('small', 'ict-card-time', 'Candle tutup: ' + formatTime(item.closed_candle_at)));
    card.append(node('small', 'ict-card-time', 'Terakhir dipindai: ' + formatTime(item.scanned_at)));
    return card;
  }
  function render(scanner) {
    const host = $('#ict-results');
    if (!host) return;
    host.replaceChildren();
    if (!scanner || !scanner.scan_id) {
      $('#ict-scan-meta').textContent = LABELS.QUEUED + ' · Belum ada hasil tersimpan. Scheduler dan migrasi database perlu aktif terlebih dahulu.';
      host.append(node('div', 'ict-empty', LABELS.QUEUED + ' — menunggu siklus scan ICT pertama.'));
      return;
    }
    const results = Array.isArray(scanner.results) ? scanner.results : [];
    const signals = results.filter((item) => item.status === 'SIGNAL_READY');
    const visible = showAll ? results : signals;
    $('#ict-scan-meta').textContent =
      LABELS[scanner.timeframe] + ' · ' + Number(scanner.candidate_count || 0) +
      ' koin tercatat · ' + Number(scanner.signal_count || 0) + ' setup aktif · ' +
      Number(scanner.scan_count || 0) + ' siklus tersimpan · jendela ' +
      Number(scanner.history_window_days || 14) + ' hari · scan terbaru ' + formatTime(scanner.scanned_at);
    if (!visible.length) {
      host.append(node('div', 'ict-empty', showAll
        ? 'Belum ada data hasil untuk timeframe ini.'
        : 'Tidak ada setup ICT yang lolos konfluensi pada candle terakhir. Scanner tetap berjalan; tidak ada sinyal yang dipaksakan.'));
      return;
    }
    const grid = node('div', 'ict-results-grid');
    visible.forEach((item) => {
      const card = renderCard(item);
      if (item.status !== 'SIGNAL_READY') card.classList.add('is-muted');
      grid.append(card);
    });
    host.append(grid);
  }
  function renderHistory(history) {
    const host = $('#ict-history');
    if (!host) return;
    host.replaceChildren();
    const scans = Array.isArray(history?.scans) ? history.scans : [];
    host.append(node('b', 'ict-history-title', 'Riwayat siklus scan'));
    if (!scans.length) {
      host.append(node('span', 'ict-muted', 'Belum ada siklus tersimpan.'));
      return;
    }
    const list = node('div', 'ict-history-list');
    scans.forEach((scan) => {
      const row = node('span', 'ict-history-row');
      row.append(node('span', '', formatTime(scan.scanned_at)));
      row.append(node('b', '', Number(scan.candidate_count || 0) + ' koin · ' +
        Number(scan.signal_count || 0) + ' setup · ' + Number(scan.failed_count || 0) + ' gagal/stale'));
      list.append(row);
    });
    host.append(list);
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    const button = $('#ict-refresh');
    const status = $('#ict-status');
    if (button) button.disabled = true;
    if (status) status.textContent = 'Mengambil hasil…';
    try {
      const scanner = await requestScanner(activeTimeframe);
      render(scanner);
      try {
        renderHistory(await requestHistory(activeTimeframe));
      } catch {
        renderHistory({ scans: [] });
      }
      if (status) status.textContent = 'TERHUBUNG · ' + LABELS[activeTimeframe];
    } catch (error) {
      const host = $('#ict-results');
      if (host) host.replaceChildren(node('div', 'ict-error', 'Hasil scanner belum dapat dibaca: ' + String(error.message || error)));
      if (status) status.textContent = 'DATA BELUM TERSEDIA';
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }
  function init() {
    const tabs = $('#ict-timeframes');
    if (!tabs || !$('#ict-results')) return;
    tabs.querySelectorAll('[data-timeframe]').forEach((button) => {
      button.addEventListener('click', () => {
        activeTimeframe = button.dataset.timeframe;
        tabs.querySelectorAll('[data-timeframe]').forEach((tab) => {
          const active = tab === button;
          tab.classList.toggle('active', active);
          tab.setAttribute('aria-pressed', String(active));
        });
        refresh();
      });
    });
    $('#ict-refresh')?.addEventListener('click', refresh);
    $('#ict-show-all')?.addEventListener('click', () => {
      showAll = !showAll;
      $('#ict-show-all').textContent = showAll ? 'Hanya setup ICT' : 'Semua hasil scan';
      refresh();
    });
    refresh();
    window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 60000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
