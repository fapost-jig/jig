// What the tests of `jig task promote` of the new kind share (convention-test-layers; promote-*.test.ts): the fake forge
// that answers for GitHub and GitLab, the base project built once per file, small helpers on git alone, and `promoteRun`, a
// run of the core's promotion over a copy of the project. It imports only kit.ts, helpers.ts and src/core/, so a test file
// that imports it stays out of the dispatcher.
//
// The fake forge has two faces: `asPromoteForge()` is a `PromoteForge` that starts no process (layer 1: the merge decision on
// data), and `rules()` are the rules `coreCtx` answers `gh` and `glab` with (layer 2: the core on real git).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Forge } from "../src/core/forge/forge.ts";
import type { NetResult } from "../src/core/forge/net.ts";
import { JigError } from "../src/core/errors.ts";
import { stagingAck } from "../src/core/staging/ack.ts";
import { stagingDrift } from "../src/core/staging/drift.ts";
import { stagingStates } from "../src/core/staging/parked.ts";
import { branchIds, judgePromotion, PromotionMerge, sendPromotion, taskPromote, testedCommit } from "../src/core/task/promote.ts";
import type { PromoteAnswer } from "../src/core/task/promote.ts";
import type { Judged, PromoteForge, PromoteRun, PromoteSend, Sent } from "../src/core/task/promote.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskStart } from "../src/core/task/start.ts";
import { copyProject, coreCtx, git, keepStray, prototype, writeFile } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, ForgeAnswer, ForgeRule, TestCtx } from "./kit.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { gitEnv } from "./kit.ts";
import { GL_405, glabError } from "./forge-stub.ts";

export const PR7 = "https://github.com/example/example/pull/7";
export const PR5 = "https://github.com/example/example/pull/5";
export const PR3 = "https://github.com/example/example/pull/3";
export const MR99 = "https://gitlab.example/example/example/-/merge_requests/99";
export const MR98 = "https://gitlab.example/example/example/-/merge_requests/98";

const ok0 = (stdout: string): ForgeAnswer => ({ code: 0, stdout });
const fail = (code: number, stderr: string): ForgeAnswer => ({ code, stderr });

const DEFAULT_MR = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":false}';
const DEFAULT_PROJECT = '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":null}';

/**
 * A merge request as `glab mr list --output json` prints one (the order and the escapes of a real project): the author,
 * with a `web_url` of their own and a `state`, comes before the merge request's `web_url`, and Go writes `&`, `<` and `>`
 * as \\u escapes.
 */
