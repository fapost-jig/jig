// `jig verify` through the whole CLI (convention-test-layers, layer 3): only what the command line adds around the run, the record of
// it in the metrics store. What the record holds and what `jig metrics` makes of it is test/metrics-verify-runs.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../../src/core/clock.ts";
import { readEvents } from "../../src/core/metrics/store.ts";
import { tmpDir } from "../helpers.ts";
import { commitAll, git, repoOnce, writeFile } from "../kit.ts";
import { jig } from "../task-helpers.ts";
import type { Result } from "../task-helpers.ts";
import { NO_DOCKER_PATH } from "../verify-gate-helpers.ts";

const STORE = ".ai/runtime/jig.db";

const project = repoOnce("scenario-verify", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\nprofiles: [alpha]\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const [name, yaml] of [["generic", "detect: always\nverifies: nothing\n"], ["alpha", "detect: always\n"]] as const) {
    writeFile(dir, `.ai/profiles/${name}/profile.yaml`, yaml);
    // Red, so that the exit code the record keeps is not the one a lost code would give.
    writeFile(dir, `.ai/profiles/${name}/verify.sh`, `#!/usr/bin/env bash\nexit ${name === "alpha" ? 1 : 0}\n`);
  }
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  return dir;
});

const verify = (dir: string, ...args: string[]): Promise<Result> => jig(dir, ["verify", ...args], { env: { PATH: NO_DOCKER_PATH } });

const events = (dir: string): ReturnType<typeof readEvents> => readEvents({ root: dir, clock: fixedClock(0) }, "verify_run");

test("a verify run of a started task writes one verify_run event and says nothing about it", async (t) => {
  const dir = project(t);
  const r = await verify(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(!/metrics/.test(r.out + r.err), r.out + r.err);
  const got = events(dir);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.task, "T-1");
  const d = got[0]?.data ?? {};
  // The checks ran, so the run took the clone: the wait for it is a number.
  assert.deepEqual([d["result"], d["code"], d["checked"], typeof d["seconds_waiting"]], ["fail", 1, true, "number"]);
});

test("a refused argument is no run, and a store that cannot be written changes neither the output nor the exit code", async (t) => {
  const good = project(t);
  const bad = await verify(good, "--bogus");
  assert.deepEqual([bad.code, bad.err], [1, "jig: error: verify: unknown argument: --bogus\n"]);
  assert.deepEqual(events(good), []);
  const broken = project(t);
  fs.mkdirSync(path.join(broken, STORE), { recursive: true });
  const a = await verify(good);
  const b = await verify(broken);
  const norm = (r: Result, dir: string): Result => ({ code: r.code, out: r.out.split(dir).join("<root>"), err: r.err.split(dir).join("<root>") });
  assert.deepEqual(norm(b, broken), norm(a, good));
  assert.equal(events(good).length, 1);
});
