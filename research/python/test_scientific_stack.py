"""Repository-level checks for the optional scientific quant environment."""
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent


class ScientificStackManifestTests(unittest.TestCase):
    def test_requirements_declare_all_requested_libraries(self):
        requirements = (ROOT / "requirements.txt").read_text(encoding="utf-8")
        declared = {
            line.split(">", 1)[0].split("=", 1)[0].strip().lower()
            for line in requirements.splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        }
        self.assertEqual(
            declared,
            {"numpy", "pandas", "matplotlib", "scipy", "statsmodels", "yfinance"},
        )

    def test_environment_checker_is_valid_python(self):
        source = (ROOT / "check_scientific_stack.py").read_text(encoding="utf-8")
        compile(source, str(ROOT / "check_scientific_stack.py"), "exec")


if __name__ == "__main__":
    unittest.main()
