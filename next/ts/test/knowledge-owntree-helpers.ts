// Shared by the knowledge-owntree-*.test.ts files (task bash-tests-to-ts-4): the clone of v0.51.2 tests/knowledge.t.sh's
// `_kd_repo` and `_kl_repo` (a project with two proposals and an accepted stub on main, a bare `origin` holding main), the
// commands run in-process against it, and what `own_tree_show`, `own_tree_snapshot` and `own_tree_gone` check of it.
// The project is built once per test process and every test gets a copy of it, its origin pointed at its own `origin.git`.

import assert from "node:assert/strict";
import path from "node:path";
import { addOrigin, copyProject, envelopeRevision, prototype } from "./fixture-helpers.ts";
import { FakeGh, showAt, snapshot, treeGone, useGithubForge } from "./owntree-fixture-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";
import { git, jig, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { Forge, Result, TestCtx } from "./task-helpers.ts";

export type Level = "none" | "commit" | "push" | "pr";

/** One clone of Jig's own tree to decide knowledge in. */
export class Kd {
  readonly dir: string;
  readonly origin: string;
  readonly gh: FakeGh | undefined;
  private readonly forge: Forge | undefined;
  private readonly env: Record<string, string>;

  constructor(dir: string, bin: string | undefined) {
    this.dir = dir;
    this.origin = path.join(dir, "origin.git");
    if (bin === undefined) {
      this.gh = undefined;
      this.forge = undefined;
      this.env = {};
    } else {
      const gh = new FakeGh();
      this.gh = gh;
      this.forge = gh.toForge();
      this.env = { PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}` };
    }
  }

  /** `jig <argv>` in the clone. */
  jig(...argv: string[]): Promise<Result> {
    return jig(this.dir, argv, { env: this.env, ...(this.forge === undefined ? {} : { forge: this.forge }) });
  }

  /** `jig knowledge <argv>`; the answer. */
  k(...argv: string[]): Promise<Result> {
    return this.jig("knowledge", ...argv);
  }

  /** A command that must succeed. */
  async must(...argv: string[]): Promise<string> {
    const r = await this.jig(...argv);
    assert.equal(r.code, 0, `jig ${argv.join(" ")}: ${r.err}${r.out}`);
    return r.out;
  }

  git(...args: string[]): string {
    return git(this.dir, ...args);
  }

  /** `git` in the bare origin. */
  originGit(...args: string[]): string {
    return git(this.origin, ...args);
  }

  /** `_kd_rev`: the clone's revision, as a read reports it. */
  async rev(): Promise<string> {
    return envelopeRevision((await this.jig("knowledge", "proposed", "--json")).out);
  }

  /** `own_tree_show`: a path as committed at a ref. */
  show(ref: string, rel: string): string {
    return showAt(this.dir, ref, rel);
  }

  /** `_kd_status`: the status of a feature as committed on the decisions branch. */
  statusAt(ref: string, rel: string): string {
    return /^status: (.*)$/m.exec(this.show(ref, rel))?.[1] ?? "";
  }

  alpha = (ref = "knowledge/decisions"): string => this.statusAt(ref, ".ai/knowledge/features/alpha.md");

  /** `own_tree_snapshot`: what a person's checkout must still be after a write. */
  snapshot(): string {
    return snapshot(this.dir).join("\n--\n");
  }

  /** `own_tree_gone`: the write left no tree and no lock behind. */
  gone(): void {
    const g = treeGone(this.dir);
    assert.equal(g.tree, false, "the tree outlives the write");
    assert.equal(g.lock, false, "the lock outlives the write");
    assert.equal(g.worktrees, 1);
  }

  /** Whether the branch exists here. */
  hasBranch(name: string): boolean {
    try {
      this.git("rev-parse", "--verify", "--quiet", `refs/heads/${name}`);
      return true;
    } catch {
      return false;
    }
  }

  parents(ref: string): string[] {
    return this.git("log", "-1", "--format=%P", ref).trim().split(/\s+/).filter((p) => p !== "");
  }

  subject(ref: string): string {
    return this.git("log", "-1", "--format=%s", ref).trim();
  }

  tip(ref: string): string {
    return this.git("rev-parse", ref).trim();
  }

  write(rel: string, text: string): void {
    writeFile(this.dir, rel, text);
  }

  commitAll(message: string): void {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }

  /** `git add -A .ai/knowledge`, commit; `git push origin main`; `git fetch origin`. */
  publishKnowledge(message: string): void {
    this.git("add", "-A", ".ai/knowledge");
    this.git("commit", "-q", "-m", message);
    this.git("push", "-q", "origin", "main");
    this.git("fetch", "-q", "origin");
  }

  /** `git add docs`, commit, `git push origin main`, `git fetch origin`: a file of the source moved on the base. */
  publishDocs(message: string): void {
    this.git("add", "docs");
    this.git("commit", "-q", "-m", message);
    this.git("push", "-q", "origin", "main");
    this.git("fetch", "-q", "origin");
  }

  /** `_kl_origin`: the second clone `other/` edits, commits and pushes to origin's main; this clone fetches it, without moving. */
  originMoves(message: string, edit: (other: string) => void): void {
    const other = path.join(this.dir, "other");
    edit(other);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", message);
    git(other, "push", "-q", "origin", "HEAD:main");
    this.git("fetch", "-q", "origin");
  }

  /** `_kd_gamma_on_the_base`: a proposal gamma that reaches origin's base. */
  async gammaOnTheBase(): Promise<void> {
    await this.must("knowledge", "new", "feature", "gamma", "--proposed");
    this.publishKnowledge("gamma");
  }
}

/** `own_tree_repo` + `_kd_repo`: the project with two proposals and an accepted stub on main, pushed, built once. */
async function buildKd(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  writeFile(dir, ".git/info/exclude", "origin.git/\nother/\nheld.txt\n");
  writeFile(dir, "docs/x.md", "first text\n");
  git(dir, "add", "docs");
  git(dir, "commit", "-q", "-m", "docs");
  await ok(dir, ["knowledge", "new", "feature", "alpha", "--proposed"]);
  await ok(dir, ["knowledge", "new", "feature", "beta", "--proposed"]);
  await ok(dir, ["knowledge", "new", "convention", "stub", "--source", "docs/x.md", "--proposed"]);
  await ok(dir, ["knowledge", "accept", "convention-stub"]);
  git(dir, "add", "-A", ".ai/knowledge");
  git(dir, "commit", "-q", "-m", "knowledge");
  addOrigin(dir);
  return dir;
}

/** `_kl_repo`'s second proposed stub `stub2` over docs/y.md, on the base. */
async function buildKl(t: TestCtx): Promise<string> {
  const dir = copyProject(t, await prototype("kd", buildKd));
  writeFile(dir, "docs/y.md", "second source\n");
  git(dir, "add", "docs");
  git(dir, "commit", "-q", "-m", "docs y");
  await ok(dir, ["knowledge", "new", "convention", "stub2", "--source", "docs/y.md", "--proposed"]);
  git(dir, "add", "-A", ".ai/knowledge");
  git(dir, "commit", "-q", "-m", "stub2");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  return dir;
}

/**
 * `_kd_repo <level>`; with `layout: "kl"`, `_kl_repo`: a second stub on the base and a second clone `other/` to move origin
 * from. `pr` sets GitHub as the forge (committed and pushed, as `own_tree_stub_gh` does) and a fake `gh` that opens one
 * pull request.
 */
export async function kdRepo(t: TestCtx, level: Level, layout: "kd" | "kl" = "kd"): Promise<Kd> {
  const dir = copyProject(t, await prototype(layout, layout === "kd" ? buildKd : buildKl));
  localConfig(dir, `agent.git: ${level === "pr" ? "pr" : level}`);
  if (layout === "kl") git(dir, "clone", "-q", path.join(dir, "origin.git"), "other");
  if (level !== "pr") return new Kd(dir, undefined);
  useGithubForge(dir);
  return new Kd(dir, programsDir(t));
}
