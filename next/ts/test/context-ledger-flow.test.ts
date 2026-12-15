// The ledger and the resolution cache of a task, driven by the real `jig task new` in a real repository: the ledger file's
// format and place, the pending-into-acknowledge pipe, a changed document reopening, the cache `guard` shares with `resolve`
// and drops when a selection changes, a planted link that leads the workspace out of the repository, no live task, revoke
// and what a refused batch leaves behind, and whose acknowledgements a passing guard took.
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): guard_reuses_resolves_required_set_unchanged, cache_is_invalidated_*,
// writers_refuse_a_planted_tasks_link, guard_ledger_round_trip, guard_reacknowledges_*, ledger_file_format_and_location,
// workspace_artifacts_never_tracked, guard_and_pending_with_no_live_task, acknowledge_refuses_a_batch_*, acknowledge_revoke_*,
// guard_says_whose_acknowledgements_it_took. Rests on ADR-0015 (the ledger) and ADR-0014 (the context command). The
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

test("guard reads the cache resolve wrote, and the cache is dropped when a document's selection changes or a document is added", async (t) => {
  const dir = await project(t);
  rawDoc(dir, "features/extra.md", "id: feature-extra", "type: feature", "status: active", "paths:", '  - "does/not/exist/**"');
  const first = await context(dir, ["resolve", "--task", "T-1"]);
  assert.equal(first.code, 0, first.err);
  assert.doesNotMatch(first.out, /extra\.md/);
  assert.ok(fs.existsSync(path.join(dir, ".ai/workspace/tasks/T-1/context-cache")));
  // the selection of the document changes: the very next resolve shows it
  always(dir, "features/extra.md", "feature-extra");
  const changed = await context(dir, ["resolve", "--task", "T-1"]);
  assert.ok(changed.out.includes("required:  .ai/knowledge/features/extra.md  (load: always)"), changed.out);
  // guard reports the set the cache holds: four documents, extra among them
  const guard = await context(dir, ["guard", "--task", "T-1"]);
  assert.equal(guard.code, 1);
  assert.match(guard.err, /^context guard: 4 of 4 document\(s\) not acknowledged:\n/);
  assert.match(guard.err, /^ {2}\.ai\/knowledge\/features\/extra\.md/m);
  // a document is added
  always(dir, "features/added.md", "feature-added");
  const added = await context(dir, ["resolve", "--task", "T-1"]);
  assert.ok(added.out.includes("required:  .ai/knowledge/features/added.md  (load: always)"), added.out);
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

test("with no live task (the only one paused), guard says so and pending stays silent", async (t) => {
  const dir = await project(t);
  await ok(dir, ["task", "pause", "T-1", "--reason", "testing"]);
  const guard = await context(dir, ["guard"]);
  assert.deepEqual([guard.code, guard.out], [0, "context guard: no task workspace; nothing tracked\n"]);
  const pending = await context(dir, ["pending"]);
  assert.deepEqual([pending.code, pending.out], [0, ""]);
});

test("a refused batch leaves no temporary file; a revoke drops a line whatever its stage, refuses a stage in either order, and takes a deleted document", async (t) => {
  const dir = await project(t);
  rawDoc(dir, "features/checkout.md", "id: feature-checkout", "type: feature", "status: active", "paths:", '  - "src/**"');
  const refused = await context(dir, ["acknowledge", "--task", "T-1", "--files", `${CHECKOUT},README.md,../x.md,/etc/passwd`]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /context acknowledge: 3 path\(s\) refused; nothing recorded/);
  assert.equal(fs.existsSync(ledgerPath(dir)), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/workspace/tasks/T-1")).filter((f) => f.startsWith("context.tmp.")), []);
  // revoke: the document leaves, the others stay, guard counts one owed
  await ackPending(dir, "--files", "src/a.php");
  assert.equal((await context(dir, ["guard", "--task", "T-1", "--files", "src/a.php"])).code, 0);
  const revoked = await context(dir, ["acknowledge", "--task", "T-1", "--revoke", "--files", `./${CHECKOUT}`]);
  assert.deepEqual([revoked.code, revoked.out], [0, "revoked 1 document(s) for T-1\n"]);
  const owed = await context(dir, ["guard", "--task", "T-1", "--files", "src/a.php"]);
  assert.equal(owed.code, 1);
  assert.match(owed.err, /^context guard: 1 of 4 document\(s\) not acknowledged:\n/);
  // not in the ledger: the whole batch is refused and the ledger is as it was
  const before = ledger(dir);
  const never = await context(dir, ["acknowledge", "--task", "T-1", "--revoke", "--files", `.ai/knowledge/RULES.md,${CHECKOUT}`]);
  assert.equal(never.code, 1);
  assert.match(never.err, new RegExp(`not acknowledged for this task: ${CHECKOUT.replace(/\./g, "\\.")}`));
  assert.equal(ledger(dir), before);
  assert.match(ledger(dir), /\t\.ai\/knowledge\/RULES\.md\t-\n/);
  // a stage given with --revoke is refused, in either order, and the ledger is left as it was
  assert.equal((await context(dir, ["acknowledge", "--task", "T-1", "--stage", "implement", "--files", CHECKOUT])).code, 0);
  const staged = ledger(dir);
  for (const args of [["--revoke", "--stage", "review"], ["--stage", "implement", "--revoke"]]) {
    const r = await context(dir, ["acknowledge", "--task", "T-1", ...args, "--files", CHECKOUT]);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, /context acknowledge: --revoke takes no --stage/);
    assert.equal(ledger(dir), staged);
  }
  // a deleted document is revoked all the same, and the ledger holds no line for it
  const gone = path.join(dir, CHECKOUT);
  fs.rmSync(gone);
  const only = await context(dir, ["acknowledge", "--task", "T-1", "--revoke", "--files", CHECKOUT]);
  assert.equal(only.code, 0, only.err);
  assert.equal(ledger(dir).includes("checkout.md"), false);
});

test("a passing guard says at which stage each acknowledgement was made; acknowledging again replaces the line", async (t) => {
  const dir = await project(t);
  rawDoc(dir, "features/checkout.md", "id: feature-checkout", "type: feature", "status: active", "paths:", '  - "src/**"');
  const globals = ".ai/knowledge/GLOSSARY.md,.ai/knowledge/ARCHITECTURE.md,.ai/knowledge/RULES.md";
  assert.equal((await context(dir, ["acknowledge", "--task", "T-1", "--stage", "implement", "--files", globals])).code, 0);
  // a line from before the stage field: two fields, read as no stage
  fs.appendFileSync(ledgerPath(dir), `${blobHash(dir, CHECKOUT)}\t${CHECKOUT}\n`);
  assert.equal(ledger(dir).split("\n").find((l) => l.includes("RULES.md"))?.split("\t")[2], "implement");
  const guard = await context(dir, ["guard", "--task", "T-1", "--stage", "review", "--files", "src/a.php"]);
  assert.equal(guard.code, 0, guard.err);
  assert.match(guard.out, /^context guard: ok \(4 document\(s\) acknowledged\)\n/);
  assert.ok(guard.out.includes("\n  3 acknowledged at implement\n"), guard.out);
  assert.ok(guard.out.includes("\n  1 acknowledged at no stage\n"), guard.out);
  assert.ok(guard.out.endsWith("\n  none acknowledged at review: this guard passed on acknowledgements made elsewhere\n"), guard.out);
  const again = await context(dir, ["acknowledge", "--task", "T-1", "--stage", "review", "--files", CHECKOUT]);
  assert.deepEqual([again.code, again.out], [0, "acknowledged 1 document(s) for T-1 at review\n"]);
  assert.equal(ledger(dir).split("\n").filter((l) => l.includes("checkout.md")).length, 1);
  const review = await context(dir, ["guard", "--task", "T-1", "--stage", "review", "--files", "src/a.php"]);
  assert.match(review.out, /\n {2}1 acknowledged at review\n/);
  assert.doesNotMatch(review.out, /none acknowledged/);
});
