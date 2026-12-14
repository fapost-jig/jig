// The worktrees the last housekeeping run kept, as what `jig status` says of them: the reason housekeeping logged, the step that
// helps for that reason, and one item for many tasks kept for one reason instead of one each. What housekeeping keeps and why
// is worktree.ts's; this reads its log (flagged.ts) and words it.

import type { JigCtx } from "../context.ts";
import { keptNow } from "../housekeeping/flagged.ts";
import type { KeptRecord } from "../housekeeping/flagged.ts";
import { worktreeRoot } from "../housekeeping/worktree.ts";
import type { HoldsCause } from "../housekeeping/worktree.ts";
import { paths } from "../os/paths.ts";
import { physicalDir } from "../storage/status.ts";
import { validTaskId } from "../storage/state-read.ts";
import { stateGet } from "../task/read.ts";
import type { Item } from "./attention.ts";

/** What `--json` carries of a kept worktree, beside the item's own words (schemas/json.md). */
export interface KeptInfo {
  readonly reason: string | null;
  readonly cause: string | null;
  readonly worktrees: ReadonlyArray<{
    readonly task: string;
    readonly path: string | null;
    readonly ignored: string | null;
    readonly holds: string | null;
    readonly said: string | null;
  }>;
}

/** Where a kept worktree stands: this checkout itself, one Jig made under `git.worktree_root`, or one it did not make. */
type Place = "checkout" | "ours" | "foreign" | "";

interface Entry {
  readonly id: string;
  readonly rec: KeptRecord | undefined;
}

/** The tasks kept for one reason (and cause, and place, archived or not), in the order the log names them. */
export interface KeptGroup {
  readonly reason: string;
  readonly cause: string;
  readonly place: Place;
  /** The tasks are archived: housekeeping looked at their worktrees once, as it archived them, and does not again. */
  readonly archived: boolean;
  readonly entries: readonly Entry[];
}

const physical = (p: string): string => physicalDir(p) ?? p;

function placeOf(ctx: JigCtx, rec: KeptRecord | undefined): Place {
  // A folder git let go of, and a reason this jig does not know, promise nothing of the next run.
  if (rec === undefined || rec.path === "" || rec.reason === "leftover" || !Object.hasOwn(WORDS, rec.reason)) return "";
  const p = physical(rec.path);
  if (paths.same(p, physical(ctx.root))) return "checkout";
  return paths.inside(physical(worktreeRoot(ctx)), p) ? "ours" : "foreign";
}

/** The kept worktrees of the last run that this disk does not disprove, grouped by reason, cause, place and whether the task is archived, in order of first appearance. */
export function keptGroups(ctx: JigCtx): KeptGroup[] {
  const groups: Array<{ reason: string; cause: string; place: Place; archived: boolean; entries: Entry[] }> = [];
  for (const { id, record } of keptNow(ctx)) {
    if (id === "") continue;
    const reason = record?.reason ?? "";
    const cause = reason === "nested-repository" ? (record?.cause ?? "") : "";
    const place = placeOf(ctx, record);
    const archived = place !== "" && validTaskId(id) && stateGet(ctx, id, "status") === "archived";
    const g = groups.find((x) => x.reason === reason && x.cause === cause && x.place === place && x.archived === archived);
    if (g === undefined) groups.push({ reason, cause, place, archived, entries: [{ id, rec: record }] });
    else g.entries.push({ id, rec: record });
  }
  return groups;
}

/** The worktree's path relative to the project root; absolute when it is on another drive. */
const relative = (ctx: JigCtx, path: string): string => paths.relative(physical(ctx.root), physical(path));

