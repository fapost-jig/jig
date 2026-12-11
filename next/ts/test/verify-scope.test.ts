// The scope protocol of `jig verify` (`--changed`, `--base`, `verify.full_run: ci`) and the plan (`--explain`), end to end in-process on
// a project `jig init` installed, with a probe profile whose verify.sh reports the scope it is given: which files a run is told about
// (staged, unstaged, untracked, committed since a base), that a profile that never declared a scope is never handed one, the header that
// says what a CI-backed run narrowed to (the merge base with a task's base, with git.base_branch, or none), and a plan that runs no profile
// that cannot explain itself. Docker, the clock and pids are not involved: the probe is a project's own script run through bash.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): the scope protocol, --explain and verify.full_run tests.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table, and on adr-20261208-verify-carries-a-green-run-over-docs-and-comments
// for the runs of an unscoped `jig verify` twice over one tree (the second is the carry; these runs differ in their key or are scoped).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, readFile, writeFile } from "./task-helpers.ts";
import { commitAll, installedCopy, jigIn, probeProfile, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";

const GENERIC = "generic: repository: skip (no stack-specific checks: this profile verifies nothing about the code)";

/** A committed installed project (generic) with the probe profile `probe` declaring `scope`. */
async function withProbe(t: { after(fn: () => void): void }, scope = "scope: [changed]", config = ""): Promise<string> {
  const root = await installedCopy(t, "verify-scope-generic", "generic");
  probeProfile(root, "probe", scope);
  if (config !== "") fs.appendFileSync(path.join(root, ".ai", "config.yaml"), config);
  commitAll(root, "add probe profile");
  return root;
}

test("--changed: a profile that declares no scope support runs the full set, and says so", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-scope-generic", "generic");
  const r = await verify(root, ["--changed"]);
  // Nothing that covers a stack took part: the run says nothing was checked and does not refuse.
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(GENERIC), r.out);
  assert.ok(r.out.includes("RESULT generic: skip (scope ignored: profile declares no scope support, ran full set)"), r.out);
});

test("--changed hands a profile that declares scope support the changed files: staged, unstaged and untracked, and since --base", skipOnWindows, async (t) => {
  const root = await withProbe(t);
  // Nothing changed: the profile is skipped without running, and the run says it checked nothing in scope.
  let r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT probe: skip (scope: changed, no changed files)"), r.out);
  assert.ok(r.out.includes("verify: every check in scope skipped"), r.out);
  assert.ok(!r.out.includes("install the project's tools") && !r.out.includes("RESULT probe: pass"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "probe.ran")));

  writeFile(root, "staged.txt", "staged-change\n");
  git(root, "add", "staged.txt");
  fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");
  writeFile(root, "untracked.txt", "untracked-content\n");
  r = await verify(root, ["--changed", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(root, "probe.ran")));
  for (const line of ["probe: scope=changed", "probe: files-set", "staged.txt", "README.md", "untracked.txt", "RESULT probe: pass (scope: changed, 3 files)"]) assert.ok(r.out.includes(line), `no "${line}" in:\n${r.out}`);

  // --base also diffs against the given commit: what was committed after it counts.
  commitAll(root, "three files");
  const base = git(root, "rev-parse", "HEAD").trim();
  writeFile(root, "committed-after-base.txt", "committed-after-base\n");
  commitAll(root, "second commit");
  fs.appendFileSync(path.join(root, "README.md"), "more\n");
  r = await verify(root, ["--changed", "--base", base, "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("committed-after-base.txt") && r.out.includes("README.md"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass (scope: changed, 2 files)"), r.out);
});

