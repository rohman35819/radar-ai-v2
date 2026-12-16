import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

/**
 * Batch 44 — two distinct RET-only evaluators.
 *
 * 1) Zivot-Andrews unit-root diagnostic with one unknown structural break.
 * 2) HAR-RV volatility forecast used only as a volatility-scaled momentum
 *    heuristic (SIGNAL). Neither is a p-value, critical-value test, causal
 *    claim, calibrated risk limit or validated predictive edge.
 */

const MIN_SAMPLES = 120;
const MAX_SAMPLES = 250;

function finiteSeries(values: readonly number[]): boolean {
  return values.length > 0 && values.every((value) => Number.isFinite(value));
}

export function leastSquares(rows: readonly (readonly number[])[], responses: readonly number[]): number[] | null {
  const predictors = rows[0]?.length ?? 0;
  if (predictors <= 0 || rows.length !== responses.length || rows.length < predictors + 2) return null;
  const matrix = Array.from({ length: predictors }, () => new Array<number>(predictors + 1).fill(0));
  for (let row = 0; row < rows.length; row += 1) {
    const x = rows[row];
    const y = responses[row];
    if (!x || y === undefined) return null;
    for (let i = 0; i < predictors; i += 1) {
      const xi = x[i];
      if (xi === undefined) return null;
      matrix[i]![predictors] = (matrix[i]![predictors] ?? 0) + xi * y;
      for (let j = 0; j < predictors; j += 1) {
        matrix[i]![j] = (matrix[i]![j] ?? 0) + xi * (x[j] ?? 0);
      }
    }
  }
  const tolerance = 1e-18;
  for (let column = 0; column < predictors; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < predictors; row += 1) {
      if (Math.abs(matrix[row]?.[column] ?? 0) > Math.abs(matrix[pivot]?.[column] ?? 0)) pivot = row;
    }
    const a = matrix[pivot];
    const b = matrix[column];
    if (!a || !b) return null;
    matrix[pivot] = b;
    matrix[column] = a;
    const factor = a[column] ?? 0;
    if (!Number.isFinite(factor) || Math.abs(factor) < tolerance) return null;
    for (let index = column; index <= predictors; index += 1) {
      const value = a[index];
      if (value !== undefined) a[index] = value / factor;
    }
    for (let row = 0; row < predictors; row += 1) {
      if (row === column) continue;
      const other = matrix[row];
      if (!other) return null;
      const multiplier = other[column] ?? 0;
      for (let index = column; index <= predictors; index += 1) {
        const value = other[index];
        const base = a[index];
        if (value !== undefined && base !== undefined) other[index] = value - multiplier * base;
      }
    }
  }
  const coefficients = matrix.map((row) => row[predictors] ?? Number.NaN);
  return finiteSeries(coefficients) ? coefficients : null;
}

/**
 * OLS coefficient t-statistic using the full inverse(X'X) covariance matrix.
 * Pivoted Gauss-Jordan elimination keeps the six-regressor model deterministic
 * and rejects singular/ill-conditioned samples.
 */
function coefficientTStatistic(rows: readonly (readonly number[])[], responses: readonly number[], coefficientIndex: number): number | null {
  const p=rows[0]?.length??0,n=rows.length;
  if(p<=0||coefficientIndex<0||coefficientIndex>=p||n!==responses.length||n<=p||rows.some(r=>r.length!==p||!finiteSeries(r))||!finiteSeries(responses))return null;
  const a: number[][]=Array.from({length:p},(_,i)=>Array.from({length:2*p+1},(_,j)=>j<p?0:j<2*p?(j-p===i?1:0):0));
  for(let r=0;r<n;r++){const x=rows[r]!,y=responses[r]!;for(let i=0;i<p;i++){a[i]![2*p]=(a[i]![2*p]??0)+x[i]!*y;for(let j=0;j<p;j++)a[i]![j]=(a[i]![j]??0)+x[i]!*x[j]!;}}
  const scale=Math.max(...a.map((r,i)=>Math.abs(r[i]??0)));
  if(!Number.isFinite(scale)||scale<=0)return null;
  for(let c=0;c<p;c++){
    let pivot=c;for(let r=c+1;r<p;r++)if(Math.abs(a[r]![c]!)>Math.abs(a[pivot]![c]!))pivot=r;
    if(Math.abs(a[pivot]![c]!)<=scale*1e-12)return null;
    [a[c],a[pivot]]=[a[pivot]!,a[c]!];
    const divisor=a[c]![c]!;for(let j=0;j<2*p+1;j++)a[c]![j]=(a[c]![j]??0)/divisor;
    for(let r=0;r<p;r++){if(r===c)continue;const m=a[r]![c]!;for(let j=0;j<2*p+1;j++)a[r]![j]=(a[r]![j]??0)-m*(a[c]![j]??0);}
  }
  const beta=a.map(r=>r[2*p]!);let ssr=0;
  for(let i=0;i<n;i++){const fitted=rows[i]!.reduce((sum,x,j)=>sum+x*beta[j]!,0);ssr+=(responses[i]!-fitted)**2;}
  const sigma2=ssr/(n-p),variance=a[coefficientIndex]![p+coefficientIndex]!;
  if(!(sigma2>0)||!(variance>0)||!Number.isFinite(sigma2*variance))return null;
  const statistic=beta[coefficientIndex]!/Math.sqrt(sigma2*variance);
  return Number.isFinite(statistic)?statistic:null;
}

