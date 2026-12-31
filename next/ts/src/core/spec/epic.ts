// `jig spec epic <id> [--release <level> | --finish [--leftovers-handled] | --reopen]` (spec_epic and its helpers in
// scripts/lib/spec.sh): declare a spec's epic in its roadmap, cut the epic branch from the freshest default branch once
// the declaration is there, finish it — the spec leaves with the epic's final pull request — and bring a finished
// spec back from git when review of that pull request needs a fix. Also the release level a roadmap records
// (spec_release_check), where an epic's finish may run (spec_epic_site) and the next step each of them names by this
// clone's git level (spec_ship_hint), which `jig spec ship` shares.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { Forge } from "../forge/forge.ts";
import { freshBaseRef } from "../git/fresh.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { exists, isFile, makeDir, makeDirs, move, readByteString, replaceByteString, writeByteString } from "../storage/spec.ts";
import { SP } from "./awk.ts";
import { closeDir } from "./close.ts";
import { differing, differingAt, DIFFERS_HEADING, removedRef } from "./differs.ts";
import { trashDest } from "./draft.ts";
import { finishByTask, finishingTask } from "./finish.ts";
import type { EpicFinishCheck } from "./finish.ts";
import { baseRef, branchNameOk, headBranch, isAncestor, sha, showPath } from "./git.ts";
import type { SpecOut } from "./out.ts";
import { bytesOf, textOf } from "./out.ts";
import { AI_DIR, baseBranch, epicBranch, epicState, specsDir, validId } from "./project.ts";
import { awkLines, epicLine, releaseLevel } from "./roadmap.ts";
import { raise, shipLevel } from "./start.ts";
import { withEpicHint } from "./onepic.ts";

/** `jig_info`: a line on stderr, unless JIG_QUIET. */
export function info(ctx: JigCtx, out: SpecOut, msg: string): void {
  if ((ctx.env["JIG_QUIET"] ?? "") === "") out.err(`jig: ${msg}\n`);
}

/** `spec_release_valid <level>`. */
function releaseValid(level: string): boolean {
  return level === "patch" || level === "minor" || level === "major";
}

/** `spec_release_check <who> <rel>` on a roadmap's bytes: the level it records, "" for none; dies on a bad line. */
export function releaseCheck(who: string, rel: string, roadmap: string): string {
  const r = releaseLevel(roadmap);
  if ("conflict" in r) throw die(`${who}: ${rel} records more than one release level; keep one Release: line`);
  if ("invalid" in r) {
    throw die(`${who}: ${rel} records an invalid release level: ${r.invalid === "" ? "(empty)" : textOf(r.invalid)} (expected Release: patch|minor|major)`);
  }
  return r.level;
}

/** `jig_spec_epic <file>`: the epic line ("" for none), or undefined for two that disagree or a file that cannot be read. */
export function epicOfFile(file: string): string | undefined {
  if (!isFile(file)) return undefined;
  const t = readByteString(file);
  return t === undefined ? undefined : epicLine(t);
}

/** `jig_git_show_path <ref> <path> | jig_spec_epic -`: undefined when the file is not there or two lines disagree. */
export async function epicAt(ctx: JigCtx, ref: string, path: string): Promise<string | undefined> {
  const t = await showPath(ctx, ref, path);
  return t === undefined ? undefined : epicLine(t);
}

/** `spec_epic_site <cmd> <branch> <what>`: HEAD is the epic, or a branch other than the default one cut from it. */
export async function epicSite(ctx: JigCtx, cmd: string, branch: string, what: string): Promise<void> {
  const here = await headBranch(ctx);
  if (here === branch) return;
  const def = baseBranch(ctx);
  if (here !== "" && here !== def) {
    for (const tip of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
      if ((await sha(ctx, tip)) === "") continue;
      if (await isAncestor(ctx, tip, "HEAD")) return;
      break;
    }
  }
  throw die(`${cmd}: ${what} runs on ${branch} or on a branch cut from it; switch to one first`);
}

