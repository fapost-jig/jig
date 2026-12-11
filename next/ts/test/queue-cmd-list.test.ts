// Moves the listing and file scenarios of the v0.51.2 tests/queue.t.sh (the listing, the listing as JSON, the file,
// one queue per clone) that queue-read.test.ts and queue-write.test.ts do not pin: the envelope's revision and a read
// that raises none, the order of a task's dependencies in the data, an item as a write answered it, a queue of another
// format refused by `list --json`, the clone's one queue from a worktree and the ignore rule that keeps it out of git.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { write } from "./context-helpers.ts";
import { envelopeRevision } from "./fixture-helpers.ts";
import { repoRoot } from "./helpers.ts";
import { git, jig, ok as jigOk, taskProject } from "./task-helpers.ts";
import { AT, HEAD, dep, envelope, epic, item, items, jigQueue, ok, project, queueExists, queueFile, queueText, rev } from "./queue-cmd-helpers.ts";

test("an empty queue lists as empty and as data under the clone's revision, and a listing writes nothing", async (t) => {
  const dir = project(t, ["a"]);
  assert.equal(await ok(dir, []), "queue: empty\n");
  assert.equal(await ok(dir, ["list"]), "queue: empty\n");
  const base = rev(dir);
  for (const args of [["list"], []]) {
    const { r, env } = await envelope(dir, args);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(env, { schema: 1, revision: base, generated_at: AT, data: { items: [] } });
  }
  assert.equal(queueExists(dir), false);
  // A write raises the revision; the listing that follows reports it and raises none itself.
  await ok(dir, ["set", "a", "--priority", "1"]);
  const after = rev(dir);
  assert.ok(after > base);
  assert.equal((await envelope(dir, ["list"])).env.revision, after);
  assert.equal(rev(dir), after, "a JSON listing raised the revision");
  await ok(dir, []);
  assert.equal(rev(dir), after, "a listing raised the revision");
});

