// What the gates and `--check` do with who signed the review receipt, through the core (convention-test-layers, layer 2): the
// author's own review is refused, a reader's passes and is named, and a stale receipt is stale first. Who the signer is, is decided
// in receipt-author.test.ts; a signer nobody can know is receipt-author-unknown.test.ts. The knowledge decision asks the same gate
// (receipt-gates.test.ts).

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { SIGN, SIGNED, agent, bash, byAuthor, checked, edit, signedTask, subagent } from "./author-kit.ts";
import { writeFile } from "./kit.ts";
import { writeMain } from "./metrics-helpers.ts";
import { DAY, setTask } from "./receipt-kit.ts";

test("a receipt signed where the change was written is refused by --check and by status ready", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  byAuthor(tr, work);
  assert.deepEqual(await checked(dir, o), [1, `receipt: author's review (signed where the change was written, reviewed ${DAY})\n`]);
  assert.match(
    await setTask(dir, "status", "ready", o),
    /review is the author's: .*main thread of session sess-1.*jig-reviewer.*jig task receipt T-1 --stage review; where no subagent can start, a person signs it from their own terminal$/,
  );
});

test("a reader's receipt passes and --check names the reader, who may have edited files outside the task's change", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent")]);
  subagent(tr, "r1", "tu-agent", "jig-reviewer", [edit(110, "tu-3", path.join(dir, "AGENTS.md")), bash(SIGNED - 2, "tu-2", SIGN)]);
  assert.deepEqual(await checked(dir, o), [0, "receipt: current\nreviewer: subagent jig-reviewer (agent-r1), not the author\n"]);
  assert.equal(await setTask(dir, "status", "ready", o), "");
});

test("a stale receipt is reported stale before anything about its author", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  byAuthor(tr, work);
  writeFile(dir, "work.txt", "changed after the review\n");
  assert.deepEqual(await checked(dir, o), [1, `receipt: stale (diff, reviewed ${DAY})\n`]);
  assert.match(await setTask(dir, "status", "ready", o), /review is stale:/);
});
