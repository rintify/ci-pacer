import { balance, learn, verify } from "../src/index.mjs";

const history = learn([
  { ui: 44000, api: 12000, lint: 8000, unit: 10000, db: 23000, search: 31000 },
]);
const ids = ["ui", "search", "db", "api", "unit", "lint"];
const plan = balance(ids, history, { shards: 3, startupMs: 3000 });
verify(ids, plan);
const initial = Math.max(...[0, 2, 4].map((i) => 3000 + history[ids[i]] + history[ids[i + 1]]));
console.table(plan.lanes.map((l) => ({ seconds: l.ms / 1000, tasks: l.items.join(", ") })));
console.log("Synthetic peak:", initial / 1000, "s ->", plan.peakMs / 1000, "s");
