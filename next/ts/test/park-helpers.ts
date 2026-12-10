// Shared by the task-staging-close, task-list-json, task-park and staging-ack tests: the staging project of the bash tests'
// `fixture_staging_repo` and `_park_repo` (five tasks on their branches around origin's staging branch), the
// `jig task list --json` reader, one line of the forge cache, and the `gh` of `pr_check_stub_gh` as a rule of the fake forge.
// The TS form of `fixture_staging_repo` of tests/lib/assert.sh and of the park fixture of tests/task.t.sh (task bash-tests-to-ts-2).
//
// The fixture is built once per process with the real git and copied for each test (a copy of two directories and one line
// of `.git/config`), so a test pays for its own commands, not for the twenty-odd git calls that make the history.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forge, git, jig } from "./task-helpers.ts";
import type { Forge, ForgeAnswer, Result, TestCtx } from "./task-helpers.ts";
import { programsDir } from "./task-prdo-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";

const IDS = ["on", "behind", "promoted", "never", "fresh"] as const;
const CONFIG = "git.base_branch: main\nforge: none\ngit.flow: staging\ngit.staging_branch: staging\n";

/** `fixture_task`: a task workspace written straight to its state file, `extra` lines after the fixed ones. */
export function fixtureTask(dir: string, id: string, branch: string, status: string, extra: Record<string, string> = {}): void {
  const lines = [
    `task_id: ${id}`,
    `branch: ${branch}`,
    `status: ${status}`,
    `knowledge_consolidated: ${status === "consolidated" ? "true" : "false"}`,
    "created_at: 2026-11-20",
    "updated_at: 2026-11-20",
  ];
  for (const [k, v] of Object.entries(extra)) {
    const at = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (at >= 0) lines[at] = `${k}: ${v}`;
    else lines.push(`${k}: ${v}`);
  }
  const ws = path.join(dir, ".ai", "workspace", "tasks", id);
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "state"), `${lines.join("\n")}\n`);
  fs.writeFileSync(path.join(ws, "task.md"), `# ${id}\n`);
}

let template: string | undefined;

/** `fixture_staging_repo` and `_park_repo`, built once: `<root>/repo` with `<root>/origin.git`. */
function buildTemplate(): string {
  if (template !== undefined) return template;
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jig-park-")));
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "repo");
  fs.mkdirSync(dir);
  makeProject(dir, CONFIG);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "jig init snapshot");
  const fork = git(dir, "rev-parse", "HEAD").trim();
  git(root, "clone", "-q", "--bare", dir, "origin.git");
  git(dir, "remote", "add", "origin", path.join(root, "origin.git"));
  git(dir, "branch", "staging");
  git(dir, "push", "-q", "origin", "main", "staging");
  for (const id of ["on", "behind", "promoted", "never"]) {
    git(dir, "checkout", "-q", "-b", `task/${id}`, "main");
    fs.writeFileSync(path.join(dir, `${id}.txt`), `${id}\n`);
    git(dir, "add", `${id}.txt`);
    git(dir, "commit", "-q", "-m", id);
  }
  git(dir, "branch", "task/fresh", "main");
  for (const id of ["on", "behind", "promoted"]) {
    git(dir, "checkout", "-q", "staging");
    git(dir, "merge", "-q", "--no-ff", "-m", `ship ${id}`, `task/${id}`);
  }
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "checkout", "-q", "task/behind");
  fs.appendFileSync(path.join(dir, "behind.txt"), "fix\n");
  git(dir, "commit", "-q", "-am", "fix behind");
  git(dir, "checkout", "-q", "main");
  fs.writeFileSync(path.join(dir, "later.txt"), "later\n");
  git(dir, "add", "later.txt");
  git(dir, "commit", "-q", "-m", "main moves on");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "task/promoted");
  git(dir, "merge", "-q", "--no-ff", "-m", "bring main in", "origin/main");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-D", "-q", "staging");
  for (const id of IDS) fixtureTask(dir, id, `task/${id}`, "ready", { class: "T2", base_commit: fork });
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "runtime", "forge-cache"), "");
  template = root;
  return root;
}

