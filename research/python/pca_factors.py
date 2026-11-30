"""Small, dependency-free PCA for cross-asset return research.

Input rows are observations (time), columns are assets. The function centers
returns, optionally scales them for correlation PCA, builds a sample covariance
matrix and diagonalizes it with a symmetric Jacobi eigensolver.

This is research-only. Callers must fit on training data only, preserve asset
column order, lag any signal use, and validate out-of-sample.
"""
from __future__ import annotations

import math
from typing import Sequence


def _matrix(values: Sequence[Sequence[float]]) -> list[list[float]]:
    if len(values) < 2:
        raise ValueError("minimal 2 observasi diperlukan")
    width = len(values[0])
    if width < 1 or any(len(row) != width for row in values):
        raise ValueError("matriks return wajib rectangular dan memiliki aset")
    result = [[float(value) for value in row] for row in values]
    if any(not math.isfinite(value) for row in result for value in row):
        raise ValueError("return wajib finite")
    return result


def _jacobi_symmetric(matrix: list[list[float]], tolerance: float = 1e-12) -> tuple[list[float], list[list[float]]]:
    """Return eigenvalues and eigenvectors as columns, for a symmetric matrix.

    Cyclic Jacobi sweeps avoid repeatedly rescanning the full matrix for its
    largest off-diagonal entry. Each sweep is O(N^3), suitable for bounded
    research universes without introducing a numerical dependency.
    """
    n = len(matrix)
    a = [row[:] for row in matrix]
    vectors = [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]
    max_sweeps = 50
    scale = max(1.0, max(abs(a[i][i]) for i in range(n)))

    for _ in range(max_sweeps):
        changed = False
        for p in range(n - 1):
            for q in range(p + 1, n):
                apq = a[p][q]
                if abs(apq) <= tolerance * scale:
                    continue
                changed = True
                tau = (a[q][q] - a[p][p]) / (2.0 * apq)
                t = math.copysign(1.0, tau) / (abs(tau) + math.sqrt(1.0 + tau * tau)) if tau else 1.0
                c = 1.0 / math.sqrt(1.0 + t * t)
                s = t * c
                app, aqq = a[p][p], a[q][q]

                a[p][p] = app - t * apq
                a[q][q] = aqq + t * apq
                a[p][q] = a[q][p] = 0.0
                for k in range(n):
                    if k != p and k != q:
                        akp, akq = a[k][p], a[k][q]
                        a[k][p] = a[p][k] = c * akp - s * akq
                        a[k][q] = a[q][k] = s * akp + c * akq
                    vkp, vkq = vectors[k][p], vectors[k][q]
                    vectors[k][p] = c * vkp - s * vkq
                    vectors[k][q] = s * vkp + c * vkq
        if not changed:
            break
    else:
        raise ArithmeticError("Jacobi eigensolver tidak konvergen")

    pairs = [(a[i][i], [vectors[row][i] for row in range(n)]) for i in range(n)]
    pairs.sort(key=lambda pair: pair[0], reverse=True)
    eigenvalues: list[float] = []
    columns: list[list[float]] = []
    for value, column in pairs:
        pivot = max(range(n), key=lambda index: abs(column[index]))
        if column[pivot] < 0:
            column = [-item for item in column]
        eigenvalues.append(0.0 if value < 0 and abs(value) <= tolerance * scale else value)
        columns.append(column)
    return eigenvalues, columns

def pca_returns(
    returns: Sequence[Sequence[float]],
    n_components: int | None = None,
    *,
    standardize: bool = False,
) -> dict[str, object]:
    """Fit PCA to centered T-by-N asset returns.

    standardize=False performs covariance PCA. standardize=True performs
    correlation PCA by dividing each centered asset series by its sample std.
    Eigenvectors are returned as columns; scores are X projected onto Q: Z=XQ.
    """
    data = _matrix(returns)
    observations, assets = len(data), len(data[0])
    if n_components is not None and (
        isinstance(n_components, bool)
        or not isinstance(n_components, int)
        or not 1 <= n_components <= assets
    ):
        raise ValueError("n_components wajib antara 1 dan jumlah aset")

    means = [math.fsum(row[column] for row in data) / observations for column in range(assets)]
    centered = [[row[j] - means[j] for j in range(assets)] for row in data]
    scales = [1.0] * assets
    if standardize:
        for j in range(assets):
            variance = math.fsum(row[j] ** 2 for row in centered) / (observations - 1)
            if variance <= 0:
                raise ValueError("correlation PCA tidak menerima aset dengan varians nol")
            scales[j] = math.sqrt(variance)
        centered = [[row[j] / scales[j] for j in range(assets)] for row in centered]

    covariance = [
        [
            math.fsum(row[i] * row[j] for row in centered) / (observations - 1)
            for j in range(assets)
        ]
        for i in range(assets)
    ]
    eigenvalues, all_vectors = _jacobi_symmetric(covariance)
    total_variance = math.fsum(max(0.0, value) for value in eigenvalues)
    if total_variance <= 0:
        raise ValueError("total variance harus lebih besar dari nol")

    count = n_components or assets
    eigenvalues = eigenvalues[:count]
    vectors = all_vectors[:count]
    explained = [max(0.0, value) / total_variance for value in eigenvalues]
    scores = [
        [math.fsum(centered[row][asset] * vectors[component][asset] for asset in range(assets))
         for component in range(count)]
        for row in range(observations)
    ]
    cumulative = []
    running = 0.0
    for ratio in explained:
        running += ratio
        cumulative.append(running)
    return {
        "means": means,
        "scales": scales,
        "covariance": covariance,
        "eigenvalues": eigenvalues,
        "eigenvectors": vectors,
        "explained_variance_ratio": explained,
        "cumulative_explained_variance": cumulative,
        "scores": scores,
        "standardized": standardize,
        "observations": observations,
        "assets": assets,
        "status": "RESEARCH_ONLY",
    }
