# Quant Trading Workspace — Formula Lab Integration

## Delivery scope
The Quant Trading workspace at `/quant.html` now exposes a server-backed Formula Lab in addition to the strategy registry, theoretical Greeks calculator, validation gates, risk controls and process observability.

## Formula Lab
The browser sends JSON to `POST /api/quant/models/calculate`. The server enforces a 20 KB request cap, parses JSON, dispatches only known model identifiers, validates finite numeric inputs and returns a timestamped result with `RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION`.

Available model calculators:
- Pearson correlation
- Rolling z-score
- Realized and downside volatility (default 105,120 crypto M5 bars/year)
- Time-series momentum
- Pairs OLS hedge ratio, spread and z-score
- AR(1)/OU mean-reversion coefficient and half-life
- Exponential Hawkes log-likelihood and branching ratio
- Full and fractional Kelly
- European Black–Scholes theoretical price, Greeks and optional implied volatility
- Raw Breeden–Litzenberger risk-neutral density
- Covariance/correlation PCA with eigenvalues, eigenvectors, explained variance and scores

## Research-only limitations
- Formula inputs are user-supplied arrays and parameters; they are not authenticated exchange market observations and do not have provenance.
- Pairs OLS is not a cointegration test. Engle–Granger/ADF implementation remains in the Python research module and is not invoked by the Node Formula Lab.
- Hawkes computes likelihood for supplied parameters; it does not fit parameters or certify model adequacy.
- Kelly is sizing mathematics only and must not be used until a robust out-of-sample edge is proven.
- BSM/IV/Greeks assumes European vanilla option conventions. RND is a raw unsmoothed finite-difference estimate.
- PCA must be fit on training data only; caller must prevent look-ahead and freeze transforms out-of-sample.
- Python research runner, job persistence, market-data ingestion, walk-forward execution, paper ledger, worker, scheduler, event stream and live order path remain OFF.

## Safety
The Formula Lab performs calculations only. It cannot access private exchange credentials, submit orders, transfer funds or withdraw. All model responses carry a research-only authorization label. Invalid or oversized inputs fail closed.