/** The `gh` of `pr_check_stub_gh`: what `pr list`, `pr view` and the merged rows answer. */
export class PrGh {
  existing = "";
  /** What `pr view --json state` answers; FAIL and DENIED fail as the stub did. */
  state = "OPEN";
  /** The merged rows (`base TAB url TAB mergedAt`, one a line), or FAIL. */
  merged = "";
  created = "2026-01-01T00:00:00Z";

  answer(args: readonly string[]): ForgeAnswer {
    const line = args.join(" ");
    const two = `${args[0] ?? ""} ${args[1] ?? ""}`;
    if (two === "auth status") return { code: 0 };
    if (two === "pr list") {
      if (line.includes("--state merged")) {
        if (this.merged === "FAIL") return { code: 1 };
        return { code: 0, stdout: this.merged === "" ? "" : `${this.merged}\n` };
      }
      return { code: 0, stdout: `${this.existing === "" ? "null" : this.existing}\n` };
    }
    if (two === "pr view") {
      if (line.includes("createdAt")) return { code: 0, stdout: `${this.created}\n` };
      const mergedUrl = this.merged === "" || this.merged === "FAIL" ? "-no-merged-url-" : (this.merged.split("\t")[1] ?? "");
      if (line.includes(mergedUrl)) return { code: 0, stdout: "MERGED\n" };
      if (this.state === "FAIL") return { code: 1 };
      if (this.state === "DENIED") return { code: 1, stderr: "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login\n" };
      return { code: 0, stdout: `${this.state}\n` };
    }
    return { code: 1, stderr: `gh stub: unexpected call: ${line}\n` };
  }
}

export interface Action {
  id: string;
  command: string;
  offered: boolean;
  reason: string | null;
}

/** One task of a `task list --json`, as the envelope carries it. */
export type Row = Record<string, unknown> & { id: string; parked?: unknown; actions: Action[] };

export interface Envelope {
  schema: number;
  revision: number;
  generated_at: string;
  data?: { tasks: Row[]; hidden: number; archived: number; housekeeping: unknown };
  error?: { code: string; message: string };
}

/** The staging project of `_park_repo` in a directory of its own, with its fake forge. */
export class Park {
  readonly dir: string;
  readonly origin: string;
  readonly gh = new PrGh();
  readonly forge: Forge;
  readonly env: Record<string, string>;

