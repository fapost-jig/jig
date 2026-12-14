// Shared by task-promote.test.ts: the project of tests/promote.t.sh's `promote_setup` (the staging flow with a bare origin
// on disk, T-1 pushed and landed on staging) built once and copied for each test, and a fake GitHub and GitLab with the
// answers of that file's `promote_stub_gh` and `promote_stub_glab` stubs, written as fields a test sets. Moved from
// tests/promote.t.sh (task bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExecCmd, ExecFn, ExecOpts, ExecResult } from "../src/core/exec.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { forge, git, gitEnv, jig, taskDir } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, Result } from "./task-helpers.ts";
import { Stub, installPrograms } from "./task-prdo-helpers.ts";

const ok0 = (stdout: string): ForgeAnswer => ({ code: 0, stdout });
const fail = (code: number, stderr: string): ForgeAnswer => ({ code, stderr });

const DEFAULT_MR = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":false}';
const DEFAULT_PROJECT =
  '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":false}';

/**
 * The `gh` and `glab` of promote.t.sh: their answers are fields, as the stubs' files were, and the calls that change
 * something are recorded (`mergeLog`, `readyLog`, `createArgv`, `createBody`, and for GitLab `glabMergeLog`, `glabUpdateLog`,
 * `glabApiLog`). The pull request's head is the tip of the branch `prBranch` on the bare origin, as the stub's `git rev-parse`.
 */
export class PromoStub extends Stub {
  /** `gh-open-main`: what `pr list --base main` prints (a url, with its newline); "" for none. */
  openMain = "";
  /** `gh-staging`: "<url>\t<title>\n" for `pr list --base staging`. */
  stagingRow = "";
  /** `gh-headonly`: what a `pr list` naming no base prints. */
  headOnly = "";
  /** `gh-pr`: "<STATE> <draft> <auto>"; undefined is "OPEN false off". */
  pr: string | undefined;
  /** `gh-pr-branch`: the branch whose tip origin reports as the pull request's head; undefined is task/T-1. */
  prBranch: string | undefined;
  /** `gh-repo`. */
  repoAnswer = "true true";
  /** `gh-rules`, and `gh-rules-fail`. */
  rules = "1";
  rulesFail = false;
  /** `gh-protection`; undefined makes the call fail. */
  protection: string | undefined;
  /** `gh-merge-fail`, `gh-merge-now`, `gh-disable-fail`. */
  mergeFail: string | undefined;
  mergeNow = false;
  disableFail: string | undefined;
  mergeLog: string[] = [];
  readyLog: string[] = [];
  // glab
  /** `glab-mr`. */
  glabMr: string | undefined;
  /** `glab-project`. */
  glabProjectJson: string | undefined;
  /** `glab-list`: the open merge requests into main. */
  glabList: string | undefined;
  glabMergeLog: string[] = [];
  glabUpdateLog: string[] = [];
  glabApiLog: string[] = [];
  /** The forge reads late: for the first `staleReads` views the pull request is shown at `staleHead`, the head it had before a push. */
  staleHead = "";
  staleReads = 0;
  /** The forge confirms late: for `lateConfirm` views after a call that switches auto-merge on it still shows auto-merge off. */
  lateConfirm = 0;
  private lateLeft = 0;
  /** The merged pull requests into main, newest first; `mergedFail`: the forge does not answer that question. */
  merged: { head: string; commit: string; url: string; fork?: boolean }[] = [];
  mergedFail = false;
  /** The forge answers for the newest, and not for one branch by its name. */
  mergedOneFails = false;
  /** Filler rows a question about every merged pull request brings instead of `merged`: a forge with more than one page. */
  mergedPage = 0;

  /** The rows a question about merged pull requests brings: from one head, or the newest of all. */
  private mergedRows(args: readonly string[], flag: string): typeof this.merged {
    const at = args.indexOf(flag);
    if (at >= 0) return this.merged.filter((m) => m.head === args[at + 1]);
    if (this.mergedPage > 0) return Array.from({ length: this.mergedPage }, (_, i) => ({ head: `other/${i}`, commit: "0".repeat(40), url: `https://github.com/example/example/pull/${1000 + i}` }));
    return this.merged;
  }

  private readonly origin: string;

  constructor(dir: string, origin: string) {
    super(dir);
    this.origin = origin;
  }

  private prWords(): [string, string, string] {
    const [s = "OPEN", d = "false", a = "off"] = (this.pr ?? "OPEN false off").split(/\s+/);
    return [s, d, a];
  }

