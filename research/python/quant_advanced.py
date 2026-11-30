"""Advanced quantitative-finance primitives (research-only, stdlib only).

Implements transparent estimators, not trading signals. Statistical tests return
statistics and explicit caveats; they never silently label a pair cointegrated.
All times/rates use documented annual units unless a function says otherwise.
"""
from __future__ import annotations

import math
import statistics
from dataclasses import dataclass
from typing import Sequence


def _finite(values: Sequence[float], name: str) -> None:
    if not values or any(not math.isfinite(float(x)) for x in values):
        raise ValueError(f"{name} must contain finite values")


def pearson_correlation(x: Sequence[float], y: Sequence[float]) -> float | None:
    """Pearson r in [-1,1]; None for insufficient or constant samples."""
    if len(x) != len(y) or len(x) < 2:
        raise ValueError("x and y must have equal length >= 2")
    _finite(x, "x"); _finite(y, "y")
    mx, my = statistics.fmean(x), statistics.fmean(y)
    dx, dy = [v - mx for v in x], [v - my for v in y]
    sx = math.fsum(v * v for v in dx)
    sy = math.fsum(v * v for v in dy)
    if sx <= 0 or sy <= 0:
        return None
    return max(-1.0, min(1.0, math.fsum(a*b for a,b in zip(dx,dy)) / math.sqrt(sx*sy)))


def _ols(x: Sequence[float], y: Sequence[float]) -> tuple[float, float, list[float]]:
    if len(x) != len(y) or len(x) < 3:
        raise ValueError("OLS needs equal samples with at least 3 observations")
    _finite(x, "x"); _finite(y, "y")
    mx, my = statistics.fmean(x), statistics.fmean(y)
    sxx = math.fsum((v-mx)**2 for v in x)
    if sxx <= 0:
        raise ValueError("regressor has zero variance")
    beta = math.fsum((a-mx)*(b-my) for a,b in zip(x,y))/sxx
    alpha = my-beta*mx
    residuals = [b-alpha-beta*a for a,b in zip(x,y)]
    return alpha, beta, residuals


@dataclass(frozen=True)
class CointegrationDiagnostic:
    alpha: float
    hedge_ratio: float
    residuals: tuple[float, ...]
    adf_t_stat_lag0: float | None
    observations: int
    status: str = "DIAGNOSTIC_ONLY_NONSTANDARD_CRITICAL_VALUES_REQUIRED"
    method: str = "Engle-Granger residual regression; ADF augmentation lag=0"


def engle_granger_diagnostic(y: Sequence[float], x: Sequence[float]) -> CointegrationDiagnostic:
    """Two-step Engle-Granger diagnostic with lag-0 residual ADF t-statistic.

    This deliberately does NOT return a p-value or cointegration boolean:
    Engle-Granger residual critical values are non-standard and depend on the
    deterministic specification. Use an appropriate table/bootstrap before
    accepting a pair. Log-price inputs are the usual use case.
    """
    if len(y) != len(x) or len(y) < 20:
        raise ValueError("cointegration diagnostic needs equal samples >= 20")
    alpha, beta, residuals = _ols(x, y)
    lagged, delta = residuals[:-1], [residuals[i]-residuals[i-1] for i in range(1,len(residuals))]
    mx = statistics.fmean(lagged)
    sxx = math.fsum((v-mx)**2 for v in lagged)
    if sxx <= 0:
        t_stat = None
    else:
        gamma = math.fsum((a-mx)*b for a,b in zip(lagged,delta))/sxx
        intercept = statistics.fmean(delta)-gamma*mx
        errors = [b-intercept-gamma*a for a,b in zip(lagged,delta)]
        dof = len(errors)-2
        variance = math.fsum(e*e for e in errors)/dof if dof > 0 else 0.0
        se = math.sqrt(variance/sxx) if variance > 0 else 0.0
        t_stat = gamma/se if se > 0 else None
    return CointegrationDiagnostic(alpha,beta,tuple(residuals),t_stat,len(y))


@dataclass(frozen=True)
class OUEstimate:
    mean: float
    phi: float
    kappa_per_step: float | None
    half_life_steps: float | None
    residual_std: float
    observations: int
    stationary_ar1: bool


