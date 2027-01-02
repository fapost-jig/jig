// The fake `gh` and `glab` of the staging flow's tests (convention-test-layers): the answers of the bash tests' `gh` and
// `glab` stubs (mship_stub_gh, mship_stub_glab of tests/task.t.sh) written as fields a test sets and the calls that change
// something recorded, and the empty programs that make Jig take both for installed. It imports only kit.ts, helpers.ts and node, so a
// test of the new kind may use it; task-prdo-helpers.ts re-exports it for the files of the old kind.
//
// The pull request's head is the field `head` when a test sets it (no git is asked for it); else it is HEAD of the project
// the stub was made for. A call the stub has no case for is refused and kept as a stray of kit.ts, which fails the test file.

import fs from "node:fs";
import path from "node:path";
import { git, keepStray } from "./kit.ts";
import type { ForgeAnswer } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const run0 = (stdout: string): ForgeAnswer => ({ code: 0, stdout });
const fail = (code: number, stderr: string): ForgeAnswer => ({ code, stderr });

/** An error as glab prints it: framed, the word ERROR on a line of its own and the text wrapped under it. */
export const glabError = (...lines: string[]): string => `              \n   ERROR  \n              \n${lines.map((l) => `  ${l.padEnd(100)}\n`).join("")}    \n`;

/** What glab prints for a merge GitLab refuses: the status, never the reason. */
export const GL_405 = glabError("All attempts fail:", "#1: PUT https://gitlab.example/api/v4/projects/example%2Fexample/merge_requests/99/merge: 405 {message: 405", "Method Not Allowed}.");

/** The values of `detailed_merge_status` under which the fake refuses `mr merge`. */
const GL_REFUSES = ["need_rebase", "discussions_not_resolved", "conflict", "draft_status"];

/** What one `mr view` answers otherwise than the fields say: a forge that has not caught up yet. */
export interface GlabView {
  readonly status?: string;
  readonly conflicts?: string;
  readonly sha?: string;
  readonly pipeline?: string;
  readonly pipelineSha?: string;
}

/** The answers of `gh` and `glab`, one field for each file the bash stubs read, and what they recorded. */
export class Stub {
  // gh
  checks = "pass";
  draft = "false";
  viewFails = false;
  base = "main";
  /** `gh auth status` fails: signed out, or a dead token. */
  signedOut = false;
  /** Whether auto-merge is on for the pull request, as `pr view --json autoMergeRequest` says it: on, off, or "" for a read that fails. */
  auto = "off";
  head: string | undefined;
  repo = "true true true";
  mergeRc = 0;
  existing = "null";
  review = "|";
  self = "me";
  assignable: string | undefined;
  selfFails = false;
  assignableFails = false;
  history = "";
  heads = "";
  mergeable = "MERGEABLE";
  state: string | undefined;
  commentRc = 0;
  // glab
  pipeline = "success";
  pipelineSha: string | undefined;
  conflicts = "false";
  project = "merge default_off";
  glabMergeRc = 0;
  approvals = '{"approved":true,"approvals_required":0,"approved_by":[]}';
  reviewers = "[]";
  members: string | undefined;
  glabHistory = "";
  glabDraft = "false";
  /** What `mr list` answers: a JSON list of the merge requests open from the head ("[]" is none). */
  glabExisting = "[]";
  /** `detailed_merge_status`. */
  glabStatus = "mergeable";
  /** What the merge request itself says of squashing and of removing its source branch. */
  glabSquash = false;
  glabRemoveBranch = false;
  /** The project's `remove_source_branch_after_merge`: what a merge request is created with when the flag says nothing. */
  glabProjectRemoves = false;
  /** The answers of the next `mr view`s, one each. */
  glabViews: GlabView[] = [];
  /** The jobs of the head pipeline. */
  glabJobs = "[]";
  /** The exit code of a `PUT` on the merge request. */
  glabPutRc = 0;
  /** Each `PUT` on the merge request: its `-F` fields. */
  glabPuts: string[] = [];
  /** What the merge did: whether it squashed, whether the source branch went. Unset while nothing is merged. */
  glabSquashed: boolean | undefined;
  glabBranchGone: boolean | undefined;
  /** The exit code of `pr ready` and of `pr edit` (0 is success). */
  readyRc = 0;
  editRc = 0;
  /** The exit code of `mr update`. */
  glabUpdateRc = 0;
  // recorded
  createArgv: string | undefined;
  createBody: string | undefined;
  mergeArgv: string | undefined;
  commentBody: string | undefined;
  editArgv: string | undefined;
  /** The body a `pr edit --body-file` was given, read when it was called. */
  editBody: string | undefined;
  /** The arguments of `pr ready` and of `mr update`, one a line. */
  readyArgv: string | undefined;
  glabUpdateArgv: string | undefined;
  noteArgv: string | undefined;
  glabCreateArgv: string | undefined;
  glabMergeArgv: string | undefined;
  /** Run once, when `pr create` is called (gh-hook.sh). */
  onCreate: (() => void) | undefined;

  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private headSha(): string {
    return this.head ?? git(this.dir, "rev-parse", "HEAD").trim();
  }

