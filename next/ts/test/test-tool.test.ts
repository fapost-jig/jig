// tools/test.ts: the suite, or one share of it, in the environment tests/run.sh gives a test
// (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).

import assert from "node:assert/strict";
import { test } from "node:test";
import { DROPPED, looksSecret, nodeArgs, parseArgs, testEnv } from "../tools/test.ts";

test("no file named runs the whole suite; a share, a concurrency and a reporter go to node as its own options", () => {
  assert.deepEqual(nodeArgs(parseArgs([])), ["--test", "--test-reporter=spec", "test/**/*.test.ts"]);
  assert.deepEqual(nodeArgs(parseArgs(["--shard", "2/5", "--concurrency", "6", "--reporter", "dot", "rollback/*.test.ts"])), [
    "--test",
    "--test-shard=2/5",
    "--test-concurrency=6",
    "--test-reporter=dot",
    "rollback/*.test.ts",
  ]);
});

test("a share that is not <i>/<n> with 1 <= i <= n, a bad concurrency, a missing value or an unknown option is refused", () => {
  for (const bad of ["0/2", "3/2", "2", "1/0", "a/b", "1/2/3"]) assert.throws(() => parseArgs(["--shard", bad]), /--shard must be/, bad);
  assert.throws(() => parseArgs(["--concurrency", "0"]), /--concurrency must be/);
  assert.throws(() => parseArgs(["--shard"]), /--shard needs a value/);
  assert.throws(() => parseArgs(["--files"]), /unknown option: --files/);
});

test("the run's environment: its own HOME, no system git config, one identity, and nothing a test must not inherit", () => {
  const env = testEnv(
    {
      PATH: "/bin",
      HOME: "/home/someone",
      CI: "true",
      ci: "true",
      JIG_VERIFY_FILES: "a.ts",
      GIT_DIR: "/elsewhere/.git",
      CLAUDE_CODE_SESSION_ID: "s",
      GH_TOKEN: "t",
      GITHUB_TOKEN: "t",
      AWS_SECRET_ACCESS_KEY: "k",
      NPM_KEY: "k",
      MY_PAT: "p",
      JIG_TASK_ID: "x",
      LANG: "C",
    },
    "/tmp/run-home",
  );
  assert.equal(env.PATH, "/bin");
  assert.equal(env.LANG, "C");
  assert.equal(env.HOME, "/tmp/run-home");
  assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(env.GIT_AUTHOR_NAME, "jig");
  assert.equal(env.GIT_COMMITTER_EMAIL, "jig@test");
  for (const gone of ["CI", "ci", "JIG_VERIFY_FILES", "GIT_DIR", "CLAUDE_CODE_SESSION_ID", "GH_TOKEN", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "NPM_KEY", "MY_PAT", "JIG_TASK_ID"]) {
    assert.equal(env[gone], undefined, gone);
  }
  assert.ok(DROPPED.includes("CI"));
  assert.equal(looksSecret("PATH"), false);
  assert.equal(looksSecret("KEYCHAIN"), false);
});
