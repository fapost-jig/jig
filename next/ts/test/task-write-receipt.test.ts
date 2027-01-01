// The three forms that sign a receipt again check with git first and write last: a finding recorded in between refuses them,
// with no finding closed and no receipt signed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { taskReceipt } from "../src/core/task/receipt.ts";
import { writeFile } from "./kit.ts";
import { LEDGER, append, finding, receiptRepo, receiptText } from "./receipt-kit.ts";
import { STATE, addLine, atGit, quiet, text } from "./task-write-kit.ts";

const reviewed = receiptRepo({ reviewed: true, ledger: finding("F1", "P2", "closed", "-", "a") });

const forms: [string, string, string[]][] = [
  ["--fixes F1", finding("F1", "P2", "fixed", "-", "a"), ["--fixes", "F1"]],
  ["--fixes pull-request", finding("F1", "P2", "closed", "-", "a"), ["--fixes", "pull-request"]],
  ["--evidence", finding("F1", "P2", "closed", "-", "a"), []],
];

for (const [name, ledger, args] of forms) {
  test(`task receipt ${name}: a finding recorded while it checked refuses it, and nothing is closed or signed`, async (t) => {
    const dir = await reviewed(t);
    writeFile(dir, LEDGER, ledger);
    if (name === "--fixes pull-request") addLine(dir, STATE, "pr_url: https://github.com/example/example/pull/1\n");
    append(dir, "work.txt", "the fix\n");
    const receipt = receiptText(dir);
    const unseen = finding("F9", "P0", "open", "-", "nobody read this");
    // The third tree written is the signing's own, after the ledger and the receipt were checked.
    const ctx = atGit(dir, "write-tree", () => addLine(dir, LEDGER, unseen), 3);
    await assert.rejects(
      taskReceipt(ctx, ["T-1", ...args, "--evidence", "tests green"], quiet, quiet),
      (e) =>
        e instanceof JigError &&
        e.code === "failed" &&
        e.message === "task receipt: the findings of T-1 changed while they were being checked; nothing was closed and the receipt was not signed. Read them (jig task findings T-1), then run the command again",
    );
    assert.equal(text(dir, LEDGER), ledger + unseen);
    assert.equal(receiptText(dir), receipt);
  });
}
