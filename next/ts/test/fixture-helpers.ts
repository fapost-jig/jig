// Shared by the knowledge-*, spec-* and own-tree test files of task bash-tests-to-ts-4 (moved from v0.51.2 tests/spec.t.sh
// and tests/knowledge.t.sh) and by the helper files of both areas: the platform skips, the pinned day, a project built
// once per process and copied per test, the small git readers the fixtures need, and the readers of a `--json` envelope.
// What belongs to one command stays in that command's own helper file.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { systemClock, today } from "../src/core/clock.ts";
import { repoRoot, tmpDir } from "./helpers.ts";
import { PINNED_NOW, git, readFile, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

// --- platform skips ------------------------------------------------------------------------------------------------

/** The skip of a scenario about symbolic links, which a Windows run cannot make without a privilege. */
export const noSymlinks = { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false };

/**
 * The skip of a scenario whose `knowledge check` reads a relative link: on Windows the port's link check fails as
 * knowledge-check.test.ts's "links:" and "stubs:" tests do, among the known Windows failures task ci-ts-suite owns
 * (paths written `C:/...` where `\` is expected). Lift it with that task.
 */
export const windowsLinkCheck = {
  skip: process.platform === "win32" ? "the port's link check fails on Windows like knowledge-check's links: and stubs: tests (task ci-ts-suite)" : false,
};

/** The skip of a scenario that makes a directory read-only: root and Windows are not stopped by it. */
export const readOnlyDirs = {
  skip: process.platform === "win32" ? "a read-only directory does not block writes on Windows" : process.getuid?.() === 0 ? "root is not stopped by a read-only directory" : false,
};

/** The skip of a scenario that makes a file unreadable (`chmod 000`): root and Windows read it all the same. */
export const unreadableFiles = {
  skip: process.platform === "win32" ? "chmod 000 blocks no read on Windows" : process.getuid?.() === 0 ? "root reads a file chmod 000 blocks" : false,
};

// --- the pinned clock ----------------------------------------------------------------------------------------------

/** The local day of `JIG_NOW` as `jig()` pins it (`YYYY-MM-DD`): the trash directory's name, the day a drop is written. */
export const PINNED_DAY = today(systemClock({ JIG_NOW: PINNED_NOW }));

/** The same day without dashes, as a knowledge stamp has it. */
export const PINNED_STAMP = PINNED_DAY.replaceAll("-", "");

// --- small readers and writers -------------------------------------------------------------------------------------

/** For a `describe` body: a `TestCtx` whose cleanups run when the suite ends, for fixtures built once in `before()`. */
export function suiteCtx(): TestCtx {
  const fns: Array<() => void> = [];
  after(() => {
    for (const f of fns) f();
  });
  return { after: (fn) => void fns.push(fn) };
}

/** The words a command printed on stdout and stderr together (the `$OUT` of the bash tests). */
export const both = (r: Result): string => r.out + r.err;

/** The lines of an output, without the empty ones. */
export function lines(out: string): string[] {
  return out.split("\n").filter((l) => l !== "");
}

export const commitAll = (dir: string, message: string): void => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

export const head = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();
export const rev = (dir: string, ref: string): string => git(dir, "rev-parse", ref).trim();
export const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** The brief of a task filed in the project (its `task.md`). */
export const taskMd = (dir: string, id: string): string => readFile(dir, `.ai/workspace/tasks/${id}/task.md`);

/** `km_track_file <path> [content]`: write the file and commit it alone, so git tracks it with this exact case. */
export function track(dir: string, rel: string, content = "linked source"): void {
  writeFile(dir, rel, `${content}\n`);
  git(dir, "add", rel);
  git(dir, "commit", "-q", "-m", `add ${rel}`);
}

/**
 * `fixture_repo`: a repository on `main` with one commit and no Jig in it — a copy of one built once per process, since
 * three git processes a test were a large part of what the init and upgrade tests waited for.
 */
export function plainRepo(t: TestCtx): string {
  const src = prototype("plain-repo", (c) => {
    const dir = tmpDir(c);
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "README.md", "# fixture\n");
    commitAll(dir, "init");
    return dir;
  });
  return copyProject(t, src);
}

// --- projects built once per process -------------------------------------------------------------------------------

const cleanups: Array<() => void> = [];
process.on("exit", () => {
  for (const f of cleanups) f();
});

const prototypes = new Map<string, unknown>();

/**
 * A project `build` made once per test process (and removed when the process ends), for the tests that copy it with
 * `copyProject`. `build` may be async; the answer is then a promise, which every caller shares.
 */
