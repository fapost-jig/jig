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
    // Red, so that the exit code the record keeps is not the one a lost code would give; a test that needs a green run rewrites it.
    writeFile(dir, `.ai/profiles/${name}/verify.sh`, `#!/usr/bin/env bash\nexit ${name === "alpha" ? 1 : 0}\n`);
  }
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  return dir;
});

const verify = (dir: string, ...args: string[]): Promise<Result> => jig(dir, ["verify", ...args], { env: { PATH: NO_DOCKER_PATH } });

const events = (dir: string): ReturnType<typeof readEvents> => readEvents({ root: dir, clock: fixedClock(0) }, "verify_run");

test("a green run is recorded with the scope its argument gave it, and the run that carries it as one that checked nothing", async (t) => {
  const dir = project(t);
  // A test program that counts for Jig adds a line for each test to the file it is given.
  writeFile(dir, ".ai/profiles/alpha/verify.sh", "#!/usr/bin/env bash\nprintf 'pass\\npass\\nfail\\n' >> \"$JIG_VERIFY_COUNTS\"\nexit 0\n");
  const r = await verify(dir, "--full");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!/metrics/.test(r.out + r.err), r.out + r.err);
  const again = await verify(dir, "--full");
  assert.equal(again.code, 0, again.out + again.err);
  assert.match(again.out, /verify: carried the green run of /);
  const got = events(dir);
  assert.deepEqual(got.map((e) => e.task), ["T-1", "T-1"]);
  const seen = got.map((e) => [e.data["result"], e.data["scope"], e.data["checked"], e.data["seconds_waiting"] === null ? null : typeof e.data["seconds_waiting"]]);
  // The first run took the clone, so its wait is a number; the carried one never did, so it has none.
  assert.deepEqual(seen, [["pass", "full", true, "number"], ["pass", "full", false, null]]);
  assert.deepEqual(got.map((e) => [e.data["tests_passed"], e.data["tests_failed"]]), [[2, 1], [null, null]]);
  // What the command line hands the record of a run: a `--files` run that names a test file says so.
  writeFile(dir, "a.test.ts", "");
  await verify(dir, "--files", "a.test.ts");
  assert.deepEqual(events(dir).map((e) => [e.data["test_files_only"], e.data["queue_skipped"]]), [[false, false], [false, false], [true, false]]);
});

test("a red run keeps its exit code, a refused argument is no run, and a store that cannot be written changes nothing seen", async (t) => {
  const good = project(t);
  const bad = await verify(good, "--bogus");
  assert.deepEqual([bad.code, bad.err], [1, "jig: error: verify: unknown argument: --bogus\n"]);
  assert.deepEqual(events(good), []);
  const broken = project(t);
  fs.mkdirSync(path.join(broken, STORE), { recursive: true });
  const a = await verify(good);
  const b = await verify(broken);
  assert.equal(a.code, 1, a.out + a.err);
  const norm = (r: Result, dir: string): Result => ({ code: r.code, out: r.out.split(dir).join("<root>"), err: r.err.split(dir).join("<root>") });
  assert.deepEqual(norm(b, broken), norm(a, good));
  const got = events(good);
  assert.equal(got.length, 1);
  const d = got[0]?.data ?? {};
  assert.deepEqual([d["result"], d["code"], d["checked"], d["scope"]], ["fail", 1, true, "default"]);
});
