'use strict';

(() => {
  const API = '/api/agent-platform/snapshot';
  const POLL_MS = 15000;
  const EVENT_WINDOW_MS = 60000;
  const $ = (selector) => document.querySelector(selector);
  const canvas = $('#agent-network-canvas');
  const ctx = canvas?.getContext('2d');
  const state = { snapshot: null, error: null, frame: 0, width: 0, height: 0, dpr: 1, visible: true };

  const safeArray = (value) => Array.isArray(value) ? value : [];
  const text = (value, fallback = '—') => value === null || value === undefined || value === '' ? fallback : String(value);
  const dateLabel = (value) => {
    const date = value ? new Date(value) : null;
    return date && Number.isFinite(date.getTime()) ? date.toLocaleString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'waktu tidak tersedia';
  };
  const statusClass = (value) => /^[a-z_-]{1,24}$/i.test(String(value || '')) ? String(value).toLowerCase() : 'unknown';

  function setConnection(kind, label) {
    const node = $('#agent-connection');
    node.className = 'agent-connection state-' + kind;
    node.querySelector('span').textContent = label;
  }

  function renderUnavailable(message) {
    state.snapshot = null;
    state.error = message;
    setConnection('error', 'Sumber data belum tersambung');
    $('#platform-mode').textContent = 'DATA SOURCE UNAVAILABLE';
    $('#platform-updated').textContent = 'Tidak ada data runtime yang dapat diverifikasi';
    $('#agent-data-note').textContent = message + ' Tampilan tidak menggunakan data simulasi.';
    for (const id of ['#metric-agents', '#metric-running', '#metric-queued', '#metric-failed']) $(id).textContent = '—';
    $('#metric-agents-note').textContent = 'Registry tidak tersedia';
    $('#metric-running-note').textContent = 'Antrean tidak tersedia';
    $('#metric-queued-note').textContent = 'Antrean tidak tersedia';
    $('#metric-failed-note').textContent = 'Audit tidak tersedia';
    $('#runtime-state').textContent = 'BELUM TERHUBUNG';
    $('#autonomy-stage').textContent = '—';
    $('#max-concurrency').textContent = '—';
    $('#daily-budget').textContent = '—';
    $('#kill-switch').textContent = '—';
    $('#agent-registry-count').textContent = '— agen';
    $('#activity-feed-count').textContent = '— event';
    $('#event-count').textContent = '0 event';
    $('#event-freshness').textContent = 'Tidak tersedia';
    $('#agent-list').replaceChildren(makeEmpty('Registry runtime belum dapat dibaca.'));
    $('#activity-feed').replaceChildren(makeEmpty('Belum ada event runtime yang dapat dibaca.'));
    $('#canvas-empty').hidden = false;
    $('#canvas-empty').querySelector('b').textContent = 'Sumber aktivitas belum tersambung';
    $('#canvas-empty').querySelector('span:last-child').textContent = 'Canvas akan menampilkan agen dan aliran event setelah API Agent Platform tersedia.';
    drawCanvas();
  }

  function makeEmpty(message) {
    const node = document.createElement('div');
    node.className = 'agent-empty';
    node.textContent = message;
    return node;
  }

  function renderAgents(agents) {
    const host = $('#agent-list');
    host.replaceChildren();
    $('#agent-registry-count').textContent = agents.length + ' agen';
    if (!agents.length) {
      host.append(makeEmpty('Registry berhasil dibaca, tetapi belum ada agen yang terdaftar.'));
      return;
    }
    for (const agent of agents) {
      const row = document.createElement('article');
      row.className = 'agent-card';
      const avatar = document.createElement('span');
      avatar.className = 'agent-avatar';
      avatar.textContent = text(agent.display_name, 'AI').slice(0, 2).toUpperCase();
      const main = document.createElement('div');
      main.className = 'agent-card-main';
      const name = document.createElement('b');
      name.textContent = text(agent.display_name || agent.agent_key, 'Unnamed agent');
      const role = document.createElement('small');
      role.textContent = 'Divisi ' + text(agent.division_code, '—') + ' · ' + text(agent.role_title, 'Role belum diatur');
      main.append(name, role);
      const status = document.createElement('span');
      status.className = 'agent-status ' + statusClass(agent.status);
      status.textContent = text(agent.status, 'unknown').toUpperCase();
      row.append(avatar, main, status);
      host.append(row);
    }
  }

  function renderEvents(events) {
    const host = $('#activity-feed');
    host.replaceChildren();
    $('#activity-feed-count').textContent = events.length + ' event';
    if (!events.length) {
      host.append(makeEmpty('Belum ada event pada rentang data yang dikirim runtime.'));
      return;
    }
    for (const event of events.slice(0, 12)) {
      const row = document.createElement('article');
      row.className = 'activity-item';
      row.dataset.outcome = statusClass(event.outcome);
      const marker = document.createElement('i');
      marker.className = 'activity-marker';
      const copy = document.createElement('div');
      copy.className = 'activity-copy';
      const title = document.createElement('b');
      title.textContent = text(event.event_type, 'runtime.event');
      const detail = document.createElement('small');
      detail.textContent = text(event.actor_type, 'system') + ':' + text(event.actor_id, 'unknown actor') + ' · ' + text(event.entity_type, 'entity') + ':' + text(event.entity_id, 'unknown');
      copy.append(title, detail);
      const time = document.createElement('time');
      time.className = 'activity-time';
      time.textContent = dateLabel(event.occurred_at);
      row.append(marker, copy, time);
      host.append(row);
    }
  }

  function renderSnapshot(snapshot) {
    const agents = safeArray(snapshot.agents);
    const tasks = safeArray(snapshot.tasks);
    const events = safeArray(snapshot.events);
    const controls = snapshot.controls || {};
    const running = tasks.filter((task) => ['claimed', 'running'].includes(String(task.status))).length;
    const queued = tasks.filter((task) => String(task.status) === 'queued').length;
    const failed = tasks.filter((task) => ['failed', 'dead_letter'].includes(String(task.status))).length;
    state.snapshot = { ...snapshot, agents, tasks, events };
    state.error = null;
    setConnection('ok', 'Data runtime terhubung');
    $('#platform-mode').textContent = controls.kill_switch === true ? 'KILL SWITCH ACTIVE' : controls.paused === true ? 'RUNTIME PAUSED' : 'OBSERVABILITY MODE';
    $('#platform-updated').textContent = 'Diperiksa ' + dateLabel(snapshot.checked_at);
    $('#metric-agents').textContent = String(agents.length);
    $('#metric-running').textContent = String(running);
    $('#metric-queued').textContent = String(queued);
    $('#metric-failed').textContent = String(failed);
    $('#metric-agents-note').textContent = 'Agen terdaftar di runtime';
    $('#metric-running-note').textContent = 'Claimed + running';
    $('#metric-queued-note').textContent = 'Menunggu dispatch';
    $('#metric-failed-note').textContent = 'Failed + dead letter';
    $('#runtime-state').textContent = controls.kill_switch === true ? 'KILL SWITCH ON' : controls.paused === true ? 'PAUSED' : 'UNPAUSED · WORKER UNKNOWN';
    $('#autonomy-stage').textContent = text(controls.autonomy_stage, '—');
    $('#max-concurrency').textContent = text(controls.max_concurrency, '—');
    $('#daily-budget').textContent = controls.daily_budget_usd === undefined ? '—' : '$' + Number(controls.daily_budget_usd).toFixed(2);
    $('#kill-switch').textContent = controls.kill_switch === true ? 'ON' : controls.kill_switch === false ? 'OFF' : 'UNKNOWN';
    $('#event-count').textContent = events.length + ' event';
    $('#event-freshness').textContent = events[0]?.occurred_at ? 'Terbaru ' + dateLabel(events[0].occurred_at) : 'Belum ada event';
    $('#agent-data-note').textContent = 'Sumber: ' + text(snapshot.source, 'Agent Platform API') + ' · Snapshot ' + dateLabel(snapshot.checked_at) + '. Data event dibatasi pada metadata aman.';
    $('#canvas-empty').hidden = agents.length > 0;
    if (!agents.length) {
      $('#canvas-empty').querySelector('b').textContent = 'Belum ada agen terdaftar';
      $('#canvas-empty').querySelector('span:last-child').textContent = 'Registry berhasil dibaca, tetapi belum ada agen runtime yang terdaftar. Tidak ada aktivitas simulasi.';
    }
    renderAgents(agents);
    renderEvents(events);
    drawCanvas();
  }

  async function refresh() {
    try {
      const response = await fetch(API, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.status !== 'success' || !payload.snapshot) {
        throw new Error(text(payload.message || payload.code, 'AGENT_PLATFORM_API_UNAVAILABLE'));
      }
      renderSnapshot(payload.snapshot);
    } catch (error) {
      renderUnavailable('Endpoint Agent Platform belum tersedia atau tidak dapat diakses (' + text(error.message, 'network error') + ').');
    }
  }

  function nodePositions(snapshot, width, height) {
    const agents = safeArray(snapshot?.agents);
    const center = { id: 'nexus-control-plane', label: 'NEXUS', x: width * 0.5, y: height * 0.5, kind: 'nexus', status: 'control' };
    const radiusX = Math.min(width * 0.36, 340);
    const radiusY = Math.min(height * 0.34, 170);
    const nodes = agents.map((agent, index) => {
      const angle = -Math.PI / 2 + (Math.PI * 2 * index / Math.max(agents.length, 1));
      return {
        id: String(agent.agent_id || agent.agent_key || index),
        label: text(agent.display_name || agent.agent_key, 'Agent').slice(0, 20),
        x: width * 0.5 + Math.cos(angle) * radiusX,
        y: height * 0.5 + Math.sin(angle) * radiusY,
        kind: 'agent',
        status: statusClass(agent.status)
      };
    });
    return { center, nodes };
  }

  function drawCanvas() {
    if (!ctx || !canvas) return;
    const width = state.width, height = state.height;
    ctx.clearRect(0, 0, width, height);
    const snapshot = state.snapshot;
    const { center, nodes } = nodePositions(snapshot, width, height);
    ctx.save();
    ctx.strokeStyle = 'rgba(109,151,194,.09)';
    ctx.lineWidth = 1;
    for (let x = 20; x < width; x += 42) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 20; y < height; y += 42) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
    ctx.restore();

    if (!snapshot) {
      drawNode(center, 18, 'rgba(120,186,255,.9)', 'NEXUS', 'CONTROL PLANE');
      return;
    }
    for (const node of nodes) {
      ctx.beginPath(); ctx.moveTo(center.x, center.y); ctx.lineTo(node.x, node.y);
      ctx.strokeStyle = 'rgba(110,160,207,.25)'; ctx.lineWidth = 1.2; ctx.stroke();
    }
    const now = Date.now();
    for (const event of safeArray(snapshot.events)) {
      const occurred = Date.parse(event.occurred_at || '');
      if (!Number.isFinite(occurred) || now - occurred < 0 || now - occurred > EVENT_WINDOW_MS) continue;
      const targetId = String(event.agent_id || event.target_agent_id || (event.actor_type === 'agent' ? event.actor_id : '') || event.entity_id || '');
      const target = nodes.find((node) => node.id === targetId || node.label === targetId);
      if (!target) continue;
      const progress = ((now - occurred) % 2400) / 2400;
      const x = center.x + (target.x - center.x) * progress;
      const y = center.y + (target.y - center.y) * progress;
      ctx.beginPath(); ctx.moveTo(center.x, center.y); ctx.lineTo(target.x, target.y);
      ctx.strokeStyle = 'rgba(243,195,109,.7)'; ctx.lineWidth = 1.8; ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#f3c36d'; ctx.shadowColor = '#f3c36d'; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0;
    }
    for (const node of nodes) {
      const active = ['active', 'running', 'claimed'].includes(node.status);
      drawNode(node, active ? 12 : 9, active ? '#57d6a6' : node.status === 'failed' ? '#ff788c' : '#6e9bc5', node.label, node.status.toUpperCase());
    }
    drawNode(center, 19, '#78baff', 'NEXUS', 'CONTROL PLANE');
  }

  function drawNode(node, radius, color, label, subtitle) {
    ctx.save();
    ctx.beginPath(); ctx.arc(node.x, node.y, radius + 8, 0, Math.PI * 2);
    ctx.globalAlpha = 0.12; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 15; ctx.fill(); ctx.shadowBlur = 0;
    ctx.textAlign = 'center'; ctx.font = '700 10px system-ui'; ctx.fillStyle = '#edf4ff'; ctx.fillText(label, node.x, node.y + radius + 18);
    ctx.font = '8px system-ui'; ctx.fillStyle = 'rgba(185,205,228,.7)'; ctx.fillText(subtitle, node.x, node.y + radius + 30);
    ctx.restore();
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.width = Math.max(1, rect.width);
    state.height = Math.max(1, rect.height);
    canvas.width = Math.round(state.width * state.dpr);
    canvas.height = Math.round(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    drawCanvas();
  }

  function animate() {
    if (state.visible && state.snapshot?.events?.length) drawCanvas();
    state.frame = window.requestAnimationFrame(animate);
  }

  document.addEventListener('visibilitychange', () => { state.visible = !document.hidden; });
  if (typeof ResizeObserver === 'function') new ResizeObserver(resizeCanvas).observe(canvas);
  else window.addEventListener('resize', resizeCanvas, { passive: true });
  resizeCanvas();
  animate();
  refresh();
  window.setInterval(refresh, POLL_MS);
})();