export function glabRow(iid: number, title: string, o: { source?: string; target?: string; sha?: string } = {}): string {
  const row = {
    id: 599935000 + iid,
    iid,
    target_branch: o.target ?? "main",
    source_branch: o.source ?? "task/T-1",
    project_id: 5,
    title,
    state: "opened",
    author: { id: 1, username: "someone", name: "Some One", state: "active", web_url: "https://gitlab.example/someone" },
    source_project_id: 5,
    target_project_id: 5,
    draft: false,
    sha: o.sha ?? "0".repeat(40),
    web_url: `https://gitlab.example/example/example/-/merge_requests/${iid}`,
  };
  return JSON.stringify(row).replaceAll("&", "\\u0026").replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

/** A head the layer-1 tests give the pull request: a commit's name, not a commit. */
export const TIP = "1111111111111111111111111111111111111111";

export { takeStrays } from "./kit.ts";

/** A call `PromoForge` models no answer for: refused, and kept as a stray of kit.ts, which fails the test file. */
function stray(cmd: "gh" | "glab", args: readonly string[]): ForgeAnswer {
  keepStray(cmd, args);
  return fail(1, `fake forge: unexpected ${cmd} call: ${args.join(" ")}\n`);
}

/** Whether an `api` call only reads: no method named and no field sent. */
const readsOnly = (args: readonly string[]): boolean => !args.some((a) => /^(?:-[XfF]|--(?:method|field|raw-field|input|form)\b)/.test(a));

/**
 * The `gh` and `glab` of the promotion tests: their answers are fields a test sets, and the calls that change something are
 * recorded (`mergeLog`, `readyLog`, `createArgv`, `createBody`, and for GitLab `glabMergeLog`, `glabUpdateLog`, `glabApiLog`).
 * The pull request's head is the field `prHead` ("" shows as `-`): no git is asked.
 */
export class PromoForge {
  /** What `pr list --base main` prints (a url, with its newline); "" for none. */
  openMain = "";
  /** "<url>\t<title>\n" for `pr list --base staging`. */
  stagingRow = "";
  /** What a `pr list` naming no base prints. */
  headOnly = "";
  /** "<STATE> <draft> <auto>"; undefined is "OPEN false off". */
  pr: string | undefined;
  /** The head the forge shows for the pull request. */
  prHead = "";
  /** What separates the words of the `pr view` answer: gh prints spaces, a `read` takes tabs as well. */
  viewSeparator = " ";
  repoAnswer = "true true";
  rules_ = "1";
  rulesFail = false;
  /** What the classic protection call prints; undefined makes it fail. */
  protection: string | undefined;
  mergeFail: string | undefined;
  mergeNow = false;
  disableFail: string | undefined;
  mergeLog: string[] = [];
  readyLog: string[] = [];
  createArgv: string | undefined;
  createBody: string | undefined;
  /** Every call, as `<cmd> <argv joined by spaces>`. */
  calls: string[] = [];
  // glab
  glabMr: string | undefined;
  glabProjectJson: string | undefined;
  /** The open merge requests into main, and those into staging; `glabListFail`: the forge does not answer a list. */
  glabList: string | undefined;
  glabStagingList: string | undefined;
  glabListFail = false;
  /** `mr view` answers this many times and then fails. */
  glabViewsLeft: number | undefined;
  glabCancelFail = false;
  /** GitLab answers 405 to this many calls that switch auto-merge on. */
  glabRefusals = 0;
  /** Every call that switches auto-merge on fails with this, and not with GitLab's 405: a gateway, a timeout. */
  glabMergeError: string | undefined;
  /** What `mr view` answers once GitLab has refused: a push that came in between. */
  glabAfterRefusal: string | undefined;
  /** For this many views the merge request reads `locked`: GitLab is merging it. */
  glabLockedReads = 0;
  /** The pull requests from a task's branch into staging, newest first; `stagingHeadsFail`: no answer. */
  stagingHeads: PromoForge["merged"] = [];
  stagingHeadsFail = false;
  glabMergeLog: string[] = [];
  glabUpdateLog: string[] = [];
  glabApiLog: string[] = [];
  /** Each `PUT` on a merge request, and whether the forge refuses it. */
  glabPutLog: string[] = [];
  glabPutFail = false;
  /** The merged pull requests into main, newest first; `mergedFail`: the forge does not answer that question. */
  merged: { head: string; commit: string; url: string; fork?: boolean }[] = [];
  mergedFail = false;
  /** Filler rows a question about every merged pull request brings instead of `merged`: a forge with more than one page. */
  mergedPage = 0;
  /** The forge answers for the newest, and not for one branch by its name. */
  mergedOneFails = false;
  /** The forge reads late: for the first `staleReads` views the pull request is shown at `staleHead`, the head from before a push. */
  staleHead = "";
  staleReads = 0;
  /** The forge confirms late: for `lateConfirm` views after a call that switches auto-merge on it still shows it off. */
  lateConfirm = 0;
  private lateLeft = 0;

  /** The rows a question about merged pull requests brings: from one head, or the newest of all; undefined for no answer. */
  private mergedRows(args: readonly string[], flag: string): PromoForge["merged"] | undefined {
    const at = args.indexOf(flag);
    if (this.mergedFail || (this.mergedOneFails && at >= 0)) return undefined;
    if (at >= 0) return this.merged.filter((m) => m.head === args[at + 1]);
    if (this.mergedPage > 0) return Array.from({ length: this.mergedPage }, (_, i) => ({ head: `other/${i}`, commit: "0".repeat(40), url: `https://github.com/example/example/pull/${1000 + i}` }));
    return this.merged;
  }

  /** The forge knows a merged pull request from task/<id> into main, merged while the branch stood at <commit>. */
  mergedPr(id: string, commit: string, url = `https://github.com/example/example/pull/${50 + this.merged.length}`): string {
    this.merged.unshift({ head: `task/${id}`, commit, url });
    return url;
  }

  /** What a question for the heads of a branch's pull requests into staging answers; undefined for no answer. */
  private headRows(args: readonly string[], flag: string): PromoForge["merged"] | undefined {
    return this.stagingHeadsFail ? undefined : this.stagingHeads.filter((m) => m.head === args[args.indexOf(flag) + 1]);
  }

  /** One more view: whether it still shows the head from before the push. */
  private shownStale(): boolean {
    return this.staleReads > 0 && this.staleReads-- > 0;
  }

  /** One more view: whether it does not show the auto-merge switched on yet. */
  private shownLate(): boolean {
    return this.lateLeft > 0 && this.lateLeft-- > 0;
  }

  private prWords(): [string, string, string] {
    const [s = "OPEN", d = "false", a = "off"] = (this.pr ?? "OPEN false off").split(/\s+/);
    return [s, d, a];
  }

  gh(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    this.calls.push(`gh ${line}`);
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    if (args[0] === "api") {
      const target = args[1] ?? "";
      if (!readsOnly(args)) return stray("gh", args);
      if (target.includes("/rules/branches/")) return this.rulesFail ? fail(1, "") : ok0(`${this.rules_}\n`);
      if (target.includes("/branches/")) return this.protection === undefined ? fail(1, "") : ok0(this.protection);
      return stray("gh", args);
    }
    switch (two) {
      case "auth status":
        return ok0("");
      case "pr list":
        if (line.includes("--state merged")) {
          const rows = this.mergedRows(args, "--head");
          if (rows === undefined) return fail(1, "HTTP 502: Bad gateway\n");
          return ok0(rows.map((m) => `${m.head}\t${m.commit}\t${m.url}\t${m.fork === true}\n`).join(""));
        }
        if (line.includes("--state all") && line.includes("headRefOid")) {
          const rows = this.headRows(args, "--head");
          if (rows === undefined) return fail(1, "HTTP 502: Bad gateway\n");
          return ok0(rows.map((m) => `${m.head}\t${m.commit}\t${m.url}\t${m.fork === true}\n`).join(""));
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
          if (rest[i] === "--draft") this.pr = "OPEN true off";
        }
        return ok0("https://github.com/example/example/pull/7\n");
      }
      case "pr view": {
        const [s, d, a] = this.prWords();
        const h = this.shownStale() ? this.staleHead : this.prHead;
        return ok0([s, d, h === "" ? "-" : h, this.shownLate() ? "off" : a].join(this.viewSeparator) + "\n");
      }
      case "repo view":
        return ok0(`${this.repoAnswer}\n`);
      case "pr merge": {
        const rest = args.slice(2).join(" ");
        if (!args.includes("--auto") && !args.includes("--disable-auto")) return stray("gh", args);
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
        if (!args.includes("--undo")) return stray("gh", args);
        this.readyLog.push(args.slice(2).join(" "));
        const [s, , a] = this.prWords();
        this.pr = `${s} true ${a}`;
        return ok0("");
      }
      default:
        return stray("gh", args);
    }
  }

  glab(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    this.calls.push(`glab ${line}`);
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    switch (two) {
      case "auth status":
        return ok0("");
      case "mr list":
        if (args.includes("--merged")) {
          const rows = this.mergedRows(args, "--source-branch");
          if (rows === undefined) return fail(1, "502 Bad gateway\n");
          const mrs = rows.map((m) => ({ source_branch: m.head, sha: m.commit, web_url: m.url, source_project_id: m.fork === true ? 8 : 5, target_project_id: 5 }));
          return ok0(`${JSON.stringify(mrs)}\n`);
        }
        if (this.glabListFail) return fail(1, glabError("502 Bad gateway."));
        if (args.includes("--all") && args.includes("--per-page")) {
          const rows = this.headRows(args, "--source-branch");
          if (rows === undefined) return fail(1, glabError("502 Bad gateway."));
          const mrs = rows.map((m) => ({ source_branch: m.head, sha: m.commit, web_url: m.url, source_project_id: m.fork === true ? 8 : 5, target_project_id: 5 }));
          return ok0(`${JSON.stringify(mrs)}\n`);
        }
        return ok0(`${(line.includes("--target-branch main") ? this.glabList : this.glabStagingList) ?? "[]"}\n`);
      case "mr update":
        if (!args.includes("--draft")) return stray("glab", args);
        this.glabUpdateLog.push(args.slice(2).join(" "));
        return ok0("");
      case "api -X":
        if (/^PUT projects\/:id\/merge_requests\/\d+ /.test(args.slice(2).join(" "))) {
          this.glabPutLog.push(args.slice(2).join(" "));
          if (this.glabPutFail) return fail(1, glabError("403 Forbidden."));
          this.glabMr = (this.glabMr ?? DEFAULT_MR).replace('"squash":true', '"squash":false');
          return ok0("{}\n");
        }
        if (!/^POST projects\/:id\/merge_requests\/\d+\/cancel_merge_when_pipeline_succeeds$/.test(args.slice(2).join(" "))) return stray("glab", args);
        this.glabApiLog.push(line);
        if (this.glabCancelFail) return fail(1, glabError("403 Forbidden."));
        this.glabMr = DEFAULT_MR;
        return ok0("");
      case "mr create":
        return ok0("https://gitlab.example/example/example/-/merge_requests/99\n");
      case "mr view": {
        if (this.glabViewsLeft !== undefined && this.glabViewsLeft-- <= 0) return fail(1, glabError("502 Bad gateway."));
        let mr = this.glabMr ?? DEFAULT_MR;
        if (this.shownStale()) mr = mr.replace(/}$/, `,"sha":"${this.staleHead}"}`);
        if (this.shownLate()) mr = mr.replace('"merge_when_pipeline_succeeds":true', '"merge_when_pipeline_succeeds":false');
        if (this.glabLockedReads > 0 && this.glabLockedReads-- > 0) mr = mr.replace(/"state":"[a-z]+"/, '"state":"locked"');
        return ok0(`${mr}\n`);
      }
      case "api projects/:id":
        if (!readsOnly(args)) return stray("glab", args);
        return ok0(`${this.glabProjectJson ?? DEFAULT_PROJECT}\n`);
      case "mr merge":
        if (!args.includes("--auto-merge")) return stray("glab", args);
        this.glabMergeLog.push(args.slice(2).join(" "));
        if (this.glabRefusals > 0 && this.glabRefusals-- > 0) {
          this.glabMr = this.glabAfterRefusal ?? this.glabMr;
          return fail(1, GL_405);
        }
        if (this.glabMergeError !== undefined) {
          this.glabMr = this.glabAfterRefusal ?? this.glabMr;
          return fail(1, glabError(this.glabMergeError));
        }
        this.lateLeft = this.lateConfirm;
        this.glabMr = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
        return ok0("");
      default:
        return stray("glab", args);
    }
  }

  /** Layer 2: the rules `coreCtx` answers the core's `gh` and `glab` with. */
  rules(): ForgeRule[] {
    return [
      { cmd: "gh", match: /^/, answer: (a) => this.gh(a) },
      { cmd: "glab", match: /^/, answer: (a) => this.glab(a) },
    ];
  }

  /** Layer 1: the three calls the merge of a promotion makes, answered with no process. */
  asPromoteForge(kind: "github" | "gitlab" | "none" = "github"): PromoteForge {
    const net = (a: ForgeAnswer): NetResult => ({ code: a.code ?? 0, stdout: a.stdout ?? "", stderr: a.stderr ?? "" });
    return {
      forgeKind: () => Promise.resolve(kind),
      gh: (args) => Promise.resolve(net(this.gh(args))),
      glab: (args) => Promise.resolve(net(this.glab(args))),
    };
  }

  /** Whether the forge was asked to open a pull request from <branch> into main. */
  created(branch: string): boolean {
    return this.calls.some((c) => c.startsWith(`gh pr create --base main --head ${branch} `));
  }

  /** The number of `pr create` calls. */
  creates(): number {
    return this.calls.filter((c) => c.startsWith("gh pr create")).length;
  }
}

