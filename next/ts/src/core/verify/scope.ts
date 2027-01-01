// The files a narrowed `jig verify` is about, and the base they are measured from (scripts/lib/verify.sh: _verify_changed_files,
// _verify_named_files, _verify_task_merge_base, _verify_ref_label).

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { baseRef } from "../git/read.ts";
import { outputLines } from "../os/lines.ts";
import { cfg } from "../storage/config.ts";
import { sortBytes } from "../storage/bytes.ts";
import { fromGitBash, paths } from "../os/paths.ts";
import { currentTask, taskBase } from "../task/current.ts";
import * as vfs from "../storage/verify-files.ts";

async function names(ctx: JigCtx, args: readonly string[]): Promise<string[]> {
  const r = await git(ctx, ctx.root, args);
  return r.code === 0 ? outputLines(r.stdout) : [];
}

async function verifiesCommit(ctx: JigCtx, ref: string): Promise<boolean> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0;
}

/**
 * `_verify_changed_files`: the repository-relative paths that differ from `base` (when given) or from HEAD, and the
 * untracked ones, sorted and unique. A rename is its two paths (`--no-renames`): the path a file left can need checks the one it
 * reached does not. A base that is no commit is refused.
 */
export async function changedFiles(ctx: JigCtx, base: string): Promise<string[]> {
  if (base !== "" && !(await verifiesCommit(ctx, base))) throw die(`verify: not a commit: ${base}`);
  const out: string[] = [];
  if (base !== "") out.push(...(await names(ctx, ["diff", "--name-only", "--no-renames", base, "--"])));
  if (await verifiesCommit(ctx, "HEAD")) out.push(...(await names(ctx, ["diff", "--name-only", "--no-renames", "HEAD", "--"])));
  out.push(...(await names(ctx, ["ls-files", "--others", "--exclude-standard"])));
  return sortBytes([...new Set(out.filter((l) => l !== ""))]);
}

/**
 * The files the map is asked about for a profile that narrows by caller: every tracked or untracked, not ignored file but
 * those under `tests/` and `docs/` and the `.md` and `.mdx` ones, in the order git lists them (`git ls-files -co --exclude-standard`).
 */
export async function changedFilesAll(ctx: JigCtx): Promise<string[]> {
  const listed = await names(ctx, ["ls-files", "-co", "--exclude-standard"]);
  return listed.filter((l) => !(l.startsWith("tests/") || l.startsWith("docs/") || /\.mdx?$/.test(l)));
}

/** `_verify_ref_label`: `refs/remotes/origin/main` reads `origin/main`, `refs/heads/main` reads `main`. */
export function refLabel(ref: string): string {
  let r = ref;
  if (r.startsWith("refs/remotes/")) r = r.slice("refs/remotes/".length);
  if (r.startsWith("refs/heads/")) r = r.slice("refs/heads/".length);
  return r;
}

/** `_verify_task_base`: the base the task of this checkout was cut from and which task, or empty when there is none to ask or they disagree. */
async function taskBaseOf(ctx: JigCtx): Promise<{ base: string; which: string }> {
  const cur = await currentTask(ctx);
  let agreed = "";
  let which = "";
  if (cur.kind === "one") {
    agreed = taskBase(ctx, cur.id);
    which = `task ${cur.id}`;
  } else if (cur.kind === "many") {
    const ids = cur.listing
      .split("\n")
      .map((l) => l.split(/[ \t]+/)[0] ?? "")
      .filter((l) => l !== "");
    const found: string[] = [];
    for (const id of ids) {
      const b = taskBase(ctx, id);
      if (agreed === "") agreed = b;
      else if (b !== agreed) {
        agreed = "";
        break;
      }
      found.push(id);
    }
    which = `tasks ${found.join(", ")}`;
  }
  return agreed !== "" ? { base: agreed, which } : { base: "", which: "" };
}

/** `_verify_merge_base`: the ref a base branch is judged by and its merge base with HEAD ("" when either cannot be found). */
async function mergeBase(ctx: JigCtx, branch: string): Promise<{ ref: string; mb: string }> {
  const ref = await baseRef(ctx, branch);
  let mb = "";
  if (ref !== "") {
    const r = await git(ctx, ctx.root, ["merge-base", ref, "HEAD"]);
    if (r.code === 0) mb = text(r.stdout).replace(/\n$/, "");
  }
  return { ref, mb };
}

export interface TaskMergeBase {
  readonly ref: string;
  readonly mb: string;
  readonly note: string;
  readonly branch: string;
}

/**
 * `_verify_task_merge_base`: the merge base a narrowed run is measured from. The current task's own base first (a task cut
 * from an epic is measured from the epic); one this clone cannot resolve falls back to the configured one.
 */
