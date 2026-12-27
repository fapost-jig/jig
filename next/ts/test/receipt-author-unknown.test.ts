// A review receipt whose signer cannot be known passes, and the status page never asks, through the core (convention-test-layers,
// layer 2). What cannot be known from the transcripts themselves is receipt-author.test.ts; the gates are receipt-author-gates.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { statusPage } from "../src/core/status/status.ts";
import { byAuthor, checked, signedTask } from "./author-kit.ts";
import { readFile, writeFile } from "./kit.ts";
import { RECEIPT, receipt, receiptText, runCtx, setTask } from "./receipt-kit.ts";

const STATE = ".ai/workspace/tasks/T-1/state";

test("a receipt that names no session, or has neither line, passes as not known", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  byAuthor(tr, work);
  const unknown = [0, "receipt: current\nreviewer: not known (the receipt names no session)\n"];
  const text = receiptText(dir);
  writeFile(dir, RECEIPT, text.replace(/^review_session:.*$/m, "review_session: -"));
  assert.deepEqual(await checked(dir, o), unknown);
  writeFile(dir, RECEIPT, text.replace(/^review_session:.*\n/m, "").replace(/^signed_at:.*\n/m, ""));
  assert.deepEqual(await checked(dir, o), unknown);
});

test("a review in another runtime's process is not known, from the task's own setting and, where it froze none, the clone's", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  // The coordinator edited and signs for the other runtime: only the person's setting says who reviewed.
  byAuthor(tr, work);
  const codex = [0, "receipt: current\nreviewer: not known (the review runs in codex's own process, entered by the coordinator)\n"];
  const unset = readFile(dir, STATE).split("\n").filter((l) => !l.startsWith("executor_") && l !== "").join("\n");
  const runtime = (value: string): void => writeFile(dir, STATE, `${unset}\nexecutor_review_runtime: ${value}\n`);
  runtime("codex");
  assert.deepEqual(await checked(dir, o), codex);
  runtime("claude");
  assert.equal((await checked(dir, o))[0], 1);
  writeFile(dir, STATE, `${unset}\n`);
  writeFile(dir, ".ai/config.local.yaml", "executor.review_runtime: codex\n");
  // The gate asks the same question: under the runtime of the review before this one it would refuse.
  assert.equal(await setTask(dir, "status", "ready", o), "");
});

test("--since-review asks about the change alone: on the reviewed tree it answers, whoever signed", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  byAuthor(tr, work);
  const since = await receipt(dir, ["T-1", "--since-review"], o);
  assert.deepEqual([since.code, since.out], [0, "re-review: none — the receipt is current\n"]);
});

test("the status page reads no transcript: a receipt it can compare whole is current, whoever signed", async (t) => {
  const { dir, work, tr, o } = await signedTask(t);
  byAuthor(tr, work);
  // A receipt from before the diff line: the page has nothing it leaves out of the comparison.
  writeFile(dir, RECEIPT, receiptText(dir).replace(/^diff:.*\n/m, ""));
  await statusPage(runCtx(dir, o), "html", () => undefined);
  const page = readFile(dir, ".ai/runtime/status.html");
  assert.ok(page.includes('<span class="badge ok">current</span>'), "the receipt cell is the single cheap line");
  assert.ok(!page.includes("reviewer:") && !page.includes("author's review"), "the page names no reviewer");
});
