"""Statistically calibrated pair-trading research primitives; never submits orders."""
from __future__ import annotations
from typing import Any
import math
import numpy as np
import pandas as pd
from scipy.stats import pearsonr
from statsmodels.tsa.stattools import adfuller, coint


def align_close_series(left: pd.DataFrame, right: pd.DataFrame):
    """Strict UTC alignment; reject duplicates or missing bars, never forward-fill."""
    def normalize(frame, label):
        if not {"timestamp","close"}.issubset(frame.columns):
            raise ValueError(f"{label}: kolom timestamp dan close wajib tersedia")
        out=frame[["timestamp","close"]].copy()
        out["timestamp"]=pd.to_datetime(out["timestamp"],utc=True,errors="raise")
        out["close"]=pd.to_numeric(out["close"],errors="raise")
        if out["timestamp"].duplicated().any(): raise ValueError(f"{label}: timestamp duplikat")
        values=out["close"].to_numpy(dtype=float)
        if not np.isfinite(values).all() or (values<=0).any():
            raise ValueError(f"{label}: close harus finite dan positif")
        out=out.sort_values("timestamp").set_index("timestamp")
        if len(out)<60: raise ValueError(f"{label}: minimal 60 candle")
        return out["close"].astype(float)
    a,b=normalize(left,"asset_a"),normalize(right,"asset_b")
    if not a.index.equals(b.index):
        raise ValueError("timestamp kedua aset tidak identik; missing bars tidak boleh diisi")
    return a,b


def _adf(values: np.ndarray, regression: str="c") -> dict[str,Any]:
    result=adfuller(values,regression=regression,autolag="AIC")
    return {"statistic":float(result[0]),"p_value":float(result[1]),"used_lag":int(result[2]),
            "observations":int(result[3]),"critical_values":{k:float(v) for k,v in result[4].items()},
            "ic_best":float(result[5]) if len(result)>5 else None,"regression":regression,
            "lag_selection":"AIC","reject_unit_root_5pct":bool(result[1]<.05)}


