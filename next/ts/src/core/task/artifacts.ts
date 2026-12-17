// `jig task artifacts <id>` (`task_artifacts`, `_task_artifacts_json`, `_task_artifact_locate` of scripts/lib/task.sh):
// which documents of a task's workspace are there, and for the text form which inputs each stage of its route has. It
// reports presence, never approval, quality or completion.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import { jsonQuote } from "../json.ts";
import { exists, fileSize, isFile, isReadableFile, isSymlink, mtimeMs, physicalDir, readLink } from "../storage/taskfiles.ts";
import { validTaskId } from "../storage/state-read.ts";
import { routeDepth, stateGet, usageError, validClass } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";

/** `_TASK_ARTIFACT_KINDS`: the kinds `task artifact` writes, in their order. */
export const ARTIFACT_KINDS = [
  "task",
  "discovery",
  "spec",
  "alternatives",
  "design",
  "plan",
  "review",
  "verification",
  "handoff",
  "knowledge-map",
  "commit-message",
  "pr-body",
] as const;

/** `_task_artifact_kind`: the kinds `--provided` may name. */
const PROVIDED_KINDS = ["discovery", "spec", "alternatives", "design", "plan", "review", "verification", "handoff"];

export interface Located {
  readonly path: string;
  readonly state: "present" | "empty" | "missing" | "unavailable";
  readonly reason: string;
}

function dirName(p: string): string {
  const i = p.lastIndexOf("/");
  if (i < 0) return ".";
  return i === 0 ? "/" : p.slice(0, i);
}

function baseName(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

/**
 * `_task_artifact_locate <root> <kind>`: where `<kind>.md` of the workspace `root` (physical) really is, links resolved
 * by hand, and whether it may be read. A path that leaves the workspace is never read.
 */
export function locateArtifact(root: string, kind: string): Located {
  let path = `${root}/${kind}.md`;
  let hops = 0;
  while (isSymlink(path)) {
    hops++;
    if (hops > 40) return { path: "", state: "unavailable", reason: "symlink loop" };
    const target = readLink(path);
    if (target === undefined) return { path: "", state: "unavailable", reason: "unreadable link" };
    path = target.startsWith("/") ? target : `${dirName(path)}/${target}`;
  }
  const parent = physicalDir(dirName(path));
  if (parent === undefined) return { path: "", state: "unavailable", reason: "missing parent" };
  path = `${parent}/${baseName(path)}`;
  if (!path.startsWith(`${root}/`)) return { path: "", state: "unavailable", reason: "outside workspace" };
  if (!exists(path)) return { path, state: "missing", reason: "missing or not a regular file" };
  if (!isFile(path)) return { path, state: "unavailable", reason: "missing or not a regular file" };
  if (!isReadableFile(path)) return { path, state: "unavailable", reason: "unreadable" };
  if ((fileSize(path) ?? 0) === 0) return { path, state: "empty", reason: "empty" };
  return { path, state: "present", reason: "" };
}

/** `_task_artifact_route <class> <depth>`: `stage|documentary inputs|unassessed semantic prerequisites` lines. */
function artifactRoute(cls: string, depth: string): string[] {
  const d = depth === "" ? "full" : depth;
  if (d === "hotfix" && (cls === "T1" || cls === "T2")) {
    return ["analyze|task|task intent", "implement|task|analysis sufficiency", "verify|task|implementation", "consolidate|task|implementation and verification outcome"];
  }
  if (cls === "T1" && d === "lean") {
    return ["analyze|task|task intent", "implement|task|analysis sufficiency", "verify|task|implementation", "consolidate|task|implementation and verification outcome"];
  }
  if (cls === "T2" && d === "lean") {
    return [
      "analyze|task|task intent",
      "implement|task discovery|analysis and plan sufficiency",
      "review|task discovery|implementation",
      "verify|task discovery|implementation and review outcome",
      "consolidate|task discovery|implementation, review and verification outcomes",
    ];
  }
  switch (cls) {
    case "T0":
      return ["implement|task|task intent", "verify|task|implementation", "consolidate|task|implementation and verification outcome"];
    case "T1":
      return ["analyze|task|task intent", "implement|task discovery|analysis sufficiency", "verify|task|implementation", "consolidate|task|implementation and verification outcome"];
    case "T2":
      return [
        "analyze|task|task intent",
        "plan|task discovery|analysis sufficiency",
        "implement|task plan|plan sufficiency",
        "review|task plan|implementation",
        "verify|task plan|implementation and review outcome",
        "consolidate|task plan|implementation, review and verification outcomes",
      ];
    case "T3":
      return [
        "discover|task|task intent",
        "design|task discovery|discovery sufficiency",
        "human-gate|task design|human design decision",
        "implement|task design|human design approval",
        "architecture-review|task design|implementation",
        "verify|task design|implementation and architecture review outcome",
        "consolidate|task verification|implementation, review and verification outcomes",
      ];
    case "T4":
      return [
        "discover|task|task intent",
        "specify|task discovery|discovery sufficiency",
        "alternatives|task spec|specification sufficiency",
        "design|task spec alternatives|alternatives evaluated",
        "human-gate|task spec design|human design decision",
        "implement|task spec design|human design approval",
        "review|task spec design|implementation and independent reviewer",
        "verify|task spec design|implementation and independent review outcome",
        "consolidate|task verification|implementation, review and verification outcomes",
      ];
    default:
      return [];
  }
}

/** `jig task artifacts <id> [--provided <kinds>]`, the text report. */
export async function taskArtifacts(ctx: JigCtx, args: readonly string[], err: (t: string) => void): Promise<string> {
  if (args.length < 1) throw usageError(taskUsage("artifacts") as string);
  const id = args[0] as string;
  const root = await workspaceRoot(ctx, id, "task artifacts", err);
  const cls = stateGet(ctx, id, "class");
  if (!validClass(cls)) throw die(`task artifacts: invalid or missing class: ${cls}`);
  let provided: string[] = [];
  let seen = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (a !== "--provided") throw die(`task artifacts: unknown argument: ${a}`);
    if (i + 1 >= args.length) throw die("task artifacts: --provided requires a value");
    if (seen) throw die("task artifacts: duplicate --provided");
    seen = true;
    const v = args[i + 1] as string;
    i++;
    if (v === "" || v.startsWith(",") || v.endsWith(",") || v.includes(",,") || /[^a-z,]/.test(v)) {
      throw die(`task artifacts: malformed --provided: ${v}`);
    }
    provided = v.split(",");
    const kinds: string[] = [];
    for (const kind of provided) {
      if (!PROVIDED_KINDS.includes(kind)) throw die(`task artifacts: unknown provided kind: ${kind}`);
      if (kinds.includes(kind)) throw die(`task artifacts: duplicate provided kind: ${kind}`);
      kinds.push(kind);
    }
  }
  const { depth } = routeDepth(ctx, id);
  let out = `task: ${id}; class: ${cls}; depth: ${depth}\nartifacts (optional unless consumed by a route stage):\n`;
  const facts = new Map<string, string>();
  for (const kind of ["task", "discovery", "spec", "alternatives", "design", "plan", "review", "verification", "handoff"]) {
    let fact: string;
    if (provided.includes(kind)) fact = "provided-claim (caller must substantiate)";
    else {
      const l = locateArtifact(root, kind);
      fact = l.state === "present" ? "present" : `unavailable (${l.reason})`;
    }
    facts.set(kind, fact);
    out += `  ${kind.padEnd(14)} ${fact}\n`;
  }
  for (const line of artifactRoute(cls, depth)) {
    const [stage = "", inputs = "", semantic = ""] = line.split("|");
    let availability = "inputs-available";
    for (const kind of inputs.split(" ")) if ((facts.get(kind) ?? "").startsWith("unavailable")) availability = "needs-input";
    out += `${stage}: ${availability}; inputs: ${inputs}\n  unassessed: ${semantic}\n`;
  }
  return `${out}Presence and provided claims do not prove approval, quality or completion; state unchanged.\n`;
}

