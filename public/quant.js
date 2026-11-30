'use strict';
const $ = (selector) => document.querySelector(selector);
const labels = {research_source_available:'Research pipeline source',paper_engine_source_available:'Paper engine source',validation_source_available:'Validation modules',live_execution_enabled:'Live execution',worker_running:'Quant worker',scheduler_running:'Quant scheduler',event_stream_enabled:'Process event stream'};
const yesNo = (value) => value === true ? 'SOURCE PRESENT' : value === false ? 'NOT FOUND' : 'UNKNOWN';
function runtimeRow(label,value){const row=document.createElement('div');const name=document.createElement('span');name.textContent=label;const status=document.createElement('b');status.textContent=value;row.append(name,status);return row;}
async function refreshQuantStatus(){
 const connection=$('#quant-connection'),runtime=$('#runtime-list');
 connection.classList.remove('ok');
 try{
  const response=await fetch('/api/quant/status',{cache:'no-store',headers:{accept:'application/json'}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.code||'QUANT_STATUS_UNAVAILABLE');
  connection.classList.add('ok');connection.lastChild.textContent=' Server terhubung';
  $('#quant-updated').textContent='Diperiksa '+new Date(data.checked_at).toLocaleString('id-ID');
  $('#research-status').textContent=data.research_source_available?'SOURCE TERSEDIA':'TIDAK DITEMUKAN';
  $('#research-detail').textContent=data.research_runtime_ready?'Runtime Python tersedia':'Runtime riset belum diaktifkan';
  $('#paper-status').textContent=data.paper_engine_source_available?'SOURCE TERSEDIA':'TIDAK DITEMUKAN';
  $('#validation-status').textContent=data.validation_source_available?'MODUL TERSEDIA':'BELUM TERSEDIA';
  $('#step-data').textContent=data.research_source_available?'SOURCE PRESENT':'MISSING';
  $('#step-model').textContent=data.research_source_available?'SOURCE PRESENT':'MISSING';
  $('#step-backtest').textContent=data.research_source_available?'SOURCE PRESENT':'MISSING';
  $('#quant-mode').textContent='RESEARCH MODE · LIVE OFF';
  runtime.replaceChildren(
   runtimeRow('Research source',yesNo(data.research_source_available)),
   runtimeRow('Python runtime',data.research_runtime_ready?'AVAILABLE':'NOT VERIFIED'),
   runtimeRow('Paper engine source',yesNo(data.paper_engine_source_available)),
   runtimeRow('Worker',data.worker_running?'RUNNING':'STOPPED'),
   runtimeRow('Scheduler',data.scheduler_running?'RUNNING':'STOPPED'),
   runtimeRow('Event stream',data.event_stream_enabled?'CONNECTED':'OFF'),
   runtimeRow('Live orders',data.live_execution_enabled?'ENABLED':'DISABLED')
  );
  $('#research-note').textContent=data.research_runtime_ready?'Runtime tersedia, tetapi endpoint job dan penyimpanan artefak belum diaktifkan.':'Source pipeline tersedia di repository, tetapi runtime riset belum dijalankan oleh server aplikasi. Tombol eksekusi tetap dikunci.';
 }catch(error){
  connection.lastChild.textContent=' Server tidak terhubung';
  runtime.replaceChildren(runtimeRow('API status','UNAVAILABLE'));
  $('#research-note').textContent='Status Quant belum dapat dibaca dari server: '+String(error.message||error)+'. Semua kontrol eksekusi tetap nonaktif.';
 }
}
$('#quant-refresh').addEventListener('click',refreshQuantStatus);
document.querySelectorAll('.quant-tabs a').forEach((link)=>link.addEventListener('click',()=>{
 document.querySelectorAll('.quant-tabs a').forEach((item)=>item.classList.toggle('active',item===link));
}));
refreshQuantStatus();
