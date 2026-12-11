// The shell module (core/verify/profiles/shell.ts) and its check table: a profile.yaml from before the table fails both checks and
// runs neither tool, and every role the profile lists can be taken over by another profile, in a run and in a preview.
// Moved from tests/verify.t.sh (task bash-tests-to-ts-6): test_verify_shell_check_table_missing_fails_loudly and
// test_verify_shell_every_role_can_be_covered. Rests on adr-20261117-a-profile-declares-its-checks-in-a-table. The command line
// of each check with a table is held by profile-shell.test.ts.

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

/** A committed git project with a script, a tests/run.sh and a shellcheck that log what they are called with into `log`. */
function project(t: { after(fn: () => void): void }): { root: string; bin: string; log: string } {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "tests"));
  fs.writeFileSync(path.join(bin, "shellcheck"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "version: 0.9.0"; exit 0; fi\necho "shellcheck $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "tests", "run.sh"), `#!/bin/sh\necho "run.sh $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "tests", "a.t.sh"), "test_one() { :; }\n");
  fs.writeFileSync(path.join(root, "scripts", "a.sh"), "#!/usr/bin/env bash\necho x\n", { mode: 0o755 });
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return { root, bin, log };
}

function run(p: { root: string; bin: string }, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "shell", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return shell(input, { root: p.root, env: { PATH: `${p.bin}:/usr/bin:/bin`, HOME: p.root }, tmpDir: p.root });
}

const logged = (log: string): boolean => fs.existsSync(log) && fs.readFileSync(log, "utf8") !== "";

test("a profile.yaml from before the table fails both checks loudly and runs neither tool", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { checks: [] });
  assert.equal(r.code, 1, r.output);
  assert.equal(
    r.output,
    "shell: lint (shellcheck): fail (profile.yaml names no check 'lint'; carry your edits onto the stock profile's new profile.yaml)\n" +
      "shell: tests (tests/run.sh): fail (profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml)\n",
  );
  assert.ok(!logged(p.log), "a tool ran");
});

test("every role the shell profile lists can be taken over by another profile, in a run and in a preview", skipOnWindows, async (t) => {
  const p = project(t);
  let r = await run(p, { covered: "lint=other tests=other" });
  assert.equal(r.code, 2, r.output);
  assert.equal(r.output, "shell: lint (shellcheck): skip (scope: covered by other, shell:lint)\nshell: tests (tests/run.sh): skip (scope: covered by other, shell:tests)\n");
  assert.ok(!logged(p.log), "a tool ran");

  r = await run(p, { covered: "lint=other tests=other", explain: true });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "PLAN shell: lint (shellcheck): skip (scope: covered by other, shell:lint)\nPLAN shell: tests (tests/run.sh): skip (scope: covered by other, shell:tests)\n");

  r = await run(p, { covered: "lint=other" });
  assert.equal(r.code, 0, r.output);
  assert.ok(r.output.includes("shell: tests (tests/run.sh): pass"), r.output);
  assert.ok(!fs.readFileSync(p.log, "utf8").includes("shellcheck"), "the covered lint ran");
});