/** A path as one word of a command, quoted when a shell would read anything in it. */
const inCommand = (w: string): string => (/^[A-Za-z0-9_@%+:,./~-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`);

/** What a step names: the worktree as a command takes it, the repository in it, and the ignored folder that one lies in. */
interface Named {
  readonly worktree: string;
  readonly repo: string;
  readonly folder: string;
}

/** The words of one reason: the end of "A worktree was kept: it ...", and the step that helps. */
interface Words {
  readonly clause: string;
  readonly step: (n: Named) => string;
}

const orDelete = (n: Named): string => `or delete ${n.folder} if you need nothing from it.`;
const NOWHERE_ELSE = "has work that is nowhere else in an ignored folder";

/** The reasons housekeeping logs (worktree.ts). `nested-repository` without a cause this jig knows is in `wordsOf`. */
const WORDS: Readonly<Record<string, Words>> = {
  "own-workspace": {
    clause: "holds task notes of its own",
    step: () => "Move the task folders you still need from .ai/workspace/tasks/ there into .ai/workspace/tasks/ of this checkout, and delete the rest.",
  },
  "uncommitted-changes": {
    clause: "has uncommitted changes",
    step: () => "Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere.",
  },
  locked: { clause: "is locked", step: (n) => `When no session works in it any more, run git worktree unlock ${n.worktree}.` },
  "ignored-unknown": {
    clause: "has ignored files git would not list",
    step: (n) => `Run git -C ${n.worktree} status --ignored and settle the error it prints.`,
  },
  "nested-repository": { clause: "has a git repository in an ignored folder", step: () => "Run jig housekeeping: it names the repository and the step." },
  leftover: {
    clause: "",
    step: (n) => `Take out what you need, then delete the folder ${n.worktree} yourself: housekeeping does not come back to it.`,
  },
  "git-refused": {
    clause: "could not be removed by git",
    step: (n) => `Settle what git names. When you need nothing from it: git worktree remove --force ${n.worktree}.`,
  },
};

/** The same for the causes of a nested repository. */
const CAUSES: Readonly<Record<Exclude<HoldsCause, "">, Words>> = {
  unreadable: { clause: "has a repository git cannot read in an ignored folder", step: (n) => `Take out what you need from ${n.folder}, then delete that folder.` },
  uncommitted: { clause: NOWHERE_ELSE, step: (n) => `Commit and push it from ${n.repo}, ${orDelete(n)}` },
  "no-remote": { clause: NOWHERE_ELSE, step: (n) => `Give ${n.repo} a remote and push every branch to it, ${orDelete(n)}` },
  unpushed: { clause: NOWHERE_ELSE, step: (n) => `Push every branch of ${n.repo} and drop the stashes you do not need, ${orDelete(n)}` },
};

/** The words of a group; undefined for a reason the log does not name or this jig does not know. */
function wordsOf(g: KeptGroup): Words | undefined {
  if (Object.hasOwn(CAUSES, g.cause)) return CAUSES[g.cause as Exclude<HoldsCause, "">];
  return Object.hasOwn(WORDS, g.reason) ? WORDS[g.reason] : undefined;
}

function titleOf(g: KeptGroup): string {
  const n = g.entries.length;
  if (g.place === "checkout" && g.reason === "uncommitted-changes") return "This checkout was kept as it is: it has uncommitted changes on a finished task's branch";
  if (g.reason === "leftover") return n === 1 ? "A worktree is gone from git, but files remain in its folder" : `${n} worktrees are gone from git, but files remain in their folders`;
  const clause = wordsOf(g)?.clause ?? "";
  if (clause === "") return n === 1 ? "A worktree was kept" : `${n} worktrees were kept`;
  return n === 1 ? `A worktree was kept: it ${clause}` : `${n} worktrees were kept: each ${clause}`;
}

/** The ignored folder the repositories of `g` lie in, with its closing slash, when all of them name the same one. */
function folderOf(g: KeptGroup): string {
  const first = g.entries[0]?.rec?.ignored ?? "";
  return first !== "" && g.entries.every((e) => e.rec?.ignored === first) ? `${first}/` : "the ignored folder named beside it";
}

/** The step that helps, then what housekeeping does after it. The commands name the worktree whole, so they run from anywhere. */
function todoOf(g: KeptGroup): string {
  const words = wordsOf(g);
  if (words === undefined) return "Run jig housekeeping --verbose: it names the reason.";
  const many = g.entries.length > 1;
  const rec = g.entries[0]?.rec;
  const worktree = many || rec === undefined || rec.path === "" ? "<worktree>" : inCommand(rec.path);
  const repo = many || rec === undefined || rec.holds === "" ? "the repository named beside it" : rec.holds;
  let step = words.step({ worktree, repo, folder: folderOf(g) });
  // A log that names no cause (jig 0.51.2): the next run does, unless the task is archived and no run comes.
  if (words === WORDS["nested-repository"]) {
    if (!g.archived) return step;
    step = "Look for a git repository in its ignored folders and take out what you need.";
  }
  let after = "";
  if (g.archived) after = g.reason === "git-refused" ? " Housekeeping does not come back to it." : ` Housekeeping does not come back to it: remove the worktree yourself then, git worktree remove ${worktree}.`;
  else if (g.place === "ours") after = ` The next housekeeping then removes the ${many ? "worktrees" : "worktree"}, or names what else keeps it.`;
  else if (g.place === "foreign") after = " The next housekeeping then settles the task; a worktree Jig did not make is never removed.";
  else if (g.place === "checkout") after = " The next housekeeping then settles the task.";
  return `${many ? "In each: " : ""}${step}${after}`;
}

/** What housekeeping found in a worktree, in a few words: what holds it, and what git said. */
function factOf(rec: KeptRecord): string {
  const parts: string[] = [];
  if (rec.holds !== "") parts.push(rec.cause !== "" && rec.ignored !== "" ? `${rec.holds} in the ignored ${rec.ignored}/` : rec.holds);
  if (rec.said !== "") parts.push(rec.reason === "locked" ? rec.said : `git said: ${rec.said}`);
  return parts.join(", ");
}

/** `<w>: <fact>`, whichever parts there are. */
function located(ctx: JigCtx, rec: KeptRecord | undefined): string {
  if (rec === undefined || rec.path === "") return "";
  const w = relative(ctx, rec.path);
  const fact = factOf(rec);
  return fact === "" ? w : `${w}: ${fact}`;
}

function detailOf(ctx: JigCtx, g: KeptGroup, hkNote: string): string {
  if (g.entries.length === 1) return [located(ctx, g.entries[0]?.rec), hkNote].filter((p) => p !== "").join("; ");
  const shown = g.entries.slice(0, 5).map((e) => {
    const at = located(ctx, e.rec);
    return at === "" ? e.id : `${e.id} (${at})`;
  });
  let s = shown.join(", ");
  if (g.entries.length > 5) s += ` and ${g.entries.length - 5} more (jig status --json lists them all)`;
  return hkNote === "" ? s : `${s}; ${hkNote}`;
}

function infoOf(g: KeptGroup): KeptInfo {
  const some = (v: string | undefined): string | null => (v === undefined || v === "" ? null : v);
  return {
    reason: some(g.reason),
    cause: some(g.cause),
    worktrees: g.entries.map((e) => ({ task: e.id, path: some(e.rec?.path), ignored: some(e.rec?.ignored), holds: some(e.rec?.holds), said: some(e.rec?.said) })),
  };
}

/** The attention items for the kept worktrees: a task's own `worktree-kept`, or one `worktrees-kept` for two or more. */
export function keptItems(ctx: JigCtx, hkNote: string): Item[] {
  return keptGroups(ctx).map((g) => {
    const ids = g.entries.map((e) => e.id);
    const one = ids.length === 1;
    return {
      kind: one ? "worktree-kept" : "worktrees-kept",
      stype: one ? "task" : "project",
      sid: one ? (ids[0] as string) : "",
      tasks: ids.join(" "),
      title: titleOf(g),
      detail: detailOf(ctx, g, hkNote),
      todo: todoOf(g),
      url: "",
      extra: "",
      kept: infoOf(g),
    };
  });
}

/** The lines `jig status` prints under its count of kept worktrees: for each group, its title and ids, then its step. */
export function keptLines(ctx: JigCtx): string[] {
  const out: string[] = [];
  for (const g of keptGroups(ctx)) {
    const ids = g.entries.map((e) => e.id);
    const named = ids.length > 5 ? `${ids.slice(0, 5).join(", ")} and ${ids.length - 5} more` : ids.join(", ");
    out.push(`  ${titleOf(g)} (${named})`, `    ${todoOf(g)}`);
  }
  return out;
}
