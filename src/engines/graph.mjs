import { changes } from "../impact.mjs";
import { rootDir } from "../setup/files.mjs";
import { projectInfo } from "./catalog.mjs";
import { nxContext, summarizeGraph } from "./nx.mjs";
import { configuredTurbo } from "./turbo.mjs";

function turboGraph(query) {
  const response = query([
    "query",
    "query { packages { items { name path directDependencies { items { name } } tasks { items { name } } } } }",
  ]);
  const packages = response.data.packages.items;
  const known = new Set(packages.map((p) => p.name));
  return packages
    .map((pkg) => ({
      id: pkg.name,
      root: pkg.path.replaceAll("\\", "/"),
      targets: pkg.tasks.items.map((t) => t.name).sort(),
      dependsOn: pkg.directDependencies.items
        .map((d) => d.name)
        .filter((n) => known.has(n))
        .sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
}
// Only report a narrower affected set for a clean checkout and a verified
// ancestor. An unknown file or an invalid graph widens it back to all projects.
export async function projectGraph(options) {
  const root = rootDir(options.dir);
  const project = projectInfo(root);
  const engine = project.turbo ? "turbo" : "nx";
  const { query } = project.turbo ? await configuredTurbo(root, project) : await nxContext(root);
  const projects = project.turbo
    ? turboGraph(query)
    : summarizeGraph(query(["graph", "--file=stdout"]).graph);
  const all = projects.map((p) => p.id);
  if (!options.base) return { engine, projects };
  const files = changes(options.base, root);
  const full = { engine, projects, affected: all, scope: "all" };
  if (
    !files?.length ||
    files.some(
      (f) => !projects.some((p) => p.root !== "." && p.root !== "" && f.startsWith(`${p.root}/`)),
    )
  )
    return full;
  try {
    const raw = project.turbo
      ? query(["ls", "--output=json", `--filter=...[${options.base}]`]).packages.items.map(
          (p) => p.name,
        )
      : query([
          "show",
          "projects",
          "--affected",
          `--base=${options.base}`,
          "--head=HEAD",
          "--json",
        ]);
    if (!Array.isArray(raw) || !raw.length || raw.some((id) => !all.includes(id))) return full;
    const set = new Set(raw);
    // Include every direct owner and consumer even if inference plugins miss
    // an edge case such as a deleted file or nested workspace package.
    for (const p of projects) if (files.some((f) => f.startsWith(`${p.root}/`))) set.add(p.id);
    const reverse = new Map(all.map((id) => [id, []]));
    for (const p of projects) for (const dep of p.dependsOn) reverse.get(dep).push(p.id);
    for (const id of set) for (const child of reverse.get(id)) set.add(child);
    return {
      engine,
      projects,
      affected: all.filter((k) => set.has(k)),
      scope: "affected",
      base: options.base,
    };
  } catch {
    return full;
  }
}
