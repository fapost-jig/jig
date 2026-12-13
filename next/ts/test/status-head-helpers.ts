// Shared by the status-head-*.test.ts files (task bash-tests-to-ts-5, block ST1: the first part of v0.51.2 tests/status.t.sh):
// the installed project every scenario starts from (`fixture_jig_repo`), a framework source cut down to a release (`fixture_release_source`),
// the stand-in for the machine-wide jig a `jig status` reads the version of (`_status_make_stub_global`), and the run of `jig status`.

import fs from "node:fs";
import path from "node:path";
import { copyFramework, copyProject, plainRepo, prototype, writeBundlePlaceholder } from "./fixture-helpers.ts";
import { exec as realExec } from "../src/core/exec.ts";
import { tmpDir } from "./helpers.ts";
import { git, jig, ok, writeFile } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";
import { fixtureTaskOn } from "./hk-policy-helpers.ts";

// Kept here for the tests that import it from this module.
export { bundledCheckout } from "./fixture-helpers.ts";

/** `fixture_release_source <dir>`: the framework tree `dir` is a git repository of its own with one commit, tagged `v<the version it declares>`. */
export function releaseSource(dir: string): void {
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  const lines = fs.readFileSync(path.join(dir, "scripts", "lib", "version.sh"), "utf8").split("\n");
  const version = lines.map((l) => /^JIG_VERSION="([^"]*)"/.exec(l)?.[1]).find((v) => v !== undefined);
  if (version === undefined) throw new Error("the framework tree declares no version");
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", `release ${version}`);
  git(dir, "tag", "-a", `v${version}`, "-m", `v${version}`);
}

/** A copy of this checkout's framework (what an install reads) as a released source of its own. */
export function frameworkSource(t: TestCtx): string {
  const dir = tmpDir(t);
  copyFramework(dir);
  // A release carries the bundle a copy-mode project runs; a placeholder stands in for it here.
  writeBundlePlaceholder(dir);
  releaseSource(dir);
  return dir;
}

/** The released source every test reads, built once per process and never changed (a test that changes one copies it first). */
export const sharedSource = (): string => prototype("status-head-source", (t) => frameworkSource(t));

/** A git repository on `main` with Jig installed from `src` (copy mode, the default adapters): `fixture_repo` and `jig init --from`. */
export async function installFrom(t: TestCtx, src: string, ...initArgs: string[]): Promise<string> {
  const dir = plainRepo(t);
  await ok(dir, ["init", "--from", src, ...initArgs]);
  return dir;
}

const installedPrototype = (): Promise<string> => prototype("status-head-installed", (t) => installFrom(t, sharedSource()));

/** `fixture_jig_repo`: a copy of the project the shared source installed into, nothing committed after the init. */
export async function installed(t: TestCtx): Promise<string> {
  return copyProject(t, await installedPrototype());
}

/** The version the shared source declares, which an install of it records. */
export function projectVersion(dir: string): string {
  const m = /^jig\.version: (.*)$/m.exec(fs.readFileSync(path.join(dir, ".ai", "manifest"), "utf8"));
  if (m?.[1] === undefined) throw new Error("no jig.version in the manifest");
  return m[1];
}

/** This run's PATH without a directory that holds a `jig`: a maintainer's global copy would be read for its version (`path_without_jig`). */
export const PATH_NO_JIG = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")))
  .join(path.delimiter);

/** `jig status <args>` with no global jig on PATH unless `o.env.PATH` says one: stdout and stderr, whatever the exit status. */
export function status(dir: string, args: readonly string[] = [], o: JigOpts = {}): Promise<Result> {
  return jig(dir, ["status", ...args], { ...o, env: { PATH: PATH_NO_JIG, ...o.env } });
}

/** `jig status` that must succeed: its report. */
export async function report(dir: string, o: JigOpts = {}): Promise<string> {
  const r = await status(dir, [], o);
  if (r.code !== 0) throw new Error(`jig status exited ${r.code}: ${r.err}${r.out}`);
  return r.out;
}

/** The lines of a report, for an assertion that a whole line is there. */
export const reportLines = (out: string): string[] => out.split("\n");

/** `jig_installed ...`: the installed copy's own launcher, whose source root is the one the manifest records. */
export const asInstalled = (dir: string): JigOpts => ({ entryDir: path.join(dir, ".ai", "scripts") });

/** A state file as the bash tests wrote them out by hand. */
export function taskState(dir: string, id: string, lines: readonly string[], extra: readonly string[] = []): void {
  writeFile(
    dir,
    `.ai/workspace/tasks/${id}/state`,
    [`task_id: ${id}`, ...lines, ...extra].join("\n") + "\n",
  );
}

/** The state of the task the bash tests wrote by hand most often. */
export const ACTIVE_T2 = ["branch: feature/TASK-1", "class: T2", "status: active", "knowledge_consolidated: false", "created_at: 2026-09-08", "updated_at: 2026-09-08"];

/** `fixture_task <id> <branch> <status> [key:value ...]`: a task's state file with the dates of the pinned day. */
export const fixtureTask = (dir: string, id: string, branch: string, statusWord: string, ...kv: string[]): void =>
  fixtureTaskOn("2026-11-26", dir, id, branch, statusWord, ...kv);

/** A run whose `node --version` is the real one: what a session hook's reach of the port asks of the machine (the task helpers answer only git and the forge). */
export const withNode: JigOpts = {
  wrapExec: (inner) => (cmd, args, opts) => (cmd === "node" ? realExec(cmd, args, opts) : inner(cmd, args, opts)),
};

/** A stand-in for the machine-wide jig: a directory shaped like a source checkout (`_status_make_stub_global`). */
export interface StubGlobal {
  readonly root: string;
  /** The PATH that reaches it: its `scripts` directory, which holds the `jig` (no link, so no Windows privilege), then a PATH with no jig. */
  readonly path: string;
  /** The mark its `scripts/jig` leaves when it is run, which `status` must never do. */
  readonly executed: string;
}

/**
 * `_status_make_stub_global <root> <bin> <version-file>`: `versionFile` is written verbatim to scripts/lib/version.sh, so a test can declare a
 * well-formed `JIG_VERSION="X.Y.Z"` or a deliberately broken file. The stub is a release unless the file has nothing to tag. Its `scripts/jig`
 * leaves a mark and prints a version that disagrees with the file, so running it would show either way.
 */
export function stubGlobal(t: TestCtx, versionFile: string): StubGlobal {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, "skills"), { recursive: true });
  fs.mkdirSync(path.join(root, "templates"), { recursive: true });
  const executed = path.join(root, "executed");
  writeFile(root, "scripts/lib/version.sh", `${versionFile}\n`);
  writeFile(root, "scripts/jig", `#!/bin/sh\n: > "${executed}"\nprintf 'jig 0.0.0-from-running\\n'\n`);
  fs.chmodSync(path.join(root, "scripts", "jig"), 0o755);
  try {
    releaseSource(root);
  } catch {
    // A deliberately broken version file has nothing to tag, which is the point of those tests.
  }
  return { root, path: path.join(root, "scripts"), executed };
}

/** The options of a run whose PATH reaches `dirs` first and no other jig. */
export const onPath = (...dirs: string[]): JigOpts => ({ env: { PATH: [...dirs, PATH_NO_JIG].join(path.delimiter) } });

/** `_status_unrelease_stub`: one commit past the stub's release tag, so the global framework is code no release contains (X.Y.Z+sha). */
export function unreleaseStub(root: string): void {
  writeFile(root, "past-the-tag.txt", "past the tag\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "--no-verify", "-m", "past the tag");
}
