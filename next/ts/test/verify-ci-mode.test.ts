// `verify.full_run: ci` and the flags that decide the scope of a `jig verify` run, end to end in-process on a project `jig init`
// installed with a probe profile that reports the scope it is given: the base a run measures from (the current task's, the
// tasks' when they agree, git.base_branch when they do not or the base cannot be resolved, `--base` over all of them), the full run
// CI and `--full` ask for, the flag combinations that are refused, and a verify.full_run kept in the clone's local settings, which
// is never honoured.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): test_verify_ci_mode_*, test_verify_full_*,
// test_verify_invalid_full_run_value_dies. Rests on adr-20261117-a-profile-declares-its-checks-in-a-table (the profile's scope
// declaration) and ADR-0039 (a task cut from an epic is measured from the epic).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, readFile, writeFile } from "./task-helpers.ts";
import { commitAll, installedCopy, jigIn, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";

type T = { after(fn: () => void): void };

/**
 * `_fixture_probe_profile`, with the report also written to `probe.report`: a run that is not narrowed shows a profile's lines as
 * they are written, not in the answer, so a test reads what the profile saw from the file.
 */
function probe(root: string, scopeLine: string): void {
  write(root, ".ai/profiles/probe/profile.yaml", `name: probe\ndescription: fixture profile reporting the scope env vars it receives.\ndetect: always\n${scopeLine}\n`);
  write(
    root,
    ".ai/profiles/probe/verify.sh",
    `#!/usr/bin/env bash
touch probe.ran
out=$(
  echo "probe: scope=\${JIG_VERIFY_SCOPE:-<unset>}"
  if [ -n "\${JIG_VERIFY_FILES:-}" ] && [ -f "\${JIG_VERIFY_FILES:-}" ]; then
    echo "probe: files-set"
    cat "$JIG_VERIFY_FILES"
  else
    echo "probe: files-unset"
  fi
)
printf '%s\\n' "$out" > probe.report
printf '%s\\n' "$out"
exit 0
`,
    0o755,
  );
}

/** A committed installed project (generic) with the probe profile declaring `scope: [changed]`, and `verify.full_run: ci` when asked. */
async function project(t: T, ci = true): Promise<string> {
  const root = await installedCopy(t, "verify-ci-mode-generic", "generic");
  probe(root, "scope: [changed]");
  if (ci) fs.appendFileSync(path.join(root, ".ai", "config.yaml"), "verify.full_run: ci\n");
  commitAll(root, "add probe profile");
  return root;
}

const report = (root: string): string => readFile(root, "probe.report");

/** `_verify_epic_fixture`: main, epic/x with a sibling's file, task/kt cut from the epic with its own; each id is a live task on task/kt based on epic/x. */
async function epicProject(t: T, ...ids: string[]): Promise<string> {
  const root = await project(t);
  git(root, "checkout", "-q", "-b", "epic/x");
  writeFile(root, "sibling.txt", "sibling\n");
  commitAll(root, "a sibling task merged into the epic");
  git(root, "checkout", "-q", "-b", "task/kt");
  writeFile(root, "own.txt", "own\n");
  commitAll(root, "the task's own work");
  for (const id of ids) {
    const filed = await jigIn(root, ["task", "new", id]);
    assert.equal(filed.code, 0, filed.out);
    fs.appendFileSync(path.join(root, ".ai", "workspace", "tasks", id, "state"), "branch: task/kt\nbase_branch: epic/x\n");
  }
  return root;
}

const shortOf = (root: string, ref: string): string => git(root, "rev-parse", "--short", ref).trim();

test("the task lookup behind a CI-backed run leaves the checkout record naming the command the session ran, and --base wins over the task's base", skipOnWindows, async (t) => {
  const root = await epicProject(t, "T-1");
  let r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since epic/x@${shortOf(root, "epic/x")} (base of task T-1; verify.full_run: ci, full set runs in CI)`), r.out);
  // The task lookup re-enters jig; it must not leave `task current` as the session's command.
  const record = readFile(root, ".ai/runtime/checkout");
  assert.ok(record.includes("command: verify --profile probe"), record);
  assert.ok(!record.includes("command: task current"), record);

  const main = git(root, "rev-parse", "main").trim();
  r = await verify(root, ["--base", main, "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since ${main} (--base)`), r.out);
  assert.ok(r.out.includes("sibling.txt") && r.out.includes("own.txt"), r.out);
});

