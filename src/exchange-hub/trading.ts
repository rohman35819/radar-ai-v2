'use strict';

// TypeScript source for the Exchange Hub browser UI.
// Compiled to public/trading.js by scripts/build-exchange.js (type erasure only).

interface WalletBalance { asset: string; free: number; locked: number; total: number }
interface Position {
  symbol: string; side: string; size: number; entry_price: number;
  mark_price: number; unrealized_pnl: number;
}
interface ApiPermissions {
  available: boolean; read_only?: boolean; spot_trading?: boolean;
  futures_trading?: boolean; contract_trading?: boolean; withdrawals?: boolean;
  transfers?: boolean; internal_transfer?: boolean; universal_transfer?: boolean;
  categories?: Record<string, string[]>;
}
interface AccountPayload {
  status: string;
  exchange: string;
  checked_at: string;
  account: {
    identity?: { display_name?: string; key_fingerprint?: string; account_id?: string };
    api_permissions?: ApiPermissions;
    spot?: { balances?: WalletBalance[] };
    futures?: { available?: boolean; wallet_balance?: number; available_balance?: number;
      unrealized_pnl?: number; positions?: Position[]; positions_available?: boolean;
      positions_error?: string; error?: string; protection_orders?: Array<{symbol:string;type:string;stop_price:number;status:string;reduce_only:boolean;close_position:boolean}>;
      protection_orders_available?: boolean; protection_orders_error?: string };
  };
}

const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const form = byId('position-form') as HTMLFormElement;
const feedback = byId('connection-feedback');
const identityPanel = byId('account-identity');
const summary = byId('account-summary');
const assetList = byId('asset-list');
const positionList = byId('position-list');
const marketButton = byId('load-market') as HTMLButtonElement;
const marketOutput = byId('market-data');
const marketFeedback = byId('market-feedback');
const refreshLiveButton = byId('refresh-live') as HTMLButtonElement;
const primaryBalance = byId('primary-balance');
const balanceBreakdown = byId('balance-breakdown');
const liveDot = byId('live-dot');
const liveLabel = byId('live-label');
const liveUpdated = byId('live-updated');

const fmt = (n: number): string => Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—';
const money = (value: unknown): string =>
  value === null || value === undefined || value === '' ? '—'
    : Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US', { maximumFractionDigits: 8 }) : '—';

const exchangeConfigs: Record<string, { configured: boolean }> = {};
let activeExchange = 'Binance';
let accountRequestId = 0;
let accountConnected = false;

function stat(label: string, value: string): HTMLElement {
  const cell = document.createElement('div'); cell.className = 'account-stat';
  const small = document.createElement('small'); small.textContent = label;
  const bold = document.createElement('b'); bold.textContent = value;
  cell.append(small, bold); return cell;
}

function table(headers: string[], rows: string[][]): HTMLElement {
  const el = document.createElement('table'); el.className = 'account-table';
  const thead = document.createElement('thead'), headRow = document.createElement('tr');
  headers.forEach((label) => { const th = document.createElement('th'); th.textContent = label; headRow.append(th); });
  thead.append(headRow); el.append(thead);
  const tbody = document.createElement('tbody');
  rows.forEach((row) => {
    const tr = document.createElement('tr');
    row.forEach((value) => { const td = document.createElement('td'); td.textContent = String(value); tr.append(td); });
    tbody.append(tr);
  });
  el.append(tbody); return el;
}

function updateConnectionUi(): void {
  const ready = Boolean(exchangeConfigs.binance && exchangeConfigs.binance.configured);
  byId('api-state').textContent = ready ? 'API Key + Secret terdeteksi di server' : 'API Key / Secret belum lengkap di server';
  byId('exchange-status').textContent = ready ? 'MEMUAT AKUN' : 'BELUM DIKONFIGURASI';
  byId('hub-status').textContent = ready ? 'BINANCE / MEMUAT AKUN' : 'BINANCE / PERLU KONFIGURASI';
  feedback.textContent = ready ? 'Kredensial Binance tersedia. Memuat data akun otomatis dari server…' : 'Kredensial Binance belum lengkap di server.';
}

