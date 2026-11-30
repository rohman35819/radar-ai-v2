'use strict';
const $ = (selector) => document.querySelector(selector);
const labels = {research_source_available:'Research pipeline source',paper_engine_source_available:'Paper engine source',validation_source_available:'Validation modules',live_execution_enabled:'Live execution',worker_running:'Quant worker',scheduler_running:'Quant scheduler',event_stream_enabled:'Process event stream'};
const yesNo = (value) => value === true ? 'SOURCE PRESENT' : value === false ? 'NOT FOUND' : 'UNKNOWN';
function setEngineStatus(id,available){const node=$(id);if(node)node.textContent=available?'SOURCE PRESENT · RESEARCH ONLY':'NOT FOUND';}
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
  const engines=data.engine_catalog||{};
  setEngineStatus('#engine-m5',engines.m5_single_asset===true);
  setEngineStatus('#engine-pairs',engines.pair_trading===true);
  setEngineStatus('#engine-volatility',engines.volatility_regime===true);
  setEngineStatus('#engine-pca',engines.pca_factors===true);
  runtime.replaceChildren(
   runtimeRow('Research source',yesNo(data.research_source_available)),
   runtimeRow('Python runtime',data.research_runtime_ready?'AVAILABLE':'NOT VERIFIED'),
   runtimeRow('Pair Trading engine',yesNo(data.pair_research_source_available)),
   runtimeRow('Options Greeks API',yesNo(data.options_greeks_available)),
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

function formatGreek(value, digits = 6) {
 return Number.isFinite(value) ? value.toLocaleString('en-US',{maximumFractionDigits:digits}) : '—';
}
async function calculateGreeks(){
 const button=$('#greeks-calculate'),result=$('#greeks-result');
 const read=(id)=>Number($(id).value);
 const spot=read('#greeks-spot'),strike=read('#greeks-strike'),days=read('#greeks-days'),vol=read('#greeks-vol'),rate=read('#greeks-rate');
 const optionType=$('#greeks-type').value;
 if(![spot,strike,days,vol,rate].every(Number.isFinite)||spot<=0||strike<=0||days<=0||vol<=0){
  result.replaceChildren(Object.assign(document.createElement('b'),{textContent:'Input tidak valid'}),Object.assign(document.createElement('small'),{textContent:'Spot, strike, hari, dan volatilitas harus positif; seluruh input harus berupa angka.'}));
  return;
 }
 button.disabled=true;button.textContent='Menghitung…';
 try{
  const params=new URLSearchParams({spot:String(spot),strike:String(strike),timeToExpiryYears:String(days/365),volatility:String(vol/100),riskFreeRate:String(rate/100),optionType});
  const response=await fetch('/api/quant/greeks?'+params.toString(),{cache:'no-store',headers:{accept:'application/json'}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.message||data.code||'GREEKS_CALCULATION_FAILED');
  const values=[
   ['Delta',formatGreek(data.greeks.delta.value),'sensitivitas harga opsi terhadap spot'],
   ['Gamma',formatGreek(data.greeks.gamma.value),'perubahan Delta terhadap spot'],
   ['Theta / day',formatGreek(data.greeks.theta.perDay),'time decay; model memakai 365 hari'],
   ['Vega / 1 vol point',formatGreek(data.greeks.vega.perVolatilityPoint),'sensitivitas per 1 percentage point volatilitas'],
   ['Rho / 1 rate point',formatGreek(data.greeks.rho.perRatePoint),'sensitivitas per 1 percentage point suku bunga']
  ];
  result.replaceChildren();
  const heading=document.createElement('b');heading.textContent='Hasil model BSM · '+optionType.toUpperCase();result.append(heading);
  const grid=document.createElement('div');grid.className='quant-greek-values';
  for(const [label,value,description] of values){const card=document.createElement('div');const name=document.createElement('small');name.textContent=label;const number=document.createElement('strong');number.textContent=value;const note=document.createElement('em');note.textContent=description;card.append(name,number,note);grid.append(card);}
  result.append(grid);
  const foot=document.createElement('small');foot.textContent='Dihitung '+new Date(data.calculated_at).toLocaleString('id-ID')+'. Theoretical estimate only; not exchange-observed Greeks.';result.append(foot);
 }catch(error){
  result.replaceChildren(Object.assign(document.createElement('b'),{textContent:'Perhitungan gagal'}),Object.assign(document.createElement('small'),{textContent:String(error.message||error)}));
 }finally{button.disabled=false;button.textContent='Hitung Greeks';}
}
$('#greeks-calculate').addEventListener('click',calculateGreeks);
