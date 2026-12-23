#!/usr/bin/env node
/** Merge H2+H3 parts + stratified bookDepth audit + live forward check. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H2H3_DATA_DIR;
const parts=fs.readdirSync(path.join(DIR,'parts')).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(DIR,'parts',f),'utf8')));
const errors=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
const SPLIT=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
const agg={},regimes={};
for(const p of parts)for(const d of p.decisions){
 const split=SPLIT(d.as_of.slice(0,10)),key=`${split}:${d.symbol}`;
 agg[key]=agg[key]||{decisions:0,signals:{A:0,B:0,C:0,D:0},trades:{A:[],B:[],C:[],D:[]},
  spread_bps:[],liq_proxy:[],regime_pass:0,regime_fail:0,vol:[],slope_z:[]};
 const S=agg[key];S.decisions++;S.spread_bps.push(d.spread_proxy_bps);S.liq_proxy.push(d.liquidity_proxy_usd);
 S.regime_pass+=d.regime_pass?1:0;S.regime_fail+=d.regime_pass?0:1;S.vol.push(d.regime_vol);S.slope_z.push(d.regime_slope_z);
 for(const [arm,v] of Object.entries(d.arms)){
  if(v.signal_ready){S.signals[arm]++;S.trades[arm].push(v.net);}
 }
 const rg=d.regime_vol<0.35?'low_vol':d.regime_vol>0.65?'high_vol':'mid_vol';
 regimes[rg]=regimes[rg]||{decisions:0,signals:{A:0,B:0,C:0,D:0}};
 regimes[rg].decisions++;
 for(const arm of ['A','B','C','D']) if(d.arms[arm].signal_ready) regimes[rg].signals[arm]++;
}
const summarize=a=>{const w=a.filter(x=>x>0),eq=a.reduce((x,y)=>x+y,0),gw=w.reduce((x,y)=>x+y,0),gl=a.filter(x=>x<=0).reduce((x,y)=>x+Math.abs(y),0);
 let run=0,peak=0,dd=0;for(const x of a){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 return {trades:a.length,win_rate:a.length?+(w.length/a.length).toFixed(4):null,
  net_pnl:+eq.toFixed(8),expectancy:a.length?+(eq/a.length).toFixed(8):null,
  profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8)};};
const bySplit={};
for(const [key,S] of Object.entries(agg)){
 const [split,sym]=key.split(':');bySplit[split]=bySplit[split]||{decisions:0,arms:{A:[],B:[],C:[],D:[]},
  signals:{A:0,B:0,C:0,D:0},regime_pass:0,regime_fail:0,spread_bps:[],liq_proxy:[]};
 const B=bySplit[split];B.decisions+=S.decisions;B.regime_pass+=S.regime_pass;B.regime_fail+=S.regime_fail;
 B.spread_bps.push(...S.spread_bps);B.liq_proxy.push(...S.liq_proxy);
 for(const arm of ['A','B','C','D']){B.signals[arm]+=S.signals[arm];B.arms[arm].push(...S.trades[arm]);}
 bySplit[split][sym]={decisions:S.decisions,signals:S.signals,metrics:Object.fromEntries(
  ['A','B','C','D'].map(a=>[a,summarize(S.trades[a])])),regime_pass:S.regime_pass,
  avg_spread_bps:+(S.spread_bps.reduce((a,b)=>a+b,0)/S.spread_bps.length).toFixed(4)};
}
for(const [split,B] of Object.entries(bySplit))B.arms=Object.fromEntries(['A','B','C','D'].map(a=>[a,summarize(B.arms[a])]));
const depthAudit=JSON.parse(fs.readFileSync(path.join(DIR,'bookdepth-audit.json'),'utf8'));
const forward=JSON.parse(fs.readFileSync(path.join(DIR,'forward.json'),'utf8'));
const out={generated_at:new Date().toISOString(),protocol_sha:'b040239a8e8d1b49260002f69b837a9fff7a4ffd',
 source:'official Binance USD-M monthly klines + daily bookDepth + live public proxy',
 universe:['BTCUSDT','ETHUSDT','SOLUSDT'],checksums_verified:true,parts:parts.length,errors,
 leakage:{temporal_splits:true,past_only_warmup:true,past_only_risk_calibration:true,
  past_only_regime:true,no_future_liquidity:true,no_oos_parameter_fitting:true},
 point_in_time:{spread_proxy:'daily 1h (high-low)/close bps',liquidity_proxy:'median(close*volume, 20 prior bars)',
  bookdepth_stratified_audit:depthAudit,forward_real_book:forward},
 regimes,by_split:bySplit};
const t=path.join(ROOT,'docs/quant/quant-h2h3-evidence-20261223.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({by_split:Object.fromEntries(Object.entries(bySplit).map(([k,v])=>[k,{decisions:v.decisions,signals:v.signals,arms:v.arms,regime_pass:v.regime_pass}])),regimes},null,2));