export async function taskMergeBase(ctx: JigCtx): Promise<TaskMergeBase> {
  let branch = cfg(ctx, ctx.keys, "git.base_branch", "main");
  let note = "";
  let found = { ref: "", mb: "" };
  const tb = await taskBaseOf(ctx);
  if (tb.base !== "") {
    found = await mergeBase(ctx, tb.base);
    if (found.mb !== "") {
      branch = tb.base;
      note = `base of ${tb.which}; `;
    }
  }
  if (found.mb === "") found = await mergeBase(ctx, branch);
  return { ref: found.ref, mb: found.mb, note, branch };
}

/** `git rev-parse --short <rev>`. */
export async function shortRev(ctx: JigCtx, rev: string): Promise<string> {
  const r = await git(ctx, ctx.root, ["rev-parse", "--short", rev]);
  return text(r.stdout).replace(/\n$/, "");
}

/**
 * One path of a `--files` list as the repository-relative path `who` reads: `\\` read as `/`, `./` and repeated `/`
 * collapsed, a trailing `/` dropped, an absolute path inside the project made relative; "" for a blank one. A path outside
 * the project, with a `..` segment, or naming the root is refused.
 */
export function rootRelative(ctx: Pick<JigCtx, "root">, rawLine: string, who: string): string {
  const rootMsg = `${who}: --files names the project root; name files or a directory inside it`;
  const root = ctx.root.endsWith("/") ? ctx.root.slice(0, -1) : ctx.root;
  const rootP = vfs.physicalDir(ctx.root) ?? "";
  let line = rawLine.replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, "").replaceAll("\\", "/");
  if (line === "") return "";
  // A Git Bash path inside the list reaches the port unconverted (`/tmp/...`, `/c/...`): bash reads it as that directory.
  line = fromGitBash(line);
  const drive = /^([A-Za-z]):\/(.*)$/s.exec(line);
  if (drive !== null && !/^[A-Za-z]:\//.test(root)) line = `/${(drive[1] as string).toLowerCase()}/${drive[2] as string}`;
  for (;;) {
    if (line.includes("//")) line = line.replaceAll("//", "/");
    else if (line.includes("/./")) line = line.replaceAll("/./", "/");
    else if (line === "/") break;
    else if (line.endsWith("/.") || line.endsWith("/")) {
      line = line.slice(0, line.lastIndexOf("/"));
      if (line === "") line = "/";
    } else break;
  }
  if (`/${line}/`.includes("/../")) throw die(`${who}: --files path is outside the project (.. segment): ${line}`);
  if (paths.isAbsolute(line)) {
    if (line === root || line === rootP) throw die(rootMsg);
    if (line.startsWith(`${root}/`)) line = line.slice(root.length + 1);
    else if (line.startsWith(`${rootP}/`)) line = line.slice(rootP.length + 1);
    else {
      let dir = line.slice(0, Math.max(line.lastIndexOf("/"), 0));
      let rest = line.slice(line.lastIndexOf("/") + 1);
      while (dir !== "" && !vfs.isDir(dir)) {
        rest = `${dir.slice(dir.lastIndexOf("/") + 1)}/${rest}`;
        dir = dir.slice(0, Math.max(dir.lastIndexOf("/"), 0));
      }
      // What is left of a drive path is its drive (`C:`), which to Windows is that drive's current directory, not its root.
      if (dir !== "" && !paths.isAbsolute(dir)) throw die(`${who}: --files path is outside the project: ${line}`);
      if (dir !== "") dir = vfs.physicalDir(dir) ?? dir;
      const joined = `${dir}/${rest}`;
      if (joined === rootP) throw die(rootMsg);
      if (joined.startsWith(`${rootP}/`)) line = `${dir.slice(rootP.length)}/${rest}`.replace(/^\//, "");
      else throw die(`${who}: --files path is outside the project: ${line}`);
    }
  }
  while (line.startsWith("./")) line = line.slice(2);
  if (line === ".") throw die(rootMsg);
  return line;
}

/**
 * `_verify_named_files`: the `--files` list, one repository-relative path per line, sorted and unique. A path outside the
 * project, with a `..` segment, or naming the root is refused, as is a list with nothing in it.
 */
export function namedFiles(ctx: JigCtx, raw: string): string[] {
  const out: string[] = [];
  for (const rawLine of raw.split("\n")) {
    const line = rootRelative(ctx, rawLine, "verify");
    if (line !== "") out.push(line);
  }
  if (out.length === 0) throw die("verify: --files is empty");
  return sortBytes([...new Set(out)]);
}
