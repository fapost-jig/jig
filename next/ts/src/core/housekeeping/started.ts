// Whether a closed task without a branch was ever started (scripts/lib/housekeeping.sh: `_hk_never_started`,
// `_hk_roadmap_open_read`; and `jig_roadmap_open_ids` of common.sh). A closed task that never had a branch has no change
// whose landing could be unknown, so its workspace goes to trash; anything less certain keeps it, with a note saying why
// (adr-20261114-a-closed-task-never-started-goes-to-trash).

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { showPath } from "../git/refs.ts";
import { paths } from "../os/paths.ts";
import { specLink } from "../queue/facts.ts";
import { roadmapRef } from "../spec/project.ts";
import { entryNames, isFile, readText } from "../storage/housekeeping.ts";
import { readStateValue, taskDir, validTaskId } from "../storage/state-read.ts";
import { taskBranchName } from "./branches.ts";
import { resolveRef } from "./remote.ts";
import type { PrRow } from "./remote.ts";

const SP = "[ \\t\\n\\v\\f\\r]";
const ITEM = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]`);
const ITEM_HEAD = new RegExp(`^${SP}*[-*]${SP}+\\[ \\]${SP}*`);
const ID = new RegExp(`^\`[A-Za-z0-9._-]+\`${SP}+(—|-|--)${SP}`);

/** `jig_roadmap_open_ids`: the task ids of a roadmap's unchecked items, each once, in order. */
export function roadmapOpenIds(md: string): string[] {
  const out: string[] = [];
  for (const line of md.split("\n")) {
    if (!ITEM.test(line)) continue;
    const t = line.replace(ITEM_HEAD, "");
    if (!ID.test(t)) continue;
    const id = t.slice(1, t.indexOf("`", 1));
    if (id.startsWith(".") || id.startsWith("-")) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** What `_hk_roadmap_open_read` read once per run. */
interface Roadmaps {
  readonly open: Array<readonly [string, string]>;
  readonly unseen: Set<string>;
}

/** What the never-started check needs of the run. */
export interface StartedWorld {
  readonly forgeToken: string;
  readonly prs: readonly PrRow[];
  roadmaps?: Roadmaps | undefined;
}

async function roadmapsRead(ctx: JigCtx): Promise<Roadmaps> {
  const open: Array<readonly [string, string]> = [];
  const unseen = new Set<string>();
  const r = await git(ctx, ctx.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const here = r.code === 0 ? text(r.stdout).replace(/\n+$/, "") : "";
  const specs = paths.join(ctx.root, ".ai", "specs");
  const names = entryNames(specs)
    .filter((n) => !n.startsWith("."))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const spec of names) {
    const f = paths.join(specs, spec, "roadmap.md");
    if (!isFile(f)) continue;
    for (const id of roadmapOpenIds(readText(f) ?? "")) open.push([spec, id]);
    const loc = await roadmapRef(ctx, spec, here);
    if (loc.rc !== 0) {
      unseen.add(spec);
      continue;
    }
    if (loc.ref === "") continue;
    const md = await showPath(ctx, loc.ref, `.ai/specs/${spec}/roadmap.md`);
    if (md === undefined) continue;
    for (const id of roadmapOpenIds(Buffer.from(md, "latin1").toString("utf8"))) open.push([spec, id]);
  }
  return { open, unseen };
}

/** `_hk_never_started <task>`: undefined when nothing shows it was started; otherwise why it is kept. */
export async function neverStarted(ctx: JigCtx, w: StartedWorld, tid: string): Promise<string | undefined> {
  const dir = taskDir(ctx, tid);
  if (isFile(paths.join(dir, "commit-message.md"))) return "never started, but it holds a commit message, so its change may not have landed";
  w.roadmaps ??= await roadmapsRead(ctx);
  for (const [spec, id] of w.roadmaps.open) {
    if (spec !== "" && id === tid) return `never started, but its roadmap item in ${spec} is not checked`;
  }
  const md = paths.join(dir, "task.md");
  if (isFile(md)) {
    const t = readText(md);
    if (t === undefined) return "never started, but its task.md does not link to one readable spec";
    const link = specLink(t);
    if (link.kind === "conflict") return "never started, but its task.md does not link to one readable spec";
    const spec = link.kind === "spec" ? link.id : "";
    if (spec !== "" && !isFile(paths.join(ctx.root, ".ai", "specs", spec, "roadmap.md"))) return `never started, but its spec ${spec} is not in this checkout`;
    if (spec !== "" && w.roadmaps.unseen.has(spec)) return `never started, but the epic of its spec ${spec} is not here to read its roadmap from`;
  }
  const tmpl = taskBranchName(ctx, tid);
  if (tmpl === "") return "never started, but git.branch_template names no branch for it";
  if ((await resolveRef(ctx, tmpl)) !== "") return `never started, but its branch ${tmpl} exists`;
  if (w.forgeToken === "failed") return `never started, but the forge did not answer whether ${tmpl} had a pull request`;
  if (w.prs.some((r) => r[0] === tmpl && r.length > 1)) return `never started, but a pull request from ${tmpl} exists`;
  const src = readStateValue(ctx, tid, "triage_of") ?? "";
  if (src !== "" && validTaskId(src) && isFile(paths.join(taskDir(ctx, src), "state"))) return `triage of ${src}, kept while ${src} is here`;
  return undefined;
}