function clearAccount(): void {
  identityPanel.replaceChildren();
  const identityEmpty = document.createElement('div');
  identityEmpty.innerHTML = '<small>IDENTITAS AKUN</small><b>Belum terhubung</b>';
  const identityHint = document.createElement('span'); identityHint.textContent = 'Menunggu verifikasi API';
  identityPanel.append(identityEmpty, identityHint);
  summary.replaceChildren(); assetList.replaceChildren(); positionList.replaceChildren();
  const empty = document.createElement('div'); empty.className = 'account-empty';
  empty.textContent = 'Akun Binance dimuat otomatis dari kredensial server.'; summary.append(empty);
  const a = document.createElement('p'); a.className = 'muted'; a.textContent = 'Belum ada data akun.'; assetList.append(a);
  const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Belum ada posisi.'; positionList.append(p);
  const checked = byId('account-checked-at');
  checked.textContent = 'Data akun tidak disimpan ke database RADAR AI dan tidak digunakan untuk mengirim order.';
  checked.classList.remove('account-warning');
  accountConnected = false;
}

function clearMarket(): void {
  marketOutput.replaceChildren();
  const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Belum ada harga market.';
  marketOutput.append(p);
  marketFeedback.textContent = 'Harga publik, tanpa API key.';
}

function setLiveState(state: 'live' | 'stale' | 'error', label?: string): void {
  liveDot.classList.remove('stale', 'error');
  if (state !== 'live') liveDot.classList.add(state);
  liveLabel.textContent = label || (state === 'live' ? 'SALDO UTAMA · LIVE' : state === 'stale' ? 'SALDO UTAMA · MENUNGGU' : 'SALDO UTAMA · GAGAL');
}

function renderPrimaryBalance(data: AccountPayload): void {
  const futures = data.account?.futures || {};
  const spotBalances = (data.account?.spot?.balances || []).filter((item) => item.asset === 'USDT');
  const spotUsdt = spotBalances.reduce((sum, item) => sum + item.total, 0);
  const futuresBalance = futures.available ? numberSafe(futures.wallet_balance) : null;
  const total = futuresBalance === null ? spotUsdt : futuresBalance + spotUsdt;
  primaryBalance.textContent = money(total) + ' USDT';
  const parts: string[] = [];
  if (futuresBalance !== null) parts.push('Futures ' + money(futuresBalance) + ' USDT');
  parts.push('Spot USDT ' + money(spotUsdt));
  const assetCount = (data.account?.spot?.balances || []).length;
  parts.push(assetCount + ' aset aktif');
  balanceBreakdown.textContent = parts.join(' · ');
  const time = new Date(data.checked_at).toLocaleTimeString();
  liveUpdated.textContent = 'Diperbarui ' + time + ' · otomatis tiap 60 detik';
  setLiveState('live');
}

const numberSafe = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

function permissionState(account: AccountPayload['account']): { warning: string; enabled: boolean; unknown: boolean; status: string; details: string } {
  const p: ApiPermissions = account.api_permissions || { available: false };
  const available = p.available === true;
  const spot = available && Boolean(p.spot_trading);
  const futures = available && Boolean(p.futures_trading);
  const withdrawals = available && Boolean(p.withdrawals);
  const transfers = available && Boolean(p.internal_transfer || p.universal_transfer);
  const writeAccess = available && (p.read_only !== true || Boolean(p.spot_trading) || Boolean(p.contract_trading) || Boolean(p.withdrawals) || Boolean(p.transfers));
  const enabled = spot || futures || withdrawals || transfers || writeAccess;
  const unknown = !available;
  const warning = [p.read_only !== true ? 'API Key tidak read-only' : '', p.spot_trading ? 'Spot Trading' : '',
    p.contract_trading ? 'Contract Trading' : '', p.withdrawals ? 'Withdrawal' : '', p.transfers ? 'Transfer' : ''].filter(Boolean).join(', ');
  const categories = p.categories || {};
  const details = Object.entries(categories).filter(([, items]) => Array.isArray(items) && items.length)
    .map(([category, items]) => category + ': ' + items.join(', ')).join(' · ');
  const status = enabled ? 'PERINGATAN KEAMANAN: permission Binance aktif: ' + warning + '. RADAR tetap hanya membaca data dan tidak mengirim order.'
    : unknown ? 'Status izin API Key belum dapat diverifikasi oleh endpoint resmi. Jangan anggap key sudah read-only sebelum diperiksa langsung di exchange.'
    : 'Izin API Key terverifikasi: Spot & Margin Trading, Futures Trading, Withdrawal, dan Transfer nonaktif.';
  return { warning, enabled, unknown, status, details };
}

