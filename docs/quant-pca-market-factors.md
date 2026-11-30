# PCA Market Factor Engine

**Status:** research-only addition to PR #203 on 30 November 2026  
**Runtime:** Python standard library only; no paid data, provider, database or execution dependency.

## Purpose

Add a cross-asset factor layer to the existing M5 volatility/regime and quant-factor research. PCA can summarize correlated asset-return variation and support risk concentration analysis. It is not a directional trading signal by itself.

## Data contract

- Input is a rectangular T-by-N matrix: rows are synchronized time observations; columns are assets in a stable, explicit order.
- Inputs are returns, not price levels. The caller owns timestamp alignment, candle completeness, missing-value policy, symbol identity and source provenance.
- Covariance PCA is the default. Optional standardization produces correlation PCA and prevents high-volatility assets from dominating solely because of scale.
- Fit means, scales, covariance and eigenvectors on a training window only. Apply the frozen transform to later observations; do not refit using future data inside a historical decision.
- Eigenvectors are returned as columns of Q; projected factor scores are Z = XQ. Eigenvalues are descending and explained-variance ratios are relative to total fitted variance.

## Interpretation and controls

- PC1 often captures broad common movement, but it must not be labelled “market factor” without inspecting signed loadings, breadth and stability.
- PC2+ are not automatically sector factors; clustering/sector labels require independent evidence.
- Rolling eigenvectors can rotate or flip sign. Sign normalization improves deterministic output but does not solve component instability; evaluate subspace/loadings stability across windows.
- Use only completed bars and lag any strategy feature consistently with the M5 causal signal convention.
- Evaluate incremental value with preregistered hypotheses, walk-forward/OOS windows, realistic fees/spread/slippage/funding and a no-trade baseline. Correct for multiple testing.

## Implementation

- Source: research/python/pca_factors.py
- Tests: research/python/test_pca_factors.py
- Uses a symmetric Jacobi eigensolver, avoiding NumPy or new dependencies.
- No market data fetch, strategy wiring, order path, paper ledger or live execution is included.

## Acceptance gate

1. Python unit tests and full repository test/security workflows pass on the exact PR head.
2. Add a provenance/checksum-verified, timestamp-aligned public M5 multi-asset return fixture.
3. Validate eigen residuals, orthonormality, explained variance, missing/stale data handling and rolling stability.
4. Demonstrate out-of-sample risk/forecast improvement before using PCA factors in strategy selection.

Implementation note: the Jacobi solver uses bounded cyclic sweeps (O(N^3) per sweep) rather than repeatedly scanning for the largest off-diagonal element. A correlated-return eigen-equation residual test guards the actual rotation path.
