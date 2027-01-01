// Where a finding's review round came from, on its `finding` row (core/metrics/derive.ts; convention-test-layers, layer 2). A known
// round comes from the findings ledger, whatever stages the task went through since: a run started after the finding was recorded
// from the stage marks does not rename its source. An unknown round keeps its reason. The files are written by hand.

import assert from "node:assert/strict";
import { test } from "node:test";
import { recordTask } from "../src/core/metrics/derive.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";
import { iso, storeLines } from "./metrics-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const WS = ".ai/workspace/tasks/T-1";

test("a finding's round keeps its source when a run starts after it; an unknown round keeps its reason", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "start");
  writeFile(dir, `${WS}/state`, "task_id: T-1\nclass: T1\nstatus: active\ncreated_at: 2026-11-27\n");
  writeFile(dir, `${WS}/stages`, tab(iso(0), "stage", "review") + tab(iso(60), "end", ""));
  const line = (id: string, ...tail: string[]): string => tab(id, "P2", "open", "-", "text", "2026-11-27", "", ...tail);
  writeFile(dir, `${WS}/findings`, line("F1", "review", "1") + line("F2", "", "") + line("F3"));
  writeFile(dir, `${WS}/autopilot`, tab(iso(100), "start", "attended") + tab(iso(160), "end", "done"));

  await recordTask(coreCtx(dir), "T-1");

  assert.deepEqual(
    storeLines(dir)
      .filter((l) => l.kind === "finding")
      .map((l) => [l["finding"], l["round"], l["round_source"]]),
    [
      ["F1", 1, "the findings ledger"],
      ["F2", null, "the task had neither an autopilot run nor stage marks when the finding was recorded"],
      ["F3", null, "recorded before Jig kept the review round"],
    ],
  );
});