/**
 * Zivot-Andrews Model C (intercept + trend break):
 * Δy_t = μ + βt + θDU_t + γy_(t-1) + δDT_t + φΔy_(t-1) + ε_t.
 * Returns the minimum t-statistic for γ over the 15%-85% break window.
 * Research diagnostic only; not a p-value or full critical-value test.
 */
export function zivotAndrewsStatistic(logPrices: readonly number[]): number | null {
  if(!Array.isArray(logPrices)||logPrices.length<MIN_SAMPLES+2||logPrices.length>MAX_SAMPLES+2||!finiteSeries(logPrices))return null;
  const deltas:number[]=[],levels:number[]=[];
  for(let i=2;i<logPrices.length;i++){const level=logPrices[i-1]!,delta=logPrices[i]!-level,lag=level-logPrices[i-2]!;if(!Number.isFinite(level)||!Number.isFinite(delta)||!Number.isFinite(lag))return null;levels.push(level);deltas.push(delta);}
  const n=levels.length;if(n<MIN_SAMPLES)return null;
  const mean=levels.reduce((s,v)=>s+v,0)/n,start=Math.floor(n*.15),end=Math.floor(n*.85);
  let minimum=Infinity,valid=0;
  for(let br=start;br<=end;br++){
    const rows:number[][]=[];
    for(let i=0;i<n;i++){const trend=(i-(n-1)/2)/n,post=i>br,du=post?1:0,dt=post?(i-br)/n:0,lag=i===0?0:deltas[i-1]!,level=levels[i]!-mean;rows.push([1,trend,du,dt,level,lag]);}
    const stat=coefficientTStatistic(rows,deltas,4);if(stat===null)continue;minimum=Math.min(minimum,stat);valid++;
  }
  return valid>0&&Number.isFinite(minimum)?minimum:null;
}

export function zivotAndrewsScore(context: FormulaContext): number | null {
  const closes = context.features.closes.slice(-(MAX_SAMPLES + 1));
  if (!finiteSeries(closes) || closes.some((value) => value <= 0)) return null;
  const statistic = zivotAndrewsStatistic(closes.map((value) => Math.log(value)));
  return statistic === null ? null : Math.max(0, Math.min(1, 1 / (1 + Math.exp(statistic + 3.5))));
}

/** Heterogeneous autoregressive realized-volatility one-step forecast. */
export function harRealizedVolatility(returns: readonly number[]): number | null {
  if (!Array.isArray(returns) || returns.length < MIN_SAMPLES + 22 || returns.length > MAX_SAMPLES || !finiteSeries(returns)) return null;
  const rv = returns.map((value) => value * value);
  const dependent: number[] = [];
  const rows: number[][] = [];
  for (let index = 22; index < rv.length; index += 1) {
    const daily = rv[index - 1] ?? Number.NaN;
    const weekly = (rv.slice(index - 5, index).reduce((sum, value) => sum + value, 0)) / 5;
    const monthly = (rv.slice(index - 22, index).reduce((sum, value) => sum + value, 0)) / 22;
    if (!Number.isFinite(daily) || !Number.isFinite(weekly) || !Number.isFinite(monthly)) return null;
    rows.push([1, daily, weekly, monthly]);
    dependent.push(rv[index] ?? Number.NaN);
  }
  if (!finiteSeries(dependent)) return null;
  const coefficients = leastSquares(rows, dependent);
  if (!coefficients) return null;
  const last = rv[rv.length - 1] ?? Number.NaN;
  const week = rv.slice(-5).reduce((sum, value) => sum + value, 0) / 5;
  const month = rv.slice(-22).reduce((sum, value) => sum + value, 0) / 22;
  const forecast = (coefficients[0] ?? 0) + (coefficients[1] ?? 0) * last
    + (coefficients[2] ?? 0) * week + (coefficients[3] ?? 0) * month;
  return Number.isFinite(forecast) && forecast > 0 ? forecast : null;
}

export function harVolatilityScaledMomentum(context: FormulaContext): number | null {
  const returns = context.features.logReturns.slice(-MAX_SAMPLES);
  const forecast = harRealizedVolatility(returns);
  const last = returns[returns.length - 1];
  if (forecast === null || last === undefined || !Number.isFinite(last)) return null;
  const scaled = Math.sign(last) * Math.min(1, Math.abs(last) / Math.sqrt(forecast));
  return Number.isFinite(scaled) ? Math.max(-1, Math.min(1, scaled)) : null;
}

export const BATCH44_FORMULA_IDS: readonly string[] = [
  'zivot_andrews_stationarity_risk_filter',
  'har_realized_volatility_signal',
];

export function registerBatch44Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'zivot_andrews_stationarity_risk_filter',
    name: 'Zivot-Andrews One-Break Stationarity Diagnostic',
    category: 'mean_reversion_statarb', role: 'RISK_FILTER', weight: 0.8,
    evaluate: zivotAndrewsScore,
  });
  engine.registerFormula({
    id: 'har_realized_volatility_signal',
    name: 'HAR-RV Volatility-Scaled Momentum (research)',
    category: 'return_momentum_volatility', role: 'SIGNAL', weight: 0.7,
    evaluate: harVolatilityScaledMomentum,
  });
}
