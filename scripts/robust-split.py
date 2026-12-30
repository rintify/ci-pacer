# /// script
# requires-python = ">=3.10"
# dependencies = ["ortools==9.15.6755"]
# ///
"""Choose a complete assignment using several independent timing scenarios."""

import json
import sys
from pathlib import Path
from ortools.sat.python import cp_model


def require(ok, message):
    if not ok:
        raise ValueError(message)


def solve(data):
    groups, observations = data["groups"], data["samples"]
    require(
        isinstance(groups, list) and 2 <= len(groups) <= 32, "Expected 2 to 32 lanes"
    )
    require(all(isinstance(g, list) and g for g in groups), "Empty lane")
    ids = [name for g in groups for name in g]
    require(all(isinstance(n, str) and 0 < len(n) <= 4096 for n in ids), "Invalid id")
    require(len(set(ids)) == len(ids) <= 1000, "Duplicate id or task limit exceeded")
    require(
        isinstance(observations, list) and 1 <= len(observations) <= 32,
        "Expected 1 to 32 scenarios",
    )
    cap = data.get("maxMoves", len(ids))
    require(type(cap) is int and 0 <= cap <= len(ids), "Invalid move limit")
    pinned = set(data.get("pinned", []))
    require(pinned.issubset(ids), "Unknown pinned task")
    k = len(groups)
    model = cp_model.CpModel()
    placed = {name: [model.new_bool_var("") for _ in groups] for name in ids}
    for row in placed.values():
        model.add_exactly_one(row)
    for j in range(k):
        model.add(sum(placed[n][j] for n in ids) >= 1)
    changed = []
    for j, group in enumerate(groups):
        for n in group:
            if n in pinned:
                model.add(placed[n][j] == 1)
            else:
                changed.append(1 - placed[n][j])
    model.add(sum(changed) <= cap)
    peaks = []
    baseline = []
    for row in observations:
        times = row["costs"]
        fixed = row.get("overhead", [0] * k)
        require(
            isinstance(times, dict) and set(times) == set(ids),
            "Timing inventory differs",
        )
        require(
            isinstance(fixed, list)
            and len(fixed) == k
            and all(type(v) is int and 0 <= v <= 86400000 for v in fixed),
            "Invalid overhead",
        )
        require(
            all(type(t) is int and 0 < t <= 86400000 for t in times.values()),
            "Invalid cost",
        )
        before = max(fixed[j] + sum(times[n] for n in g) for j, g in enumerate(groups))
        baseline.append(before)
        peak = model.new_int_var(0, sum(times.values()) + max(fixed), "")
        for j in range(k):
            model.add(peak >= fixed[j] + sum(times[n] * placed[n][j] for n in ids))
        peaks.append(peak)
    # All samples have equal weight. Break ties by moving fewer tasks.
    model.minimize(sum(peaks) * (cap + 1) + sum(changed))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 20
    solver.parameters.num_search_workers = 1
    status = solver.solve(model)
    require(
        status in (cp_model.OPTIMAL, cp_model.FEASIBLE),
        "No feasible plan within time limit",
    )
    result = [[n for n in ids if solver.value(placed[n][j])] for j in range(k)]
    require(
        sorted(n for g in result for n in g) == sorted(ids), "Missing or repeated tasks"
    )
    return {
        "optimal": status == cp_model.OPTIMAL,
        "groups": groups,
        "candidate": result,
        "moved": sum(solver.value(v) for v in changed),
        "beforePeakMs": baseline,
        "predictedPeakMs": [solver.value(v) for v in peaks],
    }


def current():
    path = Path(__file__).resolve().parents[1] / "examples/casru/current-runs.json"
    runs = [
        r
        for pair in json.loads(path.read_text(encoding="utf-8"))["pairs"]
        for r in pair
    ]
    names = ["integration-1/2", "integration-2/2"]
    groups = [list(runs[0]["lanes"][n]["costs"]) for n in names]
    samples = []
    for run in runs:
        lanes = [run["lanes"][n] for n in names]
        require(all(lane["workers"] == 2 for lane in lanes), "Worker count changed")
        require(
            [sorted(lane["costs"]) for lane in lanes] == [sorted(g) for g in groups],
            "Assignment changed",
        )
        samples.append(
            {
                "costs": {f: ms for lane in lanes for f, ms in lane["costs"].items()},
                "overhead": [
                    lane["ms"] - sum(lane["costs"].values()) for lane in lanes
                ],
            }
        )
    return {"groups": groups, "samples": samples, "maxMoves": 2}


if __name__ == "__main__":
    data = current() if sys.argv[1:] == ["--current"] else json.load(sys.stdin)
    print(json.dumps(solve(data), indent=2))