  gh(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    switch (two) {
      case "auth status":
        return this.signedOut ? fail(1, "You are not logged into any GitHub hosts.\n") : run0("");
      case "api user":
        return this.selfFails ? fail(1, "HTTP 401: Bad credentials\n") : run0(`${this.self}\n`);
      case "api graphql": {
        if (this.assignableFails) return fail(1, "HTTP 502: bad gateway\n");
        let q = "";
        for (const a of args) if (a.startsWith("q=")) q = a.slice(2);
        const all = this.assignable ?? "alice\tAlice Smith\nbob\tBob Sikora\ncarol\tCarol Sikora\nme\tMe Myself";
        return run0(`${grepI(all, q)}\n`);
      }
      case "pr list":
        if (line.includes("--state merged")) return run0(`${this.history}\n`);
        if (line.includes("baseRefName")) return run0(`${this.heads}\n`);
        return run0(`${this.existing}\n`);
      case "pr create": {
        this.onCreate?.();
        this.onCreate = undefined;
        const rest = args.slice(2);
        this.createArgv = `${rest.join("\n")}\n`;
        const at = rest.indexOf("--body-file");
        if (at >= 0) this.createBody = fs.readFileSync(rest[at + 1] as string, "utf8");
        return run0("https://github.com/example/example/pull/99\n");
      }
      case "pr view":
        if (line.includes("reviewDecision")) return run0(`${this.review}\n`);
        if (line.includes("--json state,isDraft")) {
          if (this.viewFails) return fail(1, "HTTP 502: bad gateway\n");
          return run0(`OPEN|${this.draft}|${this.base}|${this.headSha()}|MERGEABLE|CLEAN\n`);
        }
        if (line.includes("autoMergeRequest")) return this.auto === "" ? fail(1, "HTTP 502: bad gateway\n") : run0(`${this.auto}\n`);
        if (line.includes("mergeable")) return run0(`${this.draft} ${this.mergeable}\n`);
        if (line.includes("--json state ")) return run0(this.state !== undefined ? `${this.state}\n` : `${this.draft} ${this.headSha()}\n`);
        return run0(`${this.draft} ${this.headSha()}\n`);
      case "pr comment": {
        const rest = args.slice(2);
        const at = rest.indexOf("--body-file");
        if (at >= 0) this.commentBody = fs.readFileSync(rest[at + 1] as string, "utf8");
        return this.commentRc === 0 ? run0("") : fail(this.commentRc, "GraphQL: Resource not accessible by integration\n");
      }
      case "repo view":
        return run0(`${this.repo}\n`);
      case "api repos/{owner}/{repo}/rules/branches/main":
        return fail(1, "");
      case "pr edit": {
        const rest = args.slice(2);
        this.editArgv = `${rest.join("\n")}\n`;
        const at = rest.indexOf("--body-file");
        if (at >= 0) this.editBody = fs.readFileSync(rest[at + 1] as string, "utf8");
        return this.editRc === 0 ? run0("") : fail(this.editRc, "GraphQL: Resource not accessible\n");
      }
      case "pr ready":
        this.readyArgv = `${args.slice(2).join("\n")}\n`;
        if (this.readyRc !== 0) return fail(this.readyRc, "GraphQL: could not change the pull request's draft state\n");
        this.draft = args.includes("--undo") ? "true" : "false";
        return run0("");
      case "pr checks":
        if (line.includes("--json name")) return run0("test\tpass\thttps://ci.example/1\t-\t-\n");
        return run0(`${this.checks}\n`);
      case "pr merge":
        this.mergeArgv = `${args.slice(2).join("\n")}\n`;
        return this.mergeRc === 0 ? run0("") : fail(this.mergeRc, "GraphQL: Base branch policy prohibits the merge\n");
      default:
        keepStray("gh", args);
        return fail(1, `gh stub: unexpected call: ${line}\n`);
    }
  }

