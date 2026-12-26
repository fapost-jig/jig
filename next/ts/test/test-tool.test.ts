// tools/test.ts: the suite, or one share of it, in the environment tests/run.sh gives a test
// (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).

import assert from "node:assert/strict";
import { test } from "node:test";
import durations, { durationLines, relFile } from "../tools/durations.ts";
import { concurrencyFor, DROPPED, type GitAsk, looksSecret, nodeArgs, parseArgs, readTable, realGitDir, shareOf, systemGit, testEnv } from "../tools/test.ts";
import { STUCK } from "./stuck-kit.ts";

test("no file named runs the whole suite; a share, a concurrency and a reporter go to node as its own options", () => {
  assert.deepEqual(nodeArgs(parseArgs([])), [`--import=${STUCK}`, "--test", "--test-reporter=spec", "test/**/*.test.ts"]);
  assert.deepEqual(nodeArgs(parseArgs(["--shard", "2/5", "--concurrency", "6", "--reporter", "dot", "rollback/*.test.ts"])), [
    `--import=${STUCK}`,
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
      JIG_TEST_CHANGED_FILES: "/outer/list",
      GIT_DIR: "/elsewhere/.git",
      CLAUDE_CODE_SESSION_ID: "s",
      CLAUDE_CONFIG_DIR: "/home/someone/.claude",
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
  for (const gone of ["CI", "ci", "JIG_VERIFY_FILES", "JIG_TEST_CHANGED_FILES", "GIT_DIR", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "NPM_KEY", "MY_PAT", "JIG_TASK_ID"]) {
    assert.equal(env[gone], undefined, gone);
  }
  assert.ok(DROPPED.includes("CI"));
  assert.equal(looksSecret("PATH"), false);
  assert.equal(looksSecret("KEYCHAIN"), false);
});

test("a table reads both the one-decimal lines of old artifacts and the two-decimal lines the reporter writes now", () => {
  const table = readTable("12.5\ta.test.ts\n0.87\tb.test.ts\n");
  assert.equal(table.get("a.test.ts"), 12.5);
  assert.equal(table.get("b.test.ts"), 0.87);
});

test("shares dealt by time: every file in exactly one share, the longest first to the least loaded, an unknown file at the mean", () => {
  const files = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "e.test.ts", "new.test.ts"];
  const table = readTable("10.0\ta.test.ts\n6\tb.test.ts\n4.0\tc.test.ts\r\n3.0\td.test.ts\n1.0\te.test.ts\nnot a line\n2.0\tgone.test.ts\n");
  assert.equal(table.get("c.test.ts"), 4);
  assert.equal(table.size, 6);
  const shares = [1, 2, 3].map((i) => shareOf(files, table, i, 3));
  assert.deepEqual(shares.flat().sort(), files);
  // a (10) alone; b (6) + e... : the deal is the same for every share.
  assert.deepEqual(shares[0], ["a.test.ts"]);
  assert.deepEqual(shareOf(files, table, 2, 3), shares[1]);
  // No table: every file at 1 s, dealt in name order.
  assert.deepEqual([1, 2].map((i) => shareOf(["x", "y", "z"], new Map(), i, 2)), [["x", "z"], ["y"]]);
  // More shares than files: some are empty, none repeats a file.
  assert.deepEqual([1, 2, 3].map((i) => shareOf(["x"], new Map(), i, 3)), [["x"], [], []]);
});

test("--durations adds the durations reporter beside the chosen one, each to its destination", () => {
  assert.deepEqual(nodeArgs(parseArgs(["--durations", "/tmp/d.tsv", "--reporter", "dot"])), [
    `--import=${STUCK}`,
    "--test",
    "--test-reporter=dot",
    "--test-reporter-destination=stdout",
    "--test-reporter=./tools/durations.ts",
    "--test-reporter-destination=/tmp/d.tsv",
    "test/**/*.test.ts",
  ]);
  // A share dealt by the table names its files and no --test-shard.
  assert.deepEqual(nodeArgs(parseArgs(["--shard", "1/2"]), ["test/a.test.ts"]), [`--import=${STUCK}`, "--test", "--test-reporter=spec", "test/a.test.ts"]);
});

test("the durations reporter sums each file's top-level tests, slowest first", async () => {
  async function* events() {
    yield { type: "test:pass", data: { nesting: 0, file: "/r/test/a.test.ts", details: { duration_ms: 1500 } } };
    yield { type: "test:pass", data: { nesting: 1, file: "/r/test/a.test.ts", details: { duration_ms: 999 } } };
    yield { type: "test:fail", data: { nesting: 0, file: "/r/test/a.test.ts", details: { duration_ms: 500 } } };
    yield { type: "test:pass", data: { nesting: 0, file: "/r/test/b.test.ts", details: { duration_ms: 3000 } } };
    yield { type: "test:diagnostic", data: {} };
  }
  assert.equal(relFile("/r/test/a.test.ts", "/r"), "test/a.test.ts");
  assert.equal(relFile("/elsewhere/x.ts", "/r"), undefined);
  assert.equal(durationLines(new Map([["test/a.test.ts", 2000], ["test/b.test.ts", 3000]])), "3.00\ttest/b.test.ts\n2.00\ttest/a.test.ts\n");
  let out = "";
  for await (const chunk of durations(events())) out += chunk;
  // The events' files are outside next/ts here, so nothing is counted: the real files are under it.
  assert.equal(out, "");
});

test("how many files at once: --concurrency, else JIG_TEST_JOBS, else node's own number in CI and a quarter of the cores elsewhere", () => {
  // The same table holds tests/run.sh to the same answers (tests/runner.t.sh).
  for (const [cores, files] of [[1, "1"], [2, "1"], [4, "1"], [8, "2"], [10, "2"], [16, "4"]] as const) {
    assert.deepEqual(concurrencyFor(undefined, {}, cores), { value: files, byDefault: true }, `${cores} cores`);
  }
  assert.deepEqual(concurrencyFor(undefined, { CI: "true" }, 8), { byDefault: false });
  assert.deepEqual(concurrencyFor(undefined, { JIG_TEST_JOBS: "6" }, 8), { value: "6", byDefault: false });
  assert.deepEqual(concurrencyFor(undefined, { JIG_TEST_JOBS: "6", CI: "true" }, 8), { value: "6", byDefault: false });
  assert.deepEqual(concurrencyFor("3", { JIG_TEST_JOBS: "6", CI: "true" }, 8), { value: "3", byDefault: false });
  // Set and empty is not set, as in tests/run.sh.
  assert.deepEqual(concurrencyFor(undefined, { JIG_TEST_JOBS: "", CI: "" }, 8), { value: "2", byDefault: true });
  for (const bad of ["0", "x", "-1", "1.5"]) assert.throws(() => concurrencyFor(undefined, { JIG_TEST_JOBS: bad }, 8), /JIG_TEST_JOBS must be a positive integer/, bad);
});

/** A Mac with Apple's developer tools: what `realGitDir` asks of it. */
function mac(over: Partial<GitAsk> = {}): GitAsk {
  const files = ["/usr/bin/git", "/opt/homebrew/bin/git", "/dev/tools/usr/bin/git", "/dev/tools/usr/libexec/git-core/git"];
  return {
    platform: "darwin",
    isFile: (p) => files.includes(p),
    run: (cmd, args) => {
      if (cmd === "/usr/bin/xcrun" && args.join(" ") === "-f git") return "/dev/tools/usr/bin/git\n";
      if (cmd === "/dev/tools/usr/bin/git" && args.join(" ") === "--exec-path") return "/dev/tools/usr/libexec/git-core\n";
      return undefined;
    },
    ...over,
  };
}

test("Apple's git shim on a Mac gives way to the git behind it; any other git, platform or answer changes nothing", () => {
  const PATH = "/opt/none:/usr/bin:/bin";
  assert.equal(realGitDir({ PATH }, mac()), "/dev/tools/usr/libexec/git-core");
  assert.equal(realGitDir({ PATH }, mac({ platform: "linux" })), undefined, "not a Mac");
  assert.equal(realGitDir({ PATH, CI: "true" }, mac()), undefined, "CI is left as it is");
  assert.equal(realGitDir({ PATH: `/opt/homebrew/bin:${PATH}` }, mac()), undefined, "the person's own git comes first");
  assert.equal(realGitDir({ PATH: "/bin" }, mac()), undefined, "no git at all");
  assert.equal(realGitDir({}, mac()), undefined, "no PATH");
  assert.equal(realGitDir({ PATH }, mac({ run: () => undefined })), undefined, "no developer tools");
  assert.equal(realGitDir({ PATH }, mac({ isFile: (p) => p === "/usr/bin/git" })), undefined, "xcrun names a file that is not there");
  assert.equal(realGitDir({ PATH }, mac({ isFile: (p) => !p.includes("libexec") && !p.startsWith("/opt/none") })), undefined, "an exec path without git");
});

test("on this Mac the git found that way knows where its own parts are", { skip: process.platform === "darwin" ? false : "macOS alone" }, (t) => {
  const dir = realGitDir({ PATH: "/usr/bin:/bin" }, systemGit);
  if (dir === undefined) return t.skip("no Apple developer tools here");
  assert.equal(systemGit.run(`${dir}/git`, ["--exec-path"])?.trim(), dir);
});

test("the real git's directory goes first on PATH, before what the person has there", () => {
  assert.equal(testEnv({ PATH: "/usr/bin:/bin" }, "/tmp/h", "/dev/git-core").PATH, "/dev/git-core:/usr/bin:/bin");
  assert.equal(testEnv({ PATH: "/usr/bin:/bin" }, "/tmp/h").PATH, "/usr/bin:/bin");
});
