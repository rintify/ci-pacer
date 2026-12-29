"""Independent scheduling comparison. No production Python dependency."""
import json
import random
import subprocess
from collections import namedtuple
from statistics import mean
import binpacking
from ortools.sat.python import cp_model
from pytest_split.algorithms import Algorithms

Item = namedtuple("Item", "nodeid")
rng = random.Random(73149)
cases = []
for k, count in [(2, 19), (2, 30), (2, 34), (3, 12), (4, 14), (5, 16), (6, 18), (8, 20)]:
    for _ in range(4):
        cases.append({"k": k, "times": {f"test{i}": rng.randint(1, 150) for i in range(count)}})

program = """
import {balance} from './src/balance.mjs';
import {readFileSync} from 'node:fs';
console.log(JSON.stringify(JSON.parse(readFileSync(0)).map(({k,times})=>
balance(Object.keys(times),times,{shards:k}).lanes.map(l=>l.items))));
"""
plans = json.loads(subprocess.check_output(
    ["node", "--input-type=module", "-e", program], input=json.dumps(cases).encode()))
results = []
for case, plan in zip(cases, plans, strict=True):
    weights, k = case["times"], case["k"]
    items = [Item(name) for name in weights]
    splits = {"pacer": plan, "binpacking": [list(g) for g in binpacking.to_constant_bin_number(weights, k)]}
    for alg in Algorithms:
        splits[alg.name] = [[i.nodeid for i in g.selected] for g in alg.value(k, items, weights)]
    peaks = {}
    for name, split in splits.items():
        assert len(split) == k and sorted(x for g in split for x in g) == sorted(weights)
        peaks[name] = max(sum(weights[x] for x in g) for g in split)
    model = cp_model.CpModel()
    bins = range(k)
    loads = [model.new_int_var(0, sum(weights.values()), f"load{b}") for b in bins]
    assigned = {x: [model.new_bool_var(f"{x}_{b}") for b in bins] for x in weights}
    for row in assigned.values():
        model.add_exactly_one(row)
    for b in bins:
        model.add(loads[b] == sum(w * assigned[x][b] for x, w in weights.items()))
        if b:
            model.add(loads[b] <= loads[b-1])
    model.add(loads[0] <= min(peaks.values()))
    model.minimize(loads[0])
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 5
    solver.parameters.num_search_workers = 4
    status = solver.solve(model)
    assert status == cp_model.OPTIMAL, (case, solver.status_name(status))
    optimum = int(solver.objective_value)
    assert min(peaks.values()) >= optimum
    results.append({**case, "optimum": optimum, "peaks": peaks})
summary = {m: {"optimal": sum(r["peaks"][m] == r["optimum"] for r in results),
               "meanGapPct": round(mean((r["peaks"][m] / r["optimum"] - 1) * 100 for r in results), 3)}
           for m in results[0]["peaks"]}
print(json.dumps({"summary": summary, "cases": results}, indent=2))
