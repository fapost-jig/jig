// What "prepare for prod" asks of git about a task branch (scripts/lib/common.sh: `jig_staging_branch_problems`,
// `jig_merge_conflicts`, `jig_on_ci_runner`; scripts/lib/promote.sh: `_promote_untested_count`;
// adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone). Every question goes through `ctx.exec`; the one
// write is the temporary worktree `mergeConflicts` makes and removes.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { stagingWithin } from "../git/carries.ts";
import { baseRef } from "../git/refs.ts";
import { bashTempDir } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { validTaskId } from "../storage/state-read.ts";
import { makeTempDirQuietly, removeTreeQuietly } from "../storage/taskwrite.ts";

function lines(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}

async function out(ctx: JigCtx, args: readonly string[]): Promise<{ ok: boolean; text: string }> {
  const r = await git(ctx, ctx.root, args);
  return { ok: r.code === 0, text: r.code === 0 ? text(r.stdout) : "" };
}

async function commitOf(ctx: JigCtx, ref: string): Promise<string> {
  const r = await out(ctx, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.ok ? chomp(r.text) : "";
}

/** `git merge-base --is-ancestor <a> <b>`. */
export async function ancestor(ctx: JigCtx, a: string, b: string): Promise<boolean> {
  return (await git(ctx, ctx.root, ["merge-base", "--is-ancestor", a, b])).code === 0;
}

/** `git rev-parse --short <ref>`, "" when it names nothing. */
export async function short(ctx: JigCtx, ref: string): Promise<string> {
  const r = await out(ctx, ["rev-parse", "--short", ref]);
  return chomp(r.text);
}

/** The case pattern `"$prefix"*"$suffix"`. */
function fits(name: string, prefix: string, suffix: string): boolean {
  return name.length >= prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix);
}

/** `jig_on_ci_runner`: CI is set, and is not `0` or `false`. */
export function onCiRunner(env: Readonly<Record<string, string | undefined>>): boolean {
  const v = env["CI"] ?? "";
  return !["", "0", "false", "False", "FALSE"].includes(v);
}

/**
 * `jig_staging_branch_problems <branch> <tip> <base> <staging> [<depth>] [<via>]`: whether the line of <branch> up to
 * <tip> is a clean task branch in the staging flow. Tagged lines, none when it is clean: `bad\t<text>`, and
 * `dep\t<dep-branch>\t<merge-sha>` for a clean branch of another task the line carries. What an epic of <epics> (the tips
 * of those the branch finishes) has is the branch's own, but for staging's own commits, looked for in all of it.
 */
