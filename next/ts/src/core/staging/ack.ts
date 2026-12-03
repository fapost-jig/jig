// `jig staging ack` (scripts/lib/staging.sh, cmd_staging): the person's side of the staging drift report
// (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged). It records the person's own commits that
// the report counts — on the staging branch, not in the base, held by no live task branch — as known, in this clone's
// `.ai/runtime/staging-acked`, so that `jig status` names only what is new; `--dry-run` lists them and writes nothing;
// `--expect <n>` refuses unless they are <n>, the count the reader was shown.
//
// Ported from common.sh: the `unowned-commit` records of `jig_staging_drift` (`_jig_staging_drift_refs`,
// `jig_staging_own`, `jig_staging_patch_ids`, `jig_staging_ack_file`). The rest of the drift report — the walk of the
// task branches, `unpromoted` and `conflicting` — is what `jig status` words, and the ack never reads it: it waits for
// the status port of the staging flow.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { appendText, isSymlink, makeDirs, physicalDir, readText } from "../storage/files.ts";
import { textLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { baseRef } from "../git/refs.ts";
import { cfg } from "../storage/config.ts";
import { revisionBump } from "../storage/revision.ts";
import { readStateValue } from "../storage/state-read.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { pageDirty } from "../status/dirty.ts";
import { taskBase } from "../task/current.ts";
import { worktreeHolds } from "../task/workspace.ts";
import { stagingInUse } from "./parked.ts";

export const STAGING_USAGE = "usage: jig staging ack [--dry-run] [--expect <n>]";

/** One commit the ack would acknowledge: `<sha><TAB><author-date><TAB><subject>` in bash. */
interface Own {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
}

/** What `cmd_staging` parsed: `help` printed the usage; otherwise an `ack`. */
export type StagingArgs = { readonly help: true } | { readonly help: false; readonly dry: boolean; readonly expect: string };

/** cmd_staging's argument parsing, before the project is required. */
export function parseStaging(args: readonly string[]): StagingArgs {
  const sub = args[0] ?? "";
  if (sub === "-h" || sub === "--help") return { help: true };
  if (sub === "") throw new JigError("usage", `staging: a subcommand is needed; ${STAGING_USAGE}`);
  if (sub !== "ack") throw new JigError("usage", `staging: unknown subcommand: ${sub}; ${STAGING_USAGE}`);
  let dry = false;
  let expect = "";
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--dry-run") dry = true;
    else if (a === "--expect") {
      if (i + 1 >= args.length) throw new JigError("usage", `staging ack: --expect needs a count; ${STAGING_USAGE}`);
      const v = args[i + 1] as string;
      if (!/^[0-9]+$/.test(v)) throw new JigError("usage", `staging ack: --expect takes a count, not '${v}'`);
      expect = v;
      i++;
    } else if (a === "-h" || a === "--help") return { help: true };
    else throw new JigError("usage", `staging ack: unexpected argument: ${a}; ${STAGING_USAGE}`);
  }
  return { help: false, dry, expect };
}

/**
 * `jig_staging_ack_file`: `.ai/runtime/staging-acked` of the checkout that owns the task workspaces, so a task worktree
 * and the main checkout read the same acknowledgements (as the forge cache).
 */
export async function stagingAckFile(ctx: JigCtx): Promise<string> {
  const link = paths.join(ctx.root, ".ai", "workspace", "tasks");
  if (isSymlink(link)) {
    const real = physicalDir(link);
    if (real !== undefined && (await worktreeHolds(ctx, real, ".ai/workspace/tasks"))) {
      return `${real.slice(0, -"/workspace/tasks".length)}/runtime/staging-acked`;
    }
  }
  return paths.join(ctx.root, ".ai", "runtime", "staging-acked");
}

