// `jig task receipt <id> --fixes pull-request --evidence <text>`: the author signs the receipt again over the small fixes a colleague
// asked for on the pull request, and the gates name that step only where the command would accept it (convention-test-layers, layers 1
// and 2). The limits rest on the amendment of 2026-12-25 to adr-20261019-a-re-review-reads-what-changed-since-review.

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipGates } from "../src/core/task/actions.ts";
import { fixesRefusal } from "../src/core/task/receipt.ts";
import { coreCtx, readFile, writeFile } from "./kit.ts";
import { DAY, RECEIPT, append, baseMoves, check, receipt, receiptKey, receiptRepo, receiptText, setTask } from "./receipt-kit.ts";

const URL = "https://github.com/acme/app/pull/7";
const STATE = ".ai/workspace/tasks/T-1/state";
const LEDGER = ".ai/workspace/tasks/T-1/findings";
const finding = (id: string, severity: string, status: string): string => `${id}\t${severity}\t${status}\twork.txt:1\tsomething\t${DAY}\t\n`;
const refusal = (changed: string[], ledger = "", ids = ["pull-request"], url = URL): string => fixesRefusal(changed, ledger, ids, "tests green", url);

test("the small fixes of a pull request are signed over a moved change alone, and a P2 or P3 in the ledger does not stop it", () => {
  assert.equal(refusal(["diff"]), "");
  assert.equal(refusal(["diff"], finding("F1", "P1", "closed") + finding("F2", "P3", "deferred")), "");
});

test("an unresolved P0 or P1, or moved knowledge or design, needs a re-review", () => {
  for (const status of ["open", "fixed"]) {
    assert.equal(
      refusal(["diff"], finding("F1", "P1", status)),
      "task receipt: --fixes is refused while a P0 or P1 is unresolved (F1); a fix of one is closed by a re-review",
    );
  }
  for (const part of ["context", "design"]) {
    assert.equal(refusal(["diff", part]), `task receipt: --fixes cannot sign a receipt stale in ${part}; that needs a re-review`);
  }
});

test("a ledger that moved since the review is refused, so an author who closed their own P1 cannot sign over it", () => {
  assert.equal(
    refusal(["diff", "findings"], finding("F1", "P1", "closed")),
    "task receipt: --fixes pull-request cannot sign over a ledger that changed since the review; that needs a re-review",
  );
});

test("pull-request stands alone, and needs a pull request jig task ship recorded", () => {
  assert.equal(refusal(["diff"], finding("F1", "P2", "fixed"), ["F1", "pull-request"]), "task receipt: --fixes pull-request takes no finding beside it");
  assert.equal(
    refusal(["diff"], "", ["pull-request"], ""),
    "task receipt: --fixes pull-request needs a pull request recorded by jig task ship, and the task has none; that needs a re-review",
  );
});

const reviewed = receiptRepo({ reviewed: true, convention: true });
/** A reviewed task whose ship recorded its pull request, with the ledger the review left. */
async function shipped(t: Parameters<typeof reviewed>[0], url = URL): Promise<string> {
  const dir = await reviewed(t);
  if (url !== "") append(dir, STATE, `pr_url: ${url}\n`);
  return dir;
}
const STEP =
  '; or, only when every edit since then is a small fix a colleague asked for on the pull request (a few lines, no new behaviour): jig task receipt T-1 --fixes pull-request --evidence "<what ran green>"';

test("one command refreshes the receipt after the fixes, names their source and keeps the review and the ledger", async (t) => {
  const dir = await shipped(t);
  const signed = [receiptKey(dir, "review_session"), receiptKey(dir, "signed_at")];
  append(dir, "work.txt", "renamed as asked\n");
  assert.equal((await check(dir)).code, 1);
  const r = await receipt(dir, ["T-1", "--fixes", "pull-request", "--evidence", "work tests green"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, receiptText(dir));
  assert.match(receiptText(dir), new RegExp(`^fixes: pull-request\\npull_request: ${URL}\\nevidence: work tests green$`, "m"));
  assert.deepEqual([receiptKey(dir, "review_session"), receiptKey(dir, "signed_at")], signed);
  assert.throws(() => readFile(dir, LEDGER), /ENOENT/);
  assert.equal((await check(dir)).out, "receipt: current");
});

test("the refusal of a stale receipt names the short step after the re-review, and the refused command writes nothing", async (t) => {
  const dir = await shipped(t);
  append(dir, "work.txt", "renamed as asked\n");
  const why = await setTask(dir, "status", "ready");
  assert.equal(
    why,
    `task set: review is stale: code changed since review on ${DAY} (diff; diff: the task's own change); re-review and run: jig task receipt T-1 --stage review${STEP}`,
  );
  writeFile(dir, LEDGER, finding("F1", "P1", "closed"));
  const before = readFile(dir, RECEIPT);
  const r = await receipt(dir, ["T-1", "--fixes", "pull-request", "--evidence", "work tests green"]);
  assert.match(r.refused ?? "", /cannot sign over a ledger that changed/);
  assert.equal(readFile(dir, RECEIPT), before);
  assert.doesNotMatch(await shipGates(coreCtx(dir), "T-1"), /--fixes pull-request/);
});

test("the refusal names no short step without a recorded pull request, or when the knowledge moved", async (t) => {
  const none = await shipped(t, "");
  append(none, "work.txt", "renamed as asked\n");
  const plain = await setTask(none, "status", "ready");
  assert.match(plain, /re-review and run: jig task receipt T-1 --stage review$/);
  const dir = await shipped(t);
  baseMoves(dir, () => append(dir, ".ai/knowledge/rule-work.md", "v2\n"));
  const moved = await setTask(dir, "status", "ready");
  assert.match(moved, /context.*re-review and run: jig task receipt T-1 --stage review$/);
});
