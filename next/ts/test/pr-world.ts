// Shared by pr-*.test.ts (moved from tests/pr.t.sh, task bash-tests-to-ts-3): a clone with a bare origin that publishes
// pull request 7 as a ref, the person's `jig pr` run in-process against it with the real git, and a fake GitHub (`gh`)
// and GitLab (`glab`) that answer from fields a test sets — what the bash stubs of tests/pr.t.sh read from files. Every
// forge call is recorded as the stubs' `calls` file was, and so is every filter given to `--jq`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ExecCmd, ExecFn, ExecOpts, ExecResult } from "../src/core/exec.ts";
import { git as gitIn, jig, localConfig } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { installPrograms } from "./task-prdo-helpers.ts";
import { tmpDir } from "./helpers.ts";

export type T = { after(fn: () => void): void };

export const PR_URL = "https://github.com/acme/widget/pull/7";
export const GL_URL = "https://gitlab.example.com/acme/team/widget/-/merge_requests/7";

const AUTH = "github.com\n  \u2713 Logged in to github.com account alice (keyring)\n  - Active account: true\n";

/** The levels block of a draft (schemas/pr-draft.md). */
export const LEVELS = ["=== levels", "P0 Blocker \u2014 before the merge", "P1 Critical \u2014 in this pull request", "P2 Minor \u2014 worth doing", "P3 Nit \u2014 the author decides"].join("\n");

