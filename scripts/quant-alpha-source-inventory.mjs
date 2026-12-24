#!/usr/bin/env node
/** Inventory of all 200 production Quant formulas by role, category and information channel. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const src=fs.readFileSync(path.join(ROOT,'src/quant/quantEngine.ts'),'utf8');
const formulas=createDefaultEngine().listFormulas();
const CHANNELS={
 candles_ohlcv:/\b(candles|closes|volumes|logReturns|lastPrice|highs|lows|opens)\b/,
 benchmark_candles:/\bbenchmarkCandles\b/,
 peer_candles:/\bpeerCandles\b/,
 ticker_bookTicker:/\bticker\b/,
 orderbook_live:/\borderBook\b(?!History)/,
 orderbook_history:/\borderBookHistory\b/,
 trades_aggTrade:/\btrades\b/,
 derivatives_funding:/\bfundingRates\b/,
 derivatives_openInterest:/\bopenInterest\b/,
 derivatives_longShort:/\blongShortRatios\b/,
 equity_curve:/\bequityCurve\b/,
 paper_trade_history:/\bpaperTradeHistory\b/,
};
const bodies=new Map();
const starts=[...src.matchAll(/\bid:\s*'([a-z0-9_]+)'/g)].map(m=>({id:m[1],pos:m.index}));
for(let i=0;i<starts.length;i++)bodies.set(starts[i].id,src.slice(starts[i].pos,starts[i+1]?starts[i+1].pos:starts[i].pos+4000));
const rows=formulas.map(f=>{const body=bodies.get(f.id)||'';
 const channels=Object.entries(CHANNELS).filter(([,re])=>re.test(body)).map(([k])=>k);
 return {id:f.id,name:f.name,category:f.category,role:f.role||null,weight:f.weight,channels};});
const byRole={},byCategory={},byChannel={};
for(const r of rows){byRole[r.role||'UNSPECIFIED']=(byRole[r.role||'UNSPECIFIED']||0)+1;
 byCategory[r.category]=(byCategory[r.category]||0)+1;
 for(const c of r.channels)byChannel[c]=(byChannel[c]||0)+1;}
// Production composite treats unspecified role as SIGNAL (role || 'SIGNAL').
const alpha=rows.filter(r=>['return_momentum_volatility','mean_reversion_statarb'].includes(r.category)&&['SIGNAL','RET',null].includes(r.role));
const alphaChannels={};for(const f of alpha)for(const c of f.channels)alphaChannels[c]=(alphaChannels[c]||0)+1;
const out={generated_at:new Date().toISOString(),source:'src/quant/quantEngine.ts createDefaultEngine().listFormulas()',
 total:rows.length,byRole,byCategory,byChannel,
 alpha_only_count:alpha.length,alpha_explicit_signal_ret:alpha.filter(f=>['SIGNAL','RET'].includes(f.role)).length,
 alpha_unspecified_role_as_signal:alpha.filter(f=>f.role===null).length,alpha_channels:alphaChannels,
 alpha_only:alpha,formulas:rows};
fs.mkdirSync(path.join(ROOT,'docs/quant'),{recursive:true});
fs.writeFileSync(path.join(ROOT,'docs/quant/alpha-source-inventory-20261225.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({total:out.total,byRole,byCategory,byChannel,alpha_only_count:out.alpha_only_count},null,2));
