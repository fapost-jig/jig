// What `jig verify` answers for the profiles it ran, end to end in-process on a project `jig init` installed, with project profiles whose
// verify.sh ends as the test says: a profile that exits 3 or is killed by a signal is `incomplete`, a third outcome that outranks a
// fail and ends the run with 3, while a profile written without any library reads the same kill as a failure; and the answer to a run
// that checked nothing: every profile skipping is not a pass (3), one pass beside a skip is, a failure beside a skip still exits 1, a
// project no profile covers is named and not refused (0), a covered stack whose checks all skip is refused, and a change that narrows
// a covered stack out is neither. The unit cases of the exit status (`end`) are in profile-lib-contract.test.ts.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): the "a run that dies is not a pass", "a run that checked nothing is
// not a pass" and "the cut inside nothing was checked" tests. Rests on adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git, readFile } from "./task-helpers.ts";
import { commitAll, installProject, installedCopy, shellcheckStub, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** A project profile that is only a verify.sh; `body` is its script after the shebang. */
function script(root: string, name: string, body: string): void {
  write(root, `.ai/profiles/${name}/verify.sh`, `#!/usr/bin/env bash\n${body}\n`, 0o755);
}

const generic = (t: TestCtx): Promise<string> => installedCopy(t, "verify-run-verdicts-generic", "generic");
const SKIP = (name: string): string => `echo "${name}: nothing applicable: skip"\nexit 2`;
const NOTHING = "verify: nothing was checked, so this is not a pass";

test("a profile that exits 3 or is killed by a signal is incomplete, it outranks a fail, and an ordinary pass tally names zero incomplete", skipOnWindows, async (t) => {
  const root = await generic(t);
  script(root, "dies", 'echo "dies: a check: incomplete (simulated)"\nexit 3');
  let r = await verify(root, ["--profile", "dies"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT dies: incomplete"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 0 fail, 0 skip, 1 incomplete"), r.out);
  assert.ok(r.out.includes("verify: the run did not finish, so it neither passed nor failed — run it again"), r.out);

  script(root, "killed", "kill -9 $$");
  r = await verify(root, ["--profile", "killed"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT killed: incomplete (killed by signal 9)"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 0 fail, 0 skip, 1 incomplete"), r.out);

  script(root, "failing", 'echo "failing: a check: fail"\nexit 1');
  r = await verify(root, ["--profile", "failing,dies"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT failing: fail") && r.out.includes("RESULT dies: incomplete"), r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 0 pass, 1 fail, 0 skip, 1 incomplete"), r.out);

  // The tally format itself: an ordinary pass still names the incomplete field, at zero.
  script(root, "passes", 'echo "passes: a check: pass"\nexit 0');
  r = await verify(root, ["--profile", "passes"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 1 pass, 0 fail, 0 skip, 0 incomplete"), r.out);
});

test("a profile written without a library reads a killed check as a failure, as every profile did before the third outcome", skipOnWindows, async (t) => {
  const root = await generic(t);
  // `sh -c` so the signal reaches a child of this shell: a bare `kill -9 $$` names the script itself.
  script(root, "oldstyle", `set -u\nif sh -c 'kill -9 $$'; then\n  echo "oldstyle: check: pass" > report\n  exit 0\nelse\n  echo "oldstyle: check: fail" > report\n  exit 1\nfi`);
  const r = await verify(root, ["--profile", "oldstyle"]);
  assert.equal(r.code, 1, r.out);
  assert.equal(readFile(root, "report"), "oldstyle: check: fail\n");
  assert.ok(r.out.includes("RESULT oldstyle: fail"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 1 fail, 0 skip, 0 incomplete"), r.out);
});

test("a run in which every profile skips is not a pass (3), and one pass or a failure beside a skip keeps its own answer", skipOnWindows, async (t) => {
  const root = await generic(t);
  script(root, "quiet1", SKIP("quiet1"));
  script(root, "quiet2", SKIP("quiet2"));
  let r = await verify(root, ["--profile", "quiet1,quiet2"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 0 pass, 0 fail, 2 skip, 0 incomplete"), r.out);
  assert.ok(r.out.includes(NOTHING), r.out);

  // One real pass is enough, and a skip beside it is still just a skip.
  script(root, "real", 'echo "real: a check: pass"\nexit 0');
  r = await verify(root, ["--profile", "real,quiet1"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 1 pass, 0 fail, 1 skip, 0 incomplete"), r.out);
  assert.ok(!r.out.includes("nothing was checked"), r.out);

  // A real failure is still exit 1, whatever skipped beside it.
  script(root, "broken", 'echo "broken: a check: fail"\nexit 1');
  r = await verify(root, ["--profile", "broken,quiet1"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 0 pass, 1 fail, 1 skip, 0 incomplete"), r.out);
  assert.ok(!r.out.includes("nothing was checked"), r.out);

  // Incomplete outranks it: a run something died in says so, not that it checked nothing.
  script(root, "dies", "exit 3");
  r = await verify(root, ["--profile", "quiet1,dies"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("verify: the run did not finish"), r.out);
  assert.ok(!r.out.includes("nothing was checked"), r.out);
});

/**
 * A PATH with git, a shell and the tools they use, and no development toolchain at all (`run_no_tools`): a directory of wrapper
 * scripts, one per tool, each executing the real tool. The machine's own PATH may hold shellcheck beside git (Linux does).
 */
function noToolsBin(t: TestCtx): string {
  const bin = tmpDir(t);
  const dirs = (process.env["PATH"] ?? "").split(path.delimiter).filter((d) => d !== "");
  for (const tool of "bash sh git sed awk grep find mktemp cat cp mv rm mkdir sort tr head tail wc chmod ls date dirname basename cmp paste stat readlink diff env".split(" ")) {
    const real = dirs.map((d) => path.join(d, tool)).find((p) => fs.existsSync(p));
    if (real !== undefined) write(bin, tool, `#!/bin/sh\nexec '${real.replaceAll("'", "'\\''")}' "$@"\n`, 0o755);
  }
  return bin;
}

test("the shell profile with no linter and no tests/run.sh, beside generic, checked nothing: that is refused, not passed", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-run-verdicts-shell", "generic,shell");
  assert.ok(!fs.existsSync(path.join(root, "tests", "run.sh")));
  const r = await verify(root, ["--profile", "generic,shell"], { env: { PATH: noToolsBin(t) } });
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT generic: skip") && r.out.includes("RESULT shell: skip"), r.out);
  assert.ok(r.out.includes(NOTHING), r.out);
});

test("a project no profile covers is named and not refused, but a covered stack or a profile that checks something, with every check skipped, is refused", skipOnWindows, async (t) => {
  const root = await generic(t);
  // Nothing to install and nothing to wait for: not refused, and not an ok either.
  let r = await verify(root, ["--profile", "generic"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("verify: nothing here checks this project"), r.out);
  assert.ok(!r.out.includes(NOTHING) && !r.out.includes("generic: ok") && !r.out.includes("RESULT generic: pass"), r.out);

  // `detect` names a file, so the profile claims a stack: something could have been checked, for a reason somebody can fix.
  write(root, ".ai/profiles/stack/profile.yaml", "name: stack\ndescription: fixture profile that covers a stack.\ndetect: [stack.toml]\n");
  script(root, "stack", 'echo "stack: build: skip (its tool is not installed)"\nexit 2');
  r = await verify(root, ["--profile", "generic,stack"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes(NOTHING), r.out);
  assert.ok(!r.out.includes("nothing here checks this project"), r.out);

  // The claim is declared, not read off `detect: always`: a scanner that applies everywhere and asserts something about the code is not a fallback.
  write(root, ".ai/profiles/secrets/profile.yaml", "name: secrets\ndescription: fixture scanner that applies to every project.\ndetect: always\n");
  script(root, "secrets", 'echo "secrets: scan: skip (its scanner is not installed)"\nexit 2');
  r = await verify(root, ["--profile", "generic,secrets"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes(NOTHING), r.out);
  assert.ok(!r.out.includes("nothing here checks this project"), r.out);
});

test("a covered stack a change narrows out of is not refused, and a narrowed skip beside a real tool gap still is", skipOnWindows, async (t) => {
  // A shell project with its tools present and a change that does not touch it: a docs-only edit.
  const base = await prototype("verify-run-verdicts-shell-runner", async (p: TestCtx) => {
    const dir = await installProject(p, "shell");
    write(dir, "tests/run.sh", "#!/usr/bin/env bash\nexit 0\n", 0o755);
    commitAll(dir, "install shell profile");
    return dir;
  });
  const root = await copyProject(t, base);
  const bin = tmpDir(t);
  shellcheckStub(bin, "1.0.0", 0);
  write(root, "docs/note.md", "a docs-only change\n");
  commitAll(root, "docs only");
  let r = await verify(root, ["--changed", "--base", "HEAD~1"], { bin: [bin] });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: lint (shellcheck): skip (scope: no changed shell scripts)"), r.out);
  assert.ok(r.out.includes("shell: tests (tests/run.sh): skip (scope: no changed file maps to a test)"), r.out);
  assert.ok(r.out.includes("RESULT shell: skip (scope: changed, 1 files)"), r.out);
  assert.ok(r.out.includes("verify: every check in scope skipped"), r.out);
  assert.ok(!r.out.includes("install the project's tools") && !r.out.includes(NOTHING), r.out);
  // The shell profile covers this project, just not this diff.
  assert.ok(!r.out.includes("nothing here checks this project"), r.out);

  // One profile narrowed out by scope beside another whose tool is genuinely missing: the aggregate refuses.
  const g = await generic(t);
  write(g, ".ai/profiles/stack/profile.yaml", "name: stack\ndescription: fixture profile that covers a stack.\ndetect: [stack.toml]\n");
  script(g, "stack", 'echo "stack: build: skip (its tool is not installed)"\nexit 2');
  write(g, ".ai/profiles/probe/profile.yaml", "name: probe\ndescription: fixture profile that narrows.\ndetect: always\nscope: [changed]\n");
  script(g, "probe", "touch probe.ran");
  commitAll(g, "add stack and probe profiles");
  r = await verify(g, ["--changed", "--profile", "stack,probe"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT probe: skip (scope: changed, no changed files)"), r.out);
  assert.ok(r.out.includes("RESULT stack: skip"), r.out);
  assert.ok(r.out.includes(NOTHING), r.out);
  assert.equal(git(g, "status", "--porcelain"), "");
});
