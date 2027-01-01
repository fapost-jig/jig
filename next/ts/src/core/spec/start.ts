// `jig spec new <id>` and `jig spec resume <id>` (spec_new, spec_resume, _spec_cut_own_branch,
// _spec_switch_to_existing_branch in scripts/lib/spec.sh): a spec is created, or taken up again, on a branch of its
// own, `spec/<id>`, cut from the default branch on a clean tree.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { Forge } from "../forge/forge.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { revisionBump } from "../storage/revision.ts";
import { copyFile, createExclusive, exists, isDir, isFile, makeDir, makeDirs, move, removeEmptyDir, removeQuiet } from "../storage/spec.ts";
import { isSourceRoot } from "../storage/framework.ts";
import { branchNameOk, headBranch, isAncestor, mergeBase, sha } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { AI_DIR, baseBranch, epicBranch, epicOf, epicState, specsDir, validId } from "./project.ts";
import { pageDirty } from "../status/dirty.ts";
import { withEpicHint } from "./onepic.ts";

const INVALID = "(letters, digits, '.', '_', '-'; no leading dot or dash)";

/** `spec_template <file>`: the installed copy, else the framework checkout's. */
function template(ctx: JigCtx, name: string): string | undefined {
  const installed = paths.join(ctx.root, AI_DIR, "templates", "spec", name);
  if (isFile(installed)) return installed;
  const candidates: string[] = [];
  if (ctx.lib !== undefined) candidates.push(paths.dirname(paths.dirname(ctx.lib)));
  const source = ctx.env["JIG_SOURCE"] ?? "";
  if (source !== "") candidates.push(source);
  for (const c of candidates) {
    if (!isSourceRoot(c)) continue;
    const f = paths.join(c, "templates", "spec", name);
    return isFile(f) ? f : undefined;
  }
  return undefined;
}

/** `_spec_require_default_branch <cmd> <default>`. */
async function requireDefault(ctx: JigCtx, cmd: string, def: string): Promise<void> {
  const here = await headBranch(ctx);
  if (here === "") throw die(`${cmd}: HEAD is detached; switch to ${def} first`);
  if (here !== def) throw die(`${cmd}: switch to ${def} first; a spec starts, or resumes, from there`);
}

/** `_spec_refuse_dirty_tree <cmd>`: a tracked change refuses; an untracked file does not. */
export async function refuseDirty(ctx: JigCtx, cmd: string): Promise<void> {
  const r = await git(ctx, ctx.root, ["status", "--porcelain"]);
  const tracked = text(r.stdout)
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("??"));
  if (tracked.length > 0) {
    throw die(`${cmd}: uncommitted changes in the working tree; commit or stash them yourself, then run \`${cmd}\` again`);
  }
}

