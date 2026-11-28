(() => {
'use strict';

// gitleaks:allow — Supabase publishable key is intentionally public; never place service_role or model keys here.
const PROJECT_URL = 'https://zhvznjcsxrtybqcpbryu.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_-5cPA89hiblo_l4M15-j5A_crDNuBXK';
const $ = (id) => document.getElementById(id);
let client;
let conversationId = null;
let busy = false;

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
async function ensureSession() {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (data.session) return data.session;

  // Anonymous Auth still issues a scoped JWT; the Edge Function keeps verify_jwt enabled
  // and stores each conversation under that JWT's user id.
  const { data: created, error: createError } = await client.auth.signInAnonymously();
  if (createError) {
    if (/anonymous.*disabled|anonymous sign.?ins.*disabled/i.test(createError.message || '')) {
      throw new Error('Login otomatis belum diaktifkan pada pengaturan Auth NEXUS. Admin perlu mengaktifkan Anonymous Sign-Ins satu kali.');
    }
    throw createError;
  }
  if (!created.session) throw new Error('Sesi otomatis NEXUS tidak berhasil dibuat. Coba muat ulang halaman.');
  return created.session;
}
async function api(payload) {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  const session = data.session || await ensureSession();
  const response = await fetch(PROJECT_URL + '/functions/v1/nexus-chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + session.access_token,
      'apikey': PUBLISHABLE_KEY
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000)
  });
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
    const result = await api({
      message,
      ...(conversationId ? { conversation_id: conversationId } : {})
    });
    if (!result.conversation_id || typeof result.answer !== 'string' || !result.answer.trim()) {
      throw new Error('Respons NEXUS tidak lengkap; balasan tidak ditampilkan.');
    }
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
  setBootStatus('Membuka sesi pribadi otomatis…');
  try {
    if (!window.supabase?.createClient) throw new Error('Library autentikasi gagal dimuat. Periksa koneksi internet lalu coba lagi.');
    if (!client) {
      client = window.supabase.createClient(PROJECT_URL, PUBLISHABLE_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    }
    await ensureSession();
    showChat();
    $('identity').textContent = 'Sesi pribadi otomatis aktif pada browser ini';
    $('chat-status').textContent = 'NEXUS siap.';
    try {
      await loadConversations();
      const saved = localStorage.getItem('nexus-conversation-id');
      if (saved) await loadHistory(saved);
    } catch (error) {
      showChatError(error);
    }
  } catch (error) {
    setBootStatus(error?.message || 'NEXUS belum dapat dibuka. Coba lagi.', true);
  }
}
$('retry').addEventListener('click', boot);
$('message-form').addEventListener('submit', sendMessage);
$('prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('message-form').requestSubmit();
  }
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