/** `_task_artifact_stat`: the file's mtime as UTC and its size in bytes, each undefined when it cannot be read. */
export function artifactStat(path: string): { at: string | undefined; bytes: number | undefined } {
  const ms = mtimeMs(path);
  const at = ms === undefined ? undefined : new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { at, bytes: fileSize(path) };
}

/** `_task_artifacts_json <id>`: the `data` of `task artifacts --json`, every kind `task artifact` writes, in its order. */
export async function taskArtifactsJson(ctx: JigCtx, args: readonly string[], err: (t: string) => void): Promise<string> {
  const rest = args.filter((a) => a !== "--json");
  const usage = (taskUsage("artifacts") as string).replace(/\n+$/, "");
  if (rest.length < 1 || (rest[0] as string).startsWith("-")) throw new JigError("usage", usage);
  const id = rest[0] as string;
  if (rest.length > 1) {
    if (rest[1] === "--provided") throw new JigError("usage", "task artifacts: --provided cannot be combined with --json");
    throw new JigError("usage", `task artifacts: unknown argument: ${rest[1] as string}`);
  }
  if (!validTaskId(id)) throw new JigError("usage", `task artifacts: invalid task id: ${id}`);
  const root = await workspaceRoot(ctx, id, "task artifacts", err);
  const items = ARTIFACT_KINDS.map((kind) => {
    const l = locateArtifact(root, kind);
    let reason = "null";
    let at = "null";
    let bytes = "null";
    if (l.state === "present" || l.state === "empty") {
      const s = artifactStat(l.path);
      if (s.at !== undefined && s.at !== "") at = jsonQuote(s.at);
      if (s.bytes !== undefined) bytes = String(s.bytes);
    } else if (l.state === "unavailable") reason = jsonQuote(l.reason);
    return `{"kind":"${kind}","state":"${l.state}","reason":${reason},"updated_at":${at},"bytes":${bytes}}`;
  });
  return `{"task":${jsonQuote(id)},"artifacts":[${items.join(",")}]}\n`;
}
