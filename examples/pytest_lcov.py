"""Run one independent pytest file and return its LCOV report to CI Pacer."""
import os
import sys

import coverage
import pytest


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Expected one test file")
    output = os.environ["CI_PACER_LCOV"]
    measurement = coverage.Coverage(data_file=None)
    measurement.start()
    try:
        result = pytest.main(["-q", "-p", "no:cacheprovider", sys.argv[1]])
    finally:
        measurement.stop()
    if result == 0:
        measurement.lcov_report(outfile=output, omit=["*/.venv/*", "*/site-packages/*"])
    return result


if __name__ == "__main__":
    raise SystemExit(main())
