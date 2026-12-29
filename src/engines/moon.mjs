import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../balance.mjs";
import { privateDir, provision } from "./provision.mjs";

// A private workspace keeps every .moon file and its project graph outside the
// checkout. Only fixed worker names reach moon's parser. Original argv is passed
// directly to spawn, including arguments with spaces and shell metacharacters.
const worker = `const {spawnSync}=require("node:child_process");
const {root,commands}=require("./jobs.json");
const [bin,...args]=commands[Number(process.argv[2])];
const result=spawnSync(bin,args,{cwd:root,stdio:"inherit",shell:false,windowsHide:true});
if(result.error) console.error(result.error.message);
process.exitCode=result.status??1;
`;

export async function moonPlan(root, tasks, jobs) {
  const tool = await provision(root, "moon");
  const dir = mkdtempSync(join(privateDir(root), "moon-run-"));
  const close = () => rmSync(dir, { recursive: true, force: true });
  try {
    const write = (file, value) =>
      writeFileSync(join(dir, file), typeof value === "string" ? value : JSON.stringify(value), {
        flag: "wx",
        mode: 0o600,
      });
    mkdirSync(join(dir, ".moon", "tasks"), { recursive: true });
    const ids = new Map(tasks.map((task, i) => [task.id, `job${i}`]));
    check(ids.size === tasks.length, "Duplicate task IDs");
    const graph = Object.fromEntries(
      tasks.map(({ id, needs = [] }, i) => [
        ids.get(id),
        {
          command: ["node", "worker.cjs", String(i)],
          deps: needs.map((name) => {
            check(ids.has(name), "Unknown prerequisite");
            return `pacer:${ids.get(name)}`;
          }),
          options: { cache: false },
        },
      ]),
    );
    write(".moon/workspace.yml", { projects: { pacer: "." } });
    write(".moon/tasks/checks.yml", { tasks: graph });
    write("worker.cjs", worker);
    write("jobs.json", { root, commands: tasks.map((t) => t.command) });
    return {
      command: [
        tool.path,
        "run",
        ...Array.from(ids.values(), (name) => `pacer:${name}`),
        "--no-actions",
        "--cache",
        "off",
        "--concurrency",
        String(jobs),
      ],
      cwd: dir,
      env: { MOON_HOME: join(dir, "home"), MOON_VERSION_CHECK: "false", MOON_TELEMETRY: "false" },
      count: ids.size,
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}
