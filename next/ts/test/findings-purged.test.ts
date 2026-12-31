// `jig task finding set` for a task that left the workspace (convention-test-layers, layer 2): its finding lives only in the
// metrics store, where a sweep records it closed or dismissed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFindingLines, recordLines, withStore } from "../src/core/metrics/store.ts";
import { taskFindings } from "../src/core/task/findings.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { coreCtx, git, repoOnce } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const DAY = "2026-11-27";

const project = repoOnce("findings-purged", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  return dir;
});

const stored = { severity: "P2", status: "deferred", where: "src/a.ts:7", summary: "Падает на пробеле", date: "2026-11-01", reason: null, finder: "review", finder_source: "the findings ledger", round: 2 };

/** `gone` closed and purged, with three deferred findings and one already closed. */
function purged(t: TestCtx): string {
  const dir = project(t);
  const row = (finding: string, over: Record<string, unknown> = {}) => ({ kind: "finding", fields: { task: "gone", finding, ...stored, ...over } });
  recordLines(coreCtx(dir), [{ kind: "task", fields: { task: "gone", status: "consolidated" } }, row("F1"), row("F2"), row("F3", { severity: "P3" }), row("F4", { status: "closed" })]);
  return dir;
}

/** What `finding set` refused with, "" when it did it. */
async function set(dir: string, ...args: string[]): Promise<string> {
  try {
    await taskFinding(coreCtx(dir), ["set", ...args], () => undefined, () => undefined);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}

const rows = (dir: string): Array<Record<string, unknown>> => readFindingLines(coreCtx(dir)).sort((a, b) => String(a["finding"]).localeCompare(String(b["finding"])));
const fields = (dir: string, id: string): Record<string, unknown> => {
  const { v: _v, kind: _k, at: _a, task: _t, finding: _f, ...rest } = rows(dir).find((r) => r["finding"] === id) as Record<string, unknown>;
  return rest;
};

async function deferred(dir: string): Promise<string[]> {
  const { out } = taskFindings(coreCtx(dir), ["--deferred"], () => undefined);
  return out.split("\n").filter((l) => l !== "" && !l.startsWith("deferred:")).map((l) => l.split(" ").slice(0, 2).join(" "));
}

test("closed and dismissed are recorded in the store, keep every other field and leave the deferred list", async (t) => {
  const dir = purged(t);
  assert.equal(await set(dir, "gone", "F1", "closed"), "");
  assert.equal(await set(dir, "gone", "F2", "dismissed", "--reason", "outdated: the code is gone"), "");
  assert.deepEqual(fields(dir, "F1"), { ...stored, status: "closed", date: DAY });
  assert.deepEqual(fields(dir, "F2"), { ...stored, status: "dismissed", date: DAY, reason: "outdated: the code is gone" });
  assert.deepEqual(await deferred(dir), ["gone F3"]);
});

test("only closed or dismissed with a reason is recorded, only of a deferred finding, only of a known task", async (t) => {
  const dir = purged(t);
  const before = rows(dir);
  for (const status of ["open", "fixed", "deferred"]) assert.match(await set(dir, "gone", "F1", status), /only closed or dismissed/);
  assert.match(await set(dir, "gone", "F4", "closed"), /F4 is closed; only a deferred finding/);
  assert.match(await set(dir, "gone", "F1", "dismissed"), /dismissed requires --reason/);
  assert.match(await set(dir, "gone", "F1", "closed", "--reason", "x"), /--reason is only valid with dismissed/);
  assert.match(await set(dir, "gone", "F9", "closed"), /unknown finding: F9/);
  assert.match(await set(dir, "nobody", "F1", "closed"), /unknown task: nobody/);
  assert.deepEqual(rows(dir), before);
  assert.equal(await set(dir, "gone", "F1", "closed"), "");
});

test("a store that does not take the write fails the command", async (t) => {
  const dir = purged(t);
  withStore(coreCtx(dir), (db) => db.exec("CREATE TRIGGER no_write BEFORE UPDATE ON finding BEGIN SELECT RAISE(ABORT, 'read only'); END"));
  assert.match(await set(dir, "gone", "F1", "closed"), /could not record F1 of gone/);
  assert.equal(fields(dir, "F1")["status"], "deferred");
});

test("a store that cannot be read is named, not the task as unknown", async (t) => {
  const dir = purged(t);
  withStore(coreCtx(dir), (db) => db.exec("PRAGMA user_version = 9"));
  assert.match(await set(dir, "gone", "F1", "closed"), /cannot read \.ai\/runtime\/jig\.db: it has schema 9/);
});
