// Who signed a review receipt, and whether that is where the change was written (`attributeReview`; convention-test-layers, layer 1):
// the decision over transcripts, with no git. What the receipt records and what the gates do with the answer are
// receipt-author-lines.test.ts and receipt-author-gates.test.ts.
// The behaviour rests on adr-20261217-a-receipt-names-the-session-that-signed-it.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { attributeReview } from "../src/core/task/reviewer.ts";
import type { Reviewer } from "../src/core/task/reviewer.ts";
import { SESSION, SIGN, SIGNED, agent, bash, edit, result, subagent, use } from "./author-kit.ts";
import { tmpDir } from "./helpers.ts";
import { configDir, iso, writeMain } from "./metrics-helpers.ts";
import type { Transcripts } from "./metrics-helpers.ts";

const AUTHOR = { known: true, author: true, where: "main thread" };
const REVIEWER = { known: true, author: false, where: "subagent jig-reviewer (agent-r1)" };
const NO_SIGNER = { known: false, why: "no transcript of the session holds the signing command" };
/** What a signing command prints of the receipt: its `signed_at` line among the others. */
const PRINTED = `stage: review\nreview_session: claude-code ${SESSION}\nsigned_at: ${iso(SIGNED)}\ncontext_doc: x\n`;

interface World {
  /** The task's own change is `work.txt`, in this checkout. */
  readonly dir: string;
  readonly work: string;
  readonly tr: Transcripts;
  who(signedAt?: string): Reviewer;
}

function world(t: { after(fn: () => void): void }): World {
  const dir = tmpDir(t);
  const tr = configDir(tmpDir(t));
  const q = { task: "T-1", session: `claude-code ${SESSION}`, createdDay: "2026-11-27", dir, files: ["work.txt"] };
  return { dir, work: path.join(dir, "work.txt"), tr, who: (signedAt = iso(SIGNED)) => attributeReview({ env: { CLAUDE_CONFIG_DIR: tr.config } }, { ...q, signedAt }) };
}

test("any editing tool on a file of the change, and the implement stage, mark an author; a file outside the change does not", (t) => {
  const w = world(t);
  const signedAfter = (first: string): Reviewer => {
    writeMain(w.tr, [first, bash(SIGNED - 2, "tu-2", SIGN)]);
    return w.who();
  };
  for (const tool of ["Edit", "Write", "MultiEdit"]) assert.deepEqual(signedAfter(edit(10, "tu-1", w.work, tool)), AUTHOR, tool);
  assert.deepEqual(signedAfter(use(10, "tu-1", "NotebookEdit", { notebook_path: w.work })), AUTHOR);
  assert.deepEqual(signedAfter(bash(10, "tu-1", ".ai/scripts/jig task autopilot T-1 stage implement start")), AUTHOR);
  // A file the task did not change, and one of the same name in another checkout.
  assert.deepEqual(signedAfter(edit(10, "tu-1", path.join(w.dir, "unrelated.txt"))), { ...AUTHOR, author: false });
  assert.deepEqual(signedAfter(edit(10, "tu-1", path.join(tmpDir(t), "work.txt"))), { ...AUTHOR, author: false });
});

test("a subagent that only signed is no author after the main thread edited; one that edited is, and so is the coordinator that started it", (t) => {
  const reader = world(t);
  writeMain(reader.tr, [edit(10, "tu-1", reader.work), agent(100, "tu-agent")]);
  subagent(reader.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", SIGN)]);
  assert.deepEqual(reader.who(), REVIEWER);

  const coordinator = world(t);
  writeMain(coordinator.tr, [agent(5, "tu-agent"), bash(SIGNED - 2, "tu-2", SIGN)]);
  subagent(coordinator.tr, "i1", "tu-agent", "general-purpose", [edit(10, "tu-1", coordinator.work)]);
  assert.deepEqual(coordinator.who(), AUTHOR);

  const own = world(t);
  writeMain(own.tr, [agent(5, "tu-agent")]);
  subagent(own.tr, "i1", "tu-agent", "general-purpose", [edit(10, "tu-1", own.work), bash(SIGNED - 2, "tu-2", SIGN)]);
  assert.deepEqual(own.who(), { known: true, author: true, where: "subagent general-purpose (agent-i1)" });
});

test("a writing subagent whose parent cannot be found makes the answer not known, not 'not the author'", (t) => {
  const w = world(t);
  writeMain(w.tr, [agent(100, "tu-agent")]);
  subagent(w.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", SIGN)]);
  // The implementer was started by a tool call that is in no transcript.
  subagent(w.tr, "i1", "tu-nowhere", "general-purpose", [edit(10, "tu-1", w.work)]);
  assert.deepEqual(w.who(), { known: false, why: "a writing subagent's parent cannot be found" });
});

test("the signer is the latest signing command near the receipt's moment: not one long after it, not one long before it", (t) => {
  const w = world(t);
  // The main thread edited, and signed again an hour after this receipt was written.
  writeMain(w.tr, [edit(10, "tu-1", w.work), agent(100, "tu-agent"), bash(SIGNED + 3600, "tu-3", SIGN)]);
  subagent(w.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 1, "tu-2", SIGN)]);
  assert.deepEqual(w.who(), REVIEWER);

  const early = world(t);
  writeMain(early.tr, [edit(10, "tu-1", early.work), bash(SIGNED - 200, "tu-2", SIGN)]);
  assert.deepEqual(early.who(), NO_SIGNER);
});