/** A file of two stanzas alike but for the timeout, far enough apart for a hunk not to see the other. */
export const stanzas = (a: string, b: string): string =>
  [a, b].map((v, i) => [`[${i}]`, "host: x", "port: 1", "retry: 1", `timeout: ${v}`, "log: on", "tls: on", "end"].join("\n")).join("\n");

// --- layer 1: the merge on data ---------------------------------------------------------------------------------------

/** A `PromotionMerge` over the fake forge, what it said and the seconds it asked to wait: no wait is a real one. */
export function mergeOf(f: PromoForge, kind: "github" | "gitlab" | "none" = "github"): { m: PromotionMerge; out(): string; err(): string; waited: number[] } {
  let out = "";
  let err = "";
  const waited: number[] = [];
  const m = new PromotionMerge(f.asPromoteForge(kind), (s) => (out += s), (s) => (err += s));
  m.wait = (seconds) => {
    waited.push(seconds);
    return Promise.resolve();
  };
  return { m, out: () => out, err: () => err, waited };
}

// --- the project ------------------------------------------------------------------------------------------------------

/** The config of the project: the staging flow on GitHub. */
const CONFIG = "git.base_branch: main\nforge: github\ngit.branch_template: task/{id}\ngit.flow: staging\ngit.staging_branch: staging\n";

