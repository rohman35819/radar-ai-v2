(() => {
'use strict';
const PROJECT_URL = 'https://zhvznjcsxrtybqcpbryu.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_-5cPA89hiblo_l4M15-j5A_crDNuBXK';
const SESSION_KEY = 'radar-nexus-auth-session-v1';
const $ = (id) => document.getElementById(id);
let conversationId = null;
let busy = false;
let session = null;
let authStage = 'inisialisasi';

function setBootStatus(message, canRetry = false) {
  $('boot-status').textContent = message;
  $('retry').hidden = !canRetry;
}
function addMessage(role, content) {
  const empty = $('messages').querySelector('.muted');
  if (empty) empty.remove();
  const item = document.createElement('article');
  item.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
  item.textContent = (role === 'user' ? 'BOS: ' : 'NEXUS: ') + String(content);
  $('messages').append(item);
  $('messages').scrollTop = $('messages').scrollHeight;
}
function showChat() {
  $('loading').hidden = true;
  $('chat').hidden = false;
}
function saveSession(value) {
  session = value;
  localStorage.setItem(SESSION_KEY, JSON.stringify(value));
}
function readSession() {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return value && typeof value.access_token === 'string' && typeof value.refresh_token === 'string' ? value : null;
  } catch { return null; }
}
async function authRequest(path, body) {
  authStage = path.startsWith('signup') ? 'membuat sesi anonim' : 'memperbarui sesi';
  let response;
  try {
    response = await fetch(PROJECT_URL + '/auth/v1/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: PUBLISHABLE_KEY },
    body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
  } catch (cause) {
    const error = new Error(cause?.name === 'TimeoutError'
      ? 'Koneksi ke Supabase melewati batas waktu saat ' + authStage + '.'
      : 'Browser gagal menghubungi Supabase saat ' + authStage + ' (network/CORS/DNS). Periksa koneksi atau pemblokir jaringan.');
    error.code = cause?.name || 'NetworkError';
    error.stage = authStage;
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = String(result.msg || result.message || result.error_description || result.error || '');
    const error = new Error(message || 'Layanan autentikasi belum dapat dihubungi (HTTP ' + response.status + ').');
    error.status = response.status;
    throw error;
  }
  return result;
}
async function refreshSession() {
  if (!session?.refresh_token) return null;
  try {
    const refreshed = await authRequest('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
    if (!refreshed.access_token || !refreshed.refresh_token) throw new Error('Sesi NEXUS tidak lengkap.');
    saveSession(refreshed);
    return session;
  } catch (error) {
    if ([400, 401, 403].includes(error.status)) {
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
    const expiresAt = Number(session.expires_at || 0);
    if (expiresAt > Math.floor(Date.now() / 1000) + 60) return session;
    const refreshed = await refreshSession();
    if (refreshed) return refreshed;
  }
  // Supabase anonymous signup creates a normal JWT subject; nexus-chat still verifies it.
  const created = await authRequest('signup', { data: { app: 'radar-nexus' } });
  if (!created.access_token || !created.refresh_token || !created.user?.id) {
    throw new Error('Supabase belum mengizinkan sesi anonim. Admin perlu mengaktifkan Anonymous Sign-Ins.');
  }
  saveSession(created);
  return session;
}
async function api(payload) {
  await ensureSession();
  let response = await fetch(PROJECT_URL + '/functions/v1/nexus-chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + session.access_token,
      'apikey': PUBLISHABLE_KEY
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000)
  });
  if (response.status === 401) {
    const refreshed = await refreshSession();
    if (refreshed) {
      response = await fetch(PROJECT_URL + '/functions/v1/nexus-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.access_token, 'apikey': PUBLISHABLE_KEY },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000)
      });
    }
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(body.error || body.msg || ('HTTP ' + response.status));
    err.payload = body;
    throw err;
  }
  return body;
}
async function loadConversations() {
  const result = await api({ action: 'list_conversations', limit: 20 });
  const host = $('conversations');
  host.replaceChildren();
  for (const item of result.conversations || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = item.title || 'Percakapan NEXUS';
    button.title = item.conversation_id;
    button.addEventListener('click', () => loadHistory(item.conversation_id).catch(showChatError));
    host.append(button);
  }
}
async function loadHistory(id) {
  const result = await api({ action: 'history', conversation_id: id, limit: 100 });
  conversationId = id;
  localStorage.setItem('nexus-conversation-id', id);
  $('messages').replaceChildren();
  const messages = (result.messages || []).filter((item) => item.role === 'user' || item.role === 'assistant');
  if (!messages.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Belum ada pesan dalam percakapan ini.';
    $('messages').append(empty);
  }
  for (const item of messages) addMessage(item.role, item.content);
  $('chat-status').textContent = 'Riwayat percakapan berhasil dimuat.';
}
function showChatError(error) {
  $('chat-status').textContent = error?.message || 'Terjadi kesalahan saat memuat NEXUS.';
}
function errorText(error) {
  if (error?.payload?.error === 'provider_not_configured') return 'Provider AI gratis belum dikonfigurasi di server NEXUS.';
  if (error?.payload?.error === 'provider_request_failed') {
    const attempts = Array.isArray(error.payload.provider_attempts) ? error.payload.provider_attempts : [];
    const details = attempts.map((item) => item.provider + ': ' + (item.code || item.status || 'gagal')).join(' → ');
    return details ? 'Semua provider gratis gagal (' + details + '). Coba lagi setelah kuota atau layanan pulih.' : 'Semua provider AI gratis gagal merespons. Coba lagi nanti.';
  }
  return error?.message || 'Permintaan NEXUS gagal.';
}
async function sendMessage(event) {
  event.preventDefault();
  if (busy) return;
  const message = $('prompt').value.trim();
  if (!message) return;
  busy = true;
  $('send').disabled = true;
  $('prompt').disabled = true;
  $('prompt').value = '';
  addMessage('user', message);
  $('chat-status').textContent = 'NEXUS sedang memproses pesan…';
  try {
    const result = await api({ message, ...(conversationId ? { conversation_id: conversationId } : {}) });
    if (!result.conversation_id || typeof result.answer !== 'string' || !result.answer.trim()) throw new Error('Respons NEXUS tidak lengkap; balasan tidak ditampilkan.');
    conversationId = result.conversation_id;
    localStorage.setItem('nexus-conversation-id', conversationId);
    addMessage('assistant', result.answer);
    await loadConversations();
    $('chat-status').textContent = 'Balasan tersimpan.' + (result.provider ? ' Provider: ' + result.provider + ' · Model: ' + (result.model || 'tidak dilaporkan') : '');
  } catch (error) {
    if (error?.payload?.conversation_id) {
      conversationId = error.payload.conversation_id;
      localStorage.setItem('nexus-conversation-id', conversationId);
      loadConversations().catch(() => {});
    }
    $('chat-status').textContent = errorText(error);
  } finally {
    busy = false;
    $('send').disabled = false;
    $('prompt').disabled = false;
    $('prompt').focus();
  }
}
async function boot() {
  $('retry').hidden = true;
  setBootStatus('Membuka sesi anonim…');
  try {
    await ensureSession();
    showChat();
    $('identity').textContent = 'Sesi anonim aktif pada browser ini';
    $('chat-status').textContent = 'NEXUS siap.';
    try {
      await loadConversations();
      const saved = localStorage.getItem('nexus-conversation-id');
      if (saved) await loadHistory(saved);
    } catch (error) { showChatError(error); }
  } catch (error) {
    const detail = /anonymous|signup|sign.?ups/i.test(error.message || '') && error.status
      ? 'Supabase menolak pembuatan sesi anonim (HTTP ' + error.status + '). Periksa pengaturan Auth dan batas pengguna.'
      : (error.message || 'NEXUS belum dapat dibuka. Coba lagi.') + (error.code ? ' [Tahap: ' + (error.stage || authStage) + '; kode: ' + error.code + ']' : '');
    setBootStatus(detail, true);
  }
}
$('retry').addEventListener('click', boot);
$('message-form').addEventListener('submit', sendMessage);
$('prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('message-form').requestSubmit(); }
});
$('new-chat').addEventListener('click', () => {
  conversationId = null;
  localStorage.removeItem('nexus-conversation-id');
  $('messages').replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'muted';
  empty.textContent = 'Percakapan baru siap.';
  $('messages').append(empty);
  $('chat-status').textContent = 'Percakapan baru siap.';
});
boot();
})();