  private originTip(branch: string): string {
    try {
      return git(this.origin, "rev-parse", `refs/heads/${branch}`).trim();
    } catch {
      return "";
    }
  }

  override gh(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    if (args[0] === "api") {
      const target = args[1] ?? "";
      if (target.includes("/rules/branches/")) return this.rulesFail ? fail(1, "") : ok0(`${this.rules}\n`);
      if (target.includes("/branches/")) return this.protection === undefined ? fail(1, "") : ok0(this.protection);
      return ok0("");
    }
    switch (two) {
      case "auth status":
        return ok0("");
      case "pr list":
        if (line.includes("--state merged")) {
          if (this.mergedFail || (this.mergedOneFails && args.includes("--head"))) return fail(1, "HTTP 502: Bad gateway\n");
          return ok0(this.mergedRows(args, "--head").map((m) => `${m.head}\t${m.commit}\t${m.url}\t${m.fork === true}\n`).join(""));
        }
        if (line.includes("--base main")) return ok0(this.openMain);
        if (line.includes("--base staging")) return ok0(this.stagingRow);
        return ok0(this.headOnly);
      case "pr create": {
        const rest = args.slice(2);
        this.createArgv = `${rest.join("\n")}\n`;
        this.pr = undefined;
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === "--body-file") this.createBody = fs.readFileSync(rest[i + 1] as string, "utf8");
          if (rest[i] === "--head") this.prBranch = rest[i + 1];
          if (rest[i] === "--draft") this.pr = "OPEN true off";
        }
        return ok0("https://github.com/example/example/pull/7\n");
      }
      case "pr view": {
        const [s, d, a] = this.prWords();
        let h = this.originTip(this.prBranch ?? "task/T-1");
        if (this.staleReads > 0) {
          this.staleReads--;
          h = this.staleHead;
        }
        let shown = a;
        if (this.lateLeft > 0) {
          this.lateLeft--;
          shown = "off";
        }
        return ok0(`${s} ${d} ${h === "" ? "-" : h} ${shown}\n`);
      }
      case "repo view":
        return ok0(`${this.repoAnswer}\n`);
      case "pr merge": {
        const rest = args.slice(2).join(" ");
        this.mergeLog.push(rest);
        const [s, d] = this.prWords();
        if (rest.includes("--disable-auto")) {
          if (this.disableFail !== undefined) return fail(1, this.disableFail);
          this.pr = `${s} ${d} off`;
        } else {
          if (this.mergeFail !== undefined) return fail(1, this.mergeFail);
          this.pr = this.mergeNow ? "MERGED false off" : `${s} ${d} on`;
          this.lateLeft = this.lateConfirm;
        }
        return ok0("");
      }
      case "pr ready": {
        this.readyLog.push(args.slice(2).join(" "));
        const [s, , a] = this.prWords();
        this.pr = `${s} true ${a}`;
        return ok0("");
      }
      default:
        return ok0("");
    }
  }

  override glab(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    switch (two) {
      case "auth status":
        return ok0("");
      case "mr list":
        if (args.includes("--merged")) {
          if (this.mergedFail) return fail(1, "502 Bad gateway\n");
          const mrs = this.mergedRows(args, "--source-branch").map((m) => ({ source_branch: m.head, sha: m.commit, web_url: m.url, source_project_id: m.fork === true ? 8 : 5, target_project_id: 5 }));
          return ok0(`${JSON.stringify(mrs)}\n`);
        }
        return ok0(line.includes("--target-branch main") ? `${this.glabList ?? "[]"}\n` : "[]\n");
      case "mr update":
        this.glabUpdateLog.push(args.slice(2).join(" "));
        return ok0("");
      case "api -X":
        this.glabApiLog.push(line);
        this.glabMr = DEFAULT_MR;
        return ok0("");
      case "mr create":
        return ok0("https://gitlab.example/example/example/-/merge_requests/99\n");
      case "mr view": {
        let mr = this.glabMr ?? DEFAULT_MR;
        if (this.staleReads > 0) {
          this.staleReads--;
          mr = mr.replace(/}$/, `,"sha":"${this.staleHead}"}`);
        }
        if (this.lateLeft > 0) {
          this.lateLeft--;
          return ok0(`${mr.replace('"merge_when_pipeline_succeeds":true', '"merge_when_pipeline_succeeds":false')}\n`);
        }
        return ok0(`${mr}\n`);
      }
      case "api projects/:id":
        return ok0(`${this.glabProjectJson ?? DEFAULT_PROJECT}\n`);
      case "mr merge":
        this.glabMergeLog.push(args.slice(2).join(" "));
        this.lateLeft = this.lateConfirm;
        this.glabMr = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
        return ok0("");
      default:
        return ok0("");
    }
  }
}

