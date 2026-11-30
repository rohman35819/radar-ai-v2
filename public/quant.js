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
   runtimeRow('Formula calculators',data.formula_calculator_ready?'READY':'NOT AVAILABLE'),
   runtimeRow('Python runtime',data.research_runtime_ready?'AVAILABLE':'NOT VERIFIED'),
   runtimeRow('Paper engine source',yesNo(data.paper_engine_source_available)),
   runtimeRow('Worker',data.worker_running?'RUNNING':'STOPPED'),
   runtimeRow('Scheduler',data.scheduler_running?'RUNNING':'STOPPED'),
   runtimeRow('Event stream',data.event_stream_enabled?'CONNECTED':'OFF'),
   runtimeRow('Live orders',data.live_execution_enabled?'ENABLED':'DISABLED')
  );
  $('#research-note').textContent=data.formula_calculator_ready?'Formula Lab server-side tersedia untuk kalkulasi diagnostik. Pipeline Python untuk job historis, validasi OOS dan penyimpanan artefak tetap belum diaktifkan.':'Formula API belum tersedia. Pipeline Python juga belum dijalankan oleh server aplikasi.';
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

const formulaExamples = {
 correlation: {model:'correlation',x:[0.01,0.02,-0.01,0.03,0.015],y:[0.012,0.018,-0.008,0.025,0.02]},
 zscore: {model:'zscore',values:[1.01,1.02,0.99,1.03,1.015,1.04,1.02],window:5},
 pca: {model:'pca',returns:[[.01,.012],[-.02,-.018],[.015,.014],[-.01,-.009],[.02,.018],[.005,.006],[-.012,-.01]],nComponents:2,standardize:false},
 volatility: {model:'volatility',opens:[100,101,100.5,102,101.2,103,104,102.8],highs:[102,102,102,103,103,105,105,104],lows:[99,100,99.8,100,100,102,102,101],closes:[101,100.5,102,101.2,103,104,102.8,103.5],periodsPerYear:105120},
 momentum: {model:'momentum',prices:[100,101,99,102,104,103,106,108,107,110],period:5},
 pairs: {model:'pairs',pricesA:[100,101,102,101,103,104,103,105,106,107,106,108,109,110,109,111,112,113,112,114],pricesB:[50,50.4,50.8,50.3,51.2,51.6,51.1,52,52.4,52.8,52.3,53.2,53.6,54,53.5,54.4,54.8,55.2,54.7,55.6],zscoreWindow:10},
 ou: {model:'ou',spread:[0.2,-0.1,0.15,-0.05,0.1,-0.08,0.04,-0.02,0.03,-0.01,0.02,-0.015,0.01,-0.008,0.006,-0.004,0.003,-0.002,0.001,-0.001,0.0005]},
 hawkes: {model:'hawkes',eventTimes:[0.2,0.7,1.4,1.8,2.3],horizon:3,mu:0.5,alpha:0.4,beta:1.0},
 kelly: {model:'kelly',winProbability:0.55,netWinLossRatio:1.2,fraction:0.25},
 options: {model:'options',spot:100,strike:100,timeToExpiryYears:0.25,volatility:0.6,riskFreeRate:0.02,optionType:'call',marketPrice:13.0},
 risk_neutral_density: {model:'risk_neutral_density',strikes:[80,90,100,110,120],callPrices:[21,15,10,6,3],rate:0.02,timeToExpiryYears:1}
};
const formulaDescriptions = {
 correlation:'Pearson mengukur hubungan linear dua seri. Korelasi bukan cointegration atau kausalitas.',
 zscore:'Hitung deviasi observasi terakhir terhadap mean dan sample standard deviation pada window.',
 pca:'PCA covariance/correlation untuk matriks return T×N. Fit pada training data saja; jangan fit ulang pada OOS.',
 volatility:'Masukkan opens, highs, lows, closes OHLC berurutan (atau prices untuk close-to-close). Menghasilkan realized, downside semideviation, ATR%, Parkinson, Garman–Klass, dan Yang–Zhang. Annualisasi M5 crypto = 105.120 bar/tahun (24/7).',
 momentum:'Return harga selama N bar. Deskriptif; belum menjadi sinyal atau strategi tervalidasi.',
 pairs:'OLS log-price menghasilkan hedge ratio dan residual z-score. Belum melakukan Engle–Granger/ADF.',
 ou:'Estimasi AR(1) pada spread; half-life hanya tersedia bila 0 < phi < 1.',
 hawkes:'Hitung likelihood Hawkes eksponensial dan branching ratio. Parameter diberikan, bukan di-fit.',
 kelly:'Hitung full/fractional Kelly dari p dan payoff. Jangan dipakai untuk sizing tanpa edge OOS.',
 options:'Harga teoritis BSM, Greeks dan IV opsional jika marketPrice diberikan. Model opsi Eropa.',
 risk_neutral_density:'Estimasi raw Breeden–Litzenberger dari call prices pada strike berjarak seragam.'
};
function updateFormulaExample(){
 const model=$('#formula-model').value;
 $('#formula-description').textContent=formulaDescriptions[model];
 $('#formula-input').value=JSON.stringify(formulaExamples[model],null,2);
}
$('#formula-model').addEventListener('change',updateFormulaExample);
$('#formula-sample').addEventListener('click',updateFormulaExample);
$('#formula-run').addEventListener('click',async()=>{
 const button=$('#formula-run'),result=$('#formula-result');
 let input;
 try{input=JSON.parse($('#formula-input').value);}catch{
  result.replaceChildren(Object.assign(document.createElement('b'),{textContent:'JSON tidak valid'}),Object.assign(document.createElement('small'),{textContent:'Periksa tanda kutip, koma, kurung, dan format angka.'}));
  return;
 }
 if(!input||typeof input!=='object'||Array.isArray(input)||input.model!==$('#formula-model').value){
  result.replaceChildren(Object.assign(document.createElement('b'),{textContent:'Parameter model tidak cocok'}),Object.assign(document.createElement('small'),{textContent:'Field model di JSON harus sama dengan pilihan model.'}));
  return;
 }
 button.disabled=true;button.textContent='Menghitung…';
 try{
  const response=await fetch('/api/quant/models/calculate',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(input),cache:'no-store'});
  const data=await response.json();
  if(!response.ok)throw new Error(data.message||data.code||'QUANT_MODEL_FAILED');
  result.replaceChildren();
  const heading=document.createElement('b');heading.textContent='Hasil · '+data.model+' · '+data.result.status;result.append(heading);
  const output=document.createElement('pre');output.className='quant-json-output';output.textContent=JSON.stringify(data.result,null,2);result.append(output);
  const foot=document.createElement('small');foot.textContent='Dihitung '+new Date(data.calculatedAt).toLocaleString('id-ID')+' · '+data.authorization;result.append(foot);
 }catch(error){
  result.replaceChildren(Object.assign(document.createElement('b'),{textContent:'Perhitungan gagal'}),Object.assign(document.createElement('small'),{textContent:String(error.message||error)}));
 }finally{button.disabled=false;button.textContent='Hitung formula';}
});
updateFormulaExample();
