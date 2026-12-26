// The ledger of a task, driven by the real `jig task new` in a real repository: the ledger file's format and place, the
// pending-into-acknowledge pipe, a changed document reopening, and a planted link that leads the workspace out of the
// repository. Revoke, a refused batch and whose acknowledgements a guard took are context-ledger.test.ts's, the cache
// `guard` shares with `resolve` is context-resolve.test.ts's.
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): writers_refuse_a_planted_tasks_link, guard_ledger_round_trip,
// guard_reacknowledges_*, ledger_file_format_and_location, workspace_artifacts_never_tracked. Rests on ADR-0015 (the ledger) and ADR-0014 (the context command). The
// bash `jig` pipes were `jig context pending | jig context acknowledge --files -`: here the first one's output is the second's stdin.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { context, jigRepo, put, rawDoc } from "./context-project-helpers.ts";
import { blobHash } from "./context-stub-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const CHECKOUT = ".ai/knowledge/features/checkout.md";
const ledgerPath = (dir: string): string => path.join(dir, ".ai/workspace/tasks/T-1/context");
const ledger = (dir: string): string => fs.readFileSync(ledgerPath(dir), "utf8");
const always = (dir: string, rel = "features/checkout.md", id = "feature-checkout"): void =>
  rawDoc(dir, rel, `id: ${id}`, "type: feature", "status: active", "load: always");

async function project(t: TestCtx): Promise<string> {
  const dir = jigRepo(t);
  await ok(dir, ["task", "new", "T-1"]);
  return dir;
}

/** `jig context pending --task T-1 | jig context acknowledge --task T-1 --files -` */
async function ackPending(dir: string, ...more: string[]): Promise<void> {
  const pending = await context(dir, ["pending", "--task", "T-1", ...more]);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", "-"], { stdin: pending.out });
  assert.equal(ack.code, 0, ack.err);
}

test("what pending prints is what acknowledge takes on stdin; the ledger line is the git hash, the path and `-`, sorted; a changed document is owed again", async (t) => {
  const dir = await project(t);
  always(dir);
  put(dir, ".ai/workspace/tasks/T-1/discovery.md", "# discovery\n");
  const owed = await context(dir, ["guard", "--task", "T-1"]);
  assert.equal(owed.code, 1);
  assert.match(owed.err, /^context guard: 4 of 4 document\(s\) not acknowledged:\n/);
  assert.match(owed.err, new RegExp(`^  ${CHECKOUT.replace(/\./g, "\\.")}  \\(load: always\\)$`, "m"));
  assert.match(owed.err, /\nread them, then: jig context acknowledge --task T-1 --files <list>\n$/);
  await ackPending(dir);
  const ok1 = await context(dir, ["guard", "--task", "T-1"]);
  assert.deepEqual([ok1.code, ok1.out.split("\n")[0]], [0, "context guard: ok (4 document(s) acknowledged)"]);
  // the ledger: a line per document in the task's workspace, the git blob hash, sorted
  const lines = ledger(dir).split("\n").filter((l) => l !== "");
  assert.deepEqual(lines, [...lines].sort());
  assert.ok(lines.includes(`${blobHash(dir, CHECKOUT)}\t${CHECKOUT}\t-`), ledger(dir));
  // the task's own files are never tracked, and resolve lists them
  assert.doesNotMatch(ledger(dir), /task\.md|discovery\.md/);
  const resolved = await context(dir, ["resolve", "--task", "T-1"]);
  assert.ok(resolved.out.includes("workspace: .ai/workspace/tasks/T-1/task.md\nworkspace: .ai/workspace/tasks/T-1/discovery.md\n"), resolved.out);
  const pending = await context(dir, ["pending", "--task", "T-1"]);
  assert.deepEqual([pending.code, pending.out], [0, ""]);
  // a changed document: owed again, and only it
  fs.appendFileSync(path.join(dir, CHECKOUT), "extra line\n");
  const again = await context(dir, ["guard", "--task", "T-1"]);
  assert.equal(again.code, 1);
  assert.match(again.err, /^context guard: 1 of 4 document\(s\) not acknowledged:\n/);
  assert.match(again.err, new RegExp(`^  ${CHECKOUT.replace(/\./g, "\\.")}`, "m"));
  assert.doesNotMatch(again.err, /GLOSSARY\.md/);
});

test("a workspace that is a link leading out of the repository refuses an acknowledgement and takes no cache", noSymlinks, async (t) => {
  const dir = await project(t);
  always(dir);
  const outside = path.join(path.dirname(dir), `${path.basename(dir)}-outside`);
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.cpSync(path.join(dir, ".ai/workspace/tasks"), outside, { recursive: true });
  fs.rmSync(path.join(dir, ".ai/workspace/tasks"), { recursive: true });
  fs.symlinkSync(fs.realpathSync.native(outside), path.join(dir, ".ai/workspace/tasks"));
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", CHECKOUT]);
  assert.equal(ack.code, 1);
  assert.match(ack.err, /context acknowledge: \.ai\/workspace\/tasks leads to /);
  assert.equal(fs.existsSync(path.join(outside, "T-1/context")), false);
  const resolved = await context(dir, ["--task", "T-1", "--files", "src/a.php"]);
  assert.equal(resolved.code, 0, resolved.err);
  assert.equal(fs.existsSync(path.join(outside, "T-1/context-cache")), false);
});