def analyze_pair(asset_a: pd.DataFrame, asset_b: pd.DataFrame, *,
                 correlation_min: float=.70, significance: float=.05,
                 zscore_window: int=288, min_half_life_bars: float=2.,
                 max_half_life_bars: float=100., timeframe: str="5m") -> dict[str,Any]:
    """Pearson, I(1) diagnostics, Engle-Granger, residual ADF, half-life and z-score.

    Engle-Granger direction is fixed as log(A) on log(B); freeze it during
    formation. Reversing the regression creates a different model.
    """
    a,b=align_close_series(asset_a,asset_b)
    if not 0<correlation_min<=1 or not 0<significance<.5: raise ValueError("threshold statistik tidak valid")
    if not 2<=zscore_window<=len(a): raise ValueError("zscore_window tidak valid")
    if min_half_life_bars<=0 or max_half_life_bars<=min_half_life_bars:
        raise ValueError("rentang half-life tidak valid")
    log_a,log_b=np.log(a.to_numpy()),np.log(b.to_numpy())
    ret_a,ret_b=np.diff(log_a),np.diff(log_b)
    if (not np.isfinite(ret_a).all() or not np.isfinite(ret_b).all()
            or np.std(ret_a)<=1e-15 or np.std(ret_b)<=1e-15):
        raise ValueError("korelasi return tidak terdefinisi untuk seri konstan/non-finite")
    corr=pearsonr(ret_a,ret_b)
    adf_la,adf_lb=_adf(log_a),_adf(log_b)
    adf_ra,adf_rb=_adf(ret_a),_adf(ret_b)
    i1=(adf_la["p_value"]>=significance and adf_lb["p_value"]>=significance
        and adf_ra["p_value"]<significance and adf_rb["p_value"]<significance)
    eg_stat,eg_p,eg_crit=coint(log_a,log_b,trend="c",method="aeg",autolag="aic")
    design=np.column_stack((np.ones(len(log_b)),log_b))
    intercept,hedge=np.linalg.lstsq(design,log_a,rcond=None)[0]
    spread=log_a-(intercept+hedge*log_b)
    adf_spread=_adf(spread,regression="n")
    delta=np.diff(spread); lagged=spread[:-1]
    hl_design=np.column_stack((np.ones(len(lagged)),lagged))
    hl_alpha,beta=np.linalg.lstsq(hl_design,delta,rcond=None)[0]
    phi=1.+float(beta); valid=bool(beta<0 and 0<phi<1)
    half_exact=float(math.log(.5)/math.log(phi)) if valid else None
    half_ou=float(-math.log(2.)/beta) if beta<0 else None
    spread_series=pd.Series(spread,index=a.index)
    mean=spread_series.rolling(zscore_window,min_periods=zscore_window).mean()
    std=spread_series.rolling(zscore_window,min_periods=zscore_window).std(ddof=0)
    zscore=((spread_series-mean)/std.replace(0,np.nan)).replace([np.inf,-np.inf],np.nan)
    tests={
      "correlation":{"value":float(corr.statistic),"p_value":float(corr.pvalue),
                     "pass":bool(abs(corr.statistic)>=correlation_min),"method":"Pearson on synchronized log returns"},
      "integration_order":{"i1_evidence":bool(i1),"pass":bool(i1),
        "asset_a_level_adf_p":adf_la["p_value"],"asset_b_level_adf_p":adf_lb["p_value"],
        "asset_a_return_adf_p":adf_ra["p_value"],"asset_b_return_adf_p":adf_rb["p_value"],
        "method":"ADF level and first-difference diagnostics"},
      "cointegration":{"statistic":float(eg_stat),"p_value":float(eg_p),
        "critical_values":{"1%":float(eg_crit[0]),"5%":float(eg_crit[1]),"10%":float(eg_crit[2])},
        "pass":bool(eg_p<significance),"method":"Engle-Granger / MacKinnon",
        "regression_direction":"log(asset_a) on log(asset_b)"},
      "half_life":{"alpha":float(hl_alpha),"beta":float(beta),"phi":phi,"valid":valid,
        "half_life_bars":half_exact,"ou_approximation_bars":half_ou,
        "pass":bool(valid and min_half_life_bars<=half_exact<=max_half_life_bars),
        "method":"exact discrete AR(1); OU approximation also reported"},
      "adf_spread_diagnostic":adf_spread}
    passed=all(tests[k]["pass"] for k in ("correlation","integration_order","cointegration","half_life"))
    status="QUALIFIED" if passed else ("REJECT" if not i1 or not tests["cointegration"]["pass"] else "WATCH")
    return {"status":status,"eligible_for_research":bool(passed),
      "authorization":"RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION","timeframe":timeframe,
      "symbols":{"asset_a":str(asset_a.attrs.get("symbol","ASSET_A")),
                 "asset_b":str(asset_b.attrs.get("symbol","ASSET_B"))},
      "observations":int(len(a)),"data_window":{"start":a.index[0].isoformat(),"end":a.index[-1].isoformat()},
      "hedge_ratio":float(hedge),"intercept":float(intercept),"latest_spread":float(spread[-1]),
      "latest_zscore":float(zscore.iloc[-1]) if pd.notna(zscore.iloc[-1]) else None,
      "tests":tests,
      "series":{"timestamps":[t.isoformat() for t in a.index],"spread":[float(v) for v in spread],
                "zscore":[float(v) if pd.notna(v) else None for v in zscore]},
      "model":"radar-pair-research.v1",
      "limitations":["single_formation_window","single_engle_granger_direction",
        "multiple_testing_correction_not_applied","rolling_hedge_ratio_stability_not_tested",
        "walk_forward_and_oos_validation_required","transaction_cost_and_two_leg_execution_validation_required"]}
