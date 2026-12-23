// The person's word across a conflict (convention-test-layers, layer 2): a landing at the person's word that stops for the
// agent keeps the word, `--resolved` does not ask again, the pull request is told it landed at the person's word, and the word
// goes with the landing. The clone is unattended, with no run of the task's own, which takes the person's word. Both commands
// are whole: `taskLand` as the agent runs it, the second with the note file. Moved from task-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { PR, conflicting, landBase, landCall, localSet, resolve, wordFile } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";

const base = landBase("conflict");

test("the person's word stands across the conflict: --resolved does not ask again, and the word goes with the landing", async (t) => {
  const dir = await base(t);
  localSet(dir, "autopilot.unattended", "true");
  const stub = conflicting(dir);
  stub.review = "|";
  let r = await landCall(dir, ["T-1", "--without-review"], { stub });
  assert.equal(r.answer?.rc, 5, r.out + r.err);
  assert.ok(fs.existsSync(wordFile(dir)), "the stop keeps the word for the resolution");
  assert.equal(stub.mergeArgv, undefined);
  const note = resolve(dir);

  r = await landCall(dir, ["T-1", "--resolved", "--note-file", note], { stub });
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  lacks(r.out + r.err, "Ask the person");
  has(r.out, `landed ${PR} on staging by a direct merge`);
  has(stub.commentBody ?? "", "Landed without an approval, at the person's word.");
  assert.ok(!fs.existsSync(wordFile(dir)));
});