function renderAccount(data: AccountPayload): void {
  summary.replaceChildren(); assetList.replaceChildren(); positionList.replaceChildren();
  const account = data.account || {};
  const identity = account.identity || {};

  identityPanel.replaceChildren();
  const identityMain = document.createElement('div');
  const caption = document.createElement('small'); caption.textContent = 'IDENTITAS AKUN · BINANCE';
  const name = document.createElement('b'); name.textContent = identity.display_name || 'Akun Binance';
  const fingerprint = document.createElement('span'); fingerprint.textContent = 'Fingerprint API Key: ' + (identity.key_fingerprint || 'tidak tersedia');
  identityMain.append(caption, name, fingerprint);
  if (identity.account_id) {
    const id = document.createElement('span'); id.textContent = 'ID akun exchange: ' + identity.account_id;
    identityMain.append(id);
  }
  const verified = document.createElement('span'); verified.className = 'identity-verified'; verified.textContent = 'API akun berhasil merespons';
  identityPanel.append(identityMain, verified);
  renderPrimaryBalance(data);

  const spot = account.spot || {}, futures = account.futures || {};
  const assets = (spot.balances || []).map((x) => [x.asset, money(x.free), money(x.locked), money(x.total)]);
  const positions = futures.positions || [];
  const positionsAvailable = Boolean(futures.available && futures.positions_available !== false);
  const positionsError = futures.positions_error || futures.error || 'FUTURES_READ_UNAVAILABLE';
  const stats: string[][] = [
    ['Aset Spot', String(assets.length)],
    ['Wallet Futures', futures.available ? money(futures.wallet_balance) + ' USDT' : 'Tidak tersedia'],
    ['Available Futures', futures.available ? money(futures.available_balance) + ' USDT' : '—'],
    ['Unrealized PnL', futures.available ? money(futures.unrealized_pnl) + ' USDT' : '—'],
    ['Posisi terbuka', positionsAvailable ? String(positions.length) : 'Tidak tersedia'],
  ];
  if (!positionsAvailable) stats.push(['Status posisi', positionsError]);
  stats.forEach(([label, value]) => summary.append(stat(label, value)));

  if (assets.length) assetList.append(table(['Aset', 'Free', 'Locked', 'Total'], assets));
  else { const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Tidak ada saldo aset non-zero yang dikembalikan.'; assetList.append(p); }
  if (positions.length) {
    positionList.append(table(['Pair', 'Arah', 'Size', 'Entry', 'Mark', 'Unrealized PnL', 'ROI', 'Margin', 'Leverage', 'Mode', 'Harga Likuidasi', 'TP/SL'],
      positions.map((x) => {
        const guards = (futures.protection_orders || []).filter((o) => o.symbol === x.symbol && (o.close_position || o.reduce_only));
        const guardText = futures.protection_orders_available === false ? 'Data TP/SL tidak tersedia'
          : guards.length ? guards.map((o) => `${o.type} ${money(o.stop_price)} (${o.status})`).join(' | ') : 'Belum ada TP/SL terdeteksi';
        return [x.symbol, x.side, money(x.size), money(x.entry_price), money(x.mark_price), money(x.unrealized_pnl),
          x.roi_pct === null || x.roi_pct === undefined ? '—' : money(x.roi_pct) + '%', money(x.margin_usdt),
          money(x.leverage) + 'x', String(x.margin_type || '—').toUpperCase(), x.liquidation_price === null ? '—' : money(x.liquidation_price), guardText];
      })));
  }
  else {
    const p = document.createElement('p'); p.className = 'muted';
    p.textContent = positionsAvailable ? 'Tidak ada posisi terbuka.' : 'Data posisi gagal dibaca (' + positionsError + '). Saldo berhasil diambil, tetapi hasil posisi belum dapat dipastikan.';
    positionList.append(p);
  }

  const permission = permissionState(account);
  const checked = byId('account-checked-at');
  checked.textContent = (permission.status ? permission.status + ' ' : '') +
    (permission.details ? 'Rincian permission Binance: ' + permission.details + '. ' : '') +
    'Terakhir diperiksa: ' + new Date(data.checked_at).toLocaleString() + ' · RADAR hanya membaca data; tidak ada order, transfer, atau withdrawal.';
  checked.classList.toggle('account-warning', permission.enabled || permission.unknown || !positionsAvailable);
  accountConnected = true;

  byId('exchange-status').textContent = permission.enabled ? 'TERHUBUNG · PERIKSA PERMISSION API'
    : permission.unknown ? 'TERHUBUNG · IZIN BELUM TERVERIFIKASI'
    : positionsAvailable ? 'TERHUBUNG · READ-ONLY' : 'TERHUBUNG · DATA PARSIAL';
  byId('hub-status').textContent = permission.enabled ? 'PERINGATAN / PERMISSION API AKTIF'
    : permission.unknown ? 'TERHUBUNG / IZIN BELUM TERVERIFIKASI'
    : positionsAvailable ? 'READ-ONLY / TERHUBUNG' : 'READ-ONLY / DATA PARSIAL';
  byId('api-state').textContent = permission.enabled ? 'Izin trading aktif'
    : permission.unknown ? 'Izin API belum terverifikasi'
    : positionsAvailable ? 'Permintaan akun berhasil' : 'Sebagian data akun tidak tersedia';
  feedback.textContent = permission.enabled ? 'Koneksi berhasil, tetapi ' + permission.warning + ' perlu ditinjau di pengaturan API Key. RADAR tidak mengirim order.'
    : permission.unknown ? 'Koneksi berhasil, tetapi permission API Key belum dapat diverifikasi. Periksa izin langsung di Binance.'
    : positionsAvailable ? 'Data akun berhasil dibaca dari Binance. Permission API Key sudah diperiksa; tidak ada order yang dikirim.'
    : 'Saldo terbaca; data posisi belum lengkap.';
}

function renderOrderAdapterStatus(adapter: Record<string, any> | null): void {
  const status = byId('order-adapter-status');
  const details = byId('order-adapter-details');
  const note = byId('order-adapter-note');
  if (!status || !details || !note) return;
  details.replaceChildren();
  if (!adapter) {
    status.textContent = 'BELUM TERSEDIA';
    status.classList.add('account-warning');
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Backend LIVE belum memuat Exchange Order Adapter.';
    details.append(p);
    note.textContent = 'Order tidak dapat dikirim. Periksa deployment Hostless sebelum melanjutkan.';
    return;
  }
  const ready = adapter.ready === true;
  status.textContent = ready ? 'TESTNET SIAP' : 'TERDETEKSI · NONAKTIF';
  status.classList.toggle('account-warning', !ready);
  const rows: string[][] = [
    ['Environment', String(adapter.environment || '—').toUpperCase()],
    ['Testnet credentials', adapter.configured === true ? 'CONFIGURED' : 'NOT CONFIGURED'],
    ['Testnet order gate', adapter.enabled === true ? 'ON' : 'OFF'],
    ['Adapter ready', ready ? 'YES' : 'NO'],
    ['Live orders', adapter.live_orders_supported === true ? 'SUPPORTED' : 'NOT SUPPORTED'],
    ['Live trading', adapter.live_trading_enabled === true ? 'ON' : 'OFF'],
    ['Max notional', Number.isFinite(Number(adapter.max_notional_usdt)) ? money(Number(adapter.max_notional_usdt)) : '—']
  ];
  details.append(table(['Pemeriksaan', 'Status'], rows));
  const blockers: string[] = [];
  if (adapter.configured !== true) blockers.push('kredensial Futures Testnet belum dikonfigurasi');
  if (adapter.enabled !== true) blockers.push('gerbang order Testnet masih OFF');
  if (adapter.ready !== true) blockers.push('adapter belum siap menerima order');
  note.textContent = blockers.length
    ? 'Aman: tidak ada order yang dikirim. Penghambat: ' + blockers.join('; ') + '. Live trading dan withdrawal tetap OFF.'
    : 'Adapter Testnet siap. Ini bukan izin untuk mengaktifkan live trading atau withdrawal.';
}

async function loadExchangeStatus(): Promise<void> {
  try {
    const response = await fetch('/api/exchanges/status', { cache: 'no-store' });
    const body = await response.json() as { status?: string; exchanges?: Record<string, any> };
    if (!response.ok || body.status !== 'success') throw new Error('Status API tidak tersedia.');
    Object.assign(exchangeConfigs, body.exchanges || {});
    updateConnectionUi();
    renderOrderAdapterStatus(exchangeConfigs.binance && exchangeConfigs.binance.order_adapter);
  } catch {
    renderOrderAdapterStatus(null);
    feedback.textContent = 'Tidak dapat memeriksa backend.';
    byId('api-state').textContent = 'Backend exchange belum tersedia';
  }
}

function renderMarket(data: any): void {
  marketOutput.replaceChildren();
  const rows: string[][] = [];
  for (const [label, item] of [['Spot', data.spot], ['Futures', data.futures]] as [string, any][]) {
    if (item) rows.push([label, money(item.last_price), Number(item.change_pct).toFixed(2) + '%',
      money(item.high_24h), money(item.low_24h), money(item.quote_volume_24h)]);
  }
  if (rows.length) marketOutput.append(table(['Pasar', 'Last price', '24h', 'High 24h', 'Low 24h', 'Quote volume'], rows));
  else { const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Pair tidak tersedia pada pasar ini.'; marketOutput.append(p); }
  const quote = data.futures || data.spot;
  const entry = byId('entry') as HTMLInputElement;
  if (quote && quote.last_price > 0 && !entry.value) entry.value = String(quote.last_price);
  marketFeedback.textContent = 'Harga ' + data.symbol + ' diperbarui · ' + new Date(data.checked_at).toLocaleTimeString() + ' · data publik.';
}

async function loadMarket(): Promise<void> {
  const symbol = (byId('pair') as HTMLInputElement).value.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,24}$/.test(symbol)) { marketFeedback.textContent = 'Pair tidak valid. Gunakan huruf/angka, contoh BTCUSDT.'; return; }
  marketButton.disabled = true; marketFeedback.textContent = 'Mengambil ticker ' + symbol + '…';
  try {
    const query = new URLSearchParams({ exchange: 'binance', symbol });
    const response = await fetch('/api/exchanges/market?' + query.toString(), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const body = await response.json();
    if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Data market gagal diambil.');
    renderMarket(body);
  } catch (error: any) {
    marketFeedback.textContent = error.message;
  } finally { marketButton.disabled = false; }
}

marketButton.addEventListener('click', () => { void loadMarket(); });

async function connectExchange(): Promise<void> {
  const requestId = ++accountRequestId;
  setLiveState('stale', 'SALDO UTAMA · MEMUAT');
  feedback.textContent = 'Memuat akun Binance secara otomatis…';
  try {
    const response = await fetch('/api/exchanges/binance/account', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    const body = await response.json() as AccountPayload;
    if (!response.ok || body.status !== 'success') throw new Error(body.message || 'Koneksi Binance gagal.');
    if (requestId === accountRequestId) renderAccount(body);
  } catch (error: any) {
    if (requestId === accountRequestId) {
      clearAccount();
      const empty = document.createElement('div'); empty.className = 'account-empty account-error';
      empty.textContent = error.name === 'TimeoutError' ? 'Server terlalu lama merespons.' : error.message;
      summary.append(empty);
      feedback.textContent = (empty.textContent || 'Koneksi Binance gagal.') + ' Periksa API Key/Secret, izin baca, whitelist IP, dan environment Hostless.';
      byId('exchange-status').textContent = 'KONEKSI GAGAL';
      byId('hub-status').textContent = 'BINANCE / PERLU PEMERIKSAAN';
      byId('api-state').textContent = 'Koneksi belum berhasil';
      setLiveState('error', 'SALDO UTAMA · GAGAL');
      liveUpdated.textContent = 'Gagal memuat · coba Perbarui';
    }
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const margin = Number((byId('margin') as HTMLInputElement).value);
  const lev = Number((byId('leverage') as HTMLSelectElement).value);
  const entry = Number((byId('entry') as HTMLInputElement).value);
  const slRaw = (byId('sl') as HTMLInputElement).value.trim();
  const tpRaw = (byId('tp') as HTMLInputElement).value.trim();
  const sl = Number(slRaw), tp = Number(tpRaw);
  const side = (byId('side') as HTMLSelectElement).value;
  const pair = (byId('pair') as HTMLInputElement).value.trim().toUpperCase();
  const out = byId('calc-result');
  const fail = (message: string): void => {
    out.replaceChildren();
    const b = document.createElement('b'); b.textContent = 'Periksa input simulasi';
    const p = document.createElement('p'); p.textContent = message; out.append(b, p);
  };
  if (!(margin > 0 && lev > 0 && entry > 0)) { fail('Masukkan margin, leverage, dan harga masuk yang valid.'); return; }
  if (!/^[A-Z0-9]{3,24}$/.test(pair)) { fail('Pair harus berisi 3–24 karakter huruf/angka, contoh BTCUSDT.'); return; }
  if ((slRaw && !(sl > 0)) || (tpRaw && !(tp > 0))) { fail('Stop Loss dan Take Profit harus berupa harga positif.'); return; }
  if (slRaw && ((side === 'LONG' && sl >= entry) || (side === 'SHORT' && sl <= entry))) {
    fail(side === 'LONG' ? 'Stop Loss posisi Long harus di bawah harga masuk.' : 'Stop Loss posisi Short harus di atas harga masuk.'); return;
  }
  if (tpRaw && ((side === 'LONG' && tp <= entry) || (side === 'SHORT' && tp >= entry))) {
    fail(side === 'LONG' ? 'Take Profit posisi Long harus di atas harga masuk.' : 'Take Profit posisi Short harus di bawah harga masuk.'); return;
  }
  const notional = margin * lev, qty = notional / entry, dir = side === 'LONG' ? 1 : -1;
  const pnlAt = (price: number): number | null => Number.isFinite(price) && price > 0 ? (price - entry) * qty * dir : null;
  const risk = pnlAt(sl), reward = pnlAt(tp);
  const rr = risk !== null && risk < 0 && reward !== null && reward > 0 ? reward / Math.abs(risk) : null;
  out.replaceChildren();
  const heading = document.createElement('b'); heading.textContent = 'Hasil simulasi ' + side + ' · ' + pair + ' · Binance'; out.append(heading);
  const grid = document.createElement('div'); grid.className = 'result-grid';
  const rows: [string, string][] = [
    ['Nilai posisi', fmt(notional) + ' USDT'], ['Kuantitas estimasi', fmt(qty)], ['Margin', fmt(margin) + ' USDT'],
    ['Leverage', lev + 'x'], ['Estimasi PnL di SL', risk === null ? 'Belum diisi' : fmt(risk) + ' USDT'],
    ['Estimasi PnL di TP', reward === null ? 'Belum diisi' : fmt(reward) + ' USDT'],
    ['Risk / Reward', rr === null ? 'Belum bisa dihitung' : '1 : ' + fmt(rr)],
  ];
  rows.forEach(([k, v]) => {
    const cell = document.createElement('div'), small = document.createElement('small'), bold = document.createElement('b');
    small.textContent = k; bold.textContent = v; cell.append(small, bold); grid.append(cell);
  });
  out.append(grid);
  const note = document.createElement('p');
  note.textContent = 'Perkiraan belum memasukkan fee, funding, slippage, aturan ukuran kontrak, dan harga likuidasi exchange. Ini bukan order dan tidak terhubung ke akun.';
  out.append(note);
});

refreshLiveButton.addEventListener('click', () => {
  refreshLiveButton.disabled = true;
  void connectExchange().finally(() => { refreshLiveButton.disabled = false; });
  void loadMarket();
});

// Real-time-ish updates: account every 60s (matches the 10/min server limit),
// public ticker every 30s. Paused while the tab is hidden to avoid waste.
setInterval(() => {
  if (document.visibilityState === 'visible') void connectExchange();
}, 60000);
setInterval(() => {
  if (document.visibilityState === 'visible') void loadMarket();
}, 30000);

updateConnectionUi();
clearMarket();
loadExchangeStatus().then(() => connectExchange());