def estimate_ou(spread: Sequence[float]) -> OUEstimate:
    """Estimate discrete AR(1) spread dynamics; half-life only for 0<phi<1."""
    _finite(spread,"spread")
    if len(spread)<20:
        raise ValueError("OU estimate needs >=20 observations")
    alpha, phi, errors = _ols(spread[:-1],spread[1:])
    sigma=statistics.stdev(errors) if len(errors)>1 else 0.0
    stationary=0.0 < phi < 1.0
    kappa=-math.log(phi) if stationary else None
    half=math.log(2.0)/kappa if kappa and kappa>0 else None
    mean=alpha/(1.0-phi) if phi != 1.0 else math.nan
    return OUEstimate(mean,phi,kappa,half,sigma,len(spread),stationary)


def hawkes_exponential_log_likelihood(
    event_times: Sequence[float], horizon: float, mu: float, alpha: float, beta: float
) -> float:
    """Univariate Hawkes log-likelihood with exponential kernel.

    lambda(t)=mu + sum(alpha*exp(-beta*(t-ti))). Requires alpha<beta for
    stationary branching ratio alpha/beta < 1. No parameter fitting included.
    """
    if not math.isfinite(horizon) or horizon<=0 or not all(math.isfinite(v) for v in (mu,alpha,beta)):
        raise ValueError("invalid horizon or parameters")
    if mu<=0 or alpha<0 or beta<=0 or alpha>=beta:
        raise ValueError("require mu>0, alpha>=0, beta>0 and alpha<beta")
    if any(not math.isfinite(t) or t<0 or t>=horizon for t in event_times):
        raise ValueError("event times must be finite and inside [0,horizon)")
    if any(event_times[i] >= event_times[i+1] for i in range(len(event_times)-1)):
        raise ValueError("event_times must be strictly increasing")
    intensity=mu
    previous=0.0
    log_sum=0.0
    for t in event_times:
        intensity=mu+(intensity-mu)*math.exp(-beta*(t-previous))
        if intensity<=0:
            raise ValueError("non-positive intensity")
        log_sum += math.log(intensity)
        intensity += alpha
        previous=t
    compensator=mu*horizon+(alpha/beta)*math.fsum(1.0-math.exp(-beta*(horizon-t)) for t in event_times)
    return log_sum-compensator


def hawkes_branching_ratio(alpha: float, beta: float) -> float:
    if not math.isfinite(alpha) or not math.isfinite(beta) or alpha<0 or beta<=0 or alpha>=beta:
        raise ValueError("stationary Hawkes requires 0<=alpha<beta")
    return alpha/beta


def kelly_fraction(win_probability: float, net_win_loss_ratio: float, fraction: float = 0.25) -> float:
    """Fractional Kelly for binary outcomes; returns a conservative [0,1] fraction."""
    p,b,f=win_probability,net_win_loss_ratio,fraction
    if not all(math.isfinite(v) for v in (p,b,f)) or not 0<=p<=1 or b<=0 or not 0<f<=1:
        raise ValueError("invalid Kelly inputs")
    q=1.0-p
    full=max(0.0,(b*p-q)/b)
    return min(1.0,full*f)


