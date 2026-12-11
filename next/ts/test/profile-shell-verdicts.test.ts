// The shell module (core/verify/profiles/shell.ts) against a stub `shellcheck` and a tests/run.sh of the test's own: which scripts reach the
// linter (git's view of the tree, a tracked script deleted from disk, the filesystem walk outside a repository), the version a verdict names
// (pass, fail, and a linter that cannot report one), a plan that agrees with the checks the same tree and changed files then run, and a plan
// for a change with no files.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): test_verify_shell_all_scripts_*, test_verify_shellcheck_*,
// test_verify_explain_shell_*. Rests on adr-20261117-a-profile-declares-its-checks-in-a-table (the table the module is handed).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shell } from "../src/core/verify/profiles/shell.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "lint", field: "narrowed", value: "-s bash -e SC1091 {selection}" },
  { role: "tests", field: "narrowed", value: "{selection}" },
];

const skipOnWindows = { skip: process.platform === "win32" ? "the stub shellcheck and tests/run.sh are POSIX scripts" : false };

type T = { after(fn: () => void): void };

interface Project {
  readonly root: string;
  readonly bin: string;
  readonly linted: string;
  readonly called: string;
}

const git = (root: string, ...args: string[]): void => void execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });

function write(root: string, rel: string, text: string, mode?: number): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text, mode === undefined ? {} : { mode });
}

/**
 * A project directory, a stub shellcheck on a PATH of its own (it answers `--version` with `version`, logs the paths it is given to
 * `linted` and exits `lintExit`; `version: null` makes it fail every call, `--version` too) and, when `runner`, a tests/run.sh that
 * writes to `called`. A git repository with the files committed when `repo`.
 */
function project(t: T, files: Record<string, string>, o: { version?: string | null; lintExit?: number; runner?: boolean; repo?: boolean } = {}): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const linted = path.join(base, "sc-linted.log");
  const called = path.join(base, "tests-called");
  const version = o.version === undefined ? "0.9.9" : o.version;
  const body =
    version === null
      ? "#!/bin/sh\nexit 1\n"
      : `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf 'ShellCheck - shell script analysis tool\\nversion: ${version}\\n'\n  exit 0\nfi\nfor a in "$@"; do\n  case "$a" in -*) continue ;; esac\n  printf '%s\\n' "$a" >> '${linted}'\ndone\nexit ${o.lintExit ?? 0}\n`;
  write(bin, "shellcheck", body, 0o755);
  fs.mkdirSync(root);
  if (o.runner !== false) write(root, "tests/run.sh", `#!/bin/sh\nprintf called >> '${called}'\nexit 0\n`, 0o755);
  for (const [rel, text] of Object.entries(files)) write(root, rel, text, text.startsWith("#!") ? 0o755 : undefined);
  if (o.repo !== false) {
    git(root, "init", "-q", "-b", "main", ".");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
  }
  return { root, bin, linted, called };
}

const lintedPaths = (p: Project): string[] => (fs.existsSync(p.linted) ? fs.readFileSync(p.linted, "utf8").split("\n").filter((l) => l !== "") : []);

function run(p: Project, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return shell(input, { root: p.root, env: { PATH: `${p.bin}${path.delimiter}/usr/bin${path.delimiter}/bin`, HOME: p.root }, tmpDir: p.root });
}

const changed = (...files: string[]): ProfileInput["scope"] => ({ files, base: "", fullRun: "" });

test("inside a git work tree the scripts are git's: tracked and untracked ones are linted, an ignored one and a nested worktree's are not", skipOnWindows, async (t) => {
  const p = project(t, { "tracked.sh": "#!/usr/bin/env bash\necho tracked\n", ".gitignore": "ignored.sh\n" }, { runner: false });
  write(p.root, "untracked.sh", "#!/usr/bin/env bash\necho untracked\n", 0o755);
  write(p.root, "ignored.sh", "#!/usr/bin/env bash\necho ignored\n", 0o755);
  // A nested worktree, the way an agent runtime creates one inside the repository: git reports it as one directory entry without
  // descending, so a script inside it never reaches the linter.
  git(p.root, "worktree", "add", "-q", ".nested/tree", "-b", "nested-wt");
  write(p.root, ".nested/tree/nested.sh", "#!/usr/bin/env bash\necho nested\n", 0o755);
  const r = await run(p);
  assert.equal(r.code, 0, r.output);
  const linted = lintedPaths(p);
  assert.ok(linted.includes("tracked.sh") && linted.includes("untracked.sh"), linted.join(" "));
  assert.ok(!linted.includes("ignored.sh") && !linted.some((l) => l.includes("nested.sh")), linted.join(" "));
});

