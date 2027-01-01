// The fake forge of the promotion tests (`PromoForge` of test/promote-kit.ts): a call it was not told of fails the test file, even
// where Jig puts up with the forge's refusal. The core turns a `gh` that fails, and one that throws, into an answer
// (core/forge/net.ts) that a caller may only warn about, so a refused call alone can pass unseen.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { makeProject, packageRoot, proc, tmpDir } from "./helpers.ts";
import { PromoForge, promoteRun, takeStrays } from "./promote-kit.ts";

const PR = "https://github.com/example/example/pull/7";

describe("the fake forge of the promotion tests", () => {
  test("a call nobody modelled is refused and kept as a stray; the calls a promotion makes are not", () => {
    const f = new PromoForge();
    const strays: string[][] = [
      ["pr", "edit", PR, "--body-file", "b.md"],
      ["pr", "close", PR],
      ["pr", "ready", PR],
      ["pr", "merge", PR, "--merge"],
      ["api", "user"],
      ["api", "-X", "DELETE", "repos/{owner}/{repo}/git/refs/heads/main"],
      ["api", "repos/{owner}/{repo}/rules/branches/main", "--method", "DELETE"],
      ["api", "repos/{owner}/{repo}/branches/main/protection", "-XDELETE"],
      ["api", "repos/{owner}/{repo}/rules/branches/main", "-f", "name=x"],
    ];
    for (const args of strays) {
      assert.equal(f.gh(args).code, 1, args.join(" "));
      assert.deepEqual(takeStrays(), [`gh ${args.join(" ")}`]);
    }
    const glab: string[][] = [
      ["mr", "note", "7", "--message", "x"],
      ["mr", "update", "7", "--ready"],
      ["mr", "merge", "7", "--yes"],
      ["api", "-X", "DELETE", "projects/:id/merge_requests/7"],
      ["api", "-X", "POST", "projects/:id/merge_requests/7/notes"],
      ["api", "projects/:id", "-X", "DELETE"],
    ];
    for (const args of glab) {
      assert.equal(f.glab(args).code, 1, args.join(" "));
      assert.deepEqual(takeStrays(), [`glab ${args.join(" ")}`]);
    }
    assert.deepEqual([f.mergeLog, f.readyLog, f.glabMergeLog, f.glabUpdateLog, f.glabApiLog], [[], [], [], [], []], "a refused call changed nothing");

    for (const args of [["auth", "status"], ["pr", "list", "--head", "task/T-1"], ["api", "repos/{owner}/{repo}/rules/branches/main", "--jq", "length"], ["pr", "merge", PR, "--auto", "--merge"], ["pr", "ready", PR, "--undo"]]) {
      assert.equal(f.gh(args).code ?? 0, 0, args.join(" "));
    }
    for (const args of [["mr", "merge", "7", "--auto-merge"], ["mr", "update", "7", "--draft"], ["api", "-X", "POST", "projects/:id/merge_requests/7/cancel_merge_when_pipeline_succeeds"]]) {
      assert.equal(f.glab(args).code ?? 0, 0, args.join(" "));
    }
    assert.deepEqual(takeStrays(), []);
  });

  test("through the core a stray is an answer like any other, and the fake still keeps it", async (t) => {
    const p = promoteRun(makeProject(tmpDir(t), "git.base_branch: main\n"));
    const r = await p.run.forge.gh(["pr", "edit", PR, "--title", "x"], true);
    assert.equal(r.code, 1);
    assert.deepEqual(takeStrays(), [`gh pr edit ${PR} --title x`]);
  });

  test("a test file whose tests all pass fails for a stray call, and names it", (t) => {
    // That a file with modelled calls alone passes is what every other file of the promotion tests shows.
    const file = path.join(tmpDir(t), "stray.test.mjs");
    fs.writeFileSync(
      file,
      `import { test } from "node:test";\nimport { PromoForge } from ${JSON.stringify(pathToFileURL(path.join(packageRoot, "test", "promote-kit.ts")).href)};\ntest("ignores what the forge said", () => void new PromoForge().gh(["pr", "close", "7"]));\n`,
    );
    // Without this node takes the child for a file of the run it is started in. `--test` is needed: a file run as a plain script
    // exits 0 when only its `after` failed.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const stray = proc(process.execPath, ["--test", "--test-reporter=spec", file], { cwd: packageRoot, env });
    assert.equal(stray.code, 1, stray.stdout);
    assert.match(stray.stdout, /ignores what the forge said/);
    assert.match(stray.stdout, /gh pr close 7/);
  });
});
