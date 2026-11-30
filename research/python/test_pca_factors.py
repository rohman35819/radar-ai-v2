"""Offline deterministic tests for the PCA return-factor engine."""
from __future__ import annotations

import math
import unittest

from pca_factors import pca_returns


class PcaReturnTests(unittest.TestCase):
    def setUp(self):
        self.returns = [
            [-1, -2, 3],
            [1, -2, -3],
            [-1, 2, -3],
            [1, 2, 3],
        ]

    def test_covariance_eigenvalues_are_sorted_and_explain_variance(self):
        result = pca_returns(self.returns)
        expected = [12.0, 16.0 / 3.0, 4.0 / 3.0]
        for actual, target in zip(result["eigenvalues"], expected):
            self.assertAlmostEqual(actual, target, places=10)
        self.assertAlmostEqual(sum(result["explained_variance_ratio"]), 1.0)
        self.assertEqual(result["status"], "RESEARCH_ONLY")

    def test_eigenvectors_are_orthonormal_and_scores_project(self):
        result = pca_returns(self.returns)
        vectors = result["eigenvectors"]
        for i in range(3):
            for j in range(3):
                dot = math.fsum(vectors[i][k] * vectors[j][k] for k in range(3))
                self.assertAlmostEqual(dot, 1.0 if i == j else 0.0, places=10)
        self.assertEqual(len(result["scores"]), len(self.returns))
        self.assertEqual(len(result["scores"][0]), 3)

    def test_correlated_returns_satisfy_eigen_equation(self):
        correlated = [
            [-2, -1, 1],
            [-1, 0, -1],
            [1, 0, -1],
            [2, 1, 1],
            [-1, 2, 0],
            [1, -2, 0],
        ]
        result = pca_returns(correlated)
        covariance = result["covariance"]
        for eigenvalue, vector in zip(result["eigenvalues"], result["eigenvectors"]):
            for row in range(3):
                projected = math.fsum(covariance[row][column] * vector[column] for column in range(3))
                self.assertAlmostEqual(projected, eigenvalue * vector[row], places=9)

    def test_component_reduction_and_correlation_pca(self):
        reduced = pca_returns(self.returns, n_components=2)
        self.assertEqual(len(reduced["eigenvalues"]), 2)
        corr = pca_returns(self.returns, standardize=True)
        self.assertTrue(all(math.isfinite(value) for value in corr["eigenvalues"]))
        self.assertAlmostEqual(sum(corr["explained_variance_ratio"]), 1.0)

    def test_rejects_ragged_nonfinite_constant_and_bad_component_input(self):
        with self.assertRaises(ValueError):
            pca_returns([[1, 2], [3]])
        with self.assertRaises(ValueError):
            pca_returns([[1, float("nan")], [2, 3]])
        with self.assertRaises(ValueError):
            pca_returns([[1, 2], [1, 2]], standardize=True)
        with self.assertRaises(ValueError):
            pca_returns(self.returns, n_components=0)


if __name__ == "__main__":
    unittest.main()