test("tasks that agree on a base scope from it; tasks that disagree, or whose base cannot be resolved, use the configured base", skipOnWindows, async (t) => {
  // Two tasks on the same branch that agree on the base: it is theirs.
  let root = await epicProject(t, "T-1", "T-2");
  let r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since epic/x@${shortOf(root, "epic/x")} (base of tasks T-1, T-2; verify.full_run: ci, full set runs in CI)`), r.out);
  assert.ok(r.out.includes("own.txt") && !r.out.includes("sibling.txt"), r.out);

  // They disagree: git.base_branch, and the header does not claim a task's base.
  root = await epicProject(t, "T-1", "T-2");
  const state = path.join(".ai", "workspace", "tasks", "T-2", "state");
  writeFile(root, state, readFile(root, state).replace("base_branch: epic/x", "base_branch: epic/y"));
  r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since main@${shortOf(root, "main")} (verify.full_run: ci, full set runs in CI)`), r.out);
  assert.ok(r.out.includes("own.txt") && r.out.includes("sibling.txt"), r.out);

  // An epic deleted after its merge, or never fetched here: measured from git.base_branch, never from the working tree alone.
  root = await epicProject(t, "T-1");
  const one = path.join(".ai", "workspace", "tasks", "T-1", "state");
  writeFile(root, one, readFile(root, one).replace("base_branch: epic/x", "base_branch: epic/gone"));
  r = await verify(root, ["--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since main@${shortOf(root, "main")} (verify.full_run: ci, full set runs in CI)`), r.out);
  assert.ok(r.out.includes("own.txt") && r.out.includes("sibling.txt"), r.out);
});

test("under verify.full_run: ci, CI in the environment runs the full set and clears the scope, and --changed, --base and --full still decide theirs", skipOnWindows, async (t) => {
  const root = await project(t);
  let r = await verify(root, ["--profile", "probe"], { env: { CI: "true" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: full run (CI is set)"), r.out);
  assert.equal(report(root), "probe: scope=<unset>\nprobe: files-unset\n");

  // An explicit --changed narrows even under CI.
  fs.appendFileSync(path.join(root, "README.md"), "unstaged-change\n");
  r = await verify(root, ["--changed", "--profile", "probe"], { env: { CI: "true" } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("probe: scope=changed"), r.out);
  assert.ok(!r.out.includes("verify: full run"), r.out);
  git(root, "checkout", "-q", "README.md");

  // --base alone is accepted under ci, and what was committed after it is the scope.
  const base = git(root, "rev-parse", "HEAD").trim();
  writeFile(root, "after-base.txt", "committed-after-base\n");
  commitAll(root, "second commit");
  r = await verify(root, ["--base", base, "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`verify: scope changed since ${base} (--base)`), r.out);
  assert.ok(r.out.includes("probe: scope=changed") && r.out.includes("after-base.txt"), r.out);

  // --full runs unscoped, with its own header.
  r = await verify(root, ["--full", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: full run (--full)"), r.out);
  assert.equal(report(root), "probe: scope=<unset>\nprobe: files-unset\n");
});

test("--full is refused beside --changed or --base, and an unknown verify.full_run value is refused, each before any profile runs", skipOnWindows, async (t) => {
  const root = await project(t, false);
  fs.appendFileSync(path.join(root, ".ai", "config.yaml"), "verify.full_run: ci\n");
  for (const args of [["--full", "--changed"], ["--full", "--base", "HEAD"]]) {
    const r = await verify(root, args);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes("verify: --full cannot be combined with --changed or --base"), r.out);
  }
  write(root, ".ai/config.yaml", readFile(root, ".ai/config.yaml").replace("verify.full_run: ci", "verify.full_run: sometimes"));
  const r = await verify(root, []);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("verify: invalid verify.full_run: sometimes (expected local or ci)"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "probe.ran")));
});

test("a verify.full_run kept only in .ai/config.local.yaml never narrows or widens a run", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-ci-mode-generic", "generic");
  write(root, ".ai/config.local.yaml", "verify.full_run: ci\n");
  const r = await verify(root, []);
  // Nothing that covers a stack took part (generic is the fallback), so the run says nothing was checked and does not refuse.
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("verify: scope"), r.out);
  assert.ok(!r.out.includes("verify: full run"), r.out);
});