const done = (code: number, stdout = "", stderr = ""): ExecResult => ({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

/** The first non-empty line, as `$(printf '%s\n' "$OUT" | sed -n 's/^hash: //p')` reads it. */
export const hashOf = (out: string): string => /^hash: (.*)$/m.exec(out)?.[1] ?? "";

export class PrWorld {
  readonly top: string;
  readonly clone: string;
  readonly origin: string;
  readonly bin: string;
  /** `.git` of the clone. */
  readonly gitDir: string;
  readonly out: string[] = [];
  /** The files of the stubs' directory: what each endpoint's filter would print, by name (`api`, `files`, `comments.bob`...). */
  readonly files = new Map<string, string>();
  /** Files that appear after the next POST (`reviews.landed`, `comments.landed`). */
  readonly landed = new Map<string, string>();
  /** Every call of the stub, one a line. */
  readonly calls: string[] = [];
  /** The filter of the last `--jq` of each file key (`jq.<key>`). */
  readonly jq = new Map<string, string>();
  /** The `--input` file of each POST, by `<n>.<key>` (GitHub) or `<n>` (GitLab). */
  readonly posted = new Map<string, string>();
  npost = 0;
  refusePost = false;
  refuseAt = 0;
  oldGh = false;
  envLogin: string | undefined;
  escapeHtml = false;
  dropPosition = false;
  /** The account glab keeps; undefined holds none. */
  stored: string | undefined = "alice";
  /** The discussions GitLab holds, one JSON a line. */
  discussions: string[] = [];
  /** Every `git` call of the run: the arguments and the environment it was given. */
  readonly gitCalls: Array<{ args: readonly string[]; env: Readonly<Record<string, string | undefined>> | undefined }> = [];
  /** The environment of the command being run (what the person's shell holds). */
  private runEnv: Record<string, string> = {};
  private readonly kind: "github" | "gitlab";

  private constructor(t: T, kind: "github" | "gitlab", jigInstalled: boolean) {
    this.kind = kind;
    this.top = tmpDir(t, "jig-pr-");
    this.clone = path.join(this.top, "clone");
    this.origin = path.join(this.top, "origin.git");
    this.bin = installPrograms(path.join(this.top, "bin"));
    fs.mkdirSync(this.clone);
    this.gitDir = path.join(this.clone, ".git");
    this.git(this.top, "init", "-q", "--bare", this.origin);
    this.git(this.clone, "init", "-q", "-b", "main", ".");
    fs.writeFileSync(path.join(this.clone, "README.md"), "# fixture\n");
    if (jigInstalled) {
      fs.mkdirSync(path.join(this.clone, ".ai"));
      fs.writeFileSync(path.join(this.clone, ".ai", "config.yaml"), "git.base_branch: main\n");
      fs.writeFileSync(path.join(this.clone, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
    }
    this.git(this.clone, "add", "-A");
    this.git(this.clone, "commit", "-q", "-m", "init");
    fs.writeFileSync(path.join(this.clone, "old.txt"), "old\n");
    this.git(this.clone, "add", "old.txt");
    this.git(this.clone, "commit", "-q", "-m", "old");
    this.git(this.clone, "push", "-q", this.origin, "main");
    const ref = kind === "github" ? "refs/pull/7/head" : "refs/merge-requests/7/head";
    this.git(this.clone, "checkout", "-q", "-b", "feature");
    fs.writeFileSync(path.join(this.clone, "feature.txt"), "new\n");
    this.git(this.clone, "rm", "-q", "old.txt");
    this.git(this.clone, "add", "feature.txt");
    this.git(this.clone, "commit", "-q", "-m", "feature");
    this.git(this.clone, "push", "-q", this.origin, `feature:${ref}`);
    this.git(this.clone, "checkout", "-q", "main");
    this.git(this.clone, "branch", "-q", "-D", "feature");
    const url = kind === "github" ? "https://github.com/acme/widget.git" : "https://gitlab.example.com/acme/team/widget.git";
    this.git(this.clone, "remote", "add", "origin", url);
    this.git(this.clone, "config", `url.${this.origin.replaceAll("\\", "/")}.insteadOf`, url);
    const head = this.gitOrigin("rev-parse", ref);
    const main = this.rev("main");
    if (kind === "github") this.stubGh(head, main);
    else this.stubGlab(head, main);
  }

  static github(t: T, o: { jig?: boolean } = {}): PrWorld {
    return new PrWorld(t, "github", o.jig === true);
  }

  static gitlab(t: T): PrWorld {
    return new PrWorld(t, "gitlab", false);
  }

  // --- git ---------------------------------------------------------------------------------------------------------

  git(cwd: string, ...args: string[]): string {
    return gitIn(cwd, ...args);
  }

  /** `git` in the clone. */
  g(...args: string[]): string {
    return this.git(this.clone, ...args).replace(/\n$/, "");
  }

  gitOrigin(...args: string[]): string {
    return this.git(this.origin, ...args).replace(/\n$/, "");
  }

  rev(ref: string): string {
    return this.g("rev-parse", ref);
  }

  /** Whether the clone holds `ref`. */
  hasRef(ref: string): boolean {
    try {
      this.g("rev-parse", "--verify", "--quiet", ref);
      return true;
    } catch {
      return false;
    }
  }

  /** `git -C <dir>` of the review tree of pull request 7, beside the clone. */
  get reviewTree(): string {
    return path.join(this.top, "clone.worktrees", ".pr-7");
  }

  /** The directory the state of pull request 7 is kept in: the clone's git directory unless Jig is installed. */
  state(installed = false): string {
    return installed ? path.join(this.clone, ".ai", "workspace", "pr", "7") : path.join(this.gitDir, "jig", "pr", "7");
  }

  /** `.ai/config.yaml` of main, pushed to origin, which is the base the fetch reads. */
  baseConfig(body: string): void {
    fs.writeFileSync(path.join(this.clone, ".ai", "config.yaml"), `${body}\n`);
    this.g("add", ".ai/config.yaml");
    this.g("commit", "-q", "--allow-empty", "-m", "config");
    this.g("push", "-q", this.origin, "main");
  }

  /** The pull request as the author pushes it from `branch` (cut from main), replacing the one origin publishes. */
  pushHead(branch: string, ref = "refs/pull/7/head"): void {
    this.g("push", "-q", "-f", this.origin, `${branch}:${ref}`);
  }

  // --- the person's commands ---------------------------------------------------------------------------------------

  /** `jig <argv>` in `cwd` (the clone unless said), with the person's environment `env`. */
  async jig(argv: readonly string[], env: Record<string, string> = {}, cwd = this.clone): Promise<Result & { all: string }> {
    this.runEnv = env;
    const r = await jig(cwd, argv, {
      env: { HOME: this.top, PATH: `${this.bin}${path.delimiter}${process.env["PATH"] ?? ""}`, ...env },
      wrapExec: (inner) => this.exec(inner),
    });
    return { ...r, all: r.out + r.err };
  }

  /** A command that succeeds; its stdout. */
  async ok(...argv: string[]): Promise<string> {
    const r = await this.jig(argv);
    if (r.code !== 0) throw new Error(`jig ${argv.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
    return r.out;
  }

  /** The `--from` file of `jig pr draft`. */
  writeDraft(lines: readonly string[], file = "draft.md"): string {
    const f = path.join(this.top, file);
    fs.writeFileSync(f, `${lines.join("\n")}\n`);
    return f;
  }

  /** `_pr_draft_file`: a draft for pull request 7 as fetched, with `lines` after its summary. */
  draftFile(lines: readonly string[] = [], url = PR_URL): string {
    const head = this.rev("refs/jig/pr/7/head");
    return this.writeDraft([`jig-pr-draft: 1`, `url: ${url}`, `head: ${head}`, "login: alice", "language: en", "", "=== summary", "Reads well.", "", ...lines]);
  }

  /** `_pr_checked`: fetch, keep a draft with these blocks after the summary, check it; the hash of the check. */
  async checked(lines: readonly string[] = [], url = PR_URL): Promise<{ hash: string; out: string; all: string }> {
    let r = await this.jig(["pr", "fetch", url]);
    if (r.code !== 0) throw new Error(`fetch: ${r.all}`);
    const draft = this.draftFile(lines, url);
    r = await this.jig(["pr", "draft", "7", "--from", draft]);
    if (r.code !== 0) throw new Error(`draft: ${r.all}`);
    r = await this.jig(["pr", "comments", "check", "7"]);
    if (r.code !== 0) throw new Error(`check: ${r.all}`);
    const hash = hashOf(r.out);
    if (hash === "") throw new Error(`check printed no hash: ${r.out}`);
    return { hash, out: r.out, all: r.all };
  }

  /** `_pr_landed`: what GitHub will hold after the next POST: the summary's review (part 0) and comments by their parts. */
  land(hash: string, ...parts: number[]): void {
    const head = this.rev("refs/jig/pr/7/head");
    let reviews = "";
    let comments = "";
    for (const k of parts) {
      if (k === 0) reviews += `9001\talice\tid=${hash} head=${head} part=0\t${PR_URL}#pullrequestreview-9001\n`;
      else comments += `${k}\talice\tid=${hash} head=${head} part=${k}\t1\tRIGHT\tnull\tnull\t${PR_URL}#discussion_r${k}\tfeature.txt\n`;
    }
    this.landed.set("reviews", reviews);
    this.landed.set("comments", comments);
  }

  /** What the landed files hold now stands for what GitHub holds (`mv reviews.landed reviews`). */
  settle(): void {
    for (const [k, v] of this.landed) this.files.set(k, v);
    this.landed.clear();
  }

  /** The file of the stubs' directory, or "" when it is not there. */
  file(name: string): string {
    return this.files.get(name) ?? "";
  }

  /** The pull request GitHub answers for: `api`. */
  setApi(o: { head: string; base: string; state?: string; locked?: boolean; files?: number }): void {
    this.files.set("api", `main\t${o.head}\t${o.state ?? "open"}\t${o.base}\t${o.locked === true ? "true" : "false"}\t${o.files ?? 2}\n`);
  }

  // --- the fake forge ----------------------------------------------------------------------------------------------

  private stubGh(head: string, main: string): void {
    this.files.set("api", `main\t${head}\topen\t${main}\tfalse\t2\n`);
    this.files.set("repo", "false true true false false false\n");
    this.files.set("compare", `${main}\n`);
    this.files.set("files", "F\tadded\t1\t1\nN\tfeature.txt\nH\t@@ -0,0 +1 @@\nF\tremoved\t1\t1\nN\told.txt\nH\t@@ -1 +0,0 @@\n");
    this.files.set("text", "feature\nAdd a feature\n");
    for (const k of ["reviews", "comments", "reviews.fu", "comments.fu"]) this.files.set(k, "");
    this.files.set("active", "alice\n");
    this.files.set("auth", AUTH);
  }

  /** `_pr_gl_mr`: the merge request as GitLab answers for it. */
  glMr(sha: string, base: string, o: { diffHead?: string; locked?: boolean; changes?: number; branch?: string; title?: string; desc?: string } = {}): void {
    this.files.set(
      "mr",
      `{"iid":7,"state":"opened","target_branch":"main","source_branch":"${o.branch ?? "feature"}","title":"${o.title ?? "Add a feature"}","description":"${o.desc ?? ""}","sha":"${sha}","discussion_locked":${o.locked === true},"changes_count":"${o.changes ?? 2}","diff_refs":{"base_sha":"${base}","start_sha":"${base}","head_sha":"${o.diffHead ?? sha}"}}\n`,
    );
  }

  private stubGlab(head: string, main: string): void {
    this.glMr(head, main);
    this.files.set("project", '{"id":42,"visibility":"private","permissions":{"project_access":{"access_level":30},"group_access":null}}\n');
    this.files.set(
      "diffs",
      [
        '{"old_path":"feature.txt","new_path":"feature.txt","new_file":true,"renamed_file":false,"deleted_file":false,"diff":"@@ -0,0 +1 @@\\n+new\\n"}',
        '{"old_path":"old.txt","new_path":"old.txt","new_file":false,"renamed_file":false,"deleted_file":true,"diff":"@@ -1 +0,0 @@\\n-old\\n"}',
      ].join("\n") + "\n",
    );
  }

  /** The value of a variable as the command sees it: the overlay of the call, else the person's environment. */
  private effective(name: string, opts: ExecOpts | undefined): string {
    const o = opts?.env;
    if (o !== undefined && name in o) return o[name] ?? "";
    return this.runEnv[name] ?? "";
  }

  private exec(inner: ExecFn): ExecFn {
    return (cmd: ExecCmd, args: readonly string[], opts?: ExecOpts): Promise<ExecResult> => {
      if (cmd === "git") {
        this.gitCalls.push({ args, env: opts?.env });
        return inner(cmd, args, opts);
      }
      if (cmd === "gh") return Promise.resolve(this.fakeGh(args, opts));
      if (cmd === "glab") {
        const r = this.fakeGlab(args, opts);
        // glab warns about the old name of the variable before whatever else it says.
        if (this.effective("NO_PROMPT", opts) === "") return Promise.resolve(r);
        const warning = "DEPRECATION WARNING: The environment variable NO_PROMPT has been deprecated and will be removed in future releases. Use GLAB_NO_PROMPT instead.\n";
        return Promise.resolve({ ...r, stderr: Buffer.concat([Buffer.from(warning), r.stderr]) });
      }
      return Promise.resolve(done(127));
    };
  }

  private fakeGh(args: readonly string[], opts: ExecOpts | undefined): ExecResult {
    this.calls.push(args.join(" "));
    const tok = this.effective("GH_TOKEN", opts) || this.effective("GH_ENTERPRISE_TOKEN", opts);
    let who: string;
    if (tok.startsWith("tok-")) who = tok.slice(4);
    else if (tok === "") who = this.file("active").replace(/\n$/, "");
    else who = this.envLogin ?? "env";
    if (args[0] === "auth") {
      if (args[1] === "status") return done(1, this.file("auth"));
      if (args[1] === "token") {
        const u = args.indexOf("--user");
        const user = u >= 0 ? (args[u + 1] ?? "") : "";
        if (this.oldGh || !this.file("auth").includes(`account ${user} `)) return done(1);
        return done(0, `tok-${user}\n`);
      }
      return done(1);
    }
    if (args[0] !== "api") return done(1);
    let method = "GET";
    let input = "";
    let ep = "";
    let jq = "";
    for (let i = 1; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--hostname") i++;
      else if (a === "--jq") jq = args[++i] ?? "";
      else if (a === "--method") method = args[++i] ?? "";
      else if (a === "--input") input = args[++i] ?? "";
      else if (a === "--paginate") continue;
      else ep = a;
    }
    ep = ep.replace(/\?.*$/, "");
    let key: string;
    if (ep === "user") return done(0, `${who}\n`);
    if (/^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/comments\/[^/]+\/replies$/.test(ep)) key = "replies";
    else if (/^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/files$/.test(ep)) key = "files";
    else if (/^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/reviews$/.test(ep)) key = "reviews";
    else if (/^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/comments$/.test(ep)) key = "comments";
    else if (/^repos\/[^/]+\/[^/]+\/compare\//.test(ep)) key = "compare";
    else if (/^repos\/[^/]+\/[^/]+\/pulls\//.test(ep)) key = "api";
    else if (/^repos\/[^/]+\/[^/]+/.test(ep)) key = "repo";
    else return done(1);
    if (jq.includes('"S\\t') || jq.includes('"C\\t')) key += ".fu";
    if (jq.includes(".head.ref")) key = "text";
    this.jq.set(key, jq);
    if (method === "POST") {
      this.npost++;
      this.posted.set(`${this.npost}.${key}`, fs.readFileSync(input, "utf8"));
      if (this.refusePost) return done(1, "", "HTTP 422: Unprocessable Entity\n");
      this.settle();
      return done(0, `900${this.npost}\n`);
    }
    const f = this.files.get(`${key}.${who}`) ?? this.files.get(key);
    return f === undefined ? done(1) : done(0, f);
  }

  private fakeGlab(args: readonly string[], opts: ExecOpts | undefined): ExecResult {
    const tokenSet = ["GITLAB_TOKEN"].some((v) => this.effective(v, opts) !== "") ? "set" : "";
    const hostSet = ["GITLAB_HOST", "GL_HOST", "GITLAB_URI", "GITLAB_URL"].some((v) => this.effective(v, opts) !== "") ? "set" : "";
    this.calls.push(`${args.join(" ")} token=${tokenSet} host=${hostSet}`);
    const who = this.effective("GITLAB_TOKEN", opts) !== "" ? (this.envLogin ?? "env") : (this.stored ?? "");
    if (args[0] !== "api") return done(1);
    let method = "GET";
    let input = "";
    let ep = "";
    for (let i = 1; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--hostname" || a === "--output") i++;
      else if (a === "--method") method = args[++i] ?? "";
      else if (a === "--input") input = args[++i] ?? "";
      else if (a === "--paginate") continue;
      else ep = a;
    }
    ep = ep.replace(/\?.*$/, "");
    let key: string;
    if (ep === "user") return who === "" ? done(1) : done(0, `{"id":1,"username":"${who}"}\n`);
    if (/^projects\/[^/]+\/merge_requests\/[^/]+\/discussions\/[^/]+\/notes$/.test(ep)) key = "notes";
    else if (/^projects\/[^/]+\/merge_requests\/[^/]+\/diffs$/.test(ep)) key = "diffs";
    else if (/^projects\/[^/]+\/merge_requests\/[^/]+\/changes$/.test(ep)) key = "changes";
    else if (/^projects\/[^/]+\/merge_requests\/[^/]+\/discussions$/.test(ep)) key = "discussions";
    else if (/^projects\/[^/]+\/merge_requests\/[^/]+$/.test(ep)) key = "mr";
    else if (/^projects\/[^/]+$/.test(ep)) key = "project";
    else return done(1);
    if (method === "POST") {
      this.npost++;
      const n = this.npost;
      const body = fs.readFileSync(input, "utf8");
      this.posted.set(String(n), body);
      if (this.refuseAt === n) return done(1, "", "ERROR: 400 Bad request - Note {:line_code=>[\"can't be blank\"]}\n");
      let fields = body.replace(/\n$/, "").slice(1);
      if (key === "notes") {
        const did = ep.replace(/\/notes$/, "").split("/").pop() as string;
        const note = `{"id":900${n},"author":{"username":"${who}"},${fields}`;
        this.discussions = this.discussions.map((l) => (l.startsWith(`{"id":"${did}"`) ? `${l.slice(0, -2)},${note}]}` : l));
        return done(0, `${note}\n`);
      }
      if (this.dropPosition) fields = fields.replace(/,"position":\{[^}]*\}/, "");
      let line = `{"id":"d${n}","individual_note":false,"notes":[{"id":900${n},"author":{"username":"${who}"},${fields}]}`;
      if (this.escapeHtml) line = line.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
      this.discussions.push(line);
      return done(0, `${line}\n`);
    }
    if (key === "discussions") return done(0, this.discussions.length > 0 ? `${this.discussions.join("\n")}\n` : "");
    const f = this.files.get(`${key}.${who}`) ?? this.files.get(key);
    return f === undefined ? done(1) : done(0, f);
  }
}

/** A local setting of the clone (`.ai/config.local.yaml`). */
export const local = localConfig;

/** `text` holds `s`. */
export const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
/** `text` does not hold `s`. */
export const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);