/** `land`'s commit message: a person landing a task on staging. */
const landMessage = (id: string): string => `Land ${id} on staging`;

export const head = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
export const rev = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();
export const short = (dir: string, ref: string): string => git(dir, "rev-parse", "--short", ref).trim();
/** `git ls-remote origin <ref>`: the commit, or "". */
export const remoteRef = (dir: string, ref: string): string => git(dir, "ls-remote", "origin", ref).split("\t")[0] ?? "";

/** A git call that may fail: its result. */
export function gitTry(cwd: string, ...args: string[]): { code: number; stdout: string; stderr: string } {
  return proc("git", args, { cwd, env: cleanEnv(gitEnv(cwd)) });
}

/** `git <args>` as another author. */
export function gitAs(dir: string, env: Record<string, string>, ...args: string[]): string {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ ...gitEnv(dir), ...env }) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** File `<file>` with `<text>` and commit it as `<message>`. */
export function commit(dir: string, file: string, text: string, message: string): void {
  writeFile(dir, file, `${text}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", message);
}

/** `git commit -am`: the tracked changes. */
export function commitTracked(dir: string, message: string): void {
  git(dir, "commit", "-q", "-am", message);
}

/** `promote_land <id>`: merge <branch> into staging as a person landing it would; the checkout goes back. */
export function land(dir: string, id: string, branch = `task/${id}`, message = landMessage(id)): void {
  const back = head(dir);
  git(dir, "push", "-q", "origin", branch);
  git(dir, "checkout", "-q", "staging");
  git(dir, "merge", "-q", "--no-ff", "-m", message, branch);
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "checkout", "-q", back);
}

/** A task's branch as git alone has it, with no workspace: cut from <from>, one commit of <file>, pushed; the checkout goes back. */
export function taskBranch(dir: string, id: string, file: string, text: string, from = "main"): void {
  const back = head(dir);
  git(dir, "checkout", "-q", "-b", `task/${id}`, from);
  commit(dir, file, text, `Work of ${id}`);
  git(dir, "push", "-q", "origin", `task/${id}`);
  git(dir, "checkout", "-q", back);
}

/** `fn` on origin's <branch> in this checkout, then pushed; the checkout goes back. */
function onBranch(dir: string, branch: string, fn: () => void): void {
  const back = head(dir);
  git(dir, "checkout", "-q", "-B", branch, `origin/${branch}`);
  fn();
  git(dir, "push", "-q", "origin", branch);
  git(dir, "checkout", "-q", back);
}

/** A merge commit of <from> into origin's <into>, pushed. */
export function mergeInto(dir: string, into: string, from: string, message: string): void {
  onBranch(dir, into, () => git(dir, "merge", "-q", "--no-ff", "-m", message, from));
}

/** `promote_conflict`: main changes shared.txt one way and T-1, landed on staging, another. */
export function conflict(dir: string): void {
  git(dir, "checkout", "-q", "main");
  writeFile(dir, "shared.txt", "main side\n");
  commitTracked(dir, "Main changes shared.txt");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "task/T-1");
  writeFile(dir, "shared.txt", "task side\n");
  commitTracked(dir, "T-1 changes shared.txt");
  land(dir, "T-1");
}

/** `promote_merge_dep`: T-2 landed on staging, then merged into task/T-1, which lands again. */
export function mergeDep(dir: string): void {
  taskBranch(dir, "T-2", "two.txt", "work of T-2");
  land(dir, "T-2");
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge task/T-2 into task/T-1", "task/T-2");
  git(dir, "push", "-q", "origin", "task/T-1");
  land(dir, "T-1");
}

/** Rewrite the line of `key` in the project's config.yaml, or add it. */
export function configSet(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.yaml");
  const text = fs.readFileSync(file, "utf8");
  const re = new RegExp(`^${key.replace(/\./g, "\\.")}:.*$`, "m");
  fs.writeFileSync(file, re.test(text) ? text.replace(re, () => `${key}: ${value}`) : `${text}${key}: ${value}\n`);
}

/** Set a key of this clone's own settings, replacing its line. */
export function localSet(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`)) : [];
  lines.push(`${key}: ${value}`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
}

