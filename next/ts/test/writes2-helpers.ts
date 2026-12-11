// Shared by the writes-*.test.ts and refresh-*.test.ts files of unit writes2 (moved from tests/writes.t.sh and
// tests/refresh.t.sh, task bash-tests-to-ts-7): the fixtures of the bash tests built on top of writes1-helpers.ts — a
// person's commit, a pull request merged or squashed on origin, an epic, a write left half done, a clone of `jig refresh`
// with a second clone to move origin from.

import fs from "node:fs";
import path from "node:path";
import { addOrigin, commitAll, copyProject, prototype } from "./fixture-helpers.ts";
import { git, taskProject, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";
import { tmpDir, cleanEnv, proc } from "./helpers.ts";
import { add, codeOf, originRev, rev, run, sibling } from "./writes1-helpers.ts";
import type { Rig } from "./writes1-helpers.ts";
import { gitEnv } from "./task-helpers.ts";
import assert from "node:assert/strict";

/** The bare origin of a clone. */
export const originDir = (dir: string): string => path.join(dir, "origin.git");

/** `git --git-dir=origin.git rev-parse --verify --quiet <ref>`: the commit, "" when origin has no such ref. */
export function originHas(dir: string, ref: string): string {
  const r = proc("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: originDir(dir), env: cleanEnv(gitEnv(dir)) });
  return r.code === 0 ? r.stdout.trim() : "";
}

/** `git rev-parse --verify --quiet <ref>` here: the commit, "" when there is none. */
export function localHas(dir: string, ref: string): string {
  const r = proc("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: dir, env: cleanEnv(gitEnv(dir)) });
  return r.code === 0 ? r.stdout.trim() : "";
}

/** `git --git-dir=origin.git update-ref -d refs/heads/<branch>`: origin drops the branch (a forge's button). */
export const dropOnOrigin = (dir: string, branch: string): void => void git(originDir(dir), "update-ref", "-d", `refs/heads/${branch}`);

/** `git remote set-url --push origin /nonexistent/origin.git`: a push that fails. */
export const breakPush = (dir: string): void => void git(dir, "remote", "set-url", "--push", "origin", "/nonexistent/origin.git");

/** `git remote set-url --push origin "$PWD/origin.git"`: a push that reaches origin again. */
export const mendPush = (dir: string): void => void git(dir, "remote", "set-url", "--push", "origin", originDir(dir));

/** `_w_person_commit <message>`: a commit on main here, that nobody has pushed. */
export function personCommit(dir: string, message: string): void {
  fs.appendFileSync(path.join(dir, "mine.txt"), `${message}\n`);
  git(dir, "add", "mine.txt");
  git(dir, "commit", "-q", "-m", message);
}

/** `git worktree add -q --detach <path> <ref>` in a directory of its own beside the test's: the path. */
export function worktreeAt(t: TestCtx, dir: string, name: string, ref: string): string {
  const wt = sibling(t, name);
  git(dir, "worktree", "add", "-q", "--detach", wt, ref);
  return wt;
}

/** `_w_wip_on <branch>`: a person's commit on it, not pushed, in a checkout that then leaves it. */
export function wipOn(t: TestCtx, dir: string, branch: string): void {
  const person = worktreeAt(t, dir, "person", branch);
  git(person, "switch", "-q", branch);
  fs.writeFileSync(path.join(person, "wip.txt"), "wip\n");
  git(person, "add", "wip.txt");
  git(person, "commit", "-q", "-m", "my unfinished wip");
  git(person, "switch", "-q", "--detach");
}

/**
 * `_w_on_origin_main <how> <branch>`: the base moves on past the branch on origin: a merge commit of it, or a squash, which is
 * a commit of its content alone. The checkout that did it is kept (named `other`) and returned.
 */
export function onOriginMain(t: TestCtx, dir: string, how: "merge" | "squash", branch: string): string {
  const other = worktreeAt(t, dir, "other", "origin/main");
  if (how === "merge") git(other, "merge", "-q", "--no-ff", "-m", "merged", `origin/${branch}`);
  else {
    git(other, "merge", "-q", "--squash", `origin/${branch}`);
    git(other, "commit", "-q", "-m", "squashed");
  }
  git(other, "push", "-q", "origin", "HEAD:refs/heads/main");
  git(dir, "fetch", "-q", "origin");
  return other;
}

/** The forge says the write's pull request is over: `printf '<state>\n' > stub-gh/state; rm stub-gh/url`. */
export function pullRequestIs(rig: Rig, state: "MERGED" | "CLOSED"): void {
  assert.ok(rig.gh !== undefined, "this rig has no forge");
  rig.gh.state = state;
  rig.gh.url = undefined;
}

/** `_w_squashed_and_deleted <branch>`: its pull request squash-merged into origin's main, and the branch deleted there. */
export function squashedAndDeleted(t: TestCtx, dir: string, branch: string): void {
  const other = onOriginMain(t, dir, "squash", branch);
  git(dir, "worktree", "remove", "--force", other);
  dropOnOrigin(dir, branch);
}

/** `_w_open_epic`: the spec gets an open epic on origin: the roadmap on origin's main says so, and the epic is cut from there. */
export function openEpic(t: TestCtx, dir: string): void {
  git(dir, "fetch", "-q", "origin");
  const epic = worktreeAt(t, dir, "epic", "origin/main");
  const file = path.join(epic, ".ai/specs/idea-x/roadmap.md");
  fs.writeFileSync(file, `Epic: epic/idea-x\n\n${fs.readFileSync(file, "utf8")}`);
  git(epic, "commit", "-q", "-am", "an epic");
  git(epic, "push", "-q", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/epic/idea-x");
  git(dir, "worktree", "remove", "--force", epic);
  git(dir, "fetch", "-q", "origin");
}

/** `_w_local_epic`: the roadmap on origin's main says an epic, which is only here, with a person's commit on it. */
export function localEpic(dir: string): void {
  const file = path.join(dir, ".ai/specs/idea-x/roadmap.md");
  fs.writeFileSync(file, `Epic: epic/idea-x\n\n${fs.readFileSync(file, "utf8")}`);
  commitAll(dir, "an epic");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "epic/idea-x");
  fs.writeFileSync(path.join(dir, "unpushed.txt"), "unpushed\n");
  commitAll(dir, "person unpushed on epic");
  git(dir, "switch", "-q", "main");
}

/** A branch of a person's own, one commit above main and not pushed: `git switch -c <branch>; commit; git switch main`. */
export function personBranch(dir: string, branch: string): string {
  git(dir, "switch", "-q", "-c", branch);
  fs.writeFileSync(path.join(dir, "wip.txt"), "wip\n");
  git(dir, "add", "wip.txt");
  git(dir, "commit", "-q", "-m", "my unfinished wip");
  git(dir, "switch", "-q", "main");
  return rev(dir, branch);
}

/**
 * `_w_merged_without_the_tip`: a pull request of the first edit, merged by ancestry into nothing yet: the second edit's push
 * failed, so only the first reached origin. Leaves it merged on origin and the second waiting here.
 */
export async function mergedWithoutTheTip(rig: Rig): Promise<void> {
  const { dir } = rig;
  await add(rig, "First");
  breakPush(dir);
  await add(rig, "Second");
  mendPush(dir);
  git(dir, "push", "-q", "origin", `${rev(dir, "spec/idea-x^")}:refs/heads/main`);
  git(dir, "fetch", "-q", "origin");
  pullRequestIs(rig, "MERGED");
}

/**
 * `_w_squash_then_moved`: the write's pull request merged by squash, and the base changed the same file again after it: by
 * ancestry and by content it still reads as waiting. The forge does not list the pull request any more.
 */
export function squashThenMoved(t: TestCtx, rig: Rig): void {
  const other = onOriginMain(t, rig.dir, "squash", "spec/idea-x");
  git(other, "switch", "-q", "--detach", "origin/main");
  fs.appendFileSync(path.join(other, ".ai/specs/idea-x/roadmap.md"), "later\n");
  git(other, "add", "-A", ".ai/specs/idea-x");
  git(other, "commit", "-q", "-m", "later");
  git(other, "push", "-q", "origin", "HEAD:refs/heads/main");
  if (rig.gh !== undefined) rig.gh.url = undefined;
}

/**
 * `_w_merged_then_wip <how> <branch> <run...>`: a pull request merged, a person's commit on the branch, then `argv`: refused,
 * with the commit still here and not on origin.
 */
export async function mergedThenWip(t: TestCtx, rig: Rig, how: "merge" | "squash", branch: string, argv: readonly string[]): Promise<Result> {
  const { dir } = rig;
  const sent = rev(dir, `origin/${branch}`);
  onOriginMain(t, dir, how, branch);
  pullRequestIs(rig, "MERGED");
  wipOn(t, dir, branch);
  const tip = rev(dir, branch);
  const r = await run(rig, argv);
  assert.equal(r.code, 1, r.out + r.err);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.equal(rev(dir, branch), tip);
  assert.equal(originRev(dir, branch), sent);
  return r;
}

// --- `jig refresh` ----------------------------------------------------------------------------------------------------

/**
 * `_rf_repo`: an initialised project, everything committed on main with a `shared.txt`, and a bare `origin.git` holding main.
 * Built once per test process; each call is a copy of it with its own origin. The bare repository is excluded from git's
 * view, so that a clean checkout reads clean.
 */
export function refreshRepo(t: TestCtx): string {
  const proto = prototype("refreshRepo", (pt) => {
    const dir = taskProject(pt);
    writeFile(dir, "shared.txt", "one\n");
    fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "origin.git/\nwt-main/\n");
    commitAll(dir, "shared");
    addOrigin(dir);
    return dir;
  });
  return copyProject(t, proto);
}

/**
 * `_rf_advance [file]`: origin's main gains a commit that rewrites `file` (shared.txt) and adds fresh.txt, made from a second
 * clone of origin; the commit it makes is origin's main now.
 */
export function advanceOrigin(t: TestCtx, dir: string, file = "shared.txt"): string {
  const other = path.join(tmpDir(t), "other");
  git(dir, "clone", "-q", originDir(dir), other);
  fs.writeFileSync(path.join(other, file), "two\n");
  fs.writeFileSync(path.join(other, "fresh.txt"), "new\n");
  git(other, "add", "-A");
  git(other, "commit", "-q", "-m", "origin moves");
  git(other, "push", "-q", "origin", "HEAD:main");
  return originSha(dir);
}

/** `_rf_origin_sha`: origin's main, as the bare repository has it. */
export const originSha = (dir: string): string => git(originDir(dir), "rev-parse", "refs/heads/main").trim();

/** `_rf_rev`: the clone's revision: the highest numeric name in `.ai/runtime/revision`, or 0 (read from the directory, so that no read raises it). */
export function revisionDir(dir: string): number {
  const d = path.join(dir, ".ai", "runtime", "revision");
  if (!fs.existsSync(d)) return 0;
  return fs.readdirSync(d).reduce((best, n) => (/^[0-9]+$/.test(n) ? Math.max(best, Number(n)) : best), 0);
}