/** `_staging_rows`: this checkout's live tasks (active or ready, with a branch) as `[id, branch, base]`. */
function liveRows(ctx: JigCtx): Array<readonly [string, string, string]> {
  const rows: Array<readonly [string, string, string]> = [];
  for (const id of taskIdsWithState(ctx)) {
    const status = readStateValue(ctx, id, "status") ?? "";
    if (status !== "active" && status !== "ready") continue;
    const branch = readStateValue(ctx, id, "branch") ?? "";
    if (branch === "") continue;
    rows.push([id, branch, taskBase(ctx, id)]);
  }
  return rows;
}

async function gitOut(ctx: JigCtx, args: readonly string[], input?: string): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, args, input === undefined ? undefined : { input });
  return r.code === 0 ? text(r.stdout) : undefined;
}

/**
 * `_jig_staging_drift_refs`, the part `jig_staging_own` reads: the refs of this checkout's task branches that the
 * template does not name, each excluded by its ref (the template's are excluded by glob).
 */
async function excludedRefs(ctx: JigCtx, rows: ReadonlyArray<readonly [string, string, string]>, pre: string, suf: string, staging: string, base: string): Promise<string[]> {
  const own = new Set(rows.filter((r) => r[0] !== "" && r[1] !== "").map((r) => r[1]));
  const out: string[] = [];
  const listing = (await gitOut(ctx, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])) ?? "";
  for (const ref of textLines(listing)) {
    if (ref === "") continue;
    let name: string;
    if (ref.startsWith("refs/heads/")) name = ref.slice(11);
    else if (ref.startsWith("refs/remotes/origin/")) name = ref.slice(20);
    else continue;
    if (name === staging || name === base || name === "HEAD") continue;
    const tmpl = pre !== "" && name.startsWith(pre) && name.length > pre.length + suf.length && (suf === "" || name.endsWith(suf));
    if (!tmpl && own.has(name)) out.push(ref);
  }
  return out;
}

/** `jig_staging_patch_ids`: `<patch-id> <sha>` lines for the commits, by content; a commit with no diff has none. */
async function patchIds(ctx: JigCtx, shas: readonly string[]): Promise<string> {
  const log = await git(ctx, ctx.root, ["log", "--no-walk=unsorted", "--stdin", "-p", "--no-color", "--no-ext-diff", "--format=commit %H"], { input: shas.map((s) => `${s}\n`).join("") });
  const r = await git(ctx, ctx.root, ["patch-id", "--stable"], { input: log.stdout });
  return r.code === 0 ? text(r.stdout) : "";
}

/**
 * `jig_staging_own <staging-tip> <base-sha> <exclude>...`: the commits of the staging tip, merges left out, that the base
 * and the excluded refs do not hold, that are this clone's person's and that the person has not acknowledged; newest first.
 */
async function ownCommits(ctx: JigCtx, stip: string, bsha: string, excl: readonly string[]): Promise<Own[]> {
  const ident = ((await gitOut(ctx, ["var", "GIT_AUTHOR_IDENT"])) ?? "").replace(/\n+$/, "");
  let name = "";
  let email = "";
  const lt = ident.indexOf(" <");
  if (lt >= 0 && ident.indexOf(">", lt) >= 0) {
    name = ident.slice(0, lt);
    const rest = ident.slice(lt + 2);
    email = rest.slice(0, rest.indexOf(">"));
  }
  if (email === "" && name === "") return [];
  const args = ["log", "--no-merges", "--no-color", "--format=%H\t%aE\t%aN\t%aI\t%s", stip, `^${bsha}`];
  if (excl.length > 0) args.push("--not", ...excl);
  const listing = await gitOut(ctx, args);
  if (listing === undefined) return [];
  const e = email.toLowerCase();
  const n = name.toLowerCase();
  let list: Own[] = [];
  for (const line of textLines(listing)) {
    const f = line.split("\t");
    if ((f[0] ?? "") === "") continue;
    if (!((e !== "" && (f[1] ?? "").toLowerCase() === e) || (n !== "" && (f[2] ?? "").toLowerCase() === n))) continue;
    // awk's `$5` onwards joined by spaces: a tab in a subject reads as a space.
    list.push({ sha: f[0] as string, date: f[3] ?? "", subject: f.slice(4).join(" ") });
  }
  if (list.length === 0) return [];
  const ackf = await stagingAckFile(ctx);
  const acked = readText(ackf) ?? "";
  if (acked !== "") {
    const ack = new Set<string>();
    for (const l of textLines(acked)) {
      const w = l.split(/[ \t]+/).filter((x) => x !== "");
      if (w[0] !== undefined) ack.add(w[0]);
      if (w[1] !== undefined) ack.add(w[1]);
    }
    const pid = new Map<string, string>();
    for (const l of textLines(await patchIds(ctx, list.map((o) => o.sha)))) {
      const w = l.split(/[ \t]+/).filter((x) => x !== "");
      if (w.length === 2) pid.set(w[1] as string, w[0] as string);
    }
    list = list.filter((o) => {
      const p = pid.get(o.sha);
      if (p !== undefined && ack.has(p)) return false;
      return !ack.has(o.sha);
    });
  }
  return list;
}

