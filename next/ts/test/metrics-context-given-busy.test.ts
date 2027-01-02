// A resolve while another process holds the metrics store for writing waits for it and records all the same
// (core/metrics/context-given.ts; convention-test-layers, layer 2). The holder is a thread, since a resolve writes synchronously;
// for a store still being made it is a second process.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { resolveContext } from "../src/core/context/resolve.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { readEvents, recordLines, storePath, withStore } from "../src/core/metrics/store.ts";
import { GLOBAL_DOCS } from "../src/core/storage/knowledge.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";

const HOLDER = `
const { workerData, parentPort } = require("node:worker_threads");
const db = new (require("node:sqlite").DatabaseSync)(workerData);
db.exec("BEGIN IMMEDIATE");
parentPort.postMessage("held");
setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);
`;

test("a resolve waits for a writer that holds the store, says nothing and is recorded", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const g of GLOBAL_DOCS) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\n");
  withStore({ root: dir, clock: { epoch: () => 0 } }, () => undefined);
  const holder = new Worker(HOLDER, { eval: true, workerData: storePath({ root: dir }) });
  const ended = new Promise((resolve) => holder.on("exit", resolve));
  await new Promise((resolve) => holder.once("message", resolve));

  let err = "";
  const io = { out: () => {}, err: (s: string) => void (err += s) };
  const ctx = coreCtx(dir);
  const s = await resolveSelectors(ctx, { task: "T-1", noTask: false, stage: "implement", filesArg: "x.ts", filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false }, () => Promise.resolve(""), io);
  assert.deepEqual([await resolveContext(ctx, s, io), err], [0, ""]);
  await ended;
  assert.deepEqual(readEvents(ctx, "context_given").map((e) => e.task), ["T-1"]);
});

const CREATOR = `
const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
db.exec("BEGIN IMMEDIATE; CREATE TABLE held (x)");
process.stdout.write("held");
setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, 300);
`;

test("a store another process is still making is waited for, not refused", async (t) => {
  const dir = tmpDir(t);
  writeFile(dir, ".ai/runtime/.keep", "");
  git(dir, "init", "-q", "-b", "main", ".");
  const ctx = { root: dir, clock: { epoch: () => 0 } };
  const holder = spawn(process.execPath, ["-e", CREATOR, storePath(ctx)], { stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise((resolve) => holder.on("exit", resolve));
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  const err: string[] = [];
  assert.equal(recordLines(ctx, [{ kind: "context_given", fields: { task: "T-1" } }], (s) => void err.push(s)), true, err.join(""));
  await ended;
  assert.deepEqual(readEvents(ctx, "context_given").map((e) => e.task), ["T-1"]);
});
