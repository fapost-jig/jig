// Where a task's work stands on the remote (scripts/lib/housekeeping.sh: `_hk_remote_state`, `_hk_forge_state`,
// `_hk_ancestry_state`, `_hk_own_work`, `_hk_reflog`, `_hk_base_reflog_init`, `_hk_resolve_ref`, `_hk_released`,
// `_hk_unknown_reason`; and `jig_branch_in_base` of common.sh). Derived on every run, never written into a task's
// state (ADR-0005): the forge's pull request first, then git's ancestry, and every uncertainty is `unknown`.

import type { Ctx } from "../context.ts";
import { git, text } from "../exec.ts";
import { baseRef } from "../git/read.ts";

type GitCtx = Pick<Ctx, "root" | "exec">;

/** One pull request of the run's list: `<head> <base> <state> <head-commit> <url> [<merge-status>]`. */
export type PrRow = readonly string[];

/** `_HK_PR_STATE_AWK`'s `prstate`: a forge's word for a pull request's state as open, merged or closed; "" otherwise. */
export function prState(s: string): string {
  const w = s.toLowerCase();
  if (w === "opened") return "open";
  if (w === "locked") return "closed";
  if (w === "open" || w === "merged" || w === "closed") return w;
  return "";
}

async function gitOk(ctx: GitCtx, args: readonly string[]): Promise<boolean> {
  return (await git(ctx, ctx.root, args)).code === 0;
}

async function gitOut(ctx: GitCtx, args: readonly string[]): Promise<{ code: number; out: string }> {
  const r = await git(ctx, ctx.root, args);
  return { code: r.code, out: text(r.stdout) };
}

/** `git merge-base --is-ancestor <a> <b>`. */
export function isAncestor(ctx: GitCtx, a: string, b: string): Promise<boolean> {
  return gitOk(ctx, ["merge-base", "--is-ancestor", a, b]);
}

/** `cat-file -e <sha>^{commit}`: the commit exists (the all-zero id does not pass, unlike `rev-parse --verify`). */
export function commitExists(ctx: GitCtx, sha: string): Promise<boolean> {
  return gitOk(ctx, ["cat-file", "-e", `${sha}^{commit}`]);
}