test("a profile that never declared a scope is never told one, even when the caller's environment exports the variables", skipOnWindows, async (t) => {
  const root = await withProbe(t, "");
  // A run that is not narrowed shows a profile's lines as they are written, not in the answer: the profile reports to a file.
  write(root, ".ai/profiles/probe/verify.sh", '#!/usr/bin/env bash\ntouch probe.ran\n{ echo "probe: scope=${JIG_VERIFY_SCOPE:-<unset>}"; [ -n "${JIG_VERIFY_FILES:-}" ] && echo "probe: files-set" || echo "probe: files-unset"; } > probe.report\nexit 0\n', 0o755);
  fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");
  const r = await verify(root, ["--changed", "--profile", "probe"], { env: { JIG_VERIFY_SCOPE: "changed", JIG_VERIFY_FILES: "/tmp/should-not-leak" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(root, "probe.ran")));
  assert.equal(readFile(root, "probe.report"), "probe: scope=<unset>\nprobe: files-unset\n");
  assert.ok(r.out.includes("RESULT probe: pass (scope ignored: profile declares no scope support, ran full set)"), r.out);
});

test("without --changed a run has no scope text, with verify.full_run: local written out and with --full", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-scope-generic", "generic");
  let r = await verify(root, []);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("scope"), r.out);
  fs.appendFileSync(path.join(root, ".ai", "config.yaml"), "verify.full_run: local\n");
  r = await verify(root, ["--rerun"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("scope") && !r.out.includes("verify: full run"), r.out);
  r = await verify(root, ["--full"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(GENERIC), r.out);
  assert.ok(!r.out.includes("scope") && !r.out.includes("verify: full run"), r.out);
});

test("verify.full_run: ci narrows a flag-less run to what changed since the merge base, committed on the branch or not, and names the base in a header", skipOnWindows, async (t) => {
  const root = await withProbe(t, "scope: [changed]", "verify.full_run: ci\n");
  const mainSha = git(root, "rev-parse", "--short", "HEAD").trim();
  git(root, "checkout", "-q", "-b", "work");
  writeFile(root, "branch-file.txt", "committed-on-branch\n");
  commitAll(root, "branch work");
  fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");

  let r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  for (const line of [`verify: scope changed since main@${mainSha} (verify.full_run: ci, full set runs in CI)`, "probe: scope=changed", "probe: files-set", "branch-file.txt", "README.md"]) assert.ok(r.out.includes(line), `no "${line}" in:\n${r.out}`);

  // CI is set: the full set, which is what CI runs; --changed still narrows.
  r = await verify(root, ["--profile", "probe"], { env: { CI: "1" } });
  assert.ok(r.out.includes("verify: full run (CI is set)"), r.out);
});

test("verify.full_run: ci with no merge base with git.base_branch narrows to the working tree, and says so", skipOnWindows, async (t) => {
  const root = await withProbe(t, "scope: [changed]", "verify.full_run: ci\n");
  writeFile(root, ".ai/config.yaml", readFile(root, ".ai/config.yaml").replace(/^git\.base_branch:.*$/m, "git.base_branch: nosuch"));
  commitAll(root, "a base branch that does not exist");
  fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");
  const r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: scope changed in the working tree only, no merge base with nosuch (verify.full_run: ci, full set runs in CI)"), r.out);
  assert.ok(r.out.includes("probe: files-set") && r.out.includes("README.md"), r.out);
  assert.ok(r.out.includes("RESULT probe: pass (scope: changed, 1 files)"), r.out);
});

test("verify.full_run: ci measures a task cut from an epic from the epic, not from git.base_branch", skipOnWindows, async (t) => {
  const root = await withProbe(t, "scope: [changed]", "verify.full_run: ci\n");
  git(root, "checkout", "-q", "-b", "epic/x");
  writeFile(root, "sibling.txt", "sibling\n");
  commitAll(root, "a sibling task merged into the epic");
  const epicSha = git(root, "rev-parse", "--short", "HEAD").trim();
  git(root, "checkout", "-q", "-b", "task/kt");
  writeFile(root, "own.txt", "own\n");
  commitAll(root, "the task's own work");
  const filed = await jigIn(root, ["task", "new", "T-1"]);
  assert.equal(filed.code, 0, filed.out);
  fs.appendFileSync(path.join(root, ".ai", "workspace", "tasks", "T-1", "state"), "branch: task/kt\nbase_branch: epic/x\n");

  const r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since epic/x@${epicSha} (base of task T-1; verify.full_run: ci, full set runs in CI)`), r.out);
  assert.ok(r.out.includes("own.txt"), r.out);
  assert.ok(!r.out.includes("sibling.txt"), r.out);
});

// --- --explain ---------------------------------------------------------------------------------------------------------------------

test("--explain: a profile that cannot explain is unknown (2) and not run; the generic plan names no check that ran", skipOnWindows, async (t) => {
  const root = await withProbe(t);
  probeProfile(root, "old", "scope: [changed]");
  let r = await verify(root, ["--explain", "--profile", "old"]);
  assert.equal(r.code, 2, r.out);
  assert.ok(r.out.includes("PLAN old: unknown (profile does not support explain)"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "old.ran")));

  r = await verify(root, ["--explain", "--profile", "generic"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN generic: repository: skip"), r.out);
  assert.ok(r.out.includes("no checks ran"), r.out);
  assert.ok(!r.out.includes("RESULT generic: pass"), r.out);
});

test("--explain: a profile that declares it but reports no plan, or a flood of invalid lines, breaks the explain contract", skipOnWindows, async (t) => {
  const root = await withProbe(t);
  probeProfile(root, "broken", "scope: [explain]");
  let r = await verify(root, ["--explain", "--profile", "broken"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("profile explain contract failed"), r.out);

  probeProfile(root, "noisy", "scope: [explain]");
  write(root, ".ai/profiles/noisy/verify.sh", '#!/usr/bin/env bash\ni=0\nwhile [ "$i" -lt 2000 ]; do\n  printf \'invalid plan line %s\\n\' "$i"\n  i=$((i + 1))\ndone\n', 0o755);
  r = await verify(root, ["--explain", "--profile", "noisy"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("profile explain contract failed"), r.out);
  assert.ok(!r.out.includes("invalid plan line"), "the invalid output is not echoed");
});

test("--explain makes the same scope choice as a run: narrowed under verify.full_run: ci, full under CI, narrowed again with --changed", skipOnWindows, async (t) => {
  const root = await withProbe(t, "scope: [changed]", "verify.full_run: ci\n");
  probeProfile(root, "planprobe", "scope: [changed, explain]");
  write(
    root,
    ".ai/profiles/planprobe/verify.sh",
    '#!/usr/bin/env bash\nif [ "${JIG_VERIFY_SCOPE:-}" = changed ]; then\n  printf \'PLAN planprobe: check: filtered (changed files from %s)\\n\' "$JIG_VERIFY_FILES"\nelse\n  printf \'PLAN planprobe: check: full (full scope)\\n\'\nfi\n',
    0o755,
  );
  commitAll(root, "add plan profile");
  fs.appendFileSync(path.join(root, "README.md"), "changed\n");
  let r = await verify(root, ["--explain", "--profile", "planprobe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN planprobe: check: filtered"), r.out);
  r = await verify(root, ["--explain", "--profile", "planprobe"], { env: { CI: "1" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN planprobe: check: full"), r.out);
  r = await verify(root, ["--explain", "--changed", "--profile", "planprobe"], { env: { CI: "1" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN planprobe: check: filtered"), r.out);
});

test("--explain refuses an invalid map before it runs the profile", skipOnWindows, async (t) => {
  const root = await withProbe(t, "scope: [changed]");
  probeProfile(root, "mapped", "scope: [changed, map, explain]");
  write(root, ".ai/verify/mapped.map", "README.md\n");
  commitAll(root, "add invalid map");
  fs.appendFileSync(path.join(root, "README.md"), "changed\n");
  const r = await verify(root, ["--explain", "--changed", "--profile", "mapped"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("PLAN mapped: error (map"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "mapped.ran")));
});

test("a normal run clears an exported explain variable, and --explain neither waits for nor replaces a busy record", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-scope-generic", "generic");
  // An unscoped run's own lines are not in the answer: the profile writes what it saw to a file.
  write(root, ".ai/profiles/ordinary/profile.yaml", "name: ordinary\ndescription: reports the explain variable.\ndetect: always\n");
  write(root, ".ai/profiles/ordinary/verify.sh", '#!/usr/bin/env bash\nprintf \'ordinary: explain=%s\\n\' "${JIG_VERIFY_EXPLAIN:-<unset>}" > ordinary.out\nexit 0\n', 0o755);
  let r = await verify(root, ["--profile", "ordinary"], { env: { JIG_VERIFY_EXPLAIN: "1" } });
  assert.equal(r.code, 0, r.out);
  assert.equal(readFile(root, "ordinary.out"), "ordinary: explain=<unset>\n");

  // Another run holds the clone: a plan reads nothing of it and leaves its record as it was.
  write(root, ".ai/runtime/verify/busy/run", `checkout: /elsewhere\npid: ${process.pid}\n`);
  r = await verify(root, ["--explain", "--profile", "generic"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN generic: repository: skip"), r.out);
  assert.ok(!r.out.includes("waiting for it"), r.out);
  assert.ok(readFile(root, ".ai/runtime/verify/busy/run").includes("checkout: /elsewhere"));
});

test("--explain on the installed shell profile names the full set for an edit outside any function, and runs nothing", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-scope-shell", "shell");
  write(root, "scripts/lib/common.sh", ":\n");
  write(root, "tests/run.sh", "#!/bin/sh\nprintf called > ran\n", 0o755);
  commitAll(root, "install shell project");
  fs.appendFileSync(path.join(root, "scripts", "lib", "common.sh"), ":\n");
  const r = await verify(root, ["--explain", "--changed", "--profile", "shell"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN shell: tests (tests/run.sh): full"), r.out);
  assert.ok(r.out.includes("no checks ran"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "ran")));
});