export async function stagingBranchProblems(ctx: JigCtx, branch: string, tip: string, base: string, staging: string, depth = 0, via = "", epics: readonly string[] = []): Promise<string[]> {
  const res: string[] = [];
  const bref = await baseRef(ctx, base);
  if (bref === "" || tip === "") return res;
  const baseSha = await commitOf(ctx, bref);
  if (baseSha === "") return res;
  const sSha = await commitOf(ctx, `refs/remotes/origin/${staging}`);
  const fp = lines((await out(ctx, ["rev-list", "--first-parent", "--parents", tip, `^${baseSha}`])).text);
  if (fp.length === 0) return res;
  const sfp = sSha === "" ? [] : lines((await out(ctx, ["rev-list", "--first-parent", sSha, `^${baseSha}`])).text);
  const sfpSet = new Set(sfp);
  if (epics.length > 0) {
    const within = await stagingWithin(ctx, [tip], baseSha, sfpSet);
    if (within.length > 0) {
      for (const w of within) res.push(w.merge === "-" ? `bad\t${branch} is cut from ${staging} (${await short(ctx, w.commit)})` : `bad\ta merge of ${staging} (${await short(ctx, w.merge)})`);
      return res;
    }
  }
  const ofEpic = async (c: string): Promise<boolean> => {
    for (const e of epics) if (await ancestor(ctx, c, e)) return true;
    return false;
  };
  let template = cfg(ctx, ctx.keys, "git.branch_template", "task/{id}");
  if (!template.includes("{id}")) template = "task/{id}";
  const prefix = template.slice(0, template.indexOf("{id}"));
  const suffix = template.slice(template.indexOf("{id}") + 4);
  // The tips of origin's other branches (R, the last one standing per commit) and of other tasks' branches (T, the first).
  const r = new Map<string, string>();
  const tk = new Map<string, string>();
  if (depth > 0) {
    for (const l of lines((await out(ctx, ["for-each-ref", "--format=%(refname:strip=3)\t%(objectname)", "refs/remotes/origin"])).text)) {
      const [name = "", one = ""] = l.split("\t");
      if (name === "HEAD" || name === base || name === staging || fits(name, prefix, suffix)) continue;
      r.set(one, name);
    }
  }
  for (const l of lines((await out(ctx, ["for-each-ref", "--format=%(refname)\t%(objectname)", "refs/heads", "refs/remotes/origin"])).text)) {
    let [name = "", one = ""] = l.split("\t");
    if (name.startsWith("refs/heads/")) name = name.slice(11);
    else if (name.startsWith("refs/remotes/origin/")) name = name.slice(20);
    else continue;
    if (name === branch || !fits(name, prefix, suffix) || one === tip) continue;
    if (!tk.has(one)) tk.set(one, name);
  }
  // Cut from staging, or from another branch: one pass over the line.
  const found: [string, string, string][] = [];
  const seen = new Set<string>();
  let st = false;
  for (const l of fp) {
    const c = l.split(" ")[0] as string;
    if (!st && sfpSet.has(c)) {
      st = true;
      found.push(["staging", c, ""]);
    }
    const rn = r.get(c);
    if (rn !== undefined && !seen.has(rn)) {
      seen.add(rn);
      found.push(["other", rn, ""]);
    }
    const tn = tk.get(c);
    if (tn !== undefined && !seen.has(tn)) {
      seen.add(tn);
      found.push(["task", tn, c]);
    }
  }
  const bads = (sub: readonly string[]): string[] => sub.filter((s) => s.split("\t")[0] === "bad");
  for (const [one, c, p] of found) {
    if (one === "task" && (await ofEpic(p))) continue;
    if (one === "staging") res.push(`bad\t${branch} is cut from ${staging} (${await short(ctx, c)})`);
    else if (one === "other") res.push(`bad\t${branch} is cut from ${c}`);
    else {
      if (depth >= 5) {
        res.push(`bad\t${branch} is cut from ${c}, whose own line goes deeper than can be judged`);
        continue;
      }
      const sub = await stagingBranchProblems(ctx, c, p, base, staging, depth + 1, via !== "" ? via : p);
      if (bads(sub).length > 0) {
        res.push(...bads(sub), `bad\t${branch} is cut from ${c}, which carries the above`);
      } else {
        res.push(...sub, `dep\t${c}\t${via !== "" ? via : p}`);
      }
    }
  }
  // Each merge on the line, by what it brought in.
  for (const l of fp) {
    const parts = l.split(" ").filter((w) => w !== "");
    if (parts.length <= 2) continue;
    const c = parts[0] as string;
    const sh = await short(ctx, c);
    for (const p of parts.slice(2)) {
      if ((await ancestor(ctx, p, baseSha)) || (await ofEpic(p))) continue;
      if (sfp.length > 0 && sfpSet.has(p)) {
        res.push(`bad\ta merge of ${staging} into ${branch} (${sh})`);
        continue;
      }
      let dep = "";
      for (const ref of lines((await out(ctx, ["for-each-ref", "--contains", p, "--format=%(refname)", "refs/heads", "refs/remotes/origin"])).text)) {
        let depName: string;
        if (ref.startsWith("refs/heads/")) depName = ref.slice(11);
        else if (ref.startsWith("refs/remotes/origin/")) depName = ref.slice(20);
        else continue;
        if (depName === branch || !fits(depName, prefix, suffix)) continue;
        let one = depName.slice(prefix.length);
        if (suffix !== "" && one.endsWith(suffix)) one = one.slice(0, one.length - suffix.length);
        if (!validTaskId(one)) continue;
        // Merged as that task's branch: on its own first-parent line.
        if (!lines((await out(ctx, ["rev-list", "--first-parent", ref, `^${baseSha}`])).text).includes(p)) continue;
        dep = depName;
        break;
      }
      if (dep === "") {
        const nr = await git(ctx, ctx.root, ["name-rev", "--name-only", "--no-undefined", `--exclude=refs/heads/${branch}`, `--exclude=refs/remotes/origin/${branch}`, "--exclude=refs/tags/*", p]);
        let name = nr.code === 0 ? chomp(text(nr.stdout)) : p;
        if (name.startsWith("remotes/origin/")) name = name.slice(15);
        const cut = name.search(/[~^]/);
        if (cut >= 0) name = name.slice(0, cut);
        res.push(`bad\ta merge of ${name} into ${branch} (${sh})`);
        continue;
      }
      if (depth >= 5) {
        res.push(`bad\ta merge of ${dep} into ${branch} (${sh}), whose own merges go deeper than can be judged`);
        continue;
      }
      const sub = await stagingBranchProblems(ctx, dep, p, base, staging, depth + 1, c);
      if (bads(sub).length > 0) {
        res.push(...bads(sub), `bad\ta merge of ${dep} into ${branch} (${sh}), which carries the above`);
      } else {
        res.push(...sub, `dep\t${dep}\t${c}`);
      }
    }
  }
  return res;
}