/** `_hk_resolve_ref <name>`: the first of refs/heads/<name> and refs/remotes/origin/<name> that resolves; "" otherwise. */
export async function resolveRef(ctx: GitCtx, name: string): Promise<string> {
  if (name === "") return "";
  if (await gitOk(ctx, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return `refs/heads/${name}`;
  if (await gitOk(ctx, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`])) return `refs/remotes/origin/${name}`;
  return "";
}

/** `_hk_reflog <ref>`: `[epoch, sha]` for every reflog entry of <ref>, newest first. */
export async function reflog(ctx: GitCtx, ref: string): Promise<Array<readonly [string, string]>> {
  const r = await gitOut(ctx, ["reflog", "show", "--format=%gd %H", "--date=unix", ref]);
  const out: Array<readonly [string, string]> = [];
  for (const line of r.out.split("\n")) {
    const m = /^.*@\{([0-9]+)\} ([0-9a-f]+)$/.exec(line);
    if (m !== null) out.push([m[1] as string, m[2] as string]);
  }
  return out;
}

/** One line of `_HK_BASE_LOG`: the base, the ref, the time and the commit. */
export interface BaseLogEntry {
  readonly base: string;
  readonly ref: string;
  readonly t: string;
  readonly sha: string;
}

/** `_hk_base_reflog_init`: the reflogs of every distinct base's local and remote-tracking ref, read once per run. */
export async function baseReflog(ctx: GitCtx, bases: readonly string[]): Promise<BaseLogEntry[]> {
  const uniq = [...new Set(bases.filter((b) => b !== ""))].sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b))));
  const out: BaseLogEntry[] = [];
  for (const base of uniq) {
    for (const ref of [`refs/heads/${base}`, `refs/remotes/origin/${base}`]) {
      for (const [t, sha] of await reflog(ctx, ref)) out.push({ base, ref, t, sha });
    }
  }
  return out;
}

/** awk's comparison of two fields: numeric when both look like numbers, as strings otherwise. */
function awkLe(a: string, b: string): boolean {
  const num = /^[ \t]*[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?[ \t]*$/;
  if (num.test(a) && num.test(b)) return Number(a) <= Number(b);
  return a <= b;
}

/** `_hk_own_work <tip> <fork> <base>`: own, none or nolog — whether the branch holds a commit of its own (ADR-0032). */
export async function ownWork(ctx: GitCtx, baseLog: readonly BaseLogEntry[], tip: string, fork: string, base: string): Promise<"own" | "none" | "nolog"> {
  const lines = baseLog.filter((e) => e.base === base);
  const log = await reflog(ctx, tip);
  if (log.length === 0 || lines.length === 0) return "nolog";
  let undecided = false;
  for (const [t, p] of log) {
    if (p === "") continue;
    if (p === fork) continue;
    if (await isAncestor(ctx, p, fork)) continue;
    if (!(await isAncestor(ctx, p, tip))) continue;
    const seen = new Set<string>();
    const bases: string[] = [];
    for (const e of lines) {
      if (awkLe(e.t, t) && !seen.has(e.ref)) {
        seen.add(e.ref);
        bases.push(e.sha);
      }
    }
    if (bases.length === 0) {
      undecided = true;
      continue;
    }
    let foreign = false;
    for (const b of bases) {
      if (await isAncestor(ctx, p, b)) {
        foreign = true;
        break;
      }
    }
    if (!foreign) return "own";
  }
  return undecided ? "nolog" : "none";
}

/**
 * How both sides of a patch-id comparison are printed. `patch-id` takes in the `index` line of a binary file, and git picks the
 * length of an abbreviated hash anew in each process: without `--full-index` one change can have two ids.
 */
const PATCH = ["--full-index", "--no-color", "--no-ext-diff"];

/** How many base commits one `git log -p` prints: it bounds what is held in memory, and a squash found ends the search. */
const PATCH_BATCH = 100;

/** The patch-ids of what git printed, one for each change with a diff. */
async function patchIds(ctx: GitCtx, printed: Buffer): Promise<string[]> {
  const p = await ctx.exec("git", ["patch-id", "--stable"], { input: printed, cwd: ctx.root });
  return text(p.stdout)
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => l.split(" ")[0] as string);
}

/** Whether a commit of <range> carries the change <id>. A merge is not asked: its combined diff is never a branch's own. */
async function patchInRange(ctx: GitCtx, id: string, range: string): Promise<boolean> {
  const list = await gitOut(ctx, ["rev-list", "--no-merges", range]);
  const shas = list.out.split("\n").filter((l) => l !== "");
  for (let i = 0; i < shas.length; i += PATCH_BATCH) {
    const input = shas.slice(i, i + PATCH_BATCH).map((sha) => `${sha}\n`).join("");
    const log = await git(ctx, ctx.root, ["log", "--no-walk=unsorted", "--stdin", "-p", ...PATCH, "--format=commit %H"], { input });
    if ((await patchIds(ctx, log.stdout)).includes(id)) return true;
  }
  return false;
}

/** `jig_branch_in_base <tip> <base>`: the branch's work is in <base> — ancestry, a squash by patch-id, or a rebase. */
export async function branchInBase(ctx: GitCtx, tip: string, base: string): Promise<boolean> {
  if (tip === "" || base === "") return false;
  if (await isAncestor(ctx, tip, base)) return true;
  const mbr = await gitOut(ctx, ["merge-base", base, tip]);
  const mb = mbr.code === 0 ? mbr.out.split("\n")[0] ?? "" : "";
  if (mb === "") return false;
  const combined = (await patchIds(ctx, (await git(ctx, ctx.root, ["diff", ...PATCH, mb, tip])).stdout))[0] ?? "";
  if (combined !== "" && (await patchInRange(ctx, combined, `${mb}..${base}`))) return true;
  const ch = await gitOut(ctx, ["cherry", base, tip]);
  const cherry = ch.code === 0 ? ch.out.replace(/\n+$/, "") : "";
  if (cherry === "" || cherry.startsWith("+") || cherry.includes("\n+")) return false;
  return true;
}

/** What the run knows to judge a task's remote state by. */
export interface RemoteWorld {
  readonly defaultBase: string;
  /** github, gitlab or none, after the forge answered (none when it failed). */
  readonly forgeKind: string;
  readonly prs: readonly PrRow[];
  /** The staging branch on a sound staging flow, "" otherwise. */
  readonly stagingBranch: string;
  readonly baseLog: readonly BaseLogEntry[];
}

/** `_hk_forge_state <branch> <base>`: merged|open|closed, `wrong-base <other>`, or "" to fall through to ancestry. */
export function forgeState(w: RemoteWorld, branch: string, base: string): string {
  if (w.forgeKind === "none" || w.prs.length === 0) return "";
  const st = w.stagingBranch;
  let staged = "";
  let seenSt = false;
  let other = "";
  for (const r of w.prs) {
    const h = r[0] ?? "";
    const b = r[1] ?? "";
    const s = prState(r[2] ?? "");
    if (h !== branch) continue;
    if (b === base) return s;
    if (st !== "" && b === st && !seenSt) {
      seenSt = true;
      if (s === "open" || s === "closed") staged = s;
    }
    if (other === "" && (st === "" || b !== st) && s === "merged") other = b;
  }
  if (staged !== "") return staged;
  if (other !== "") return `wrong-base ${other}`;
  return "";
}

/** `_hk_ancestry_state <branch> <base_commit> <base>`: merged or unknown. */
export async function ancestryState(ctx: GitCtx, w: RemoteWorld, branch: string, baseCommit: string, baseName: string): Promise<"merged" | "unknown"> {
  const name = baseName === "" ? w.defaultBase : baseName;
  if (branch === name) return "unknown";
  const base = await baseRef(ctx, name);
  if (base === "") return "unknown";
  const tip = await resolveRef(ctx, branch);
  if (tip === "") return "unknown";
  if (baseCommit !== "" && (await commitExists(ctx, baseCommit))) {
    const r = await gitOut(ctx, ["rev-list", "-n", "1", `${baseCommit}..${tip}`]);
    if ((r.code === 0 ? r.out : "").replace(/\n+$/, "") === "") return "unknown";
    if ((await ownWork(ctx, w.baseLog, tip, baseCommit, name)) !== "own") return "unknown";
  }
  return (await branchInBase(ctx, tip, base)) ? "merged" : "unknown";
}

export interface RemoteState {
  readonly state: "merged" | "open" | "closed" | "unknown";
  /** The tier that decided it: forge, ancestry or none. */
  readonly via: "forge" | "ancestry" | "none";
  /** With `unknown` only: the branch the work was merged into instead of the base (wrong-base, ADR-0039). */
  readonly landed: string;
}

/** `_hk_remote_state <branch> <base_commit> <base>`. */
export async function remoteState(ctx: GitCtx, w: RemoteWorld, branch: string, baseCommit: string, base0: string): Promise<RemoteState> {
  if (branch === "" || branch === "detached") return { state: "unknown", via: "none", landed: "" };
  const base = base0 === "" ? w.defaultBase : base0;
  const f = forgeState(w, branch, base);
  if (f.startsWith("wrong-base ")) return { state: "unknown", via: "forge", landed: f.slice("wrong-base ".length) };
  if (f !== "") return { state: f as RemoteState["state"], via: "forge", landed: "" };
  if ((await ancestryState(ctx, w, branch, baseCommit, base)) === "merged") return { state: "merged", via: "ancestry", landed: "" };
  const def = w.defaultBase;
  if (baseCommit !== "" && base !== def && (await baseRef(ctx, base)) !== "" && (await ancestryState(ctx, w, branch, baseCommit, def)) === "merged") {
    return { state: "unknown", via: "ancestry", landed: def };
  }
  return { state: "unknown", via: "none", landed: "" };
}

/** `_hk_released <branch> <base_commit> <base>`: whether work merged into <base> has also reached the default branch. */
export async function released(ctx: GitCtx, w: RemoteWorld, branch: string, baseCommit: string, base: string): Promise<boolean> {
  const def = w.defaultBase;
  if (base === def) return true;
  if (w.forgeKind !== "none" && w.prs.some((r) => r[0] === base && r[1] === def && (r[2] ?? "").toLowerCase() === "merged")) return true;
  return (await ancestryState(ctx, w, branch, baseCommit, def)) === "merged";
}

/** `_hk_unknown_reason <branch> <base_commit> <base>`: why a consolidated task's remote state came out unknown. */
export async function unknownReason(ctx: GitCtx, w: RemoteWorld, branch: string, baseCommit: string, base0: string): Promise<string> {
  const base = base0 === "" ? w.defaultBase : base0;
  if (branch === "") return "never started, so there is no branch to check";
  if (branch === "detached") return "recorded on a detached HEAD, so there is no branch to check";
  if (branch === base) return `worked on ${base} directly, which leaves no trace of landing`;
  const tip = await resolveRef(ctx, branch);
  if (tip === "") return `its branch ${branch} no longer exists`;
  if (baseCommit !== "" && (await commitExists(ctx, baseCommit))) {
    const r = await gitOut(ctx, ["rev-list", "-n", "1", `${baseCommit}..${tip}`]);
    if ((r.code === 0 ? r.out : "").replace(/\n+$/, "") === "") return "its branch has no commits since the task started";
  }
  if (baseCommit !== "" && (await commitExists(ctx, baseCommit))) {
    const own = await ownWork(ctx, w.baseLog, tip, baseCommit, base);
    if (own === "none") return `its branch has no commits of its own (only commits ${base} already had)`;
    if (own === "nolog") return `no reflog for its branch, so its own commits cannot be told from ${base}'s`;
  }
  return `no sign that its branch landed on ${base}`;
}