/** `spec_ship_hint declare|cut|finish <id> <branch> <rel> [<release>]`: the step after `spec epic`, by whose it is. */
export function shipHint(ctx: JigCtx, step: "declare" | "cut" | "finish", id: string, branch: string, rel: string, release = ""): string {
  const level = shipLevel(ctx).level;
  const def = baseBranch(ctx);
  const withBump = release !== "" ? " with the version bump" : "";
  if (step === "declare") {
    let does: string;
    switch (level) {
      case "commit":
        does = `it commits; the push and the pull request into ${def} are yours`;
        break;
      case "push":
        does = `it commits and pushes; the pull request into ${def} is yours`;
        break;
      case "pr":
      case "merge":
        does = `it commits, pushes and opens the pull request into ${def}`;
        break;
      default:
        return `commit ${rel} and merge it into ${def}, then run \`jig spec epic ${id}\` again to cut ${branch}`;
    }
    const dir = rel.endsWith("/roadmap.md") ? rel.slice(0, -"/roadmap.md".length) : rel;
    return `stage ${dir}/ and run \`jig spec ship ${id}\` (agent.git: ${level} — ${does}); once it is merged into ${def}, run \`jig spec epic ${id}\` again to cut ${branch}`;
  }
  if (step === "cut") {
    if (level === "push" || level === "pr" || level === "merge") return `push it with \`jig spec ship ${id}\``;
    return `push it with \`git push -u origin ${branch}\` — yours at agent.git: ${level}`;
  }
  let does: string;
  switch (level) {
    case "commit":
      does = `it commits; pushing ${branch} and the pull request into ${def} are yours`;
      break;
    case "push":
      does = `it commits and pushes ${branch}; the pull request into ${def} is yours`;
      break;
    case "pr":
      does = `it commits, pushes ${branch} and opens the pull request into ${def}`;
      break;
    case "merge":
      does = `it commits, pushes ${branch} and opens the pull request into ${def}, and merges it once CI passed only in an unattended run`;
      break;
    default:
      return `commit the removal${withBump}, then open the pull request from ${branch} into ${def}`;
  }
  return `stage the removal${withBump} and run \`jig spec ship ${id}\` (agent.git: ${level} — ${does})`;
}

/** `spec_epic_write <roadmap> declare <branch> [<release>]`: the Epic: line (and Release:) after the Destination: paragraph. */
function epicWrite(ctx: JigCtx, roadmap: string, branch: string, release: string, out: SpecOut): void {
  const text0 = readByteString(roadmap) ?? "";
  const lines: string[] = [];
  const declare = (): void => {
    lines.push("", `Epic: ${branch}`);
    if (release !== "") lines.push(`Release: ${release}`);
  };
  const blank = new RegExp(`^${SP}*$`);
  let pending = false;
  let done = false;
  for (const l of awkLines(text0)) {
    if (release !== "" && l.startsWith("Release:")) continue;
    if (pending && !done && blank.test(l)) {
      declare();
      done = true;
    }
    lines.push(l);
    if (!pending && l.startsWith("Destination:")) pending = true;
  }
  if (!done) {
    if (!pending) throw die(`spec epic: ${roadmap} has no Destination: line to put the Epic: line after`);
    declare();
  }
  if (!replaceByteString(roadmap, `${lines.join("\n")}\n`, `${roadmap}.tmp.${process.pid}`)) throw die(`spec epic: could not write ${roadmap}`);
  raise(ctx, out);
}

/** The forge `spec epic` fetches through; its warnings go to stderr, or nowhere for a fetch bash silences. */
function forgeOf(ctx: JigCtx, out: SpecOut): Forge {
  return new Forge(ctx, { at: undefined }, (t) => out.err(t));
}

async function declare(ctx: JigCtx, id: string, roadmap: string, rel: string, line: string, release: string, out: SpecOut): Promise<void> {
  if (line === "") {
    const branch = `epic/${id}`;
    if (!(await branchNameOk(ctx, branch))) throw die(`spec epic: git rejects the branch name: ${branch}`);
    epicWrite(ctx, roadmap, branch, release, out);
    out.out(bytesOf(`${rel}: Epic: ${branch}\n`));
    if (release !== "") out.out(bytesOf(`${rel}: Release: ${release}\n`));
    info(ctx, out, `spec epic: ${shipHint(ctx, "declare", id, branch, rel)}`);
    return;
  }
  const branch = textOf(epicBranch(line));
  if (release !== "") {
    throw die(`spec epic: ${rel} declares ${branch} already; the release level is recorded when the epic is declared — edit its Release: line instead`);
  }
  if (epicState(line) !== "open") {
    throw die(`spec epic: ${rel} marks epic ${branch} finished, as an older jig did; a finished epic's spec is removed now — delete the spec, or drop "— finished" to reopen it`);
  }
  if (!(await branchNameOk(ctx, branch))) throw die(`spec epic: git rejects the branch name: ${branch}`);
  if ((await baseRef(ctx, branch)) !== "") {
    out.out(bytesOf(`exists: ${branch}\n`));
    return;
  }
  const def = baseBranch(ctx);
  const forge = forgeOf(ctx, out);
  await forge.fetchBranches("spec epic", [def]);
  // Checked again after the fetch: the epic may have been pushed by somebody else since this checkout last looked.
  forge.sink = () => {};
  await forge.fetchBranches("spec epic", [branch]);
  forge.sink = (t) => out.err(t);
  if ((await baseRef(ctx, branch)) !== "") {
    out.out(bytesOf(`exists: ${branch}\n`));
    return;
  }
  const start = await freshBaseRef(ctx, def, "spec epic", (t) => out.err(t));
  if (start === "HEAD") throw die(`spec epic: ${def} exists neither here nor on origin`);
  const commit = await sha(ctx, start);
  if (commit === "") throw die(`spec epic: cannot resolve ${start}`);
  const onDefault = await epicAt(ctx, commit, rel);
  if (onDefault === undefined || onDefault !== `${epicBranch(line)} open`) {
    throw die(`spec epic: the Epic: line of ${rel} is not on ${def} yet; merge it into ${def} first`);
  }
  if ((await git(ctx, ctx.root, ["branch", branch, commit])).code !== 0) throw die(`spec epic: could not create ${branch}`);
  out.out(bytesOf(`created: ${branch} at ${commit}\n`));
  info(ctx, out, `spec epic: ${shipHint(ctx, "cut", id, branch, rel)}`);
}