  glab(args: readonly string[]): ForgeAnswer {
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    const head = this.headSha();
    switch (two) {
      case "auth status":
        return run0("");
      case "mr list":
        return run0(`${this.glabExisting}\n`);
      case "mr update":
        this.glabUpdateArgv = `${args.slice(2).join("\n")}\n`;
        if (this.glabUpdateRc !== 0) return fail(this.glabUpdateRc, "error: not authorized\n");
        if (args.includes("--ready")) this.glabDraft = "false";
        else if (args.includes("--draft")) this.glabDraft = "true";
        return run0("");
      case "mr create":
        this.glabCreateArgv = `${args.slice(2).join("\n")}\n`;
        this.glabRemoveBranch = !args.includes("--remove-source-branch=false") && (this.glabProjectRemoves || args.includes("--remove-source-branch"));
        return run0("https://gitlab.example/example/example/-/merge_requests/99\n");
      case "mr view": {
        const v = this.glabViews.shift() ?? {};
        const sha = v.sha ?? head;
        const state = v.pipeline ?? this.pipeline;
        const pipe = state === "null" ? "null" : `{"id":5,"sha":"${v.pipelineSha ?? this.pipelineSha ?? head}","status":"${state}","user":{"id":1,"state":"active"}}`;
        return run0(
          `{"iid":99,"state":"${this.glabBranchGone === undefined ? "opened" : "merged"}","target_branch":"${this.base}","author":{"id":1,"username":"me"},"draft":${this.glabDraft},"detailed_merge_status":"${v.status ?? this.glabStatus}","has_conflicts":${v.conflicts ?? this.conflicts},"squash":${this.glabSquash},"force_remove_source_branch":${this.glabRemoveBranch},"sha":"${sha}","reviewers":${this.reviewers},"head_pipeline":${pipe}}\n`,
        );
      }
      case "api user":
        return run0('{"id":1,"username":"me","name":"Me Myself"}\n');
      case "api --paginate": {
        const m = /query=([^ ]*)/.exec(args.join(" "));
        const q = m === null ? "" : (m[1] as string).replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
        const all =
          this.members ??
          [
            '{"id":2,"username":"alice","name":"Alice Smith","state":"active","created_by":{"id":1,"username":"me","name":"Me Myself"}}',
            '{"id":3,"username":"bob","name":"Bob Sikora","state":"active"}',
            '{"id":4,"username":"carol","name":"Carol Sikora","state":"active"}',
            '{"id":1,"username":"me","name":"Me Myself","state":"active"}',
            '{"id":9,"username":"project_1_bot_x","name":"bot","state":"active"}',
          ].join("\n");
        return run0(`${grepI(all, q)}\n`);
      }
      case "api --output":
        return run0(`${this.glabHistory}\n`);
      case "mr note":
        this.noteArgv = `${args.slice(2).join("\n")}\n`;
        return run0("");
      case "api projects/:id/merge_requests/99/approvals":
        return run0(`${this.approvals}\n`);
      case "api projects/:id/pipelines/5/jobs?per_page=100":
        return run0(`${this.glabJobs}\n`);
      case "api -X": {
        if (args[2] !== "PUT" || args[3] !== "projects/:id/merge_requests/99") break;
        const fields = args.slice(4).filter((a) => a !== "-F");
        this.glabPuts.push(fields.join(" "));
        if (this.glabPutRc !== 0) return fail(this.glabPutRc, glabError("403 Forbidden."));
        for (const kv of fields) {
          if (kv === "squash=false") this.glabSquash = false;
          if (kv === "remove_source_branch=false") this.glabRemoveBranch = false;
        }
        return run0("{}\n");
      }
      case "api projects/:id": {
        const [mm = "merge", so = "default_off"] = this.project.split(/\s+/);
        return run0(`{"id":1,"namespace":{"id":2,"kind":"group"},"merge_method":"${mm}","squash_option":"${so}"}\n`);
      }
      case "mr merge":
        this.glabMergeArgv = `${args.slice(2).join("\n")}\n`;
        if (this.glabMergeRc !== 0 || GL_REFUSES.includes(this.glabStatus)) return fail(this.glabMergeRc || 1, GL_405);
        this.glabSquashed = this.glabSquash || args.includes("--squash");
        this.glabBranchGone = this.glabRemoveBranch;
        return run0("");
      default:
        break;
    }
    keepStray("glab", args);
    return fail(1, `glab stub: unexpected call: ${args.join(" ")}\n`);
  }
}

/** `grep -i -- <q>` on the lines of `all`; no query keeps them all. */
function grepI(all: string, q: string): string {
  if (q === "") return all;
  return all
    .split("\n")
    .filter((l) => l.toLowerCase().includes(q.toLowerCase()))
    .join("\n");
}

/** Where `gh` and `glab` are found (`PATH`), so that Jig takes them for installed; the fake forge answers every call. */
export function programsDir(t: T): string {
  return installPrograms(tmpDir(t, "jig-bin-"));
}

/** The programs of `programsDir` written into `dir` (made when missing); `dir`. */
export function installPrograms(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ["gh", "glab", "gh.exe", "glab.exe", "gh.cmd", "glab.cmd"]) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, "");
    fs.chmodSync(f, 0o755);
  }
  return dir;
}
