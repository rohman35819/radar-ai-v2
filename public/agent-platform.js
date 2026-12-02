(() => {
'use strict';
const $ = (id) => document.getElementById(id);
const API = '/api/agent-platform/overview';
const POLL_MS = 8000;
const state = { snapshot: null, demo: false, loading: false, error: null, frame: 0, raf: 0, lastFetch: null };
const escapeText = (value) => String(value ?? '—').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dateLabel = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('id-ID',{dateStyle:'short',timeStyle:'short'}); };
const normStatus = (value) => String(value || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g,'');
const demoSnapshot = () => {
  const now = new Date().toISOString();
  return { ok:true, source:'DEMO PREVIEW — DATA ILUSTRASI', generated_at:now,
    runtime:{worker_enabled:true,paused:false,kill_switch:false,autonomy_stage:0,max_concurrency:1,daily_budget_usd:0},
    agents:[
      {id:'demo-market',name:'Agent Market',role:'Market data intelligence',status:'running',model:'DEMO'},
      {id:'demo-quant',name:'Agent Quant',role:'Quant research & calculations',status:'running',model:'DEMO'},
      {id:'demo-risk',name:'Agent Risk',role:'Risk validation',status:'idle',model:'DEMO'},
      {id:'demo-research',name:'Agent Research',role:'Research & evaluation',status:'queued',model:'DEMO'}
    ],
    tasks:[{id:'DEMO-01',agent_id:'demo-market',type:'market.snapshot',status:'running',updated_at:now},{id:'DEMO-02',agent_id:'demo-quant',type:'quant.evaluate',status:'running',updated_at:now},{id:'DEMO-03',agent_id:'demo-research',type:'research.review',status:'queued',updated_at:now}],
    events:[{id:'DEMO-E1',agent_id:'demo-market',task_id:'DEMO-01',event_type:'task.started',summary:'Mengambil snapshot market (contoh)',created_at:now},{id:'DEMO-E2',agent_id:'demo-quant',task_id:'DEMO-02',event_type:'task.progress',summary:'Mengevaluasi faktor kuantitatif (contoh)',created_at:now}]
  };
};
function validSnapshot(data) {
  if (!data || data.ok !== true || !Array.isArray(data.agents) || !Array.isArray(data.tasks) || !Array.isArray(data.events) || !data.runtime || typeof data.runtime !== 'object') return false;
  return data.agents.length <= 100 && data.tasks.length <= 500 && data.events.length <= 500;
}
function getSnapshot(){ return state.demo ? demoSnapshot() : state.snapshot; }
function render() {
  const data = getSnapshot();
  const connected = Boolean(data && !state.demo);
  $('connection').className = 'ap-connection ' + (connected ? 'online' : 'offline');
  $('connection').innerHTML = '<i></i> ' + (connected ? 'Runtime terhubung' : (state.error || 'Live data belum terhubung'));
  $('runtime-state').textContent = connected ? (data.runtime.kill_switch ? 'KILL SWITCH AKTIF' : data.runtime.paused ? 'PAUSED' : data.runtime.worker_enabled ? 'WORKER ENABLED' : 'WORKER DISABLED') : (state.demo ? 'DEMO PREVIEW' : 'BELUM TERHUBUNG');
  $('runtime-state').style.color = connected ? (data.runtime.kill_switch || data.runtime.paused ? 'var(--amber)' : 'var(--green)') : 'var(--amber)';
  $('last-updated').textContent = data ? 'Snapshot: ' + dateLabel(data.generated_at) : 'Menunggu snapshot pertama';
  const agents = data?.agents || [], tasks = data?.tasks || [], events = data?.events || [];
  $('stat-agents').textContent = data ? agents.length : '—';
  $('stat-active').textContent = 'Aktif: ' + (data ? agents.filter(a => ['running','active'].includes(normStatus(a.status))).length : '—');
  $('stat-running').textContent = data ? tasks.filter(t => normStatus(t.status)==='running').length : '—';
  $('stat-queued').textContent = 'Antrean: ' + (data ? tasks.filter(t => normStatus(t.status)==='queued').length : '—');
  $('stat-events').textContent = data ? events.length : '—';
  $('stat-stage').textContent = data ? String(data.runtime.autonomy_stage ?? '—') : '—';
  $('stat-controls').textContent = data ? 'Concurrency ' + (data.runtime.max_concurrency ?? '—') + ' · Budget $' + (data.runtime.daily_budget_usd ?? '—') : 'Kontrol runtime belum diketahui';
  $('activity-mode').textContent = state.demo ? 'DEMO — BUKAN DATA LIVE' : connected ? 'LIVE · ' + escapeText(data.source || 'NEXUS') : 'LIVE DATA BELUM TERHUBUNG';
  $('activity-mode').className = 'ap-mode ' + (state.demo ? 'demo' : connected ? 'live' : '');
  $('demo-toggle').textContent = state.demo ? 'Keluar dari demo' : 'Lihat preview demo';
  $('agent-count').textContent = agents.length + ' agen';
  $('task-count').textContent = tasks.length + ' tugas';
  $('event-count').textContent = events.length + ' event';
  $('canvas-source').textContent = 'Sumber: ' + (data?.source || 'menunggu API Agent Platform');
  $('canvas-count').textContent = agents.length + ' agen · ' + events.length + ' event';
  $('canvas-empty').classList.toggle('hidden', agents.length > 0);
  $('agent-grid').innerHTML = agents.length ? agents.map(a => '<article class="ap-agent"><div class="ap-agent-top"><b>'+escapeText(a.name || a.id)+'</b><span class="ap-status '+normStatus(a.status)+'">'+escapeText(a.status || 'unknown')+'</span></div><p>'+escapeText(a.role || 'Spesialisasi belum diisi')+'</p><small>'+escapeText(a.model || 'Model tidak dilaporkan')+'</small></article>').join('') : '<div class="ap-empty">Belum ada agen terdaftar di runtime.</div>';
  const agentNames = Object.fromEntries(agents.map(a => [a.id,a.name || a.id]));
  $('task-rows').innerHTML = tasks.length ? tasks.slice(0,100).map(t => '<tr><td>'+escapeText(t.id)+'</td><td>'+escapeText(agentNames[t.agent_id] || t.agent_id)+'</td><td>'+escapeText(t.type)+'</td><td><span class="ap-status '+normStatus(t.status)+'">'+escapeText(t.status)+'</span></td><td>'+dateLabel(t.updated_at || t.created_at)+'</td></tr>').join('') : '<tr><td colspan="5" class="ap-empty">Tidak ada tugas pada snapshot ini.</td></tr>';
  $('event-list').innerHTML = events.length ? events.slice(0,50).map(e => '<article class="ap-event"><time>'+dateLabel(e.created_at)+'</time><b>'+escapeText(e.event_type || 'event')+'</b><small>'+escapeText(e.summary || (agentNames[e.agent_id] || e.agent_id || 'Runtime'))+'</small></article>').join('') : '<div class="ap-empty">Belum ada event runtime.</div>';
  draw();
}
function draw() {
  const canvas = $('activity-canvas'), ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
  if (canvas.width !== Math.round(width*dpr) || canvas.height !== Math.round(height*dpr)) { canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr); }
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);
  const data = getSnapshot(), agents = data?.agents || [], events = data?.events || [];
  const cx=width/2,cy=height/2,rx=Math.min(width*.37,250),ry=Math.min(height*.34,128);
  ctx.strokeStyle='rgba(120,168,255,.12)';ctx.lineWidth=1;
  for(let r=1;r<=3;r++){ctx.beginPath();ctx.ellipse(cx,cy,rx*r/3,ry*r/3,0,0,Math.PI*2);ctx.stroke();}
  if(!agents.length){ctx.fillStyle='rgba(143,161,186,.55)';ctx.font='11px system-ui';ctx.textAlign='center';ctx.fillText('NEXUS · menunggu registrasi agen',cx,cy+4);return;}
  const nodes=agents.map((agent,i)=>{const angle=(Math.PI*2*i/agents.length)-Math.PI/2;return {...agent,x:cx+Math.cos(angle)*rx,y:cy+Math.sin(angle)*ry};});
  const byId=Object.fromEntries(nodes.map(n=>[n.id,n]));
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  ctx.textAlign='center';ctx.font='9px system-ui';
  for(const node of nodes){
    const active=events.some(e=>e.agent_id===node.id);
    ctx.beginPath();ctx.moveTo(cx,cy);ctx.lineTo(node.x,node.y);ctx.strokeStyle=active?'rgba(70,214,161,.55)':'rgba(120,168,255,.22)';ctx.lineWidth=active?1.5:1;ctx.stroke();
    if(active&&!reduced){const pulse=(state.frame%180)/180;const px=cx+(node.x-cx)*pulse,py=cy+(node.y-cy)*pulse;ctx.beginPath();ctx.arc(px,py,3,0,Math.PI*2);ctx.fillStyle='#46d6a1';ctx.fill();}
    ctx.beginPath();ctx.arc(node.x,node.y,17,0,Math.PI*2);ctx.fillStyle=['running','active'].includes(normStatus(node.status))?'#174d4c':'#1b3554';ctx.fill();ctx.strokeStyle='#78a8ff';ctx.lineWidth=1.4;ctx.stroke();
    ctx.fillStyle='#eaf2ff';ctx.fillText(String(node.name||node.id).slice(0,18),node.x,node.y+31);
    ctx.fillStyle='#9eb2cb';ctx.font='8px system-ui';ctx.fillText(String(node.status||'unknown').toUpperCase(),node.x,node.y+43);ctx.font='9px system-ui';
  }
  ctx.beginPath();ctx.arc(cx,cy,24,0,Math.PI*2);ctx.fillStyle='#123c4a';ctx.fill();ctx.strokeStyle='#55d7d0';ctx.lineWidth=2;ctx.stroke();ctx.fillStyle='#eaf2ff';ctx.font='bold 9px system-ui';ctx.fillText('NEXUS',cx,cy+3);
}
function animate(){state.frame++;draw();state.raf=requestAnimationFrame(animate);}
async function loadSnapshot(){
  if(state.loading||state.demo)return;state.loading=true;
  try{const response=await fetch(API,{headers:{accept:'application/json'},cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(6500)});if(!response.ok)throw new Error('API '+response.status);const payload=await response.json();if(!validSnapshot(payload))throw new Error('Format snapshot runtime belum valid');state.snapshot=payload;state.error=null;state.lastFetch=Date.now();}
  catch(error){state.error=error.name==='TimeoutError'?'Runtime timeout':'Live data belum tersedia';state.snapshot=null;}
  finally{state.loading=false;render();}
}
function setDemo(){state.demo=!state.demo;render();}
function start(){ $('refresh').addEventListener('click',loadSnapshot);$('demo-toggle').addEventListener('click',setDemo);window.addEventListener('resize',draw);loadSnapshot();setInterval(loadSnapshot,POLL_MS);if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches)state.raf=requestAnimationFrame(animate);else draw();document.addEventListener('visibilitychange',()=>{if(!document.hidden)loadSnapshot();});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();