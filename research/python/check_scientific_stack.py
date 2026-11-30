#!/usr/bin/env python3
"""Verify optional scientific packages for the RADAR AI quant research environment."""
from __future__ import annotations

import importlib
from importlib.metadata import PackageNotFoundError, version

PACKAGES = {
    "numpy": "numpy",
    "pandas": "pandas",
    "matplotlib": "matplotlib",
    "scipy": "scipy",
    "statsmodels": "statsmodels",
    "yfinance": "yfinance",
}


def main() -> int:
    missing: list[str] = []
    for distribution, module in PACKAGES.items():
        try:
            importlib.import_module(module)
            installed = version(distribution)
        except (ImportError, PackageNotFoundError):
            missing.append(distribution)
            print(f"MISSING {distribution}")
        else:
            print(f"OK {distribution}=={installed}")
    if missing:
        print(
            "\nInstall missing packages with: "
            "python -m pip install -r research/python/requirements.txt"
        )
        return 1
    print("\nScientific quant research stack: READY (imports only).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