  constructor(t: TestCtx) {
    const src = buildTemplate();
    const root = tmpDir(t, "jig-park-");
    fs.cpSync(src, root, { recursive: true });
    this.dir = path.join(root, "repo");
    this.origin = path.join(root, "origin.git");
    const cfg = path.join(this.dir, ".git", "config");
    fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/^(\s*url = ).*origin\.git\s*$/m, `$1${this.origin.replaceAll("\\", "/")}`));
    this.forge = forge([{ cmd: "gh", match: /^/, answer: (a) => this.gh.answer(a) }]);
    this.env = { PATH: `${programsDir(t)}${path.delimiter}${process.env["PATH"] ?? ""}` };
  }

  jig(...argv: string[]): Promise<Result & { all: string }> {
    return jig(this.dir, argv, { env: this.env, forge: this.forge }).then((r) => ({ ...r, all: r.out + r.err }));
  }

  git(...args: string[]): string {
    return git(this.dir, ...args);
  }

  file(rel: string): string {
    return path.join(this.dir, rel);
  }

  /** `task list --json <extra>`: the parsed envelope. */
  async list(...extra: string[]): Promise<Envelope & { r: Result }> {
    const r = await this.jig("task", "list", "--json", ...extra);
    return { ...(JSON.parse(r.out) as Envelope), r };
  }

  /** The row of one task in a `task list --json`. */
  async row(id: string): Promise<Row> {
    const l = await this.list();
    const row = l.data?.tasks.find((x) => x.id === id);
    if (row === undefined) throw new Error(`no row for ${id}: ${l.r.out}${l.r.err}`);
    return row;
  }

  /** `_tl_parked_of <id>`: the `parked` value of the task, as JSON text. */
  async parked(id: string): Promise<string> {
    return JSON.stringify((await this.row(id)).parked);
  }

  /** The `parked` value of every task of one listing, as JSON text. */
  async parkedAll(): Promise<Map<string, string>> {
    const l = await this.list();
    return new Map((l.data?.tasks ?? []).map((x) => [x.id, JSON.stringify(x.parked)]));
  }

  stateFile(id: string): string {
    return this.file(`.ai/workspace/tasks/${id}/state`);
  }

  state(id: string): string {
    return fs.readFileSync(this.stateFile(id), "utf8");
  }

  appendState(id: string, text: string): void {
    fs.appendFileSync(this.stateFile(id), text);
  }

  rewriteState(id: string, fn: (text: string) => string): void {
    fs.writeFileSync(this.stateFile(id), fn(this.state(id)));
  }

  /** `_scl_ready`: each task's knowledge decision recorded. */
  ready(...ids: string[]): void {
    for (const id of ids) this.rewriteState(id, (s) => s.replace(/^knowledge_consolidated: false$/m, "knowledge_consolidated: true"));
  }

  appendConfig(line: string): void {
    fs.appendFileSync(this.file(".ai/config.yaml"), `${line}\n`);
  }

  /** `ship_cfg`: rewrite one line of config.yaml. */
  cfg(key: string, value: string): void {
    const f = this.file(".ai/config.yaml");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").split("\n").map((l) => (l.startsWith(`${key}:`) ? `${key}: ${value}` : l)).join("\n"));
  }

  /** `printf '<text>' > .ai/config.local.yaml`. */
  local(text: string): void {
    fs.writeFileSync(this.file(".ai/config.local.yaml"), text);
  }

  /** `_park_cache`: one line of the forge cache, all ten columns, newest first. */
  cache(head: string, base: string, state: string, url = "-", review = "-", waiting = "-"): void {
    const f = this.file(".ai/runtime/forge-cache");
    const line = [head, base, state, "-", "2026-11-12T10:00:00Z", "-", url, "mergeable", review, waiting].join("\t");
    fs.writeFileSync(f, `${line}\n${fs.readFileSync(f, "utf8")}`);
  }

  writeCache(text: string): void {
    fs.writeFileSync(this.file(".ai/runtime/forge-cache"), text);
  }

  /** `fixture_staging_ci_lands`: task/<id> pushed and merged into origin's staging branch from a clone of its own. */
  ciLands(id: string): void {
    this.git("push", "-q", "origin", `task/${id}`);
    const ci = fs.mkdtempSync(path.join(path.dirname(this.dir), "ci-"));
    git(ci, "clone", "-q", this.origin, ".");
    git(ci, "checkout", "-q", "-B", "staging", "origin/staging");
    git(ci, "merge", "-q", "--no-ff", "-m", `CI lands ${id}`, `origin/task/${id}`);
    git(ci, "push", "-q", "origin", "staging");
    fs.rmSync(ci, { recursive: true, force: true });
    this.git("fetch", "-q", "origin");
  }

  /** The close action of `id` in a `task list --json`, as bash's `_scl_close` words it. */
  async closeAction(id: string): Promise<Action> {
    const a = (await this.row(id)).actions.find((x) => x.id === "close");
    if (a === undefined) throw new Error(`no close action for ${id}`);
    return a;
  }
}

/** `_scl_wait`: the refusal a task waiting for the base gets. */
export const waitFor = (id: string, tail = "prepare for prod, then close it once the promotion merged"): string =>
  `task set: ${id} is on staging and not in main yet: ${tail}`;

/** The close action of a task the table offers. */
export const offered = (id: string): Action => ({ id: "close", command: `jig task set ${id} status consolidated`, offered: true, reason: null });

/** The close action of a task the table withholds. */
export const withheld = (id: string, reason: string): Action => ({ id: "close", command: `jig task set ${id} status consolidated`, offered: false, reason });