export async function refuseBranchTaken(ctx: JigCtx, branch: string, cmd: string): Promise<void> {
  if ((await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0) {
    throw die(`${cmd}: ${branch} exists already; switch to it and run again`);
  }
}

/** `_spec_cut_own_branch <id> <cmd> [<prefix>]`: a fresh `<prefix>/<id>` (`spec/<id>`) from HEAD; returns its name. */
export async function cutOwnBranch(ctx: JigCtx, id: string, cmd: string, prefix = "spec"): Promise<string> {
  const branch = `${prefix}/${id}`;
  if (!(await branchNameOk(ctx, branch))) throw die(`${cmd}: git rejects the branch name: ${branch}`);
  await refuseBranchTaken(ctx, branch, cmd);
  if ((await git(ctx, ctx.root, ["switch", "--quiet", "-c", branch])).code !== 0) {
    throw die(`${cmd}: could not switch to a new branch ${branch}`);
  }
  return branch;
}

/** `jig_record_changed`: the clone's revision rises; a counter that cannot be raised is a warning. */
export function raise(ctx: JigCtx, out: SpecOut): void {
  const raised = revisionBump(ctx.root, ctx.clock);
  pageDirty();
  if (raised.warning !== undefined) out.err(`jig: warning: ${raised.warning}\n`);
}

/** `spec_new <id>`. */
export async function specNew(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  if (args.length < 1) throw die("spec new: missing spec id (usage: jig spec new <id>)");
  if (args.length > 1) throw die(`spec new: unexpected argument: ${args[1] as string}`);
  const id = args[0] as string;
  if (!validId(id)) throw die(`spec new: invalid spec id: ${id} ${INVALID}`);
  const ctx = await init();
  const def = baseBranch(ctx);
  await requireDefault(ctx, "spec new", def);
  await refuseDirty(ctx, "spec new");
  const specTpl = template(ctx, "spec.md");
  if (specTpl === undefined) throw die("spec new: no template spec.md; run: jig upgrade");
  const roadmapTpl = template(ctx, "roadmap.md");
  if (roadmapTpl === undefined) throw die("spec new: no template roadmap.md; run: jig upgrade");
  const root = specsDir(ctx.root);
  const dir = paths.join(root, id);
  const rel = `${AI_DIR}/specs/${id}`;
  if (exists(dir)) throw die(`spec new: spec already exists: ${rel}`);
  if (!makeDirs(root)) throw die(`spec new: cannot create ${AI_DIR}/specs`);
  if (!makeDir(dir)) throw die(`spec new: spec already exists: ${rel}`);
  const specTmp = paths.join(dir, `spec.md.tmp.${process.pid}`);
  const roadmapTmp = paths.join(dir, `roadmap.md.tmp.${process.pid}`);
  if (!copyFile(specTpl, specTmp) || !copyFile(roadmapTpl, roadmapTmp)) {
    removeQuiet(specTmp);
    removeQuiet(roadmapTmp);
    removeEmptyDir(dir);
    throw die(`spec new: could not copy the templates into ${rel}`);
  }
  if (!createExclusive(paths.join(dir, "spec.md"))) {
    removeQuiet(specTmp);
    removeQuiet(roadmapTmp);
    throw die(`spec new: spec already exists: ${rel}`);
  }
  if (!move(specTmp, paths.join(dir, "spec.md"))) throw die(`spec new: could not write ${rel}/spec.md`);
  raise(ctx, out);
  out.out(`${rel}/spec.md\n`);
  if (!move(roadmapTmp, paths.join(dir, "roadmap.md"))) throw die(`spec new: could not write ${rel}/roadmap.md`);
  raise(ctx, out);
  out.out(`${rel}/roadmap.md\n`);
  const branch = await cutOwnBranch(ctx, id, "spec new");
  out.out(`switched to ${branch}\n`);
}

// --- resume ------------------------------------------------------------------------------------------------------

/** `jig_fetch_branches <who> <name>`: origin's copy of <name> refreshed as the clone's account, never waiting for a prompt; a failure is a warning. */
async function fetchBranch(ctx: JigCtx, who: string, name: string, out: SpecOut, quiet: boolean): Promise<void> {
  const forge = new Forge(ctx, { at: undefined }, (t) => {
    if (!quiet) out.err(t);
  });
  await forge.fetchBranches(who, [name]);
}

/** `jig_branch_worktree <branch>`: the worktree it is checked out in, "" for none, undefined when git cannot list them. */
async function branchWorktree(ctx: JigCtx, branch: string): Promise<string | undefined> {
  const r = await git(ctx, ctx.root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return undefined;
  let wt = "";
  for (const line of text(r.stdout).replace(/\n+$/, "").split("\n")) {
    if (line.startsWith("worktree ")) wt = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return wt;
  }
  return "";
}

const LEVELS = ["none", "commit", "push", "pr", "merge"];

/** `spec_ship_git`'s level for the merge decision, read as `$(spec_ship_git 2>/dev/null) || line=none`. */
export function shipLevel(ctx: JigCtx): { level: string; key: string } {
  const valid = (v: string): boolean => LEVELS.includes(v);
  if (cfg(ctx, ctx.keys, "autopilot.unattended", "false") === "true") {
    const ap = cfg(ctx, ctx.keys, "autopilot.git", "");
    if (ap !== "") return valid(ap) ? { level: ap, key: "autopilot.git" } : { level: "none", key: "agent.git" };
  }
  const v = cfg(ctx, ctx.keys, "agent.git", "none");
  return valid(v) ? { level: v, key: "agent.git" } : { level: "none", key: "agent.git" };
}

/**
 * `_spec_switch_to_existing_branch <id> <cmd> <default>`: switch to `spec/<id>` when it exists here or on origin,
 * brought up to date first; false, having changed nothing, when it exists nowhere.
 */
export async function switchToExisting(ctx: JigCtx, id: string, cmd: string, def: string, out: SpecOut): Promise<boolean> {
  const branch = `spec/${id}`;
  const rel = `${AI_DIR}/specs/${id}`;
  await fetchBranch(ctx, cmd, def, out, false);
  await fetchBranch(ctx, cmd, branch, out, true);
  let localSha = await sha(ctx, `refs/heads/${branch}`);
  const originSha = await sha(ctx, `refs/remotes/origin/${branch}`);
  if (localSha === "" && originSha === "") return false;

  const where = await branchWorktree(ctx, branch);
  if (where === undefined) {
    throw die(`${cmd}: git could not list this clone's worktrees, so ${branch} may be checked out in one; nothing was changed`);
  }
  if (where !== "") {
    throw die(`${cmd}: ${branch} is checked out in ${where}; work on the spec there, or switch that checkout to another branch and run again`);
  }

  let tip: string;
  if (localSha === "") tip = originSha;
  else if (originSha === "" || localSha === originSha) tip = localSha;
  else if (await isAncestor(ctx, localSha, originSha)) tip = originSha;
  else if (await isAncestor(ctx, originSha, localSha)) tip = localSha;
  else throw die(`${cmd}: ${branch} and origin/${branch} have diverged; merge origin/${branch} into ${branch}, then run again`);

  let baseName = `origin/${def}`;
  let baseSha = await sha(ctx, `refs/remotes/origin/${def}`);
  if (baseSha === "") {
    baseName = def;
    baseSha = await sha(ctx, `refs/heads/${def}`);
  }
  if (baseSha !== "" && tip !== baseSha && (await isAncestor(ctx, tip, baseSha))) {
    tip = baseSha;
    const short = text((await git(ctx, ctx.root, ["rev-parse", "--short", tip])).stdout).replace(/\n+$/, "");
    out.err(`${cmd}: ${branch} is all in ${baseName} already; moved it there (${short})\n`);
  }

  if (localSha === "") {
    if ((await git(ctx, ctx.root, ["branch", "--quiet", "--track", branch, `origin/${branch}`])).code !== 0) {
      throw die(`${cmd}: could not create ${branch} from origin/${branch}`);
    }
    localSha = originSha;
  }
  if (tip !== localSha) {
    const r = await git(ctx, ctx.root, ["update-ref", "-m", `jig ${cmd}: fast-forward`, `refs/heads/${branch}`, tip, localSha]);
    if (r.code !== 0) throw die(`${cmd}: could not fast-forward ${branch}`);
  }
  if ((await git(ctx, ctx.root, ["switch", "--quiet", branch])).code !== 0) throw die(`${cmd}: could not switch to ${branch}`);

  if (baseSha === "") return true;
  if (await isAncestor(ctx, baseSha, tip)) return true;
  const fork = await mergeBase(ctx, tip, baseSha);
  if (fork === "") return true;
  if ((await git(ctx, ctx.root, ["diff", "--quiet", fork, baseSha, "--", rel])).code === 0) return true;
  const { level, key } = shipLevel(ctx);
  if (level === "none") {
    out.err(`${cmd}: ${baseName} changed ${rel}/ after ${branch} was cut; ${key} is none in this clone, so merge it yourself: git merge ${baseName}\n`);
    return true;
  }
  if ((await git(ctx, ctx.root, ["merge", "--quiet", "--no-ff", "--no-commit", baseSha])).code !== 0) {
    const d = await git(ctx, ctx.root, ["diff", "--name-only", "--diff-filter=U"]);
    const files = text(d.stdout)
      .replace(/\n+$/, "")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => `  ${l}`)
      .join("\n");
    await git(ctx, ctx.root, ["merge", "--abort"]);
    if ((await git(ctx, ctx.root, ["switch", "--quiet", def])).code !== 0) {
      throw die(`${cmd}: ${branch} conflicts with ${baseName}, and switching back to ${def} failed`);
    }
    throw die(
      `${cmd}: ${branch} conflicts with ${baseName}; switched back to ${def}. Resolve it on the branch (git switch ${branch} && git merge ${baseName}), commit, then run again. Conflicting:\n${files === "" ? "  (git named no file)" : files}`,
    );
  }
  const c = await git(ctx, ctx.root, ["commit", "--quiet", "--no-edit", "-m", `Take ${baseName} into ${branch}`, "-m", `${baseName} changed ${rel}/ after ${branch} was cut.`]);
  if (c.code !== 0) {
    await git(ctx, ctx.root, ["merge", "--abort"]);
    await git(ctx, ctx.root, ["switch", "--quiet", def]);
    throw die(`${cmd}: could not commit the merge of ${baseName} into ${branch}; switched back to ${def}`);
  }
  out.err(`${cmd}: took ${baseName} into ${branch}: it changed ${rel}/ after the branch was cut\n`);
  return true;
}

/** `spec_resume <id>`. */
export async function specResume(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  if (args.length < 1) throw die("spec resume: missing spec id (usage: jig spec resume <id>)");
  if (args.length > 1) throw die(`spec resume: unexpected argument: ${args[1] as string}`);
  const id = args[0] as string;
  if (!validId(id)) throw die(`spec resume: invalid spec id: ${id}`);
  const ctx = await init();
  const dir = paths.join(specsDir(ctx.root), id);
  if (!isDir(dir)) throw die(await withEpicHint(ctx, id, `spec resume: no such spec: ${AI_DIR}/specs/${id}`));
  const roadmap = paths.join(dir, "roadmap.md");
  if (isFile(roadmap)) {
    const line = epicOf(roadmap);
    if (line !== "" && epicState(line) === "open") {
      const b = Buffer.from(epicBranch(line), "latin1").toString("utf8");
      throw die(`spec resume: ${AI_DIR}/specs/${id}/roadmap.md declares an open epic (${b}); edit it there instead — switch to ${b} first`);
    }
  }
  const def = baseBranch(ctx);
  let branch = `spec/${id}`;
  if ((await headBranch(ctx)) === branch) {
    out.out(`already on ${branch}\n`);
    return;
  }
  await requireDefault(ctx, "spec resume", def);
  await refuseDirty(ctx, "spec resume");
  if (!(await switchToExisting(ctx, id, "spec resume", def, out))) branch = await cutOwnBranch(ctx, id, "spec resume");
  out.out(`switched to ${branch}\n`);
}
