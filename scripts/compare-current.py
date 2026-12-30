# /// script
# requires-python = ">=3.10"
# dependencies = ["ortools==9.15.6755", "binpacking==2.0.1", "pytest-split==0.11.0"]
# ///
"""Run the installed OSS schedulers on earlier controls and score on unseen ones."""

import json
import subprocess
import sys
from collections import namedtuple
from datetime import datetime, timedelta
from importlib.metadata import version
from pathlib import Path
from statistics import median

import binpacking
from ortools.sat.python import cp_model
from pytest_split.algorithms import Algorithms

root = Path(__file__).resolve().parents[1]
source = (
    Path(sys.argv[1])
    if len(sys.argv) > 1
    else root / "examples/casru/current-runs.json"
)
pairs = json.loads(source.read_text(encoding="utf-8-sig"))["pairs"]
assert len(pairs) >= 2
packages = {
    "pytest-split": "0.11.0",
    "ortools": "9.15.6755",
    "binpacking": "2.0.1",
}
for package, pin in packages.items():
    assert version(package) == pin, f"Expected {package}=={pin}"

Item = namedtuple("Item", "nodeid")
suites = ["ui-1/3", "ui-3/3"]


def layout(record):
    return [list(record["lanes"][k]["costs"]) for k in suites]


def costs(record):
    return {f: v for k in suites for f, v in record["lanes"][k]["costs"].items()}


def start(lane):
    return datetime.fromisoformat(lane["start"].replace("Z", "+00:00"))


def solve(weights):
    model = cp_model.CpModel()
    assigned = {name: model.new_bool_var(name) for name in weights}
    load = sum(weight * assigned[name] for name, weight in weights.items())
    # By symmetry the first machine can be chosen as the slower one.
    model.add(2 * load >= sum(weights.values()))
    model.minimize(load)
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 1
    solver.parameters.max_time_in_seconds = 20
    status = solver.solve(model)
    assert status == cp_model.OPTIMAL
    return int(solver.objective_value)


def peak(plan, weights):
    assert len(plan) == 2 and all(plan)
    assert sorted(x for group in plan for x in group) == sorted(weights)
    return max(sum(weights[x] for x in group) for group in plan)


program = """
import {readFileSync} from "node:fs";
import {balance,learn} from "./src/balance.mjs";
const times=learn(JSON.parse(readFileSync(0,"utf8")));
const files=Object.keys(times).sort();
const plan=balance(files,times,{shards:2}).lanes.map(l=>l.items);
console.log(JSON.stringify({times,plan}));
"""
rows = []
for index in range(1, len(pairs)):
    control = pairs[index][0]
    past = [pair[0] for pair in pairs[:index]]
    observed = costs(control)
    # Fit only on completed earlier runs, never on the run used to score a plan.
    for train in past:
        assert sorted(costs(train)) == sorted(observed)
        finished = max(
            start(lane) + timedelta(milliseconds=lane["ms"])
            for lane in train["lanes"].values()
        )
        assert finished < min(start(lane) for lane in control["lanes"].values())
    pacer = json.loads(
        subprocess.check_output(
            ["node", "--input-type=module", "-e", program],
            input=json.dumps([costs(train) for train in past]).encode(),
            cwd=root,
        )
    )
    weights = dict(sorted(pacer["times"].items()))
    items = [Item(name) for name in weights]
    splits = {
        "control": layout(control),
        "installed": layout(pairs[0][1]),
        "pacer": pacer["plan"],
        "binpacking": [list(g) for g in binpacking.to_constant_bin_number(weights, 2)],
    }
    for algorithm in Algorithms:
        splits[algorithm.name] = [
            [x.nodeid for x in g.selected] for g in algorithm.value(2, items, weights)
        ]
    best = solve(weights)
    hindsight = solve(observed)
    row = {
        "train": [r["run"] for r in past],
        "test": control["run"],
        "files": len(weights),
        "trainingOptimumMs": best,
        "hindsightOptimumMs": hindsight,
        "methods": {},
    }
    for key, split in splits.items():
        predicted, actual = peak(split, weights), peak(split, observed)
        assert predicted >= best and actual >= hindsight
        row["methods"][key] = {
            "trainingPeakMs": predicted,
            "nextPeakMs": actual,
            "gapMs": actual - hindsight,
        }
    rows.append(row)

summary = {
    key: {
        "trainingOptima": sum(
            r["methods"][key]["trainingPeakMs"] == r["trainingOptimumMs"] for r in rows
        ),
        "medianNextPeakMs": median(r["methods"][key]["nextPeakMs"] for r in rows),
        "medianGapMs": median(r["methods"][key]["gapMs"] for r in rows),
    }
    for key in rows[0]["methods"]
}
print(json.dumps({"packages": packages, "summary": summary, "rows": rows}, indent=2))