/** The person's own unacknowledged commits on the staging branch: jig_staging_drift's `unowned-commit` records, all of them. */
async function unownedCommits(ctx: JigCtx, staging: string): Promise<Own[]> {
  const stip = ((await gitOut(ctx, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${staging}^{commit}`])) ?? "").replace(/\n+$/, "");
  if (stip === "") return [];
  const dbase = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const bref = await baseRef(ctx, dbase);
  if (bref === "") return [];
  const bsha = ((await gitOut(ctx, ["rev-parse", "--verify", "--quiet", `${bref}^{commit}`])) ?? "").replace(/\n+$/, "");
  if (bsha === "") return [];
  const template = cfg(ctx, ctx.keys, "git.branch_template", "task/{id}");
  let pre = "";
  let suf = "";
  const at = template.indexOf("{id}");
  if (at >= 0) {
    pre = template.slice(0, at);
    suf = template.slice(at + 4);
  }
  const excl: string[] = [];
  if (pre !== "") excl.push(`--branches=${pre}*${suf}`, `--remotes=origin/${pre}*${suf}`);
  excl.push(...(await excludedRefs(ctx, liveRows(ctx), pre, suf, staging, dbase)));
  return ownCommits(ctx, stip, bsha, excl);
}

/** `cmd_staging ack`, after the arguments were read and the project required. */
export async function stagingAck(ctx: JigCtx, dry: boolean, expect: string, out: (t: string) => void, warn: (t: string) => void): Promise<void> {
  const staging = await stagingInUse(ctx);
  if (staging === undefined) throw new JigError("failed", "staging ack: this project is not on a sound staging flow (git.flow; jig doctor names what is wrong)");
  const shown = await unownedCommits(ctx, staging);
  const n = shown.length;
  if (expect !== "" && Number(expect) !== n) throw new JigError("failed", `staging ack: ${n} commit(s) of yours on ${staging} now, not ${expect}; read jig status again`);
  if (n === 0) {
    out(`staging: nothing of yours on ${staging} to acknowledge\n`);
    return;
  }
  if (dry) {
    for (const o of shown) out(`${o.sha.slice(0, 12)}  ${o.date.slice(0, 10)}  ${o.subject}\n`);
    out(`staging: ${n} commit(s) of yours on ${staging} would be acknowledged (jig staging ack)\n`);
    return;
  }
  const file = await stagingAckFile(ctx);
  makeDirs(paths.dirname(file));
  // By content, so a rebase or cherry-pick on the staging branch keeps the acknowledgement; by sha as well, for a
  // commit with no diff and no patch-id.
  const ids = await patchIds(ctx, shown.map((o) => o.sha));
  appendText(file, ids + shown.map((o) => `- ${o.sha}\n`).join(""));
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  if (raised.warning !== undefined) warn(`jig: warning: ${raised.warning}\n`);
  out(`staging: ${n} commit(s) of yours on ${staging} acknowledged; jig status names only new ones\n`);
}
