// `covers: [<profile>:<check>]` as `jig verify` applies it, end to end in-process on a project `jig init` installed: a project profile that
// covers a check of the stock node profile replaces it (a run says "covered by", a plan says it as a skip), only where the covering profile
// takes part in the run and where its stack is; a cover the covered profile cannot honour is warned about and ignored; the first covering
// profile in run order is handed the check, once, and only the covered profile is told about it, whatever the caller's environment exports.
// The pure resolution (once, what it drops, the circle) is in verify-profiles.test.ts and profile-lib-contract.test.ts. A project's own
// verify.sh reports what it receives to `<name>.report` too, since a run that is not narrowed shows its lines as they are written.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): the "a profile covers a check of another (covers / checks)" tests
// up to test_verify_hands_the_cover_only_to_the_covered_profile. Rests on adr-20261107-a-profile-covers-a-check-of-another.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { readFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { commitAll, installProject, installedCopy, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";
import type { RunOpts, Verdict } from "./verify-gate-helpers.ts";

/** `_fixture_cover_profile <name> [<line>...]`: a project profile that reports the JIG_VERIFY_COVERED it observes and passes; each line goes into its profile.yaml. */
function coverProfile(root: string, name: string, ...lines: string[]): void {
  write(root, `.ai/profiles/${name}/profile.yaml`, [`name: ${name}`, "description: fixture profile reporting its covered checks.", ...lines].join("\n") + "\n");
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash\nline="${name}: covered=\${JIG_VERIFY_COVERED-<unset>}"\necho "$line"\necho "$line" > ${name}.report\necho "${name}: own: pass"\nexit 0\n`,
    0o755,
  );
}

const setProfiles = (root: string, list: string): void => write(root, ".ai/config.yaml", `profiles: [${list}]\nadapters: [claude, codex]\n`);
const reported = (root: string, name: string): string | undefined => (fs.existsSync(path.join(root, `${name}.report`)) ? readFile(root, `${name}.report`).trim() : undefined);

const COVERED = "node: tests (npm test): skip (scope: covered by upper, node:tests)";

interface Node {
  readonly root: string;
  readonly npmLog: string;
  run(...args: string[]): Promise<Verdict>;
}

/** `_node_cover_project`: a node project with a `test` script, an npm on the PATH that logs what it is asked to run, and the project profile `upper` covering node:tests. */
async function nodeProject(t: TestCtx): Promise<Node> {
  const root = await copyProject(
    t,
    await prototype("verify-covers-node", async (p: TestCtx) => {
      const dir = await installProject(p, "node");
      write(dir, "package.json", '{"scripts": {"test": "x"}}\n');
      commitAll(dir, "a node project");
      return dir;
    }),
  );
  const bin = tmpDir(t);
  const npmLog = path.join(tmpDir(t), "npm.log");
  write(bin, "npm", `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 10.0.0; exit 0; fi\nprintf '%s\\n' "$*" >> '${npmLog}'\nexit 0\n`, 0o755);
  coverProfile(root, "upper", "covers: [node:tests]", "scope: [explain]");
  setProfiles(root, "node, upper");
  const opts: RunOpts = { bin: [bin] };
  return { root, npmLog, run: (...args) => verify(root, args, opts) };
}

test("a project profile that covers a stock profile's tests replaces them, and the plan says the same as a skip", skipOnWindows, async (t) => {
  const n = await nodeProject(t);
  let r = await n.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(COVERED), r.out);
  assert.equal(reported(n.root, "upper"), "upper: covered=<unset>");
  assert.ok(!fs.existsSync(n.npmLog), "npm test ran though upper covers it");

  write(n.root, ".ai/profiles/upper/verify.sh", '#!/usr/bin/env bash\necho "PLAN upper: own: full (full scope)"\nexit 0\n', 0o755);
  r = await n.run("--explain");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("PLAN node: tests (npm test): skip (scope: covered by upper, node:tests)"), r.out);
});

test("a stock check runs when its cover is not in the run, when the covering profile never starts, and where the covering profile's stack is not", skipOnWindows, async (t) => {
  let n = await nodeProject(t);
  let r = await n.run("--profile", "node");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("node: tests (npm test): pass"), r.out);
  assert.ok(fs.existsSync(n.npmLog));

  // A profile with no verify.sh never starts, and covers nothing.
  n = await nodeProject(t);
  fs.rmSync(path.join(n.root, ".ai", "profiles", "upper", "verify.sh"));
  r = await n.run();
  assert.ok(r.out.includes("node: tests (npm test): pass"), r.out);
  assert.ok(fs.existsSync(n.npmLog));

  // A profile covers only where its stack is.
  n = await nodeProject(t);
  fs.appendFileSync(path.join(n.root, ".ai", "profiles", "upper", "profile.yaml"), "detect: [manage.py]\n");
  r = await n.run();
  assert.ok(r.out.includes("node: tests (npm test): pass"), r.out);
  assert.ok(fs.existsSync(n.npmLog));
  write(n.root, "manage.py", "");
  fs.rmSync(n.npmLog);
  r = await n.run();
  assert.ok(r.out.includes(COVERED), r.out);
  assert.ok(!fs.existsSync(n.npmLog));
});

test("a cover the covered profile cannot honour is warned about and ignored, so the check still runs", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-covers-generic", "generic");
  coverProfile(root, "upper", "covers: [lower:tests, lower, lower:Bad]");
  coverProfile(root, "lower");
  setProfiles(root, "generic, upper, lower");
  const r = await verify(root, []);
  assert.ok(r.out.includes("profile 'upper' covers 'lower:tests', but 'lower' names no check 'tests' (checks:), so it still runs"), r.out);
  assert.ok(r.out.includes("profile 'upper' covers 'lower', which is not <profile>:<check>; ignored"), r.out);
  assert.ok(r.out.includes("profile 'upper' covers 'lower:Bad', which is not <profile>:<check>; ignored"), r.out);
  assert.equal(reported(root, "lower"), "lower: covered=<unset>");
});

test("the first covering profile in run order hands the cover to the covered profile only, once, whatever JIG_VERIFY_COVERED the caller exports", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-covers-generic", "generic");
  coverProfile(root, "upper", "covers: [lower:tests, lower:tests]");
  coverProfile(root, "second", "covers: [lower:tests]");
  coverProfile(root, "lower", "checks: [tests]");
  coverProfile(root, "bystander");
  setProfiles(root, "generic, upper, second, lower, bystander");
  const r = await verify(root, [], { env: { JIG_VERIFY_COVERED: "tests=leaked" } });
  assert.equal(r.code, 0, r.out);
  assert.equal(reported(root, "lower"), "lower: covered=tests=upper");
  assert.equal(reported(root, "bystander"), "bystander: covered=<unset>");
  assert.equal(reported(root, "upper"), "upper: covered=<unset>");
  assert.ok(!r.out.includes("leaked"), r.out);
});
