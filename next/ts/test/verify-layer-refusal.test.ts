// `jig verify` over a pure layer whose check overrides cannot work: the whole run fails (a run and a preview alike), the layer is
// named with the line of its profile.yaml, and nothing runs, the base's checks included.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): test_verify_refuses_a_layer_whose_override_cannot_work.
// Rests on adr-20261118-a-layer-overrides-its-bases-checks-by-role. The lint of each line is held by verify-profiles-model.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

const skipOnWindows = { skip: process.platform === "win32" ? "the base profile's own verify.sh needs bash" : false };

/** A project with generic installed and a project profile `base` of two checks that would leave `base.ran` if it ran. */
async function build(t: { after(fn: () => void): void }): Promise<string> {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  const r = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", "generic"]);
  assert.equal(r.code, 0, r.out + r.err);
  const base = path.join(dir, ".ai", "profiles", "base");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(
    path.join(base, "profile.yaml"),
    "name: base\nscope: [explain]\nchecks: [tests, lint]\nchecks.tests.command: run-tests\nchecks.tests.full: --all\nchecks.tests.narrowed: --some {selection}\nchecks.lint.command: lint\n",
  );
  fs.writeFileSync(path.join(base, "verify.sh"), '#!/usr/bin/env bash\ntouch base.ran\necho "PLAN base: tests: full (fixture)"\nexit 0\n', { mode: 0o755 });
  return dir;
}

/** `top`, a layer with no verify.sh, over `base` with `lines`; the whole run and the preview both refuse it with `reason`. */
async function refused(dir: string, reason: string, ...lines: string[]): Promise<void> {
  const top = path.join(dir, ".ai", "profiles", "top");
  fs.rmSync(top, { recursive: true, force: true });
  fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(top, "profile.yaml"), ["name: top", "extends: base", ...lines].map((l) => `${l}\n`).join(""));
  fs.rmSync(path.join(dir, "base.ran"), { force: true });
  let r = await jig(dir, ["verify", "--profile", "top"]);
  const out = r.out + r.err;
  assert.equal(r.code, 1, out);
  assert.ok(out.includes("FAIL top: profile.yaml:"), out);
  assert.ok(out.includes(reason), out);
  assert.ok(!out.includes("RESULT"), out);
  assert.ok(!fs.existsSync(path.join(dir, "base.ran")), "the base ran");
  r = await jig(dir, ["verify", "--explain", "--profile", "top"]);
  const plan = r.out + r.err;
  assert.equal(r.code, 1, plan);
  assert.ok(plan.includes("PLAN top: error (profile.yaml:"), plan);
  assert.ok(plan.includes(reason), plan);
  assert.ok(!plan.includes("PLAN base"), plan);
}

test("a layer whose override cannot work fails the run and the preview, and nothing runs", skipOnWindows, async (t) => {
  const dir = copyProject(t, await prototype("verify-layer-refusal", (c) => build(c)));
  await refused(dir, "role 'nope' is in no checks: of top's chain (base)", "checks.nope.full: --x");
  await refused(dir, "drop must be exactly true", "checks.tests.drop: false");
  await refused(dir, "checks.tests.drop cannot be combined with another field of tests", "checks.tests.drop: true", "checks.tests.full: --x");
  await refused(dir, "command cannot be []", "checks.tests.command: []");
  // A pure layer lists no checks of its own, even an empty-looking one.
  await refused(dir, "a layer with no verify.sh runs no check of its own, so checks: must be empty", "checks: [tests]");
});
