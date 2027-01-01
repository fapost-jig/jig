// Shared by task-reviewers, task-land-staging, task-ship-release and other files of the old kind: the project of the
// staging flow with a bare origin on disk, and a fake GitHub and GitLab with the answers of the bash tests' `gh` and `glab`
// stubs (mship_stub_gh, mship_stub_glab of tests/task.t.sh), written as fields a test sets. The forge is a table of rules
// (task-helpers.ts); every call it gets is recorded, as the stubs' gh.log and glab.log were.

import fs from "node:fs";
import path from "node:path";
import { Stub, installPrograms, programsDir } from "./forge-stub.ts";
import { forge, git, jig, localConfig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { Forge, Result } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

// The fake forge lives in forge-stub.ts, which the tests of the new kind use too; the files that take it from here go on working.
export { Stub, installPrograms, programsDir };

type T = { after(fn: () => void): void };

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
