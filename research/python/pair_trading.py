"""Research-only pair trading statistics. No orders, exchange access or scheduler.
ADF/Engle-Granger critical values are asymptotic approximations; p-values are
not fabricated. Validate inference against version-pinned MacKinnon surfaces
before promoting this exploratory module.
"""
from __future__ import annotations
import math
from typing import Sequence

_EPS=1e-12

def _finite(values: Sequence[float], name: str, minimum: int=3) -> list[float]:
    out=[float(v) for v in values]
    if len(out)<minimum: raise ValueError(f"{name}: minimal {minimum} observasi")
    if any(not math.isfinite(v) for v in out): raise ValueError(f"{name}: nilai harus finite")
    return out

def _positive(values: Sequence[float], name: str) -> list[float]:
    out=_finite(values,name)
    if any(v<=0 for v in out): raise ValueError(f"{name}: harga harus positif")
    return out

def _ols(rows: Sequence[Sequence[float]], target: Sequence[float]):
    n,p=len(rows),len(rows[0])
    if n<=p or len(target)!=n or any(len(row)!=p for row in rows):
        raise ValueError("OLS: dimensi tidak valid atau observasi tidak cukup")
    xtx=[[math.fsum(row[i]*row[j] for row in rows) for j in range(p)] for i in range(p)]
    xty=[math.fsum(rows[k][i]*target[k] for k in range(n)) for i in range(p)]
    aug=[xtx[i][:]+[1.0 if i==j else 0.0 for j in range(p)]+[xty[i]] for i in range(p)]
    for col in range(p):
        pivot=max(range(col,p),key=lambda row:abs(aug[row][col]))
        if abs(aug[pivot][col])<=_EPS: raise ValueError("OLS: matriks singular")
        aug[col],aug[pivot]=aug[pivot],aug[col]
        scale=aug[col][col]; aug[col]=[v/scale for v in aug[col]]
        for row in range(p):
            if row!=col:
                factor=aug[row][col]
                aug[row]=[aug[row][j]-factor*aug[col][j] for j in range(2*p+1)]
    coef=[aug[i][-1] for i in range(p)]
    inv=[row[p:2*p] for row in aug]
    residual=[target[k]-math.fsum(rows[k][j]*coef[j] for j in range(p)) for k in range(n)]
    return coef,math.fsum(v*v for v in residual),inv

def align_price_series(dependent: Sequence[tuple[str,float]], independent: Sequence[tuple[str,float]]) -> dict[str,list]:
    """Strictly align timestamp/close pairs; missing and duplicate bars fail closed."""
    def norm(items,label):
        if len(items)<3: raise ValueError(f"{label}: minimal 3 observasi")
        out={}
        for stamp,close in items:
            if not isinstance(stamp,str) or not stamp.strip() or stamp in out:
                raise ValueError(f"{label}: timestamp kosong atau duplikat")
            value=float(close)
            if not math.isfinite(value) or value<=0: raise ValueError(f"{label}: close harus finite dan positif")
            out[stamp]=value
        return out
    left,right=norm(dependent,"dependent"),norm(independent,"independent")
    if set(left)!=set(right): raise ValueError("timestamp kedua aset tidak identik; missing bars tidak boleh diisi")
    stamps=sorted(left)
    return {"timestamps":stamps,"dependent":[left[t] for t in stamps],"independent":[right[t] for t in stamps]}

def log_returns(prices: Sequence[float]) -> list[float]:
    values=_positive(prices,"prices")
    return [math.log(values[i]/values[i-1]) for i in range(1,len(values))]

def pearson_correlation(x: Sequence[float], y: Sequence[float]) -> float:
    a,b=_finite(x,"x"),_finite(y,"y")
    if len(a)!=len(b): raise ValueError("seri harus disejajarkan dan sama panjang")
    mx,my=math.fsum(a)/len(a),math.fsum(b)/len(b)
    xx=math.fsum((v-mx)**2 for v in a); yy=math.fsum((v-my)**2 for v in b)
    if xx<=_EPS or yy<=_EPS: raise ValueError("korelasi tidak terdefinisi untuk seri konstan")
    return max(-1.0,min(1.0,math.fsum((u-mx)*(v-my) for u,v in zip(a,b))/math.sqrt(xx*yy)))