/** The task's state file, rewritten through `fn`. */
export function rewriteState(dir: string, id: string, fn: (text: string) => string): void {
  const f = path.join(dir, ".ai", "workspace", "tasks", id, "state");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
}

export const stateOf = (dir: string, id: string): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "state"), "utf8");

/** Another person's name and address, as git writes them. */
export const COLLEAGUE = "colleague <colleague@test>";

/** The files of the base project's main: the staging flow's config, what git ignores, a version and a shared file. */
const FIXTURE: ReadonlyArray<readonly [string, string]> = [
  [".ai/config.yaml", CONFIG],
  [".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\norigin.git/\n"],
  ["VERSION", "1.0.0\n"],
  ["shared.txt", "base\n"],
];

/**
 * A history built in one `git fast-import` and one push, not by a process a commit: the branches a scenario needs (task
 * branches, landings on staging, merges of a branch into another, a branch cut from another's tip) written as commands and
 * applied to a copy of the base project, whose files it knows (the "git" base: main with the fixture, staging and task/T-1
 * with `one.txt`). A merge commit takes its first parent's files and adds those only the merged branches have; what it
 * changes beyond that is said. Every branch it touches is pushed to origin, but those named by `unpushed`.
 */
export class Hist {
  private readonly lines: string[] = [];
  private readonly files = new Map<string, Map<string, string>>();
  private readonly touched = new Set<string>();
  private readonly local = new Set<string>();
  /** The second of the last commit of any history: a later history's commits are later, as a person's would be. */
  private static clock = 1700000000;
  private stopped = false;
  private readonly dropped = new Set<string>();

  /**
   * `base`: the files of the "git" base project (main with the fixture; staging and task/T-1 with `one.txt`); `fixture`: main and
   * staging with the fixture only; `none`: nothing, the history of a repository not yet made.
   */
  constructor(seed: "base" | "fixture" | "none" = "base") {
    if (seed === "none") return;
    const main = new Map<string, string>(FIXTURE);
    this.files.set("main", main);
    if (seed === "fixture") {
      this.files.set("staging", new Map(main));
      return;
    }
    const t1 = new Map(main).set("one.txt", "work of T-1\n");
    this.files.set("task/T-1", t1);
    this.files.set("staging", new Map(t1));
  }

  private data(text: string): string {
    return `data ${Buffer.byteLength(text)}\n${text}\n`;
  }

