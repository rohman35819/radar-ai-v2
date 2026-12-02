(() => {
'use strict';
const PROJECT_URL='https://zhvznjcsxrtybqcpbryu.supabase.co';
const PUBLISHABLE_KEY='sb_publishable_-5cPA89hiblo_l4M15-j5A_crDNuBXK';
const SESSION_KEY='radar-nexus-auth-session-v1';
const ENDPOINT=PROJECT_URL+'/functions/v1/agent-platform-overview';
const $=id=>document.getElementById(id);
let session=null,loading=false,lastSnapshot=null;
const safe=v=>String(v??'—').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const date=v=>{const d=new Date(v);return Number.isNaN(d.getTime())?'—':d.toLocaleString('id-ID',{dateStyle:'short',timeStyle:'short'});};
function readSession(){try{const s=JSON.parse(localStorage.getItem(SESSION_KEY)||'null');return s&&typeof s.access_token==='string'&&typeof s.refresh_token==='string'?s:null;}catch{return null;}}
async function refreshSession(){if(!session?.refresh_token)return false;const r=await fetch(PROJECT_URL+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{'Content-Type':'application/json',apikey:PUBLISHABLE_KEY},body:JSON.stringify({refresh_token:session.refresh_token}),signal:AbortSignal.timeout(12000)});const data=await r.json().catch(()=>({}));if(!r.ok||!data.access_token)return false;session=data;localStorage.setItem(SESSION_KEY,JSON.stringify(data));return true;}
async function getSnapshot(){
 session=readSession();if(!session)throw new Error('Buka NEXUS terlebih dahulu pada browser ini agar sesi BOS tersedia.');
 if(Number(session.expires_at||0)<=Math.floor(Date.now()/1000)+60&&!await refreshSession())throw new Error('Sesi NEXUS kedaluwarsa. Buka NEXUS lalu muat ulang halaman ini.');
 let response=await fetch(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,apikey:PUBLISHABLE_KEY},body:'{}',cache:'no-store',signal:AbortSignal.timeout(12000)});
 if(response.status===401&&await refreshSession())response=await fetch(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,apikey:PUBLISHABLE_KEY},body:'{}',cache:'no-store',signal:AbortSignal.timeout(12000)});
 const payload=await response.json().catch(()=>({}));
 if(!response.ok||payload.ok!==true)throw new Error(payload.message||'Data runtime belum dapat dimuat.');
 return payload;
}
function render(data){
 lastSnapshot=data;const agents=data.agents||[],tasks=data.tasks||[],events=data.events||[],runtime=data.runtime||{};
 $('connection').className='ap-connection online';$('connection').innerHTML='<i></i> Runtime terhubung';
 $('runtime-state').textContent=runtime.kill_switch?'KILL SWITCH AKTIF':runtime.paused?'PAUSED':runtime.worker_enabled?'WORKER ENABLED':'WORKER DISABLED';
 $('runtime-state').style.color=runtime.kill_switch||runtime.paused?'var(--amber)':'var(--green)';
 $('last-updated').textContent='Snapshot: '+date(data.generated_at);
 $('stat-agents').textContent=agents.length;$('stat-active').textContent='Aktif: '+agents.filter(a=>['running','active'].includes(String(a.status).toLowerCase())).length;
 $('stat-running').textContent=tasks.filter(t=>t.status==='running').length;$('stat-queued').textContent='Antrean: '+tasks.filter(t=>t.status==='queued').length;
 $('stat-events').textContent=events.length;$('stat-stage').textContent=String(runtime.autonomy_stage??'—');$('stat-controls').textContent='Concurrency '+(runtime.max_concurrency??'—')+' · Budget $'+(runtime.daily_budget_usd??'—');
 $('agent-count').textContent=agents.length+' agen';$('task-count').textContent=tasks.length+' tugas';$('event-count').textContent=events.length+' event';
 const names=Object.fromEntries(agents.map(a=>[a.id,a.name||a.id]));
 $('agent-grid').innerHTML=agents.length?agents.map(a=>'<article class="ap-agent"><div class="ap-agent-top"><b>'+safe(a.name||a.id)+'</b><span class="ap-status '+safe(a.status)+'">'+safe(a.status)+'</span></div><p>'+safe(a.role||a.division_code||'Spesialisasi belum diisi')+'</p><small>'+safe(a.version||'Versi belum dicatat')+'</small></article>').join(''):'<div class="ap-empty">Belum ada agen yang terdaftar di runtime. Registrasi agen belum dilakukan.</div>';
 $('task-rows').innerHTML=tasks.length?tasks.map(t=>'<tr><td>'+safe(t.id)+'</td><td>'+safe(names[t.agent_id]||t.agent_id||'Belum ditugaskan')+'</td><td>'+safe(t.type)+'</td><td><span class="ap-status '+safe(t.status)+'">'+safe(t.status)+'</span></td><td>'+date(t.updated_at||t.created_at)+'</td></tr>').join(''):'<tr><td colspan="5" class="ap-empty">Tidak ada tugas pada snapshot ini.</td></tr>';
 $('event-list').innerHTML=events.length?events.map(e=>'<article class="ap-event"><time>'+date(e.created_at)+'</time><b>'+safe(e.action||e.event_type)+'</b><small>'+safe([e.entity_type,e.outcome].filter(Boolean).join(' · '))+'</small></article>').join(''):'<div class="ap-empty">Belum ada aktivitas tercatat.</div>';
}
async function load(){if(loading)return;loading=true;$('connection').className='ap-connection';$('connection').innerHTML='<i></i> Memuat data…';try{render(await getSnapshot());}catch(e){$('connection').className='ap-connection offline';$('connection').innerHTML='<i></i> Tidak terhubung';$('runtime-state').textContent='DATA TIDAK TERSEDIA';$('runtime-state').style.color='var(--amber)';$('last-updated').textContent=e.message; if(!lastSnapshot){$('agent-grid').innerHTML='<div class="ap-empty">'+safe(e.message)+'</div>';$('task-rows').innerHTML='<tr><td colspan="5" class="ap-empty">Menunggu koneksi runtime.</td></tr>';$('event-list').innerHTML='<div class="ap-empty">Menunggu koneksi runtime.</div>';}}finally{loading=false;}}
function start(){ $('refresh').addEventListener('click',load);load();setInterval(load,10000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();