test("list --json orders a task's dependencies by what they wait for and gives an item as a write answers it", async (t) => {
  const dir = project(t, ["a", "b"]);
  epic(dir, "big", "t1", "t2");
  await ok(dir, ["set", "a", "--priority", "1"]);
  await ok(dir, ["set", "epic:big", "--priority", "0"]);
  await ok(dir, ["move", "t2", "--bottom"]);
  await ok(dir, ["move", "t1", "--top"]);
  await ok(dir, ["depend", "b", "--on", "epic:big", "--reason", 'say "why"']);
  await ok(dir, ["depend", "b", "--on", "a", "--reason", "needs the format"]);
  const { r, env } = await envelope(dir, ["list"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(env.revision, rev(dir));
  assert.deepEqual(env.data, {
    items: [
      { ref: "epic:big", kind: "epic", id: "big", level: null, position: 50, priority: 0, depends_on: [] },
      { ref: "task:a", kind: "task", id: "a", level: null, position: 100, priority: 1, depends_on: [] },
      {
        ref: "task:b",
        kind: "task",
        id: "b",
        level: null,
        position: 200,
        priority: null,
        depends_on: [
          { on: "epic:big", reason: 'say "why"' },
          { on: "task:a", reason: "needs the format" },
        ],
      },
      { ref: "task:t1", kind: "task", id: "t1", level: "epic:big", position: 50, priority: null, depends_on: [] },
      { ref: "task:t2", kind: "task", id: "t2", level: "epic:big", position: 100, priority: null, depends_on: [] },
    ],
  });
  // The text of the same queue.
  assert.equal(
    await ok(dir, []),
    ["epic:big  P0", "  task:t1  -", "  task:t2  -", "task:a  P1", "task:b  -", '    waits for epic:big: say "why"', "    waits for task:a: needs the format", ""].join("\n"),
  );
  // One item shape: what the listing prints for an item is what the write that touched it answered.
  const written = await envelope(dir, ["set", "t1", "--priority", "3"]);
  assert.equal(written.r.code, 0, written.r.err);
  const answered = (written.env.data as { item: unknown }).item;
  const listed = (await envelope(dir, ["list"])).env.data as { items: unknown[] };
  assert.ok(listed.items.some((i) => JSON.stringify(i) === JSON.stringify(answered)), JSON.stringify(answered));
});

test("list --json leaves out a line of a kind it does not know, and the data stays one value", async (t) => {
  const dir = project(t, ["a"], '# jig queue 1\nrequest\ttask:a\tpause\tlater "now"\nitem\ttask:a\t-\t100\t-\nfuture\tx\n');
  const r = await jigQueue(dir, ["list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual((JSON.parse(r.out) as { data: unknown }).data, {
    items: [{ ref: "task:a", kind: "task", id: "a", level: null, position: 100, priority: null, depends_on: [] }],
  });
  assert.ok(!r.out.includes("request"));
  assert.ok(!r.out.includes("future"));
});

/** The port names a file in its own spelling on Windows; queue-read.test.ts's twin of this refusal fails there too (task ci-ts-suite). */
const windowsPathSpelling = { skip: process.platform === "win32" ? "the refusal names the queue file in the port's Windows spelling, as queue-read's twin does (task ci-ts-suite)" : false };

test("list --json refuses a queue of another format version, with the code failed", windowsPathSpelling, async (t) => {
  const dir = project(t, ["a"], "# jig queue 2\n" + "item\ttask:a\t-\t100\t-\tnew-field\n");
  const message = `queue: ${queueFile(dir)} is in another format than this jig reads (1); upgrade jig`;
  const { r, env } = await envelope(dir, ["list"]);
  assert.equal(r.code, 1);
  assert.deepEqual(env.error, { code: "failed", message });
  assert.equal(r.err, `jig: error: ${message}\n`);
});

test("a queue file lives in .ai/runtime in its one format, which git does not see", async (t) => {
  const dir = project(t, ["a", "b"]);
  await ok(dir, ["set", "a", "--priority", "2"]);
  await ok(dir, ["depend", "b", "--on", "a", "--reason", "after a"]);
  assert.equal(queueText(dir), HEAD + item("task:a", "-", 100, "2") + item("task:b", "-", 200, "-") + dep("task:b", "task:a", "after a"));
  // The ignore rule is the one every project gets from the template (`jig init` appends it).
  const real = taskProject(t);
  fs.writeFileSync(path.join(real, ".gitignore"), fs.readFileSync(path.join(repoRoot, "templates", "gitignore")));
  write(real, ".ai/runtime/queue", queueText(dir));
  assert.equal(git(real, "status", "--porcelain", "--untracked-files=all", ".ai/runtime"), "");
  assert.equal(git(real, "check-ignore", ".ai/runtime/queue").trim(), ".ai/runtime/queue");
});

test("a write from a worktree lands in the main checkout's queue, and a read there answers with the clone's revision", async (t) => {
  const dir = taskProject(t);
  epic(dir, "big");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "spec");
  const wt = `${dir}.wt`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", "-b", "side", wt);
  assert.equal(await jigOk(wt, ["queue", "set", "epic:big", "--priority", "3"]), "queue: epic:big at 100 on the top level, priority 3\n");
  assert.deepEqual(items(dir), ["epic:big - 100 3"]);
  assert.equal(fs.existsSync(path.join(wt, ".ai/runtime/queue")), false, "the worktree keeps no queue of its own");
  const r = await jig(wt, ["queue", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(envelopeRevision(r.out), String(rev(dir)));
  assert.equal(envelopeRevision(await jigOk(dir, ["task", "list", "--json"])), String(rev(dir)));
  assert.deepEqual((JSON.parse(r.out) as { data: unknown }).data, {
    items: [{ ref: "epic:big", kind: "epic", id: "big", level: null, position: 100, priority: 3, depends_on: [] }],
  });
});

test("a queue write redraws the status page, which shows each task's place in the queue", async (t) => {
  const dir = taskProject(t);
  await jigOk(dir, ["task", "new", "a"]);
  // The redraw is made where the framework's own copy is (`.ai/scripts/jig`).
  write(dir, ".ai/scripts/jig", "#!/bin/sh\n");
  const page = path.join(dir, ".ai/runtime/status.html");
  await jigOk(dir, ["status", "--html"]);
  assert.ok(!fs.readFileSync(page, "utf8").includes("queue=1/1"));
  await jigOk(dir, ["queue", "set", "a", "--priority", "2"]);
  assert.ok(fs.readFileSync(page, "utf8").includes("queue=1/1 priority=2"));
  await jigOk(dir, ["queue", "set", "a", "--priority", "3", "--json"]);
  assert.ok(fs.readFileSync(page, "utf8").includes("queue=1/1 priority=3"));
});
