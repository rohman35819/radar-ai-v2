(() => {
'use strict';
const URL='https://zhvznjcsxrtybqcpbryu.supabase.co';
const KEY='sb_publishable_-5cPA89hiblo_l4M15-j5A_crDNuBXK';
const SESSION='radar-nexus-session-v1';
const $=id=>document.getElementById(id);
const button=$('nexus-quant-run'),status=$('nexus-quant-status'),result=$('nexus-quant-result');
const preflightButton=$('nexus-exchange-preflight'),preflightStatus=$('nexus-exchange-preflight-status'),preflightResult=$('nexus-exchange-preflight-result');
let busy=false,preflightBusy=false,activeTaskId=null;
function readSession(){try{return JSON.parse(sessionStorage.getItem(SESSION)||'null')}catch{return null}}
function saveSession(value){try{sessionStorage.setItem(SESSION,JSON.stringify(value))}catch{}}
async function request(path,options={},token=''){
 const headers={apikey:KEY,...(options.headers||{})};
 if(token)headers.Authorization='Bearer '+token;
 if(options.body)headers['Content-Type']='application/json';
 const response=await fetch(URL+path,{...options,headers,signal:AbortSignal.timeout(45000)});
 const data=response.status===204?{}:await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.message||data.error||'HTTP '+response.status);
 return data;
}
async function ensureSession(){
 const session=readSession();
 if(!session?.access_token||!session?.refresh_token)throw new Error('Masuk ke NEXUS terlebih dahulu. Gunakan tombol Masuk NEXUS, lalu kembali ke halaman ini.');
 if(!Number.isFinite(session.expires_at)||session.expires_at<=Date.now()+60000){
  const next=await request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:JSON.stringify({refresh_token:session.refresh_token})});
  if(!next.access_token||!next.refresh_token)throw new Error('Sesi NEXUS tidak dapat diperbarui. Masuk kembali.');
  saveSession({...session,...next,expires_at:Date.now()+(Number(next.expires_in)||3600)*1000});
  return {...session,...next,expires_at:Date.now()+(Number(next.expires_in)||3600)*1000};
 }
 return session;
}
async function call(payload,token){return request('/functions/v1/nexus-chat',{method:'POST',body:JSON.stringify(payload)},token)}
function node(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=String(text);return el}
function fmt(value){return Number.isFinite(Number(value))?Number(value).toLocaleString('en-US',{maximumFractionDigits:8}):'—'}
function showTask(task){
 result.replaceChildren();
 const output=typeof task.output_ref==='string'&&task.output_ref.startsWith('quant.analyze:')
  ? (()=>{try{return JSON.parse(task.output_ref.slice('quant.analyze:'.length))}catch{return null}})():null;
 if(!output){
  result.append(node('b','', 'Task '+task.status.toUpperCase()+' · '+task.task_id));
  return;
 }
 const summary=node('div','quant-nexus-summary');
 const metrics=[
  ['STATUS',output.signal_state],
  ['DIRECTION',output.direction],
  ['COMPOSITE SCORE',fmt(output.composite_alpha_score)],
  ['RISK FILTER',fmt(output.risk_filter_strength)],
  ['FORMULA HISTORY',(output.history_ready_count??output.formula_quality?.history_ready_count??'—')+' / '+(output.formula_count??output.formula_quality?.formula_count??'—')],
 ];
 for(const [label,value] of metrics){const card=node('article');card.append(node('small','',label),node('strong','',value));summary.append(card)}
 result.append(summary);
 if(output.trade_plan&&output.trade_plan.status==='PROPOSAL_ONLY'){
  const plan=node('div','quant-nexus-plan');
  for(const [label,value] of [['ENTRY',output.trade_plan.reference_entry],['STOP LOSS',output.trade_plan.stop_loss],['TP1',output.trade_plan.tp1],['TP2',output.trade_plan.tp2],['TP3',output.trade_plan.tp3]]){
   const item=node('div');item.append(node('small','',label),node('b','',fmt(value)));plan.append(item);
  }
  result.append(node('h3','', 'Trade plan · proposal only'),plan);
 }else{
  const blockers=Array.isArray(output.blockers)?output.blockers:[];
  const list=node('ul','quant-nexus-blockers');
  if(blockers.length){for(const code of blockers)list.append(node('li','',code));result.append(node('b','', 'Tidak ada sinyal yang lolos seluruh filter risiko.'),list)}
  else result.append(node('p','quant-note','Belum ada trade plan yang memenuhi seluruh gate.'));
 }
 result.append(node('p','quant-note','Tidak ada order dibuat. Testnet, live trading dan withdrawal tetap OFF.'));
}
async function pollTask(taskId,token){
 let task=null;
 for(let i=0;i<10;i++){
  const data=await call({action:'quant_task_status',task_id:taskId},token);
  task=data.task;
  if(!task)throw new Error('Task tidak ditemukan atau bukan milik sesi ini.');
  if(['succeeded','failed','dead_letter','cancelled'].includes(task.status))return task;
  status.textContent='Task '+task.status+' · menunggu worker NEXUS…';
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
 return task;
}
function showPreflight(task){
 preflightResult.replaceChildren();
 const output=typeof task.output_ref==='string'&&task.output_ref.startsWith('exchange.preflight:')
  ?(()=>{try{return JSON.parse(task.output_ref.slice('exchange.preflight:'.length))}catch{return null}})():null;
 if(!output){preflightResult.append(node('p','quant-note','Preflight '+task.status.toUpperCase()+' · '+task.task_id));return;}
 const summary=node('div','quant-nexus-summary');
 const metrics=[
  ['ADAPTER',output.adapter_present?'AVAILABLE':'MISSING'],
  ['ENVIRONMENT',output.environment],
  ['TESTNET CREDENTIALS',output.configured?'CONFIGURED':'NOT CONFIGURED'],
  ['TESTNET GATE',output.enabled?'ON':'OFF'],
  ['READY',output.ready?'YES':'NO'],
  ['LIVE ORDERS',output.live_orders_supported?'SUPPORTED':'DISABLED'],
  ['LIVE TRADING',output.live_trading_enabled?'ON':'OFF']
 ];
 for(const [label,value] of metrics){const item=node('article');item.append(node('small','',label),node('strong','',value));summary.append(item);}
 preflightResult.append(summary);
 if(Array.isArray(output.blockers)&&output.blockers.length){
  const list=node('ul','quant-nexus-blockers');
  for(const blocker of output.blockers)list.append(node('li','',blocker));
  preflightResult.append(list);
 }
 preflightResult.append(node('p','quant-note','Pemeriksaan hanya baca status. Tidak ada order yang dikirim. Live trading dan withdrawal tetap OFF.'));
}
async function pollPreflight(taskId,token){
 let task=null;
 for(let i=0;i<10;i++){
  const data=await call({action:'exchange_preflight_status',task_id:taskId},token);
  task=data.task;
  if(!task)throw new Error('Preflight tidak ditemukan atau bukan milik sesi ini.');
  if(['succeeded','failed','dead_letter','cancelled'].includes(task.status))return task;
  preflightStatus.textContent='Preflight '+task.status+' · menunggu worker NEXUS…';
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
 return task;
}
async function runPreflight(){
 if(preflightBusy||!preflightButton)return;
 preflightBusy=true;preflightButton.disabled=true;preflightResult.replaceChildren();
 try{
  const session=await ensureSession();
  preflightStatus.textContent='Mengirim pemeriksaan read-only ke NEXUS Task Queue…';
  const response=await call({action:'exchange_preflight'},session.access_token);
  let task=response.task;
  const taskId=task?.task_id||response.task_id||null;
  if(!task&&taskId)task=await pollPreflight(taskId,session.access_token);
  else if(task&&['queued','running'].includes(task.status))task=await pollPreflight(task.task_id,session.access_token);
  if(!task)throw new Error(response.error||'NEXUS tidak mengembalikan status preflight.');
  preflightStatus.textContent='Preflight '+task.status.toUpperCase()+' · '+task.task_id;
  if(task.status==='succeeded')showPreflight(task);
  else preflightResult.append(node('p','quant-note','Preflight belum selesai. Status tersimpan di NEXUS Task Queue.'));
 }catch(error){
  preflightStatus.textContent=String(error.message||error);
  preflightResult.append(node('a','quant-button secondary','Buka NEXUS untuk autentikasi'));
  preflightResult.firstChild.href='/nexus.html';
 }finally{
  preflightBusy=false;preflightButton.disabled=false;
 }
}
async function run(){
 if(busy)return;
 busy=true;button.disabled=true;result.replaceChildren();
 try{
  const session=await ensureSession();
  const symbol=$('nexus-quant-symbol').value;
  const timeframe=$('nexus-quant-timeframe').value;
  status.textContent='Mengirim tugas ke NEXUS Task Queue…';
  const response=await call({action:'quant_analyze',symbol,timeframe},session.access_token);
  let task=response.task;
  activeTaskId=task?.task_id||response.task_id||null;
  if(!task&&activeTaskId)task=await pollTask(activeTaskId,session.access_token);
  else if(task&&['queued','running'].includes(task.status))task=await pollTask(task.task_id,session.access_token);
  if(!task)throw new Error(response.error||'NEXUS tidak mengembalikan status task.');
  status.textContent='Task '+task.status.toUpperCase()+' · '+task.task_id;
  if(task.status==='succeeded')showTask(task);
  else result.append(node('p','quant-note','Task belum selesai. Status akan tersimpan di NEXUS Task Queue; coba periksa kembali sebentar lagi.'));
 }catch(error){
  status.textContent=String(error.message||error);
  result.replaceChildren(node('a','quant-button secondary','Buka NEXUS untuk autentikasi'));
  result.firstChild.href='/nexus.html';
 }finally{
  busy=false;button.disabled=false;
 }
}
function init(){
 if(!button||!status||!result)return;
 const session=readSession();
 if(session?.access_token){
  button.disabled=false;status.textContent='Sesi NEXUS ditemukan. Quant Agent siap menerima tugas.';
  if(preflightButton){preflightButton.disabled=false;preflightStatus.textContent='Sesi NEXUS ditemukan. Pemeriksaan Exchange read-only siap.'}
 }else{
  button.disabled=true;status.textContent='Belum ada sesi NEXUS di tab ini. Masuk ke NEXUS terlebih dahulu.';
  if(preflightButton){preflightButton.disabled=true;preflightStatus.textContent='Masuk ke NEXUS terlebih dahulu.'}
 }
 button.addEventListener('click',run);
 if(preflightButton)preflightButton.addEventListener('click',runPreflight);
}
init();
})();