export function prototype<T extends string | Promise<string>>(key: string, build: (t: TestCtx) => T): T {
  if (!prototypes.has(key)) prototypes.set(key, build({ after: (fn) => void cleanups.push(fn) }));
  return prototypes.get(key) as T;
}

/**
 * `src`'s tree into the existing directory `dest`: directories made, files copied with their modes, symbolic links made
 * again with the same target, a relative one kept relative (`fs.cpSync` made it absolute, into the prototype). A prototype's
 * `.git` holds still while it is copied only because git's detached maintenance is off in the tests (NO_GIT_MAINTENANCE).
 */
function copyTree(src: string, dest: string): void {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else if (e.isDirectory()) {
      fs.mkdirSync(to);
      copyTree(from, to);
      fs.chmodSync(to, fs.statSync(from).mode);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

/**
 * A copy of the project `src` (its repository included) that goes with the test, so one built fixture serves many tests.
 * A bare `origin.git` inside the project is the copy's own origin: the remote is pointed at it.
 */
export function copyProject(t: TestCtx, src: string): string {
  const dir = tmpDir(t);
  copyTree(src, dir);
  if (fs.existsSync(path.join(dir, "origin.git"))) git(dir, "remote", "set-url", "origin", path.join(dir, "origin.git"));
  return dir;
}

/** `sship_origin`: a bare `origin` holding every branch this repository has now (the bare repository sits inside the project, as in bash). */
export function addOrigin(dir: string): void {
  git(dir, "clone", "-q", "--bare", ".", "origin.git");
  git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
  git(dir, "fetch", "-q", "origin");
}

// --- the `--json` envelope -----------------------------------------------------------------------------------------

const ENVELOPE = /^\{"schema":1,"revision":([0-9]+),"generated_at":"[^"]*",/;

/** `_kmj_data`: the answer of a `--json` command without its envelope (what follows `generated_at`, up to the closing brace). */
export function envelopeData(out: string): string {
  assert.match(out, ENVELOPE, out);
  return out.replace(ENVELOPE, "").replace(/\}\n?$/, "");
}

/** The revision of an envelope. */
export function envelopeRevision(out: string): string {
  const m = ENVELOPE.exec(out);
  assert.ok(m !== null, out);
  return m[1] as string;
}

/** `_kmj_code`: the error code of an envelope. */
export function errorCode(out: string): string {
  const m = /"error":\{"code":"([^"]*)"/.exec(out);
  assert.ok(m !== null, `no error in: ${out}`);
  return m[1] as string;
}

/** `_kmj_valid`: one line of valid JSON, in well-formed text (no lone surrogate, no replacement character). */
export function assertOneJsonLine(out: string): unknown {
  assert.ok(out.endsWith("\n") && !out.slice(0, -1).includes("\n"), `not exactly one line: ${out}`);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), "a lone surrogate: not well-formed Unicode");
  assert.ok(!out.includes("�"), "a replacement character stands for a byte that was not UTF-8");
  return JSON.parse(out);
}

// --- a framework source a copy-mode install reads -------------------------------------------------------------------

/** The directories of this checkout a copy-mode install reads. */
export const FRAMEWORK_DIRS = ["scripts", "skills", "templates", "profiles", "adapters"] as const;

/** What a release carries and a copy-mode install needs, `scripts/jig.mjs`: a placeholder stands in for the built bundle. */
export function writeBundlePlaceholder(dir: string): void {
  fs.writeFileSync(path.join(dir, "scripts", "jig.mjs"), "// bundle placeholder\n");
}

/** Copy `dirs` (the framework's, by default) of this checkout into `dir`. */
export function copyFramework(dir: string, dirs: readonly string[] = FRAMEWORK_DIRS): void {
  for (const d of dirs) fs.cpSync(path.join(repoRoot, d), path.join(dir, d), { recursive: true });
}

/**
 * This checkout's framework as a source that is no release: one commit, no tag, and the placeholder bundle a copy-mode install
 * needs. The tests that install `--unreleased` use it in place of the checkout itself, which carries no `scripts/jig.mjs`
 * (it is built, and ignored by git). Built once per process.
 */
export const bundledCheckout = (): string =>
  prototype("bundled-checkout", (t) => {
    const dir = tmpDir(t);
    copyFramework(dir);
    writeBundlePlaceholder(dir);
    git(dir, "init", "-q", "-b", "main", ".");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--no-verify", "-m", "a checkout past its release");
    return dir;
  });
