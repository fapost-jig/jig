// A task file is changed in one place, storage/taskchange.ts. Two lists hold that door: which files of core/storage replace a
// file, and which files outside it both name a task file and write a file whole. A new line of either fails until it has a
// reason here, and a listed file that no longer does it fails too.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { packageRoot } from "./helpers.ts";

const core = path.join(packageRoot, "src", "core");

const STORAGE: Readonly<Record<string, string>> = {
  "storage/taskchange.ts": "the one place a task file is changed, under the task's lock",
  "storage/state.ts": "files a new task's state, which nobody else can be writing",
  "storage/taskfiles.ts": "a task's receipt outside a re-sign and its gate waivers",
  "storage/taskwrite.ts": "new files of a task, temporaries of a ship or a landing, and a worktree's files",
  "storage/checkout.ts": "a checkout's records, not a task's files",
  "storage/files.ts": "the general whole-file write, not for a task file that is there",
  "storage/gh.ts": "the account's cache",
  "storage/housekeeping.ts": "the move of a workspace to the trash",
  "storage/knowledge.ts": "knowledge documents",
  "storage/notify.ts": "notification queues",
  "storage/owntree.ts": "records of a task's own trees",
  "storage/pr.ts": "a colleague's pull request, not a task",
  "storage/queue.ts": "the queue",
  "storage/spec.ts": "specs",
};

const OUTSIDE: Readonly<Record<string, string>> = {
  "checkout/end.ts": "writes a checkout's record",
  "checkout/record.ts": "writes a checkout's records",
  "context/ledger.ts": "writes the context ledger only",
  "context/required.ts": "writes a cache of the required documents only",
  "housekeeping/forgefacts.ts": "writes the forge cache only",
  "housekeeping/housekeeping.ts": "writes its own stamp only; the archive goes through the task's entry",
  "knowledge/stages.ts": "writes knowledge documents",
  "metrics/capture.ts": "writes the measured size only",
  "metrics/external-review.ts": "writes the external review's record only",
  "notify/autopilot.ts": "writes a message's text",
  "notify/session.ts": "writes a message's text",
  "owntree/record.ts": "writes a record of Jig's own tree",
  "owntree/writes.ts": "writes records of a task's own trees",
  "spec/done.ts": "writes a roadmap",
  "spec/drop.ts": "writes a roadmap and a commit message",
  "spec/item.ts": "writes the Spec: line of task.md, not under the lock: no loss of it was reproduced",
  "spec/link.ts": "writes the Spec: line of task.md, not under the lock: no loss of it was reproduced",
  "spec/remove.ts": "drops the Spec: line of task.md, not under the lock: no loss of it was reproduced",
  "task/bootstrap.ts": "renames what it copies into a worktree",
  "task/land.ts": "writes the landing's own records and temporaries",
  "task/ledger.ts": "writes gate waivers, which nothing else writes while a person does",
  "task/merge.ts": "copies the absorbed task's documents to a folder of their own",
  "task/new.ts": "files a new task",
  "task/pause.ts": "probes that the state can be written, and takes the probe away",
  "task/promote.ts": "writes a pull request body's temporary",
  "task/receipt.ts": "writes the receipt, and copies documents for a re-review",
  "task/ship.ts": "writes a commit message's temporary",
  "task/shipsteps.ts": "writes the ship's lock",
};

const REPLACES = /\b(replaceFile|writeViaTemp|renameWithRetry|renameRetrying|renameHeld|rename)\(/;
const WRITES = /\b(putFile|writeWhole|replaceTaskFile|writeText|writeTextOk|writeViaTemp|replaceFile|writeFile|writeOk|writeByteText|writeByteString|replaceByteString|writeAtomic|writeRecord|writeRecordText|writeDocText|writeDocBinary|writeSecretFile|renameOk|copyPlain|copyOlder)\(/;
const NAMES = /"(state|findings|task\.md|autopilot|loops|stages|land-asked|gate-answers)"|\b(stateFile|stateOf)\(|\/(state|findings|task\.md|gate-answers)\b/;

const code = (file: string): string =>
  fs
    .readFileSync(path.join(core, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const files = fs
  .readdirSync(core, { recursive: true, encoding: "utf8" })
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => f.endsWith(".ts") && !f.startsWith("os/"));

test("the files of core/storage that replace a file are the listed ones", () => {
  const found = files.filter((f) => f.startsWith("storage/") && REPLACES.test(code(f)));
  assert.deepEqual(found.sort(), Object.keys(STORAGE).sort());
});

test("the files outside core/storage that name a task file and write a file whole are the listed ones", () => {
  const found = files.filter((f) => !f.startsWith("storage/") && WRITES.test(code(f)) && NAMES.test(code(f)));
  assert.deepEqual(found.sort(), Object.keys(OUTSIDE).sort());
});
