"""Invoke installed pytest-split on the same weighted files, without running a test suite."""
import json
import sys
from collections import namedtuple
from importlib.metadata import version
from pytest_split.algorithms import Algorithms

if version("pytest-split") != "0.11.0":
    raise RuntimeError("Expected pytest-split==0.11.0")
Item = namedtuple("Item", "nodeid")
results = []
for case in json.load(sys.stdin):
    items = [Item(path) for path in case["files"]]
    times = {k: v / 1000 for k, v in case["times"].items()}
    results.append({
        algorithm.name: [[x.nodeid for x in g.selected] for g in algorithm.value(2, items, times)]
        for algorithm in Algorithms
    })
json.dump(results, sys.stdout)