async function finish(ctx: JigCtx, id: string, roadmap: string, rel: string, line: string, handled: boolean, out: SpecOut, check: EpicFinishCheck): Promise<void> {
  if (line === "") throw die(`spec epic: ${rel} declares no epic`);
  const branch = textOf(epicBranch(line));
  if (epicState(line) !== "open") {
    throw die(`spec epic: ${rel} marks epic ${branch} finished, as an older jig did; drop "— finished" from the line, then run --finish again`);
  }
  const here = await headBranch(ctx);
  const other = await finishByTask(ctx, "finish", id, branch, here);
  if (other !== "") throw die(`spec epic: ${other}`);
  await epicSite(ctx, "spec epic", branch, "--finish");
  const def = baseBranch(ctx);
  await forgeOf(ctx, out).fetchBranches("spec epic", [def]);
  const start = await freshBaseRef(ctx, def, "spec epic", (t) => out.err(t));
  if (start !== "HEAD" && !(await isAncestor(ctx, start, "HEAD"))) {
    throw die(`spec epic: ${branch} does not contain the latest ${def}; merge ${def} into it first`);
  }
  // The spec leaves with the epic's final pull request: its decisions are in knowledge by now, and what is not is
  // decided by a human first.
  const release = releaseCheck("spec epic", rel, readByteString(roadmap) ?? "");
  // Before anything is removed: the epic is finished only over work a route reviewed, or one review of the whole epic.
  if (start === "HEAD") throw die(`spec epic: ${def} exists neither here nor on origin, so the epic's work cannot be told from it`);
  {
    const refusal = await check(ctx, { spec: id, epic: branch, head: "HEAD", baseRef: start, here, step: "finish" });
    if (refusal !== "") throw die(`spec epic: ${refusal}`);
  }
  // The pull request's text is taken from git: a mark that is only on disk would be printed here and then lost.
  const marked = differing(textOf(readByteString(paths.join(specsDir(ctx.root), id, "spec.md")) ?? ""));
  const source = await removedRef(ctx, id, "HEAD");
  const committed = source === "" ? [] : await differingAt(ctx, source, id);
  if (marked.join("\n") !== committed.join("\n")) {
    throw die(`spec epic: the decisions ${AI_DIR}/specs/${id}/spec.md marks as differing from the request are not the committed ones; commit spec.md first: the pull request's text is taken from git`);
  }
  closeDir(ctx, id, "spec epic", handled, out);
  if (marked.length > 0) out.out(bytesOf(`${DIFFERS_HEADING}\n${marked.map((l) => `- ${l}\n`).join("")}`));
  // A Release: line makes the epic a release epic, whose final pull request raises the version at that level; without
  // one it is a feature epic, which leaves the release to jig-release.
  if (release !== "") out.out(`release: ${release}\n`);
  else out.out(bytesOf("release: none — a feature epic; the release is made apart by jig-release\n"));
  if (cfg(ctx, ctx.keys, "git.flow", "direct") === "staging") {
    const bump = release !== "" ? " with the version bump" : "";
    info(ctx, out, `spec epic: stage the removal${bump} and ship this branch into staging as its task: \`jig task ship ${finishingTask(ctx, here)} --message-file <file>\``);
    return;
  }
  info(ctx, out, `spec epic: ${shipHint(ctx, "finish", id, branch, rel, release)}`);
}

/** `spec_trash_partial <dir> <id>`: a partial restore moved to trash; best effort. */
function trashPartial(ctx: JigCtx, dir: string, id: string): void {
  const dest = trashDest(ctx.root, ctx.clock, `spec-${id}-restore`);
  if (makeDirs(paths.dirname(dest))) move(dir, dest);
}

