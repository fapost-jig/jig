// What keeps `jig housekeeping` from filing or writing about a findings sweep (convention-test-layers, layer 2): a dry run
// writes nothing, and a sweep given up without its day still holds the next one back.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { fileSweep } from "../src/core/housekeeping/sweep.ts";
import { recordLines, withStore } from "../src/core/metrics/store.ts";
import { openDb } from "../src/core/storage/sqlite.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const DAY = "2026-11-27";
const TASKS = ".ai/workspace/tasks";
const WOULD = `would file findings-sweep-${DAY} (10 of 10 deferred findings)\n`;

const project = repoOnce("hk-findings-sweep-held", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "config");
  return dir;
});

const lines = [
  { kind: "task", fields: { task: "gone", status: "consolidated" } },
  ...Array.from({ length: 10 }, (_, i) => ({ kind: "finding", fields: { task: "gone", finding: `F${i + 1}`, severity: "P2", status: "deferred", where: "a.ts", summary: "s", date: DAY } })),
];
const seeded = (t: TestCtx): string => {
  const dir = project(t);
  assert.equal(recordLines(coreCtx(dir), lines), true);
  return dir;
};

/** Every file under `.ai/runtime`, with its bytes. */
function runtime(dir: string): Record<string, string> {
  const root = path.join(dir, ".ai/runtime");
  if (!fs.existsSync(root)) return {};
  return Object.fromEntries(
    (fs.readdirSync(root, { recursive: true }) as string[])
      .sort()
      .filter((f) => fs.statSync(path.join(root, f)).isFile())
      .map((f) => [f, fs.readFileSync(path.join(root, f)).toString("base64")]),
  );
}

async function dryRun(dir: string): Promise<string> {
  let out = "";
  assert.equal(await housekeeping(coreCtx(dir), ["--dry-run"], { out: (t) => (out += t), err: (t) => (out += t) }), 0, out);
  return out;
}

async function sweep(dir: string, dry: boolean): Promise<string> {
  let out = "";
  await fileSweep(coreCtx(dir), dry, { out: (t) => (out += t), err: (t) => (out += t) });
  return out;
}

test("a dry run with no store says nothing and makes none, from a journal either", async (t) => {
  const bare = project(t);
  await dryRun(bare);
  assert.deepEqual(runtime(bare), {});

  const journal = project(t);
  const text = lines.map((l) => `${JSON.stringify({ v: 1, kind: l.kind, at: `${DAY}T10:00:00Z`, ...l.fields })}\n`).join("");
  writeFile(journal, ".ai/runtime/extract.jsonl", text);
  const before = runtime(journal);
  assert.doesNotMatch(await dryRun(journal), /would file/);
  assert.deepEqual(runtime(journal), before);
});

test("a dry run reads a current store and leaves every byte of it, and says nothing of an old one", async (t) => {
  const dir = seeded(t);
  const before = runtime(dir);
  assert.ok((await dryRun(dir)).includes(WOULD));
  assert.deepEqual(runtime(dir), before);

  withStore(coreCtx(dir), (db) => db.exec("PRAGMA user_version = 0"));
  const old = runtime(dir);
  assert.equal(await sweep(dir, true), "");
  assert.deepEqual(runtime(dir), old);
});

test("a dry run sees what a writer has put in the log and not yet in the database", async (t) => {
  const dir = project(t);
  assert.equal(recordLines(coreCtx(dir), lines.slice(0, 1)), true);
  const writer = openDb(path.join(dir, ".ai/runtime/jig.db"));
  // Closed here and not in `t.after`, which would run behind the removal of the directory: Windows keeps an open file.
  try {
    const insert = writer.prepare("INSERT INTO finding (task, finding, at, severity, status, date) VALUES ('gone', ?, ?, 'P2', 'deferred', ?)");
    for (let i = 1; i <= 10; i++) insert.run(`F${i}`, `${DAY}T10:00:00Z`, DAY);
    assert.equal(await sweep(dir, true), WOULD);
  } finally {
    writer.close();
  }
});

test("a sweep abandoned with `task set`, which writes no day, holds the next one back", async (t) => {
  const dir = seeded(t);
  writeFile(dir, `${TASKS}/given-up/state`, `task_id: given-up\nstatus: abandoned\ncreated_at: ${DAY}\nupdated_at: ${DAY}\n`);
  writeFile(dir, `${TASKS}/given-up/task.md`, "# given-up\n\nSweep: deferred findings\n");
  assert.equal(await sweep(dir, false), "");
  assert.deepEqual(fs.readdirSync(path.join(dir, TASKS)), ["given-up"]);
});