  /**
   * A commit on <branch>: <changes> (path to the whole text) on top of its tip, or of <o.from>'s where the branch is new or is
   * moved; a merge of <o.merge> into it, adding the paths only they have; `root`, the first commit of a repository. A path
   * changed to `null` is removed. <o.author> is who wrote it, the tests' own person by default; the committer is always that person.
   */
  commit(branch: string, message: string, changes: Record<string, string | null> = {}, o: { from?: string; merge?: readonly string[]; root?: boolean; author?: string } = {}): this {
    const tree = o.root === true ? new Map<string, string>() : o.from !== undefined ? new Map(this.files.get(o.from)) : this.files.get(branch);
    if (tree === undefined) throw new Error(`Hist: ${branch} is new and has no \`from\``);
    if (!this.stopped) Hist.clock++;
    const at = `${Hist.clock} +0000`;
    const author = o.author === undefined ? "" : `author ${o.author} ${at}\n`;
    let stream = `commit refs/heads/${branch}\n${author}committer jig-tests <tests@jig.invalid> ${at}\n${this.data(message)}`;
    // fast-import does not continue a branch of the repository by itself, and refuses a branch made from itself: the first
    // commit on one of the base's names origin's copy of its tip.
    if (o.from !== undefined) stream += `from refs/heads/${o.from}\n`;
    else if (o.root !== true && !this.touched.has(branch)) stream += `from refs/remotes/origin/${branch}\n`;
    for (const m of o.merge ?? []) stream += `merge refs/heads/${m}\n`;
    for (const m of o.merge ?? []) {
      for (const [path, text] of this.files.get(m) ?? []) {
        if (tree.has(path)) continue;
        tree.set(path, text);
        stream += `M 100644 inline ${path}\n${this.data(text)}`;
      }
    }
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) {
        tree.delete(path);
        stream += `D ${path}\n`;
        continue;
      }
      tree.set(path, text);
      stream += `M 100644 inline ${path}\n${this.data(text)}`;
    }
    this.lines.push(`${stream}\n`);
    this.files.set(branch, tree);
    this.touched.add(branch);
    return this;
  }

  /** A commit of a colleague on <branch>: nobody's work of this person. */
  colleague(branch: string, file: string, text: string, message = `Colleague changes ${file}`): this {
    return this.commit(branch, message, { [file]: `${text}\n` }, { author: COLLEAGUE });
  }

  /** task/<id> cut from <from> with one commit "Work of <id>" of <file>. */
  task(id: string, file: string, text: string, from = "main"): this {
    return this.commit(`task/${id}`, `Work of ${id}`, { [file]: `${text}\n` }, { from });
  }

  /** `promote_land`: <branch> merged into staging. */
  land(id: string, branch = `task/${id}`, message = landMessage(id), changes: Record<string, string | null> = {}): this {
    return this.commit("staging", message, changes, { merge: [branch] });
  }

  /** <from> merged into <into>. */
  mergeIn(into: string, from: string, message: string, changes: Record<string, string | null> = {}): this {
    return this.commit(into, message, changes, { merge: [from] });
  }

  /** <branch> made to point at <from>'s tip. */
  branch(branch: string, from: string): this {
    this.lines.push(`reset refs/heads/${branch}\nfrom refs/heads/${from}\n\n`);
    this.files.set(branch, new Map(this.files.get(from)));
    this.touched.add(branch);
    return this;
  }

  /** A branch an earlier history made and pushed: main's files and those it is told, for a commit on top of it. */
  exists(branch: string, files: Record<string, string> = {}): this {
    this.files.set(branch, new Map([...(this.files.get("main") ?? []), ...Object.entries(files)]));
    return this;
  }

  /** The commits that follow are all made in the second of the last one, as a pipeline makes them: no time tells their order. */
  atOnce(): this {
    this.stopped = true;
    return this;
  }

  /** <branch> is gone in the end, here and on origin: what it had is where it was merged. */
  drop(branch: string): this {
    this.dropped.add(branch);
    return this.unpushed(branch);
  }

  /** The commits of <branch> stay on this machine. */
  unpushed(branch: string): this {
    this.local.add(branch);
    return this;
  }

  /** The stream into the repository `dir`, which has no origin yet: `git fast-import` and nothing more. */
  write(dir: string): void {
    const r = proc("git", ["fast-import", "--quiet"], { cwd: dir, env: cleanEnv(gitEnv(dir)), input: this.lines.join("") });
    if (r.code !== 0) throw new Error(`git fast-import: ${r.stderr}`);
  }

  /** Write it into the repository `dir` and push what it touched; a checkout on a touched branch is brought to its new tip. */
  apply(dir: string): void {
    this.write(dir);
    const push = [...this.touched].filter((b) => !this.local.has(b)).map((b) => `+refs/heads/${b}:refs/heads/${b}`);
    if (push.length > 0) git(dir, "push", "-q", "origin", ...push);
    if (this.dropped.size > 0) git(dir, "branch", "-q", "-D", ...this.dropped);
    if (this.touched.has(head(dir))) git(dir, "reset", "-q", "--hard");
  }
}

/**
 * The base project of the promotion tests, built once per file by the first test that asks and copied for each test: the
 * staging flow on GitHub with a bare origin inside the directory (`origin.git`, ignored), T-1's commit `one.txt` pushed and
 * landed on staging, `agent.git: pr` in this clone's settings. With `workspace`, T-1 is filed and started by the core's own
 * `taskNew` and `taskStart` (its state file, its branch); without, T-1 is a branch git alone made. The checkout is on
 * task/T-1.
 */
export function promoteBase(key: "git" | "workspace"): (t: TestCtx) => Promise<string> {
  return async (t) =>
    copyProject(
      t,
      await prototype(`promote-base-${key}`, async (bt) => {
        const dir = tmpDir(bt, "jig-promote-");
        git(dir, "init", "-q", "-b", "main", ".");
        // The history is one stream: main's fixture, staging at it, and for the "git" base T-1 landed on staging.
        const h = new Hist("none").commit("main", "init", {}, { root: true }).commit("main", "fixture: the staging flow", Object.fromEntries(FIXTURE));
        h.branch("staging", "main");
        if (key === "git") h.task("T-1", "one.txt", "work of T-1").land("T-1");
        h.write(dir);
        git(dir, "checkout", "-q", "-f", "main");
        git(dir, "clone", "-q", "--bare", ".", path.join(dir, "origin.git"));
        git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
        git(dir, "fetch", "-q", "origin");
        if (key === "git") git(dir, "checkout", "-q", "task/T-1");
        writeFile(dir, ".ai/config.local.yaml", "agent.git: pr\n");
        if (key === "workspace") {
          const c = coreCtx(dir);
          const quiet = (): void => undefined;
          await taskNew(c, ["T-1"], async () => "", quiet);
          await taskStart(c, ["T-1"], quiet);
          new Hist("fixture").task("T-1", "one.txt", "work of T-1").land("T-1").apply(dir);
        }
        return dir;
      }),
    );
}

/** The "git" base project with a history on top, both built once per file and copied for each test. */
export function promoteScene(key: string, history: () => Hist): (t: TestCtx) => Promise<string> {
  const base = promoteBase("git");
  return async (t) =>
    copyProject(
      t,
      await prototype(`promote-scene-${key}`, async (bt) => {
        const dir = await base(bt);
        history().apply(dir);
        return dir;
      }),
    );
}

/** T-1 brought to main, so that it is no task of the run, and T-2 with two commits of one file, not landed: all in one second, so that no time tells their order. */
export const twoCommits = (): Hist =>
  new Hist().atOnce().mergeIn("main", "task/T-1", "Merge T-1").task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", { "two.txt": "first\nsecond\n" });

