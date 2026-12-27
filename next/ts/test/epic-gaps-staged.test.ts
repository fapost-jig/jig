// What `jig spec ship` asks of the index it commits over the audited head (convention-test-layers, layer 2; `epicFinishRefusal`
// at the `ship` step, adr-20261216-an-epic-is-finished-only-over-reviewed-work): from a finishing task's branch that task's own
// gates, whose review receipt holds the index; with no such task, that nothing is staged but the spec's removal, knowledge and
// a version file whose version line alone changed. The ship whole is epic-gaps-ship.test.ts and -ship-task.test.ts. Moved from epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { epicFinishRefusal } from "../src/core/task/epic-audit.ts";
import { cutEpics, DIRECT, readyFin, removalStaged, reviewed } from "./epic-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { has, promoteScene } from "./promote-kit.ts";

const packageJson = (version: string, scripts = "{}"): string => `{\n  "name": "x",\n  "version": "${version}",\n  "scripts": ${scripts}\n}\n`;

/** An epic with nothing to review, on it, the removal of its spec staged; main has a package.json at 1.0.0. */
const scene = promoteScene("epic-staged", () => cutEpics(["x"], DIRECT).commit("epic/x", "Add package.json", { "package.json": packageJson("1.0.0") }).branch("main", "epic/x").branch("task/FIN", "epic/x"));

const REFUSED = "staged beyond the spec's removal, knowledge and the version line: ";

test("only the spec's removal, knowledge and a version line alone may be staged at the final ship", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  removalStaged(dir);
  const refusal = (): Promise<string> => epicFinishRefusal(coreCtx(dir), { spec: "x", epic: "epic/x", head: "HEAD", baseRef: "origin/main", here: "epic/x", step: "ship" });
  const staged = (files: Record<string, string>): void => {
    for (const [rel, text] of Object.entries(files)) writeFile(dir, rel, text);
    git(dir, "add", ...Object.keys(files));
  };
  staged({ ".ai/knowledge/NOTE.md": "a note\n", "package.json": packageJson("1.1.0"), VERSION: "1.1.0\n" });
  assert.equal(await refusal(), "");

  // A script beside the bump, and with the version as it was.
  staged({ "package.json": packageJson("1.1.0", `{ "postinstall": "./unreviewed.sh" }`) });
  has(await refusal(), `${REFUSED}package.json; no task's review covers it.`);
  staged({ "package.json": packageJson("1.0.0", `{ "postinstall": "./unreviewed.sh" }`) });
  has(await refusal(), `${REFUSED}package.json; no task's review covers it.`);

  staged({ "package.json": packageJson("1.0.0"), "fix.txt": "a fix nobody reviewed\n" });
  has(await refusal(), `${REFUSED}fix.txt; no task's review covers it.`);
});

test("a finishing task's own gates come first: what is staged after its review stops the epic", async (t) => {
  const dir = await scene(t);
  readyFin(dir, "T2");
  removalStaged(dir);
  await reviewed(dir);
  const refusal = (): Promise<string> => epicFinishRefusal(coreCtx(dir), { spec: "x", epic: "epic/x", head: "HEAD", baseRef: "origin/main", here: "task/FIN", step: "ship" });
  assert.equal(await refusal(), "");
  writeFile(dir, "after-review.txt", "changed after the review\n");
  git(dir, "add", "after-review.txt");
  const text = await refusal();
  has(text, "FIN finishes epic/x, and its own gates come first");
  has(text, "review is stale");
});