/** What a test says about a git call the real git must not answer: its answer, or undefined for the real one. */
export type GitHook = (args: readonly string[], opts: ExecOpts | undefined, real: () => Promise<ExecResult>) => Promise<ExecResult> | undefined;

/** The refusal of a git that cannot reach its remote, for any call naming `verb`. */
export const gitFailsOn =
  (verb: string): GitHook =>
  (args) =>
    args.includes(verb)
      ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: could not read from remote repository\n") })
      : undefined;

/** A git that tells its messages in German unless LC_ALL is C, as a git with translations does. */
export const germanGit: GitHook = (args, opts, real) => {
  if (!args.includes("fetch") || opts?.env?.["LC_ALL"] === "C") return undefined;
  return real().then((r) => ({ ...r, stderr: Buffer.from(r.stderr.toString("utf8").replace("couldn't find remote ref", "Konnte Remote-Referenz nicht finden")) }));
};

/** `jig <argv>` in-process in `cwd`, as task-helpers' `jig`, with a hook in front of git. */
function jigHooked(cwd: string, argv: readonly string[], env: Record<string, string>, f: Forge, hook: GitHook | undefined): Promise<Result> {
  const wrapExec = (base: ExecFn): ExecFn => (cmd: ExecCmd, args, opts) => {
    if (cmd === "git" && hook !== undefined) {
      const mine = hook(args, opts, () => base(cmd, args, opts));
      if (mine !== undefined) return mine;
    }
    return base(cmd, args, opts);
  };
  return jig(cwd, argv, { env, forge: f, wrapExec });
}

export type Run = Result & { all: string };

interface Hooks {
  before(fn: () => Promise<void> | void): void;
  after(fn: () => void): void;
}

let templateRoot: string | undefined;

/** The config of the project: the staging flow on GitHub. */
const CONFIG = "git.base_branch: main\nforge: github\ngit.branch_template: task/{id}\ngit.flow: staging\ngit.staging_branch: staging\n";

/** Registers the hooks that build the shared project once for a test file and remove it after. */
export function useTemplate(h: Hooks): void {
  h.before(async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-promote-tpl-")));
    templateRoot = root;
    const dir = path.join(root, "project");
    fs.mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main", ".");
    git(dir, "commit", "-q", "--allow-empty", "-m", "init");
    fs.mkdirSync(path.join(dir, ".ai"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), CONFIG);
    fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
    fs.writeFileSync(path.join(dir, "VERSION"), "1.0.0\n");
    fs.writeFileSync(path.join(dir, "shared.txt"), "base\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "fixture: the staging flow");
    git(dir, "branch", "-q", "staging", "main");
    const origin = path.join(root, "origin.git");
    git(dir, "clone", "-q", "--bare", ".", origin);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "fetch", "-q", "origin");
    fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "agent.git: pr\n");
    const p = new Promo(root, true);
    await p.ok("task", "new", "T-1");
    await p.ok("task", "start", "T-1");
    await p.commitTask("T-1", "one.txt", "work of T-1");
    p.land("T-1");
  });
  h.after(() => {
    if (templateRoot !== undefined) fs.rmSync(templateRoot, { recursive: true, force: true });
  });
}

/** The project of `promote_setup`, in a directory of its own with its bare origin beside it. */
export class Promo {
  readonly root: string;
  readonly dir: string;
  readonly origin: string;
  readonly stub: PromoStub;
  readonly forge: Forge;
  readonly env: Record<string, string>;

  constructor(root: string, building = false) {
    this.root = root;
    this.dir = path.join(root, "project");
    this.origin = path.join(root, "origin.git");
    this.stub = new PromoStub(this.dir, this.origin);
    this.forge = forge([
      { cmd: "gh", match: /^/, answer: (a) => this.stub.gh(a) },
      { cmd: "glab", match: /^/, answer: (a) => this.stub.glab(a) },
    ]);
    this.env = { PATH: `${installPrograms(path.join(root, "bin"))}${path.delimiter}${process.env["PATH"] ?? ""}` };
    if (!building) this.git("remote", "set-url", "origin", this.origin);
  }