def _critical_values(kind: str) -> dict[str,float]:
    table={"none":{"1%":-2.58,"5%":-1.95,"10%":-1.62},
           "constant":{"1%":-3.43,"5%":-2.86,"10%":-2.57},
           "trend":{"1%":-3.96,"5%":-3.41,"10%":-3.12}}
    if kind not in table: raise ValueError("deterministic harus none, constant, atau trend")
    return table[kind]

def adf_test(values: Sequence[float], *, max_lag: int|None=None, deterministic: str="constant", significance: str="5%") -> dict[str,object]:
    """ADF with BIC lag selection. H0=unit root; p_value is intentionally None."""
    s=_finite(values,"series",12)
    if significance not in ("1%","5%","10%"): raise ValueError("significance harus 1%, 5%, atau 10%")
    default=min(12,int(12*(len(s)/100)**.25)); limit=default if max_lag is None else max_lag
    if isinstance(limit,bool) or not isinstance(limit,int) or limit<0 or limit>len(s)//3: raise ValueError("max_lag tidak valid")
    dy=[s[i]-s[i-1] for i in range(1,len(s))]; candidates=[]
    for lag in range(limit+1):
        rows=[]; target=[]
        for t in range(lag+1,len(s)):
            row=[]
            if deterministic in ("constant","trend"): row.append(1.0)
            if deterministic=="trend": row.append(float(t))
            row.append(s[t-1]); row.extend(dy[t-1-j] for j in range(lag))
            rows.append(row); target.append(dy[t-1])
        try: coef,sse,inv=_ols(rows,target)
        except ValueError: continue
        n,k=len(target),len(coef)
        if sse<=_EPS: continue
        sigma2=sse/(n-k); gi=1 if deterministic=="constant" else 2 if deterministic=="trend" else 0
        se=math.sqrt(max(0.0,sigma2*inv[gi][gi]))
        if se<=_EPS: continue
        stat=coef[gi]/se; bic=n*math.log(sse/n)+k*math.log(n)
        candidates.append((bic,lag,stat,coef[gi],n))
    if not candidates: raise ValueError("ADF tidak dapat diestimasi")
    _,lag,stat,gamma,nobs=min(candidates,key=lambda item:item[0])
    critical=_critical_values(deterministic)
    return {"statistic":stat,"critical_values":critical,"significance":significance,
            "reject_unit_root":stat<critical[significance],"p_value":None,"p_value_status":"NOT_COMPUTED",
            "lag":lag,"lag_selection":"BIC","max_lag":limit,"observations":nobs,"gamma":gamma,
            "deterministic":deterministic,"critical_value_method":"asymptotic_approximation_not_finite_sample"}

def engle_granger(dependent_prices: Sequence[float], independent_prices: Sequence[float], *, significance: str="5%", max_lag: int|None=None) -> dict[str,object]:
    """One-direction Engle-Granger on log prices; caller freezes regression direction."""
    dep,ind=_positive(dependent_prices,"dependent_prices"),_positive(independent_prices,"independent_prices")
    if len(dep)!=len(ind): raise ValueError("harga harus disejajarkan dan sama panjang")
    x,y=[math.log(v) for v in dep],[math.log(v) for v in ind]
    coef,_,_=_ols([[1.0,v] for v in y],x); intercept,hedge=coef
    spread=[a-intercept-hedge*b for a,b in zip(x,y)]
    adf=adf_test(spread,max_lag=max_lag,deterministic="none",significance=significance)
    critical={"1%":-3.90,"5%":-3.34,"10%":-3.04}; stat=float(adf["statistic"])
    return {"intercept":intercept,"hedge_ratio":hedge,"spread":spread,"adf_statistic":stat,
            "critical_values":critical,"significance":significance,"cointegrated":stat<critical[significance],
            "p_value":None,"p_value_status":"NOT_COMPUTED","lag":adf["lag"],"observations":len(spread),
            "regression_direction":"dependent_on_independent",
            "critical_value_method":"asymptotic_two_variable_engle_granger_approximation",
            "integration_order_check_required":True}