/** T-2 landed on staging and promoted to main by a squash of its pull request. */
export const squashed = (): Hist => twoCommits().land("T-2").commit("main", "T-2 (#5)", { "two.txt": "first\nsecond\n" });

/** What `promoteRun` gives a test. */
export interface PromoRun {
  readonly ctx: CoreCtx;
  readonly run: PromoteRun;
  readonly m: PromotionMerge;
  readonly forge: PromoForge;
  out(): string;
  err(): string;
}

/** A run of the core's promotion over the project `dir`: a context of the kit, a forge fake, and the collected lines. */
export function promoteRun(dir: string, o: { forge?: PromoForge; env?: Record<string, string>; byHuman?: boolean; json?: boolean; expected?: string; wrapExec?: CoreCtxOpts["wrapExec"] } = {}): PromoRun {
  const f = o.forge ?? new PromoForge();
  const ctx = coreCtx(dir, { forge: { rules: f.rules(), calls: [] }, ...(o.env === undefined ? {} : { env: o.env }), ...(o.wrapExec === undefined ? {} : { wrapExec: o.wrapExec }) });
  let out = "";
  let err = "";
  const say = (s: string): void => {
    err += s;
  };
  const run: PromoteRun = { ctx, forge: new Forge(ctx, { at: undefined }, say), out: (s) => (out += s), err: say, byHuman: o.byHuman ?? false, json: o.json ?? false, expected: o.expected ?? "", noEpic: new Set() };
  const m = new PromotionMerge(run.forge, run.out, run.err);
  return { ctx, run, m, forge: f, out: () => out, err: () => err };
}


export const has = (text: string, part: string): void => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
export const lacks = (text: string, part: string): void => assert.ok(!text.includes(part), `did not expect "${part}" in:\n${text}`);

/** What a refusal said: its code and its message; the test fails when the promise did not end in a `JigError`. */
export async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof JigError) return { code: e.code, message: e.message };
    throw e;
  }
  return assert.fail("expected a refusal");
}

/** The queue of the project: <id> waits for each of `on`, each with a reason. */
export function queueDepend(dir: string, id: string, on: readonly string[], reason: string): void {
  const rows = [`item\ttask:${id}\tready\t1\t2`, ...on.map((d) => `dep\ttask:${id}\ttask:${d}\t${reason}`)];
  writeFile(dir, ".ai/runtime/queue", `# jig queue 1\n${rows.join("\n")}\n`);
}

// --- what staging has -----------------------------------------------------------------------------------------------------

/** Where the work of <id> stands on origin's staging, as `jig status` says it: `on`, `behind`, or undefined for none there. */
export const stateOnStaging = async (dir: string, id = "T-2"): Promise<string | undefined> =>
  (await stagingStates(coreCtx(dir), "staging", [{ id, branch: `task/${id}`, base: "main" }])).get(id);

/** The subjects of the commits on staging the drift report counts as the person's own that nothing holds, newest first. */
export const countedOnStaging = async (dir: string): Promise<string[]> =>
  ((await stagingDrift(coreCtx(dir), "staging", [], [], "all"))?.unowned?.commits ?? []).map((c) => c.subject);

/** What `jig staging ack --dry-run` says. */
export async function ackSays(dir: string): Promise<string> {
  let said = "";
  await stagingAck(coreCtx(dir), true, "", (s) => (said += s), (s) => (said += s));
  return said;
}

/** The judgement of <id>'s branch against the tested commit (`commit`, else staging's tip): the run and what it judged. */
export async function judged(
  dir: string,
  o: { id?: string; commit?: string; haveWs?: boolean; forge?: PromoForge } = {},
): Promise<{ j: Judged; p: PromoRun; csha: string; baseSha: string }> {
  const id = o.id ?? "T-1";
  const p = promoteRun(dir, o.forge === undefined ? {} : { forge: o.forge });
  const { csha, baseSha } = await testedCommit(p.ctx, o.commit ?? "", "main", "staging");
  const j = await judgePromotion(p.run, p.m, { id, branch: `task/${id}`, base: "main", staging: "staging", haveWs: o.haveWs ?? false, csha, baseSha });
  return { j, p, csha, baseSha };
}

/** The ids `--all` takes against the tested commit `commit` (staging's tip when ""), and the run with what it said. */
export async function allIds(dir: string, commit = "", o: { forge?: PromoForge; env?: Record<string, string>; wrapExec?: CoreCtxOpts["wrapExec"] } = {}): Promise<{ ids: string[]; p: PromoRun; csha: string }> {
  const p = promoteRun(dir, o);
  const { csha, baseSha } = await testedCommit(p.ctx, commit, "main", "staging");
  return { ids: await branchIds(p.run, "main", "staging", csha, baseSha), p, csha };
}

/** The judgement of <id>, which must refuse: its code and message, and the run. */
export async function judgedRefusal(dir: string, o: { id?: string; commit?: string; haveWs?: boolean; forge?: PromoForge } = {}): Promise<{ code: string; message: string; p: PromoRun }> {
  const id = o.id ?? "T-1";
  const p = promoteRun(dir, o.forge === undefined ? {} : { forge: o.forge });
  const { csha, baseSha } = await testedCommit(p.ctx, o.commit ?? "", "main", "staging");
  const r = await refusal(judgePromotion(p.run, p.m, { id, branch: `task/${id}`, base: "main", staging: "staging", haveWs: o.haveWs ?? false, csha, baseSha }));
  return { ...r, p };
}