  /** A copy of the shared project in a directory of its own, removed with the test. */
  static copy(t: { after(fn: () => void): void }): Promo {
    if (templateRoot === undefined) throw new Error("useTemplate() was not called");
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-promote-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.cpSync(templateRoot, root, { recursive: true, force: true });
    fs.rmSync(path.join(root, "bin"), { recursive: true, force: true });
    return new Promo(root);
  }

  // --- running jig ---

  /** `jig <argv>` in the project (or `cwd`), with `env` over the PATH that finds the forge's programs. */
  async run(...argv: string[]): Promise<Run> {
    return this.runAt(this.dir, {}, undefined, ...argv);
  }

  async runAt(cwd: string, env: Record<string, string>, hook: GitHook | undefined, ...argv: string[]): Promise<Run> {
    const r = await jigHooked(cwd, argv, { ...this.env, ...env }, this.forge, hook);
    return { ...r, all: r.out + r.err };
  }

  /** `jig` with a git the test controls. */
  runHooked(hook: GitHook, ...argv: string[]): Promise<Run> {
    return this.runAt(this.dir, {}, hook, ...argv);
  }

  /** `jig` in a clone with CI set: a runner. */
  runOnRunner(cwd: string, ...argv: string[]): Promise<Run> {
    return this.runAt(cwd, { CI: "true" }, undefined, ...argv);
  }