test("a newer signature is never read as an older one: the author signing again with the id quoted is the author's, a person's own command is not known", (t) => {
  const again = world(t);
  writeMain(again.tr, [edit(10, "tu-1", again.work), agent(100, "tu-agent"), bash(898, "tu-3", 'cd /work && .ai/scripts/jig task receipt "T-1" --stage review')]);
  subagent(again.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", SIGN)]);
  assert.deepEqual(again.who(iso(900)), AUTHOR);

  // The author signed at first; a person signs later from the session's terminal: not a tool call, so in no transcript.
  const person = world(t);
  writeMain(person.tr, [edit(10, "tu-1", person.work), bash(SIGNED - 2, "tu-2", SIGN)]);
  assert.deepEqual(person.who(iso(900)), NO_SIGNER);
});

test("the transcript whose signing call printed the receipt is the signer, even when another ran a matching command later in the window", (t) => {
  for (const asArray of [false, true]) {
    const w = world(t);
    // The author's own command a moment later (a re-run piped away); the reviewer's output holds the receipt it printed.
    writeMain(w.tr, [edit(10, "tu-1", w.work), agent(100, "tu-agent"), bash(SIGNED + 3, "tu-3", `${SIGN} | tail -1`)]);
    subagent(w.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 10, "tu-2", SIGN), result(SIGNED + 1, "tu-2", PRINTED, asArray)]);
    assert.deepEqual(w.who(), REVIEWER, `asArray ${asArray}`);
  }
  // Two transcripts print the line for signing calls: the later call is the signer.
  const both = world(t);
  writeMain(both.tr, [edit(10, "tu-1", both.work), agent(100, "tu-agent"), bash(SIGNED - 30, "tu-m", SIGN), result(SIGNED - 29, "tu-m", PRINTED)]);
  subagent(both.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", SIGN), result(SIGNED - 1, "tu-2", PRINTED)]);
  assert.deepEqual(both.who(), REVIEWER);
});

test("a printed signed_at line of a call that did not sign names no signer: the author's --fixes, a cat of the receipt", (t) => {
  // The reviewer's own output is cut by tail in both.
  const fixes = world(t);
  writeMain(fixes.tr, [edit(10, "tu-1", fixes.work), agent(100, "tu-agent"), bash(900, "tu-4", ".ai/scripts/jig task receipt T-1 --fixes F1 --evidence green"), result(901, "tu-4", PRINTED)]);
  subagent(fixes.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", `${SIGN} | tail -3`), result(SIGNED - 1, "tu-2", "context_doc: x\ncontext_doc: y")]);
  assert.deepEqual(fixes.who(), REVIEWER);

  const cat = world(t);
  writeMain(cat.tr, [edit(10, "tu-1", cat.work), agent(100, "tu-agent"), bash(SIGNED + 50, "tu-cat", "cat .ai/workspace/tasks/T-1/receipt"), result(SIGNED + 51, "tu-cat", PRINTED)]);
  subagent(cat.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", `${SIGN} | tail -1`)]);
  assert.deepEqual(cat.who(), REVIEWER);
});

test("a command that signs again over a fix is no signing command, whatever has a --stage after it in the same call", (t) => {
  for (const flags of ["--fixes F1 --evidence green", "--evidence green"]) {
    const w = world(t);
    writeMain(w.tr, [edit(10, "tu-1", w.work), agent(100, "tu-agent"), bash(SIGNED + 2, "tu-3", `.ai/scripts/jig task receipt T-1 ${flags} && .ai/scripts/jig context guard --task T-1 --stage implement`)]);
    subagent(w.tr, "r1", "tu-agent", "jig-reviewer", [bash(SIGNED - 2, "tu-2", SIGN)]);
    assert.deepEqual(w.who(), REVIEWER, flags);
  }
});

test("without the session's transcripts, or without a signing command in them, the signer is not known, and says why", (t) => {
  const w = world(t);
  assert.deepEqual(w.who(), { known: false, why: `no transcripts of session ${SESSION}` });
  writeMain(w.tr, [edit(10, "tu-1", w.work), bash(20, "tu-2", "git status")]);
  assert.deepEqual(w.who(), NO_SIGNER);
});