/** What the judge hands the send for <id> (T-1 by default) when nothing is to be pushed: the branch as origin has it. */
export function sendInput(dir: string, o: Partial<PromoteSend> = {}): PromoteSend {
  const id = o.id ?? "T-1";
  return {
    id,
    branch: `task/${id}`,
    base: "main",
    staging: "staging",
    haveWs: false,
    runner: false,
    level: "pr",
    baseSha: rev(dir, "origin/main"),
    sh: short(dir, "origin/staging"),
    tip: rev(dir, `origin/task/${id}`),
    push: false,
    osha: rev(dir, `origin/task/${id}`),
    warnings: "",
    epics: [],
    title: "",
    bodyFile: "",
    ...o,
  };
}

/** `sendPromotion` over the run of `promoteRun`. */
export const send = (p: PromoRun, s: PromoteSend): Promise<Sent> => sendPromotion(p.run, p.m, s);

/**
 * `taskPromote` through a context of the kit: the answer or the refusal, and what it said. `json` is `--json`; `cwd` the
 * directory the arguments are read in.
 */
export async function promoteCall(
  dir: string,
  args: readonly string[],
  o: { forge?: PromoForge; env?: Record<string, string>; json?: boolean; wrapExec?: CoreCtxOpts["wrapExec"]; cwd?: string } = {},
): Promise<{ answer?: PromoteAnswer; refused?: { code: string; message: string }; ctx: CoreCtx; forge: PromoForge; out: string; err: string }> {
  const f = o.forge ?? new PromoForge();
  const ctx = coreCtx(dir, { forge: { rules: f.rules(), calls: [] }, ...(o.env === undefined ? {} : { env: o.env }), ...(o.wrapExec === undefined ? {} : { wrapExec: o.wrapExec }) });
  const said = { out: "", err: "" };
  const res = { ctx, forge: f, get out() { return said.out; }, get err() { return said.err; } };
  try {
    const answer = await taskPromote(ctx, args, o.json ?? false, o.cwd ?? dir, (s) => (said.out += s), (s) => (said.err += s));
    return Object.assign(res, { answer });
  } catch (e) {
    if (e instanceof JigError) return Object.assign(res, { refused: { code: e.code as string, message: e.message } });
    throw e;
  }
}

/** A git that tells its messages in German unless LC_ALL is C, as a git with translations does. */
export const germanGit: NonNullable<CoreCtxOpts["wrapExec"]> = (inner) => (cmd, args, opts) => {
  if (cmd !== "git" || !args.includes("fetch") || opts?.env?.["LC_ALL"] === "C") return inner(cmd, args, opts);
  return inner(cmd, args, opts).then((r) => ({ ...r, stderr: Buffer.from(r.stderr.toString("utf8").replace("couldn't find remote ref", "Konnte Remote-Referenz nicht finden")) }));
};

/** A git that cannot reach its remote, for any call naming `verb`. */
export const gitFailsOn =
  (verb: string): NonNullable<CoreCtxOpts["wrapExec"]> =>
  (inner) =>
  (cmd, args, opts) =>
    cmd === "git" && args.includes(verb) ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: could not read from remote repository\n") }) : inner(cmd, args, opts);

// --- a branch origin no longer has (promote-gone*.test.ts) -------------------------------------------------------------

const GONE_MISSING = "task promote: origin has no branch task/T-1; what was not pushed was not tested";
export const GONE_URL = "https://github.com/example/example/pull/50";

/** task/T-1 merged into main by its promotion and deleted on origin; the answer is what was merged. The checkout is on main. */
export function promotedAndDeleted(dir: string): string {
  const tip = rev(dir, "task/T-1");
  git(dir, "checkout", "-q", "-f", "main");
  git(dir, "merge", "-q", "--no-ff", "task/T-1", "-m", "Merge the promotion of T-1");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "push", "-q", "origin", "--delete", "task/T-1");
  return tip;
}

/** A forge that knows the merged promotion of `tip`, and `staged` as the head of the newest pull request into staging. */
export function goneForge(tip: string, staged = tip): PromoForge {
  const f = new PromoForge();
  f.merged = [{ head: "task/T-1", commit: tip, url: GONE_URL }];
  f.stagingHeads = [{ head: "task/T-1", commit: staged, url: GONE_URL }];
  return f;
}

export async function goneInBase(dir: string, f: PromoForge, env?: Record<string, string>): Promise<void> {
  const r = await promoteCall(dir, ["T-1"], { forge: f, ...(env === undefined ? {} : { env }) });
  assert.equal(r.refused, undefined);
  has(r.out, "task promote: task/T-1 is already in main; nothing to promote");
  assert.equal(f.createArgv, undefined);
}

export async function goneRefused(dir: string, f: PromoForge, env?: Record<string, string>): Promise<void> {
  const r = await promoteCall(dir, ["T-1"], { forge: f, ...(env === undefined ? {} : { env }) });
  assert.equal(r.refused?.code, "not-found", r.out);
  has(r.refused?.message ?? "", GONE_MISSING);
  lacks(r.out, "already in");
  assert.equal(f.createArgv, undefined);
}
