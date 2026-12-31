// Which of a task's files staging already changed, and by what (convention-test-layers, layer 2; core/staging/files.ts):
// a merge landing, a squash, a directory, two tasks, the same edit in two tasks, paths and git settings that could bend the
// parsing. One history for the file; what must stay quiet is staging-files-quiet.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stagingFileLines } from "../src/core/staging/files.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { has, Hist, promoteScene } from "./promote-kit.ts";

const ODD = "dir/[x] файл.txt";
const scene = promoteScene("staging-files", () =>
  new Hist()
    .commit("task/A", "A work", { "src/a.txt": "a\n" }, { from: "main" })
    .mergeIn("staging", "task/A", "Merge pull request #4 from acme/task/A")
    .commit("staging", "Rework label (#3)", { "src/b.txt": "b\n" })
    .commit("task/B", "B edits", { "same.txt": "x\n" }, { from: "main" })
    .commit("task/C", "C edits", { "same.txt": "x\n" }, { from: "main" })
    .mergeIn("staging", "task/B", "Merge task/B into staging")
    .mergeIn("staging", "task/C", "Merge task/C into staging")
    .commit("staging", "Odd path", { [ODD]: "y\n" }),
);

const line = (out: string, path: string): string => out.split("\n").find((l) => l.startsWith(`staging:   ${path}  `)) ?? "";

test("a merge landing and a squash are named, a directory names its changed files", async (t) => {
  const out = await stagingFileLines(coreCtx(await scene(t)), "T-9", ["src", "nothing.txt"], "analyze");
  assert.match(line(out, "src/a.txt"), /not in main: [0-9a-f]{7} \d{4}-\d\d-\d\d "Merge pull request #4 from acme\/task\/A"$/);
  assert.match(line(out, "src/b.txt"), /"Rework label \(#3\)"$/);
  has(out, "compared with origin/staging as last fetched");
});

test("two tasks with the same edit are both named, the newest first", async (t) => {
  const out = await stagingFileLines(coreCtx(await scene(t)), "T-9", ["./same.txt"], "");
  assert.match(line(out, "same.txt"), /"Merge task\/C into staging"; [^;]+"Merge task\/B into staging"$/);
});

test("a path with brackets, spaces and Cyrillic is taken literally, whatever git is set to print", async (t) => {
  const dir = await scene(t);
  for (const [key, value] of [["log.follow", "true"], ["log.showSignature", "true"], ["color.ui", "always"], ["diff.noprefix", "true"]]) git(dir, "config", key as string, value as string);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: pr\n");
  const out = await stagingFileLines(coreCtx(dir), "T-9", [ODD], "plan");
  assert.match(line(out, ODD), /"Odd path"$/);
});
