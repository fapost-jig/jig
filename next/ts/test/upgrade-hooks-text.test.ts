// The words an upgrade says about the hooks it connected, on data (core/install/upgrade.ts `messageText`, `jsonData`): the block of
// the commit and the pull request, and the `hooks` array of `--json`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonData, messageText } from "../src/core/install/upgrade.ts";
import type { Data } from "../src/core/install/upgrade.ts";

const BLOCK = ["- check-on-edit hook in .claude/settings.json"];

test("the commit message lists the hooks connected and how to turn one off; without hooks it is the message it was", () => {
  const plain = messageText("1.0.0", "1.1.0", "jig upgrade: 1 placed", ["- a step"]);
  assert.equal(messageText("1.0.0", "1.1.0", "jig upgrade: 1 placed", ["- a step"], []), plain);
  const text = messageText("1.0.0", "1.1.0", "jig upgrade: 1 placed", ["- a step"], BLOCK);
  assert.ok(text.includes("jig upgrade: 1 placed\n\nHooks connected:\n- check-on-edit hook in .claude/settings.json\nTo turn one off, remove its entry from that file; jig upgrade does not add it back.\n\nManual steps:\n"), text);
});

test("--json carries the hooks the run acted on, each with its runtime, hook, file and action", () => {
  const base: Data = {
    mode: "copy", dry: false, from: "1.0.0", to: "1.1.0", outcome: "upgraded", counts: [1, 0, 0, 0], level: "pr", levelKey: "agent.git", mergeBy: "human",
    commit: "", steps: [], stops: [], pushed: false, url: "", merged: false, path: "tree", ignored: [], fellBack: "", notMergedCode: "", notMergedReason: "", base: "",
    superseded: [], branches: [], hooks: [{ runtime: "codex", hook: "check-on-edit", file: ".codex/hooks.json", action: "install" }],
  };
  const o = JSON.parse(jsonData(base, "")) as { hooks: unknown };
  assert.deepEqual(o.hooks, [{ runtime: "codex", hook: "check-on-edit", file: ".codex/hooks.json", action: "install" }]);
  assert.deepEqual((JSON.parse(jsonData({ ...base, hooks: [] }, "")) as { hooks: unknown }).hooks, []);
});
