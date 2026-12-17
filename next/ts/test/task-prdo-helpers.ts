// Shared by task-prdo, task-reviewers, task-land, task-ship-staging and task-ship-release (.test.ts): the project of the staging flow with a bare origin on disk, and
// a fake GitHub and GitLab with the answers of the bash tests' `gh` and `glab` stubs (mship_stub_gh, mship_stub_glab of
// tests/task.t.sh), written as fields a test sets. The forge is a table of rules (task-helpers.ts); every call it gets is
// recorded, as the stubs' gh.log and glab.log were.

import fs from "node:fs";
import path from "node:path";
import { forge, git, jig, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, Result } from "./task-helpers.ts";
import { portPath, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const run0 = (stdout: string): ForgeAnswer => ({ code: 0, stdout });
const fail = (code: number, stderr: string): ForgeAnswer => ({ code, stderr });

/** The answers of `gh` and `glab`, one field for each file the bash stubs read, and what they recorded. */
export class Stub {
  // gh
  checks = "pass";
  draft = "false";
  viewFails = false;
  base = "main";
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
        return run0("");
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
        return run0("https://gitlab.example/example/example/-/merge_requests/99\n");
      case "mr view": {
        const pipe =
          this.pipeline === "null" ? "null" : `{"id":5,"sha":"${this.pipelineSha ?? head}","status":"${this.pipeline}","user":{"id":1,"state":"active"}}`;
        return run0(
          `{"iid":99,"state":"opened","author":{"id":1,"username":"me"},"draft":${this.glabDraft},"has_conflicts":${this.conflicts},"sha":"${head}","reviewers":${this.reviewers},"head_pipeline":${pipe}}\n`,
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
      case "api projects/:id": {
        const [mm = "merge", so = "default_off"] = this.project.split(/\s+/);
        return run0(`{"id":1,"namespace":{"id":2,"kind":"group"},"merge_method":"${mm}","squash_option":"${so}"}\n`);
      }
      case "mr merge":
        this.glabMergeArgv = `${args.slice(2).join("\n")}\n`;
        return this.glabMergeRc === 0 ? run0("") : fail(this.glabMergeRc, "ERROR: 405 Method Not Allowed\n");
      default:
        return fail(1, `glab stub: unexpected call: ${args.join(" ")}\n`);
    }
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

/** The project of `sship_setup`, with its bare origin, the fake forge and the commands run against them. */
export class Ship {
  readonly stub: Stub;
  readonly forge: Forge;
  readonly env: Record<string, string>;
  readonly origin: string;
  readonly dir: string;

  constructor(dir: string, origin: string, bin: string) {
    this.dir = dir;
    this.stub = new Stub(dir);
    this.origin = origin;
    this.forge = forge([
      { cmd: "gh", match: /^/, answer: (a) => this.stub.gh(a) },
      { cmd: "glab", match: /^/, answer: (a) => this.stub.glab(a) },
    ]);
    this.env = { PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}` };
  }

  /** `jig <argv>` in the project. */
  jig(...argv: string[]): Promise<Result> {
    return jig(this.dir, argv, { env: this.env, forge: this.forge });
  }

  /** The output of a run, the way the bash tests' `run` merges it: stdout and stderr in one. */
  async run(...argv: string[]): Promise<Result & { all: string }> {
    const r = await this.jig(...argv);
    return { ...r, all: r.out + r.err };
  }

  ok(...argv: string[]): Promise<string> {
    return ok(this.dir, argv, { env: this.env, forge: this.forge });
  }

  /** The recorded forge calls, one a line (gh.log, glab.log). */
  calls(): string {
    return this.forge.calls.join("\n");
  }

  git(...args: string[]): string {
    return git(this.dir, ...args);
  }

  /** The bare origin as `git -C origin.git` sees it. */
  originGit(...args: string[]): string {
    return git(this.origin, ...args);
  }

  /** `git ls-remote origin <ref>`: the commit, or "". */
  remoteRef(ref: string): string {
    return this.git("ls-remote", "origin", ref).split("\t")[0] ?? "";
  }

  /** Append one line to the clone's own settings. */
  local(key: string, value: string): void {
    const file = path.join(this.dir, ".ai", "config.local.yaml");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : [];
    const kept = lines.filter((l) => !l.startsWith(`${key}:`));
    kept.push(`${key}: ${value}`);
    fs.writeFileSync(file, `${kept.join("\n")}\n`);
  }

  /** `ship_cfg`: rewrite one line of the project's config.yaml. */
  cfg(key: string, value: string): void {
    const file = path.join(this.dir, ".ai", "config.yaml");
    const text = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, text.split("\n").map((l) => (l.startsWith(`${key}:`) ? `${key}: ${value}` : l)).join("\n"));
  }

  /** `ship_stage_change`: one file, staged, belonging to the task. */
  stageChange(): void {
    writeFile(this.dir, "ship.txt", "ship change\n");
    this.git("add", "ship.txt");
  }

  /** A commit of another task on origin's staging branch, writing `file`, made from a clone of its own. */
  stagingCommit(file: string, text: string): void {
    const other = this.cloneOrigin();
    git(other, "checkout", "-q", "staging");
    fs.writeFileSync(path.join(other, file), `${text}\n`);
    git(other, "add", file);
    git(other, "commit", "-q", "-m", `staging: another task's ${file}`);
    git(other, "push", "-q", "origin", "staging");
    fs.rmSync(other, { recursive: true, force: true });
  }

  /** `<branch>`, pushed, landed on origin's staging branch the way Jig lands: a merge commit made from a clone of its own. */
  landOnStaging(branch: string): void {
    const other = this.cloneOrigin();
    git(other, "checkout", "-q", "staging");
    git(other, "merge", "-q", "--no-ff", "--no-edit", `origin/${branch}`);
    git(other, "push", "-q", "origin", "staging");
    fs.rmSync(other, { recursive: true, force: true });
    this.git("fetch", "-q", "origin");
  }

  private cloneOrigin(): string {
    const other = fs.mkdtempSync(path.join(path.dirname(this.origin), "other-"));
    git(other, "clone", "-q", this.origin, ".");
    return other;
  }

  /** A branch cut from main with one commit writing `file`, pushed; the index of the task branch left untouched. */
  depBranch(name: string, file: string, from = "main"): void {
    this.git("branch", "-q", name, from);
    this.onBranch(name, (wt) => {
      fs.mkdirSync(path.dirname(path.join(wt, file)), { recursive: true });
      fs.writeFileSync(path.join(wt, file), `${name}\n`);
      git(wt, "add", file);
      git(wt, "commit", "-q", "-m", `${name}: ${file}`);
    });
    this.git("push", "-q", "origin", name);
  }

  /** Run `fn` in a temporary worktree of `branch`, removed after. */
  onBranch(branch: string, fn: (wt: string) => void): void {
    this.withWorktree({ from: branch }, fn);
  }

  /** Run `fn` in a temporary worktree of `from` (on a new branch `newBranch` when given), removed after. */
  withWorktree(o: { from: string; newBranch?: string }, fn: (wt: string) => void): void {
    const wt = fs.mkdtempSync(path.join(path.dirname(this.origin), "wt-"));
    fs.rmSync(wt, { recursive: true, force: true });
    this.git("worktree", "add", "-q", ...(o.newBranch === undefined ? [] : ["-b", o.newBranch]), wt, o.from);
    try {
      fn(wt);
    } finally {
      this.git("worktree", "remove", "--force", wt);
    }
  }

  /** `<task>` cut from main with `<branch>` merged into it, pushed. */
  taskMerging(task: string, branch: string): void {
    this.git("branch", "-q", task, "main");
    this.onBranch(task, (wt) => git(wt, "merge", "-q", "--no-ff", "--no-edit", branch));
    this.git("push", "-q", "origin", task);
  }

  /** The temporary tree a direct merge of T-1 is made in, in the form the port prints a path (`/` on Windows too). */
  landTree(): string {
    return portPath(`${path.dirname(this.dir)}/${path.basename(this.dir)}.worktrees/.land-T-1`);
  }

  /** `sland_resolve`: resolve the conflict in the temporary tree and write the agent's note beside the project. */
  resolve(): string {
    const tree = this.landTree();
    fs.writeFileSync(path.join(tree, "ship.txt"), "ship change\nstaging change\n");
    git(tree, "add", "ship.txt");
    const note = `${this.dir}.note`;
    fs.writeFileSync(note, "Kept both lines of ship.txt: the task's and staging's.\n");
    return note;
  }

  /** `sland_conflict_setup`: the pull request approved and reported conflicting, and staging writing ship.txt otherwise. */
  conflict(): void {
    this.stub.review = "APPROVED|APPROVED";
    this.stub.mergeable = "CONFLICTING";
    this.stagingCommit("ship.txt", "staging change");
  }
}

/**
 * `sship_setup <level> [<flow lines>]`: a project on `git.flow: staging` (or the config lines given) with the staging
 * branch on origin and GitHub as the forge, VERSION 1.0.0 on main, T-1 started, its route done, the knowledge decision
 * recorded and a change staged, shipping at `level`.
 */
export async function shipSetup(t: T, level: string, flow = "git.flow: staging\ngit.staging_branch: staging"): Promise<Ship> {
  const dir = taskProject(t, `git.base_branch: main\nforge: github\n${flow}\n`);
  writeFile(dir, "VERSION", "1.0.0\n");
  git(dir, "add", "VERSION");
  git(dir, "commit", "-q", "-m", "fixture: the staging flow");
  git(dir, "branch", "staging", "main");
  const originDir = tmpDir(t, "jig-origin-");
  const origin = path.join(originDir, "origin.git");
  git(originDir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  // The land tree and the notes a test writes sit beside the project, outside the directory tmpDir removes.
  t.after(() => {
    for (const beside of [".worktrees", ".note", ".empty"]) fs.rmSync(`${dir}${beside}`, { recursive: true, force: true });
  });
  const s = new Ship(dir, origin, programsDir(t));
  await s.ok("task", "new", "T-1");
  await s.ok("task", "start", "T-1");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
  localConfig(dir, `agent.git: ${level}`);
  localConfig(dir, "agent.ci_timeout: 0");
  await routeDone(s, "T-1");
  s.stageChange();
  return s;
}

/** `task_route_done`: classify as T0, sign off, record the knowledge decision. */
export async function routeDone(s: Ship, id: string): Promise<void> {
  await s.jig("task", "set", id, "class", "T0");
  await s.jig("task", "set", id, "status", "ready");
  await s.jig("task", "set", id, "knowledge_consolidated", "true");
}

/** `rship_write`: `file` declaring `version` the way its kind does; a `+variant` writes the same file another way. */
export function versionWrite(dir: string, file: string, version: string): void {
  switch (file) {
    case "package.json":
    case "composer.json":
      return writeFile(dir, file, `{\n  "name": "example",\n  "version": "${version}",\n  "dependencies": {}\n}\n`);
    case "pyproject.toml":
      return writeFile(dir, file, `[tool.other]\nversion = "9"\n\n[project]\nname = "example"\nversion = "${version}"\n`);
    case "Cargo.toml":
      return writeFile(dir, file, `[workspace]\nmembers = ["a"]\n\n[workspace.dependencies.foo]\nversion = "${version}"\n`);
    case "VERSION+crlf":
      return writeFile(dir, "VERSION", `\r\n${version}\r\n`);
    case "Cargo.toml+package":
      return writeFile(dir, "Cargo.toml", `[package]\nname = "example"\nversion = "${version}"\n`);
    case "pyproject.toml+poetry":
      return writeFile(dir, "pyproject.toml", `[ tool.poetry ] # metadata\nname = 'example'\nversion = '${version}'\n`);
    default:
      return writeFile(dir, file, `${version}\n`);
  }
}

/**
 * `rship_setup <file> <old> <new>`: a project on GitHub where `file` declares version `old` on main before T-1 is cut, and
 * the task's change raises it to `new`. Nobody answers (`autopilot.unattended`), so a release may be merged at all.
 */
export async function releaseSetup(t: T, file: string, old: string, now: string): Promise<Ship> {
  const dir = taskProject(t, "git.base_branch: main\nforge: github\n");
  versionWrite(dir, file, old);
  git(dir, "add", file.split("+")[0] as string);
  git(dir, "commit", "-q", "-m", `fixture: version ${old}`);
  const originDir = tmpDir(t, "jig-origin-");
  const origin = path.join(originDir, "origin.git");
  git(originDir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  const s = new Ship(dir, origin, programsDir(t));
  await s.ok("task", "new", "T-1");
  await s.ok("task", "start", "T-1");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody line one.\nBody line two.\n");
  localConfig(dir, "agent.git: merge");
  localConfig(dir, "agent.ci_timeout: 0");
  localConfig(dir, "autopilot.unattended: true");
  await routeDone(s, "T-1");
  // The release's notes describe the base as it is now (the notes guard).
  await s.ok("task", "set", "T-1", "notes_through", git(dir, "rev-parse", "origin/main").trim());
  versionWrite(dir, file, now);
  git(dir, "add", file.split("+")[0] as string);
  return s;
}
