// Shared by prdo-*.test.ts (moved from tests/prdo.t.sh, task bash-tests-to-ts-3): a project on GitHub or GitLab with a bare
// origin and task T-1 on branch task/T-1 with its pull request open and its knowledge decision recorded, and a fake `gh`
// and `glab` that answer from the fields of the bash stubs (`gh-view`, `gh-review`, `gh-checks`, `gh-rules`, `glab-mr`...)
// and keep what `pr merge`, `pr edit`, `mr merge` and `mr update` were given.

import fs from "node:fs";
import path from "node:path";
import type { ExecCmd, ExecFn, ExecOpts, ExecResult } from "../src/core/exec.ts";
import { git, jig, taskProject } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";
import { tmpDir } from "./helpers.ts";

export type T = { after(fn: () => void): void };

export const GH_PR = "https://github.com/example/example/pull/99";
export const GL_MR = "https://gitlab.example/example/example/-/merge_requests/99";

const done = (code: number, stdout = "", stderr = ""): ExecResult => ({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

/** The failure code of the envelope in `out`. */
export const codeOf = (out: string): string => /"error":\{"code":"([^"]*)"/.exec(out)?.[1] ?? "";

export class PrdoWorld {
  readonly dir: string;
  readonly origin: string;
  readonly bin: string;
  readonly kind: "github" | "gitlab";
  readonly calls: string[] = [];
  // gh
  view: string | undefined;
  viewFails = false;
  review = "|";
  checks: string | undefined;
  checksPending = false;
  rules = "1|test";
  rulesFail = false;
  repo = "true true true";
  self = "me";
  mergeRc = 0;
  editRc = 0;
  // glab
  mr: string | undefined;
  jobs = "[]";
  approvals = '{"approved":true,"approvals_required":0,"approved_by":[]}';
  glabMergeRc = 0;
  glabUpdateRc = 0;
  // recorded
  mergeArgv: string | undefined;
  editArgv: string | undefined;
  glabMergeArgv: string | undefined;
  glabUpdateArgv: string | undefined;

  private constructor(t: T, kind: "github" | "gitlab") {
    this.kind = kind;
    this.dir = taskProject(t, `git.base_branch: main\nforge: ${kind}\n`);
    this.origin = path.join(tmpDir(t, "jig-origin-"), "origin.git");
    git(path.dirname(this.origin), "clone", "-q", "--bare", this.dir, this.origin);
    git(this.dir, "remote", "add", "origin", this.origin);
    git(this.dir, "fetch", "-q", "origin");
    this.bin = programsDir(t);
    git(this.dir, "branch", "-q", "task/T-1");
  }

  /** `pd_setup <kind> [state-key:value...]`. */
  static open(t: T, kind: "github" | "gitlab", ...state: string[]): PrdoWorld {
    const w = new PrdoWorld(t, kind);
    w.task("T-1", `pr_url:${kind === "github" ? GH_PR : GL_MR}`, "knowledge_consolidated:true", ...state);
    return w;
  }

  /** `fixture_task <id> task/<id> active <key:value>...`: a state file with these keys. */
  task(id: string, ...kv: string[]): void {
    const day = new Date().toISOString().slice(0, 10);
    const keys = new Map<string, string>([
      ["task_id", id],
      ["branch", `task/${id}`],
      ["status", "active"],
      ["knowledge_consolidated", "false"],
      ["created_at", day],
      ["updated_at", day],
    ]);
    for (const x of kv) {
      const at = x.indexOf(":");
      keys.set(x.slice(0, at), x.slice(at + 1));
    }
    const dir = path.join(this.dir, ".ai", "workspace", "tasks", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "state"), [...keys].filter(([, v]) => v !== "").map(([k, v]) => `${k}: ${v}`).join("\n") + "\n");
  }

  /** The value of a key of the task's state. */
  stateOf(key: string, id = "T-1"): string {
    const text = fs.readFileSync(path.join(this.dir, ".ai", "workspace", "tasks", id, "state"), "utf8");
    return new RegExp(`^${key}: (.*)$`, "m").exec(text)?.[1] ?? "";
  }

  dropState(key: string): void {
    const f = path.join(this.dir, ".ai", "workspace", "tasks", "T-1", "state");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(new RegExp(`^${key}:.*\\n`, "m"), ""));
  }

  /** A key of `.ai/config.local.yaml`. */
  local(key: string, value: string): void {
    const f = path.join(this.dir, ".ai", "config.local.yaml");
    const kept = (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n") : []).filter((l) => l !== "" && !l.startsWith(`${key}:`));
    fs.writeFileSync(f, `${[...kept, `${key}: ${value}`].join("\n")}\n`);
  }

  /** Lines appended to `.ai/config.yaml`. */
  config(text: string): void {
    fs.appendFileSync(path.join(this.dir, ".ai", "config.yaml"), text);
  }

  head(): string {
    return git(this.dir, "rev-parse", "HEAD").trim();
  }

  g(...args: string[]): string {
    return git(this.dir, ...args).replace(/\n$/, "");
  }

  async jig(...argv: string[]): Promise<Result & { all: string }> {
    const r = await jig(this.dir, argv, {
      env: { PATH: `${this.bin}${path.delimiter}${process.env["PATH"] ?? ""}` },
      wrapExec: (inner) => this.exec(inner),
    });
    return { ...r, all: r.out + r.err };
  }

  /** What a merge must leave as it is: the checkout's commit, its branches and its working tree. */
  snapshot(): string {
    return `${this.head()}\n${this.g("branch", "--list").replace(/[ *]/g, "")}\n${this.g("status", "--short")}`;
  }

  private exec(inner: ExecFn): ExecFn {
    return (cmd: ExecCmd, args: readonly string[], opts?: ExecOpts): Promise<ExecResult> => {
      if (cmd === "gh") return Promise.resolve(this.fakeGh(args));
      if (cmd === "glab") return Promise.resolve(this.fakeGlab(args));
      return inner(cmd, args, opts);
    };
  }

  private viewLine(): string {
    return this.view ?? `OPEN|false|main|${this.head()}|MERGEABLE|CLEAN`;
  }

  private checkLines(): string {
    return this.checks ?? "test\tpass\thttps://ci.example/1\t2026-11-13T10:00:00Z\t2026-11-13T10:07:00Z";
  }

  private fakeGh(args: readonly string[]): ExecResult {
    const line = args.join(" ");
    this.calls.push(`gh ${line}`);
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    switch (two) {
      case "auth status":
        return done(0);
      case "api user":
        return done(0, `${this.self}\n`);
      case "api graphql": {
        const q = args.find((a) => a.startsWith("q="))?.slice(2) ?? "";
        const all = "alice\tAlice Smith\nbob\tBob Sikora\nme\tMe Myself";
        const hit = all.split("\n").filter((l) => q === "" || l.toLowerCase().includes(q.toLowerCase()));
        return done(0, `${hit.join("\n")}\n`);
      }
      case "api repos/{owner}/{repo}/rules/branches/main":
        return this.rulesFail ? done(1, "", "HTTP 403\n") : done(0, `${this.rules}\n`);
      case "pr list":
        return done(0);
      case "pr view": {
        if (line.includes("reviewDecision")) return done(0, `${this.review}\n`);
        if (this.viewFails && !line.includes("isDraft,mergeable")) return done(1, "", "HTTP 502: bad gateway\n");
        if (line.includes("--json state,isDraft")) return done(0, `${this.viewLine()}\n`);
        if (line.includes("--json state --jq")) return done(0, `${this.viewLine().split("|")[0]}\n`);
        if (line.includes("isDraft,headRefOid")) {
          const f = this.viewLine().split("|");
          return done(0, `${f[1]} ${f[3]}\n`);
        }
        return done(0);
      }
      case "pr checks": {
        const lines = this.checkLines();
        const out = line.includes("--json bucket") ? lines.split("\n").filter((l) => l !== "").map((l) => l.split("\t")[1]).join("\n") : lines;
        return done(this.checksPending ? 8 : 0, out === "" ? "" : `${out}\n`);
      }
      case "repo view":
        return done(0, `${this.repo}\n`);
      case "pr merge":
        this.mergeArgv = `${args.slice(2).join("\n")}\n`;
        return this.mergeRc === 0 ? done(0) : done(this.mergeRc, "", "GraphQL: Base branch policy prohibits the merge\n");
      case "pr edit":
        this.editArgv = `${args.slice(2).join("\n")}\n`;
        return this.editRc === 0 ? done(0) : done(this.editRc, "", "GraphQL: Resource not accessible\n");
      default:
        return done(1, "", `gh stub: unexpected call: ${line}\n`);
    }
  }

  private fakeGlab(args: readonly string[]): ExecResult {
    const line = args.join(" ");
    this.calls.push(`glab ${line}`);
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    const head = this.head();
    switch (two) {
      case "auth status":
        return done(0);
      case "mr view":
        return done(
          0,
          this.mr ??
            `{"iid":99,"state":"opened","author":{"id":1,"username":"me","state":"active"},"draft":false,"has_conflicts":false,"detailed_merge_status":"mergeable","target_branch":"main","sha":"${head}","reviewers":[],"head_pipeline":{"id":5,"sha":"${head}","status":"success"}}\n`,
        );
      case "api user":
        return done(0, '{"id":1,"username":"me","name":"Me Myself"}\n');
      case "api --paginate":
        return done(
          0,
          ['{"id":2,"username":"alice","name":"Alice Smith","state":"active"}', '{"id":3,"username":"bob","name":"Bob Sikora","state":"active"}', '{"id":1,"username":"me","name":"Me Myself","state":"active"}'].join("\n") + "\n",
        );
      case "api projects/:id/merge_requests/99/approvals":
        return done(0, `${this.approvals}\n`);
      case "api projects/:id/pipelines/5/jobs?per_page=100":
        return done(0, `${this.jobs}\n`);
      case "api projects/:id":
        return done(0, '{"id":1,"merge_method":"merge","squash_option":"default_off"}\n');
      case "mr update":
        this.glabUpdateArgv = `${args.slice(2).join("\n")}\n`;
        return this.glabUpdateRc === 0 ? done(0) : done(this.glabUpdateRc, "", "ERROR: 403 Forbidden\n");
      case "mr merge":
        this.glabMergeArgv = `${args.slice(2).join("\n")}\n`;
        return this.glabMergeRc === 0 ? done(0) : done(this.glabMergeRc, "", "ERROR: 405 Method Not Allowed\n");
      default:
        return done(1, "", `glab stub: unexpected call: ${line}\n`);
    }
  }
}