def estimate_half_life(spread: Sequence[float]) -> dict[str,object]:
    s=_finite(spread,"spread",12); lagged=s[:-1]; delta=[s[i]-s[i-1] for i in range(1,len(s))]
    coef,_,_=_ols([[1.0,v] for v in lagged],delta); beta=coef[1]; phi=1.0+beta
    base={"alpha":coef[0],"beta":beta,"phi":phi}
    if beta>=0 or not 0<phi<1:
        return {**base,"valid":False,"half_life_bars":None,"ou_approximation_bars":None,"reason":"non_stationary_or_oscillatory_ar1"}
    return {**base,"valid":True,"half_life_bars":math.log(.5)/math.log(phi),
            "ou_approximation_bars":-math.log(2)/beta,"reason":None}

def spread_zscore(spread: Sequence[float], *, window: int) -> list[float|None]:
    s=_finite(spread,"spread")
    if isinstance(window,bool) or not isinstance(window,int) or not 2<=window<=len(s): raise ValueError("window tidak valid")
    out=[None]*len(s)
    for end in range(window,len(s)+1):
        sample=s[end-window:end]; mean=math.fsum(sample)/window
        variance=math.fsum((v-mean)**2 for v in sample)/window
        if variance>_EPS: out[end-1]=(sample[-1]-mean)/math.sqrt(variance)
    return out

def qualify_pair(dependent_prices: Sequence[float], independent_prices: Sequence[float], *, correlation_min: float=.70, significance: str="5%", zscore_window: int=288, min_half_life_bars: float=2.0, max_half_life_bars: float=100.0, max_lag: int|None=None, timeframe: str="5m") -> dict[str,object]:
    """Fail-closed screen; QUALIFIED means research eligibility, never trade approval."""
    dep,ind=_positive(dependent_prices,"dependent_prices"),_positive(independent_prices,"independent_prices")
    if len(dep)!=len(ind): raise ValueError("harga harus disejajarkan dan sama panjang")
    if not 0<correlation_min<=1 or min_half_life_bars<=0 or max_half_life_bars<=min_half_life_bars: raise ValueError("threshold tidak valid")
    if len(dep)<max(30,zscore_window+1):
        return {"status":"WATCH","eligible_for_research":False,"reason":"insufficient_observations","observations":len(dep),"timeframe":timeframe}
    corr=pearson_correlation(log_returns(dep),log_returns(ind))
    eg=engle_granger(dep,ind,significance=significance,max_lag=max_lag); hl=estimate_half_life(eg["spread"])
    zscores=spread_zscore(eg["spread"],window=zscore_window)
    ld=adf_test([math.log(v) for v in dep],max_lag=max_lag,deterministic="constant",significance=significance)
    li=adf_test([math.log(v) for v in ind],max_lag=max_lag,deterministic="constant",significance=significance)
    dd=adf_test(log_returns(dep),max_lag=max_lag,deterministic="constant",significance=significance)
    di=adf_test(log_returns(ind),max_lag=max_lag,deterministic="constant",significance=significance)
    i1=not ld["reject_unit_root"] and not li["reject_unit_root"] and dd["reject_unit_root"] and di["reject_unit_root"]
    tests={"correlation":{"value":corr,"pass":abs(corr)>=correlation_min},
           "integration_order":{"i1_evidence":i1,"pass":i1},
           "cointegration":{"statistic":eg["adf_statistic"],"critical_values":eg["critical_values"],"pass":bool(eg["cointegrated"]),"p_value":None},
           "half_life":{**hl,"pass":bool(hl["valid"] and min_half_life_bars<=float(hl["half_life_bars"])<=max_half_life_bars)}}
    passed=all(bool(v["pass"]) for v in tests.values())
    status="QUALIFIED" if passed else ("REJECT" if not i1 or not eg["cointegrated"] else "WATCH")
    return {"status":status,"eligible_for_research":passed,"authorization":"RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION",
            "timeframe":timeframe,"observations":len(dep),"data_window":{"bars":len(dep)},"tests":tests,
            "spread":eg["spread"],"zscore":zscores,"model":"radar-pair-qualification.v1",
            "limitations":["asymptotic_critical_values","p_values_not_computed","single_direction_engle_granger",
                           "multiple_testing_correction_not_applied","transaction_cost_validation_required"]}