  async ok(...argv: string[]): Promise<string> {
    const r = await this.run(...argv);
    if (r.code !== 0) throw new Error(`jig ${argv.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
    return r.out;
  }

  // --- git ---

  git(...args: string[]): string {
    return git(this.dir, ...args);
  }

  /** A git call that may fail: its result. */
  gitTry(cwd: string, ...args: string[]): { code: number; stdout: string; stderr: string } {
    return proc("git", args, { cwd, env: cleanEnv(gitEnv(cwd)) });
  }

  rev(ref: string): string {
    return this.git("rev-parse", ref).trim();
  }

  short(ref: string): string {
    return this.git("rev-parse", "--short", ref).trim();
  }

  /** `git ls-remote origin <ref>`: the commit, or "". */
  remoteRef(ref: string): string {
    return this.git("ls-remote", "origin", ref).split("\t")[0] ?? "";
  }

  head(): string {
    return this.git("symbolic-ref", "--short", "HEAD").trim();
  }

  write(rel: string, text: string, cwd = this.dir): void {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  }

  /** File `<file>` with `<text>` in the checkout and commit it as `<message>`. */
  commit(file: string, text: string, message: string): void {
    this.write(file, `${text}\n`);
    this.git("add", file);
    this.git("commit", "-q", "-m", message);
  }

  /** A commit of the tracked changes, `git commit -am`. */
  commitAll(message: string): void {
    this.git("commit", "-q", "-am", message);
  }

  /** `promote_task`'s commit and push: <text> in <file> on the task's branch, "Work of <id>". */
  async commitTask(id: string, file: string, text: string): Promise<void> {
    this.write(file, `${text}\n`);
    this.git("add", file);
    this.git("commit", "-q", "-m", `Work of ${id}`);
    this.git("push", "-q", "origin", `task/${id}`);
  }

  /** `promote_task <id> <file> <text>`: file and start task <id> from main, commit <text> into <file>, push it. */
  async task(id: string, file: string, text: string): Promise<void> {
    this.git("checkout", "-q", "main");
    await this.ok("task", "new", id);
    await this.ok("task", "start", id);
    await this.commitTask(id, file, text);
  }

  /** `promote_task_from <id> <ref> <file>`: task <id> filed and started, its branch moved to <ref>, a commit on top, pushed. */
  async taskFrom(id: string, ref: string, file: string): Promise<void> {
    this.git("checkout", "-q", "main");
    await this.ok("task", "new", id);
    await this.ok("task", "start", id);
    this.git("reset", "-q", "--hard", ref);
    this.write(file, `work of ${id}\n`);
    this.git("add", file);
    this.git("commit", "-q", "-m", `Work of ${id}`);
    this.git("push", "-q", "-f", "origin", `task/${id}`);
  }

  /** `promote_land <id>`: merge task/<id> into staging as a person landing it would; the checkout goes back. */
  land(id: string, branch = `task/${id}`, message = `Land ${id} on staging`): void {
    const back = this.head();
    this.git("push", "-q", "origin", branch);
    this.git("checkout", "-q", "staging");
    this.git("merge", "-q", "--no-ff", "-m", message, branch);
    this.git("push", "-q", "origin", "staging");
    this.git("checkout", "-q", back);
  }

  /** `git <args>` as another author. */
  gitAs(env: Record<string, string>, ...args: string[]): string {
    const r = proc("git", args, { cwd: this.dir, env: cleanEnv({ ...gitEnv(this.dir), ...env }) });
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  }

  /** `fn` on origin's <branch> in this checkout, then pushed; the checkout goes back. */
  private onBranch(branch: string, fn: () => void): void {
    const back = this.head();
    this.git("checkout", "-q", "-B", branch, `origin/${branch}`);
    fn();
    this.git("push", "-q", "origin", branch);
    this.git("checkout", "-q", back);
  }

  /** A squash merge of <from> into <into>, as a forge does it: one new commit with the whole change, pushed. */
  squash(from: string, into: string, message: string): void {
    this.onBranch(into, () => {
      this.git("merge", "--squash", "-q", from);
      this.git("commit", "-q", "-m", message);
    });
  }

  /** A rebase merge of <from> into <into>: its commits cherry-picked one by one on top of <into>, pushed. */
  rebase(from: string, into: string): void {
    this.onBranch(into, () => {
      const shas = this.git("rev-list", "--reverse", "--no-merges", `${into}..${from}`).split("\n").filter((l) => l !== "");
      this.git("cherry-pick", ...shas);
    });
  }

  /** The forge knows a merged pull request from task/<id> into main, merged while the branch stood at <commit>. */
  mergedPr(id: string, commit = this.rev(`origin/task/${id}`), url = `https://github.com/example/example/pull/${50 + this.stub.merged.length}`): string {
    this.stub.merged.unshift({ head: `task/${id}`, commit, url });
    return url;
  }

  /** A commit of a colleague straight onto origin's <branch>: it moves on, and it is nobody's work of this person. */
  colleague(branch: string, file: string, text: string, message = `Colleague changes ${file}`): void {
    this.onBranch(branch, () => {
      this.write(file, `${text}\n`);
      this.git("add", file);
      this.gitAs({ GIT_AUTHOR_NAME: "colleague", GIT_AUTHOR_EMAIL: "colleague@test" }, "commit", "-q", "-m", message);
    });
  }

  /** A squash of single commits, as a forge squashes a branch that already has other work squashed: one new commit with their change. */
  squashPick(shas: readonly string[], into: string, message: string): void {
    this.onBranch(into, () => {
      this.git("cherry-pick", "-n", ...shas);
      this.git("commit", "-q", "-m", message);
    });
  }

  /** A merge commit of <from> into origin's <into>, pushed. */
  merge(into: string, from: string, message: string): void {
    this.onBranch(into, () => this.git("merge", "-q", "--no-ff", "-m", message, from));
  }

  /** A commit of this person straight onto origin's <branch>. */
  own(branch: string, file: string, text: string, message: string): void {
    this.onBranch(branch, () => {
      this.write(file, `${text}\n`);
      this.git("add", file);
      this.git("commit", "-q", "-m", message);
    });
  }

  /** The task's branch gone from here and from origin, and the task closed. */
  retire(id: string): void {
    this.git("checkout", "-q", "main");
    this.git("branch", "-D", "-q", `task/${id}`);
    this.git("push", "-q", "origin", "--delete", `task/${id}`);
    this.rewriteState(id, (x) => x.replace(/^status: .*$/m, "status: consolidated"));
  }

  /** `promote_merge_dep`: T-2 landed on staging, then merged into task/T-1, which lands again. */
  async mergeDep(): Promise<void> {
    await this.task("T-2", "two.txt", "work of T-2");
    this.land("T-2");
    this.git("checkout", "-q", "task/T-1");
    this.git("merge", "-q", "--no-ff", "-m", "Merge task/T-2 into task/T-1", "task/T-2");
    this.git("push", "-q", "origin", "task/T-1");
    this.land("T-1");
  }

  /** `promote_conflict`: main changes shared.txt one way and T-1, landed on staging, another. */
  conflict(): void {
    this.git("checkout", "-q", "main");
    this.write("shared.txt", "main side\n");
    this.commitAll("Main changes shared.txt");
    this.git("push", "-q", "origin", "main");
    this.git("checkout", "-q", "task/T-1");
    this.write("shared.txt", "task side\n");
    this.commitAll("T-1 changes shared.txt");
    this.land("T-1");
  }

  /** A clone of origin, the way a CI runner has one: no workspace, no queue, no agent.git. */
  clone(name = "runner"): string {
    const dir = path.join(this.root, name);
    git(this.root, "clone", "-q", this.origin, name);
    return dir;
  }

  /** `assert_nothing_sent`: no pull request was opened, and origin's task/T-1 is still <sha>. */
  assertNothingSent(sha: string): void {
    assert.equal(this.stub.createArgv, undefined, "a pull request was opened");
    assert.equal(this.remoteRef("refs/heads/task/T-1"), sha, "task/T-1 must not be pushed");
  }

  // --- settings ---

  /** Rewrite the line of `key` in the project's config.yaml. */
  cfgSet(key: string, value: string): void {
    const file = path.join(this.dir, ".ai", "config.yaml");
    const text = fs.readFileSync(file, "utf8");
    const re = new RegExp(`^${key.replace(/\./g, "\\.")}:.*$`, "m");
    fs.writeFileSync(file, text.replace(re, () => `${key}: ${value}`));
  }

  cfgAppend(line: string): void {
    fs.appendFileSync(path.join(this.dir, ".ai", "config.yaml"), `${line}\n`);
  }

  /** Set a key of this clone's own settings, replacing its line. */
  localSet(key: string, value: string, cwd = this.dir): void {
    const file = path.join(cwd, ".ai", "config.local.yaml");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`)) : [];
    lines.push(`${key}: ${value}`);
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
  }

  /** `promote_auto <agent.git>`: git.promote_merge: auto, and agent.git set to <level> in this clone. */
  auto(level: string): void {
    this.cfgAppend("git.promote_merge: auto");
    this.localSet("agent.git", level);
  }

  /** `promote_stub_glab`: GitLab is the forge. */
  gitlab(): void {
    this.cfgSet("forge", "gitlab");
  }

  /** The task's state file, rewritten through `fn`. */
  rewriteState(id: string, fn: (text: string) => string): void {
    const f = path.join(taskDir(this.dir, id), "state");
    fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
  }

  state(id: string): string {
    return fs.readFileSync(path.join(taskDir(this.dir, id), "state"), "utf8");
  }

  /** `promote_by_human_setup`: promote_setup with agent.git none and T-1 ready, as the person's page finds it. */
  byHuman(): void {
    this.localSet("agent.git", "none");
    this.rewriteState("T-1", (x) => x.replace(/^status: .*$/m, "status: ready"));
  }

  /** The recorded forge calls, one a line (gh.log, glab.log). */
  calls(): string {
    return this.forge.calls.join("\n");
  }

  /** The number of `pr create` calls. */
  creates(): number {
    return this.forge.calls.filter((c) => c.startsWith("gh pr create")).length;
  }

  /** Whether the forge was asked to open a pull request from <branch> into main (`promote_created`). */
  created(branch: string): boolean {
    return this.forge.calls.some((c) => c.startsWith(`gh pr create --base main --head ${branch} `));
  }

  /** The revision of the clone's tasks, as `jig task list --json` reports it. */
  async revision(): Promise<number> {
    const r = await this.run("task", "list", "--json");
    const m = /"revision":(\d+)/.exec(r.out);
    if (m === null) throw new Error(`no revision in: ${r.out}`);
    return Number(m[1]);
  }
}

/** The `error.code` of the envelope in `out`, or "". */
export function errorCode(out: string): string {
  return /"error":\{"code":"([^"]*)"/.exec(out)?.[1] ?? "";
}

/** Task <id> with two commits on one file, pushed. The checkout is on its branch. */
export async function twoCommits(p: Promo, id = "T-2"): Promise<void> {
  await p.task(id, "two.txt", "first");
  p.commit("two.txt", "first\nsecond", `Second of ${id}`);
  p.git("push", "-q", "origin", `task/${id}`);
}

/** A fix on T-2's branch after its test, pushed. */
export function fix(p: Promo, text = "first\nsecond\nfix"): string {
  p.git("checkout", "-q", "task/T-2");
  p.commit("two.txt", text, "Fix after the test");
  p.git("push", "-q", "origin", "task/T-2");
  return p.rev("task/T-2");
}

/** A file of two stanzas alike but for the timeout, far enough apart for a hunk not to see the other. */
export const stanzas = (a: string, b: string): string =>
  [a, b].map((v, i) => [`[${i}]`, "host: x", "port: 1", "retry: 1", `timeout: ${v}`, "log: on", "tls: on", "end"].join("\n")).join("\n");