test("a tracked script deleted from disk and not yet staged never reaches the linter", skipOnWindows, async (t) => {
  const p = project(t, { "gone.sh": "#!/usr/bin/env bash\necho gone\n" }, { runner: false });
  fs.rmSync(path.join(p.root, "gone.sh"));
  const r = await run(p);
  assert.equal(r.code, 2, r.output);
  assert.ok(!lintedPaths(p).includes("gone.sh"), lintedPaths(p).join(" "));
});

test("outside a git work tree the scripts come from a walk of the directory", skipOnWindows, async (t) => {
  const p = project(t, { "plain.sh": "#!/usr/bin/env bash\necho plain\n" }, { runner: false, repo: false });
  const r = await run(p);
  assert.equal(r.code, 0, r.output);
  assert.ok(lintedPaths(p).includes("./plain.sh"), lintedPaths(p).join(" "));
});

test("a failing lint names the linter's version too, and a linter that cannot report one is `unknown` and does not stop the tests", skipOnWindows, async (t) => {
  const failing = project(t, { "a.sh": "#!/usr/bin/env bash\necho a\n" }, { version: "4.5.6", lintExit: 1 });
  const r = await run(failing);
  assert.equal(r.code, 1, r.output);
  assert.ok(r.output.includes("shell: lint (shellcheck): fail (shellcheck 4.5.6)\n"), r.output);

  // A version probe annotates a verdict and must never fail the thing it annotates: both checks still report.
  const unknown = project(t, { "a.sh": "#!/usr/bin/env bash\necho a\n" }, { version: null });
  const q = await run(unknown);
  assert.equal(q.code, 1, q.output);
  assert.ok(q.output.includes("shell: lint (shellcheck): fail (shellcheck unknown)\n"), q.output);
  assert.ok(q.output.includes("shell: tests (tests/run.sh):"), q.output);
});

test("the plan and the run name the same two checks, and each plan state is what the run then does, for docs, config, common code, a test and no runner", skipOnWindows, async (t) => {
  const files = {
    "scripts/example.sh": "#!/bin/sh\nexit 0\n",
    "scripts/lib/common.sh": ":\n",
    ".shellcheckrc": "# shellcheck settings\n",
    "tests/example.t.sh": "test_example() { :; }\n",
  };
  for (const [scenario, changedFile] of [["docs", "README.md"], ["config", ".shellcheckrc"], ["common", "scripts/lib/common.sh"], ["test_file", "tests/example.t.sh"], ["no_runner", "scripts/example.sh"]] as const) {
    // As the bash test has it, the files are not committed: git knows the repository's README alone, so a changed script is a new one.
    const p = project(t, files, { repo: false });
    write(p.root, "README.md", "# fixture\n");
    git(p.root, "init", "-q", "-b", "main", ".");
    git(p.root, "add", "README.md");
    git(p.root, "commit", "-q", "-m", "init");
    if (scenario === "no_runner") fs.chmodSync(path.join(p.root, "tests", "run.sh"), 0o644);
    const scope = changed(changedFile);
    const plan = await run(p, { explain: true, scope });
    assert.equal(plan.code, 0, `${scenario}: ${plan.output}`);
    assert.ok(!fs.existsSync(p.called), `${scenario}: a plan ran the tests`);
    const actual = await run(p, { scope });
    assert.ok(actual.code === 0 || actual.code === 2, `${scenario}: real shell profile exited ${actual.code}: ${actual.output}`);

    const planChecks = plan.output.split("\n").flatMap((l) => (l.startsWith("PLAN shell: ") ? [l.slice("PLAN shell: ".length)] : []));
    const runChecks = actual.output.split("\n").flatMap((l) => (l.startsWith("shell: ") ? [l.slice("shell: ".length)] : []));
    const name = (l: string): string => l.split(": ")[0] as string;
    const state = (l: string): string => (l.split(": ")[1] as string).split(" ")[0] as string;
    assert.deepEqual(planChecks.map(name), ["lint (shellcheck)", "tests (tests/run.sh)"], scenario);
    assert.deepEqual(runChecks.map(name), planChecks.map(name), scenario);
    planChecks.forEach((line, i) => {
      const pair = `${state(line)}:${state(runChecks[i] as string)}`;
      assert.ok(["skip:skip", "full:pass", "filtered:pass"].includes(pair), `${scenario}: plan says ${line}, run says ${runChecks[i]}`);
    });
    // Common code widens to the full tests, and the plan said so without running them.
    if (scenario === "common") assert.ok(plan.output.includes("PLAN shell: tests (tests/run.sh): full"), plan.output);
  }
});

test("a plan for a change with no files names each check as skipped for it", skipOnWindows, async (t) => {
  const p = project(t, {}, { repo: false });
  const r = await run(p, { explain: true, scope: changed() });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("PLAN shell: lint (shellcheck): skip (scope: changed, no changed files)"), r.output);
  assert.ok(r.output.includes("PLAN shell: tests (tests/run.sh): skip (scope: changed, no changed files)"), r.output);
});