/** `spec_epic_reopen <id>`: the spec `--finish` removed, restored from git on its epic. */
async function reopen(ctx: JigCtx, id: string, out: SpecOut): Promise<void> {
  const dir = paths.join(specsDir(ctx.root), id);
  const rel = `${AI_DIR}/specs/${id}`;
  const roadmap = `${rel}/roadmap.md`;
  if (exists(dir)) throw die(`spec epic: ${rel} is here; --reopen restores a spec that --finish removed`);
  const src = await removedRef(ctx, id, "HEAD");
  if (src === "") throw die(`spec epic: no removed spec ${id} in the history of this branch`);
  const line = await epicAt(ctx, src, roadmap);
  if (line === undefined || line === "") throw die(`spec epic: the removed ${roadmap} declares no epic`);
  const branch = textOf(epicBranch(line));
  await epicSite(ctx, "spec epic", branch, "--reopen");
  // Restored into a directory of its own first and moved into place whole: a failure halfway must not leave a partial
  // spec. A partial copy goes to trash, not to `rm`. Only paths under the spec's own directory are listed.
  const tmp = `${dir}.restore.${process.pid}`;
  if (!makeDir(tmp)) throw die(`spec epic: cannot create ${tmp}`);
  const listed = await git(ctx, ctx.root, ["ls-tree", "-r", "--name-only", src, "--", `${rel}/`]);
  for (const path of text(listed.stdout).split("\n")) {
    if (path === "") continue;
    const sub = path.startsWith(`${rel}/`) ? path.slice(rel.length + 1) : path;
    const target = paths.join(tmp, sub);
    const content = await showPath(ctx, src, path);
    if (!makeDirs(paths.dirname(target)) || content === undefined || !writeByteString(target, content)) {
      trashPartial(ctx, tmp, id);
      throw die(`spec epic: could not restore ${path}`);
    }
  }
  if (!move(tmp, dir)) {
    trashPartial(ctx, tmp, id);
    throw die(`spec epic: could not move the restored spec into ${rel}`);
  }
  raise(ctx, out);
  const short = await git(ctx, ctx.root, ["rev-parse", "--short", src]);
  out.out(bytesOf(`restored: ${rel} from ${text(short.stdout).replace(/\n+$/, "")}\n`));
  info(ctx, out, `spec epic: fix it with ordinary tasks, then run \`jig spec epic ${id} --finish\` again`);
}

/** `spec_epic <id> [--release <level> | --finish [--leftovers-handled] | --reopen]`. */
export async function specEpic(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut, check: EpicFinishCheck): Promise<void> {
  if (args.length < 1) throw die("spec epic: missing spec id (usage: jig spec epic <id> [--release <level> | --finish | --reopen])");
  const id = args[0] as string;
  let mode: "declare" | "finish" | "reopen" = "declare";
  let handled = false;
  let release = "";
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    switch (a) {
      case "--finish":
      case "--reopen":
        if (mode !== "declare") throw die("spec epic: --finish and --reopen exclude each other");
        mode = a === "--finish" ? "finish" : "reopen";
        break;
      case "--leftovers-handled":
        handled = true;
        break;
      case "--release":
        if (i + 1 >= args.length) throw die("spec epic: --release requires a value (patch|minor|major)");
        release = args[++i] as string;
        break;
      default:
        throw die(`spec epic: unexpected argument: ${a}`);
    }
  }
  if (!validId(id)) throw die(`spec epic: invalid spec id: ${id}`);
  if (handled && mode !== "finish") throw die("spec epic: --leftovers-handled goes with --finish");
  if (release !== "" && mode !== "declare") throw die("spec epic: --release goes with declaring the epic, not with --finish or --reopen");
  if (release !== "" && !releaseValid(release)) throw die(`spec epic: invalid release level: ${release} (expected patch|minor|major)`);
  const ctx = await init();
  if (mode === "reopen") return reopen(ctx, id, out);
  const roadmap = paths.join(specsDir(ctx.root), id, "roadmap.md");
  const rel = `${AI_DIR}/specs/${id}/roadmap.md`;
  if (!isFile(roadmap)) throw die(await withEpicHint(ctx, id, `spec epic: no such spec, or it has no roadmap: ${rel}`));
  const line = epicOfFile(roadmap);
  if (line === undefined) throw die(`spec epic: ${rel} declares more than one epic; keep one Epic: line`);
  releaseCheck("spec epic", rel, readByteString(roadmap) ?? "");
  if (mode === "declare") return declare(ctx, id, roadmap, rel, line, release, out);
  return finish(ctx, id, roadmap, rel, line, handled, out, check);
}