/**
 * `jig_merge_conflicts <into> <from>`: the paths a merge of <from> into <into> leaves in conflict, [] when it merges
 * cleanly; undefined when the question could not be asked. Asked in a temporary detached worktree, removed after.
 */
export async function mergeConflicts(ctx: JigCtx, into: string, from: string): Promise<string[] | undefined> {
  const dir = bashTempDir(ctx.env);
  const tmp = makeTempDirQuietly(`${dir}/jig-merge.`);
  if (tmp === undefined) return undefined;
  try {
    const wt = `${tmp}/tree`;
    if ((await git(ctx, ctx.root, ["worktree", "add", "-q", "--detach", wt, into])).code !== 0) return undefined;
    let found: string[] = [];
    let failed = false;
    // Without the person's rerere: a recorded resolution would stage the paths.
    const m = await git(ctx, wt, ["-c", "user.name=jig", "-c", "user.email=jig@localhost", "-c", "rerere.enabled=false", "merge", "-q", "--no-commit", "--no-ff", from]);
    if (m.code !== 0) {
      const d = await git(ctx, wt, ["diff", "--name-only", "--diff-filter=U"]);
      found = d.code === 0 ? lines(text(d.stdout)) : [];
      if (found.length === 0) failed = true;
    }
    await git(ctx, wt, ["merge", "--abort"]);
    await git(ctx, ctx.root, ["worktree", "remove", wt]);
    return failed ? undefined : found;
  } finally {
    removeTreeQuietly(tmp);
  }
}

/**
 * `_promote_untested_count <tip> <base-sha> <tested>`: how many commits <tip> has that neither the base nor the tested
 * commit has, a merge of the base on <tip>'s first-parent line not counted, nor a commit whose work the tested commit has by
 * content (<covered>); undefined when git cannot list them.
 */
export async function untestedCount(ctx: JigCtx, tip: string, baseSha: string, csha: string, covered: ReadonlySet<string> = new Set()): Promise<number | undefined> {
  const a = await out(ctx, ["rev-list", tip, `^${baseSha}`, `^${csha}`]);
  if (!a.ok) return undefined;
  const b = await out(ctx, ["rev-list", "--first-parent", "--parents", tip, `^${baseSha}`]);
  if (!b.ok) return undefined;
  const fpl = lines(b.text);
  let n = 0;
  for (const c of lines(a.text)) {
    if (covered.has(c)) continue;
    let fbase = false;
    for (const p of fpl) {
      const parts = p.split(" ").filter((w) => w !== "");
      if (parts[0] !== c || parts.length < 3) continue;
      fbase = true;
      for (const q of parts.slice(2)) if (!(await ancestor(ctx, q, baseSha))) fbase = false;
      break;
    }
    if (!fbase) n++;
  }
  return n;
}