def _norm_cdf(x: float) -> float:
    return 0.5*(1.0+math.erf(x/math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5*x*x)/math.sqrt(2.0*math.pi)


def black_scholes_price(spot: float, strike: float, time_years: float, rate: float,
                        volatility: float, option: str = "call", dividend_yield: float = 0.0) -> float:
    vals=(spot,strike,time_years,rate,volatility,dividend_yield)
    if not all(math.isfinite(v) for v in vals) or spot<=0 or strike<=0 or time_years<0 or volatility<0:
        raise ValueError("invalid Black-Scholes input")
    if option not in ("call","put"):
        raise ValueError("option must be call or put")
    disc_s=spot*math.exp(-dividend_yield*time_years)
    disc_k=strike*math.exp(-rate*time_years)
    if time_years==0 or volatility==0:
        return max(0.0,disc_s-disc_k) if option=="call" else max(0.0,disc_k-disc_s)
    root=math.sqrt(time_years)
    d1=(math.log(spot/strike)+(rate-dividend_yield+0.5*volatility**2)*time_years)/(volatility*root)
    d2=d1-volatility*root
    if option=="call":
        return disc_s*_norm_cdf(d1)-disc_k*_norm_cdf(d2)
    return disc_k*_norm_cdf(-d2)-disc_s*_norm_cdf(-d1)


def implied_volatility(market_price: float, spot: float, strike: float, time_years: float,
                       rate: float, option: str="call", dividend_yield: float=0.0,
                       tolerance: float=1e-8, max_iterations: int=200) -> float:
    """Bisection IV solver; market quote must satisfy no-arbitrage bounds."""
    if not math.isfinite(market_price) or market_price<0 or tolerance<=0 or max_iterations<1:
        raise ValueError("invalid IV solver input")
    intrinsic=black_scholes_price(spot,strike,time_years,rate,0.0,option,dividend_yield)
    upper=spot*math.exp(-dividend_yield*time_years) if option=="call" else strike*math.exp(-rate*time_years)
    if market_price < intrinsic-1e-8 or market_price >= upper-1e-8:
        raise ValueError("market option price violates Black-Scholes no-arbitrage bounds")
    lo,hi=1e-8,5.0
    for _ in range(max_iterations):
        mid=(lo+hi)/2
        price=black_scholes_price(spot,strike,time_years,rate,mid,option,dividend_yield)
        if abs(price-market_price)<=tolerance:
            return mid
        if price<market_price: lo=mid
        else: hi=mid
    if hi-lo>1e-5:
        raise ArithmeticError("implied volatility solver did not converge")
    return (lo+hi)/2


def black_scholes_greeks(spot: float, strike: float, time_years: float, rate: float,
                         volatility: float, option: str="call", dividend_yield: float=0.0) -> dict[str,float]:
    """European Black-Scholes Greeks: theta is per calendar year."""
    price=black_scholes_price(spot,strike,time_years,rate,volatility,option,dividend_yield)
    if time_years<=0 or volatility<=0:
        raise ValueError("Greeks require positive time and volatility")
    root=math.sqrt(time_years)
    d1=(math.log(spot/strike)+(rate-dividend_yield+0.5*volatility**2)*time_years)/(volatility*root)
    d2=d1-volatility*root
    pdf=_norm_pdf(d1)
    gamma=math.exp(-dividend_yield*time_years)*pdf/(spot*volatility*root)
    vega=spot*math.exp(-dividend_yield*time_years)*pdf*root
    if option=="call":
        delta=math.exp(-dividend_yield*time_years)*_norm_cdf(d1)
        theta=-(spot*math.exp(-dividend_yield*time_years)*pdf*volatility)/(2*root)-rate*strike*math.exp(-rate*time_years)*_norm_cdf(d2)+dividend_yield*spot*math.exp(-dividend_yield*time_years)*_norm_cdf(d1)
        rho=strike*time_years*math.exp(-rate*time_years)*_norm_cdf(d2)
    elif option=="put":
        delta=math.exp(-dividend_yield*time_years)*(_norm_cdf(d1)-1)
        theta=-(spot*math.exp(-dividend_yield*time_years)*pdf*volatility)/(2*root)+rate*strike*math.exp(-rate*time_years)*_norm_cdf(-d2)-dividend_yield*spot*math.exp(-dividend_yield*time_years)*_norm_cdf(-d1)
        rho=-strike*time_years*math.exp(-rate*time_years)*_norm_cdf(-d2)
    else:
        raise ValueError("option must be call or put")
    return {"price":price,"delta":delta,"gamma":gamma,"vega_per_1_vol_point":vega/100.0,
            "theta_per_year":theta,"rho_per_1_rate_point":rho/100.0}


def risk_neutral_density(strikes: Sequence[float], call_prices: Sequence[float],
                         rate: float, time_years: float) -> list[float]:
    """Breeden-Litzenberger finite-difference density estimate on uniform strikes.

    Output is a raw, unsmoothed estimate; negative values signal quote noise/
    arbitrage inconsistency. It is not a calibrated density without cleaning.
    """
    if len(strikes)!=len(call_prices) or len(strikes)<3 or time_years<=0:
        raise ValueError("need >=3 paired strikes and positive maturity")
    _finite(strikes,"strikes"); _finite(call_prices,"call_prices")
    steps=[strikes[i+1]-strikes[i] for i in range(len(strikes)-1)]
    if any(s<=0 for s in steps) or max(steps)-min(steps)>1e-8*max(steps):
        raise ValueError("strikes must be strictly increasing and uniformly spaced")
    h=statistics.fmean(steps)
    discount=math.exp(rate*time_years)
    return [discount*(call_prices[i+1]-2*call_prices[i]+call_prices[i-1])/(h*h)
            for i in range(1,len(strikes)-1)]
