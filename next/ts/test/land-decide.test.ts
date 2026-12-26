// What `jig task land` decides on data (convention-test-layers, layer 1): the verdict of the approval gate for every review
// setting and answer of the forge, the arguments the command refuses, what a person's landing answers once it has run, the
// code of a refusal by its words, how a refused push is read, and the sentence about a pull request into another branch.
// No process, no repository. Moved from task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { approvalVerdict, humanAnswer, landArgs, landRefusalCode, otherBranchText, pushKind } from "../src/core/task/land.ts";

const PR = "https://github.com/example/example/pull/99";

/** The verdict of a pull request nobody has looked at, under `review`, as `who` asked it; the flags are false unless given. */
function verdict(review: string, state: string, o: { pending?: string[]; without?: boolean; byHuman?: boolean; nobodyAnswers?: boolean } = {}): ReturnType<typeof approvalVerdict> {
  return approvalVerdict({
    who: "task land",
    id: "T-1",
    pr: PR,
    review,
    approval: review === "none" ? undefined : { state, pending: o.pending ?? [] },
    without: o.without ?? false,
    byHuman: o.byHuman ?? false,
    nobodyAnswers: o.nobodyAnswers ?? false,
  });
}

test("an approved pull request lands, whoever asks and whatever the person's word", () => {
  for (const review of ["ask", "require"]) {
    for (const byHuman of [false, true]) {
      assert.deepEqual(verdict(review, "approved", { byHuman, nobodyAnswers: !byHuman }), { land: true, line: "", rc: 0, code: "", without: "", keepWord: false });
    }
  }
});

test("git.staging_review none lands without an approval and says so for the comment", () => {
  assert.deepEqual(verdict("none", "none"), {
    land: true,
    line: `task land: landing ${PR} without an approval: git.staging_review is none\n`,
    rc: 0,
    code: "",
    without: "git.staging_review is none",
    keepWord: false,
  });
});

test("an agent asks the person when nobody approved: exit 3, no code, and the way to land without review", () => {
  for (const [state, why] of [["none", "no review"], ["changes", "changes requested"], ["unknown", "the forge cannot say"], ["waiting", "waiting for more approvals"]] as const) {
    const v = verdict("ask", state);
    assert.equal(v.land, false);
    assert.equal(v.rc, 3, state);
    assert.equal(v.code, "");
    assert.equal(
      v.line,
      `task land: ${PR} is not approved (${why}). Ask the person: land without review — jig task land T-1 --without-review — or wait for review (the pull request stays open)\n`,
    );
  }
  assert.match(verdict("ask", "waiting", { pending: ["alice", "bob"] }).line, /is not approved \(waiting for alice, bob\)\. Ask the person/);
});

test("under require the pull request waits for an approval, an unattended run or not", () => {
  for (const nobodyAnswers of [false, true]) {
    const v = verdict("require", "none", { nobodyAnswers });
    assert.deepEqual(v, { land: false, line: `not landed: ${PR} is not approved (no review) and git.staging_review is require; T-1 waits for review\n`, rc: 0, code: "not-approved", without: "", keepWord: false });
  }
});

test("where nobody answers an unapproved pull request waits for review, rc 0 and the code not-approved", () => {
  const v = verdict("ask", "none", { nobodyAnswers: true });
  assert.deepEqual(v, { land: false, line: `not landed: ${PR} is not approved (no review) and an unattended run waits; T-1 waits for review\n`, rc: 0, code: "not-approved", without: "", keepWord: false });
});

test("a person's landing of an unapproved pull request is refused, a changes request included, and is told how to go on", () => {
  assert.deepEqual(verdict("ask", "none", { byHuman: true }), {
    land: false,
    line: `not landed: ${PR} is not approved (no review); land it without review, or wait for review\n`,
    rc: 0,
    code: "not-approved",
    without: "",
    keepWord: false,
  });
  assert.match(verdict("ask", "changes", { byHuman: true }).line, /is not approved \(changes requested\); land it without review/);
  // Nobody answers, but a person is somebody: the unattended run does not decide for them.
  assert.match(verdict("ask", "none", { byHuman: true, nobodyAnswers: false }).line, /land it without review, or wait for review/);
});

test("the person's word lands without review at the person's word; only an agent's landing keeps it for the conflict stop", () => {
  const agent = verdict("ask", "none", { without: true });
  assert.deepEqual(agent, {
    land: true,
    line: `task land: landing ${PR} without an approval (no review), at the person's word (--without-review)\n`,
    rc: 0,
    code: "",
    without: "at the person's word",
    keepWord: true,
  });
  const human = verdict("ask", "changes", { without: true, byHuman: true });
  assert.equal(human.land, true);
  assert.equal(human.keepWord, false, "a person's landing has no conflict stop to keep it for");
  assert.match(human.line, /without an approval \(changes requested\), at the person's word/);
  // Nobody answers in the run, yet the word counts: the gates decided who may give it.
  assert.equal(verdict("ask", "none", { without: true, nobodyAnswers: true }).land, true);
});

test("a pull request waiting for named people says whom", () => {
  assert.match(verdict("require", "waiting", { pending: ["alice"] }).line, /is not approved \(waiting for alice\) and git\.staging_review is require/);
});

// --- the arguments ----------------------------------------------------------------------------------------------------

/** The refusal `landArgs` makes of `args`: its code and message. */
function usage(args: string[], asJson = false): { code: string; message: string } {
  try {
    landArgs(args, asJson);
  } catch (e) {
    if (e instanceof JigError) return { code: e.code as string, message: e.message };
    throw e;
  }
  return assert.fail(`expected a refusal of ${args.join(" ")}`);
}

test("landArgs reads the id and each option", () => {
  assert.deepEqual(landArgs(["T-1"], false), { id: "T-1", without: false, resolved: false, abort: false, note: "", asked: "", human: false, rev: "", revGiven: false });
  assert.deepEqual(landArgs(["T-1", "--without-review"], false), { id: "T-1", without: true, resolved: false, abort: false, note: "", asked: "", human: false, rev: "", revGiven: false });
  assert.deepEqual(landArgs(["T-1", "--resolved", "--note-file", "n.md"], false), { id: "T-1", without: false, resolved: true, abort: false, note: "n.md", asked: "", human: false, rev: "", revGiven: false });
  assert.equal(landArgs(["T-1", "--abort"], false).abort, true);
  assert.deepEqual(landArgs(["T-1", "--by", "human", "--without-review", "--revision", "12", "--json"], true), {
    id: "T-1",
    without: true,
    resolved: false,
    abort: false,
    note: "",
    asked: "",
    human: true,
    rev: "12",
    revGiven: true,
  });
});

test("landArgs refuses with usage: no id, an unknown word, a missing value, who is not human", () => {
  assert.equal(usage([]).code, "usage");
  assert.match(usage([]).message, /usage: jig task land/);
  assert.deepEqual(usage(["T-1", "--bogus"]), { code: "usage", message: "task land: unknown argument: --bogus" });
  assert.deepEqual(usage(["T-1", "--note-file"]), { code: "usage", message: "task land: --note-file requires a value" });
  assert.deepEqual(usage(["T-1", "--by", "bob"], true), { code: "usage", message: "task land: --by takes human, not bob" });
});

test("landArgs holds --json and --revision to a person's landing, and a person's landing to no resolving", () => {
  const wants = "task land: --json and --revision are for a person's landing: add --by human";
  assert.deepEqual(usage(["T-1"], true), { code: "usage", message: wants });
  assert.deepEqual(usage(["T-1", "--revision", "3"]), { code: "usage", message: wants });
  const resolves = "task land: --by human does not resolve a conflict: --resolved and --note-file are the agent's";
  assert.deepEqual(usage(["T-1", "--by", "human", "--resolved", "--note-file", "msg.txt"]), { code: "usage", message: resolves });
  assert.deepEqual(usage(["T-1", "--by", "human", "--note-file", "msg.txt"]), { code: "usage", message: resolves });
  assert.deepEqual(usage(["T-1", "--by", "human", "--abort"], true), { code: "usage", message: "task land: --abort has no JSON form" });
});

test("landArgs reads the person's words, one line of them, and only for an agent's landing", () => {
  assert.equal(landArgs(["T-1", "--asked", "land it"], false).asked, "land it");
  assert.equal(landArgs(["T-1", "--resolved", "--note-file", "n.md", "--asked", "yes"], false).asked, "yes");
  assert.deepEqual(usage(["T-1", "--asked"]), { code: "usage", message: "task land: --asked requires a value" });
  for (const empty of ["", "  "]) assert.deepEqual(usage(["T-1", "--asked", empty]), { code: "usage", message: "task land: --asked must not be empty: the person's words, as they said them" });
  for (const two of ["land it\nnow", "land\tit", "land it\r"]) assert.deepEqual(usage(["T-1", "--asked", two]), { code: "usage", message: "task land: --asked must be a single line with no tab" });
  assert.deepEqual(usage(["T-1", "--by", "human", "--asked", "land it"]), { code: "usage", message: "task land: --asked is the agent's: a person who lands it themselves needs only --by human" });
  assert.deepEqual(usage(["T-1", "--abort", "--asked", "land it"]), { code: "usage", message: "task land: --asked does not go with --abort" });
});

test("landArgs refuses an empty or a malformed revision", () => {
  assert.deepEqual(usage(["T-1", "--by", "human", "--revision", ""], true), { code: "usage", message: "task land: --revision is empty" });
  assert.deepEqual(usage(["T-1", "--by", "human", "--revision", "x"], true), { code: "usage", message: "task land: --revision is not a revision: x" });
});

// --- what a person's landing answers -----------------------------------------------------------------------------------

test("a landing that happened answers with the word it landed by: none, the person's, or the reason quoted", () => {
  assert.deepEqual(humanAnswer("T-1", { outcome: "landed", code: "", without: "" }, ""), { withoutReview: "null" });
  assert.deepEqual(humanAnswer("T-1", { outcome: "landed", code: "", without: "at the person's word" }, ""), { withoutReview: '"person"' });
  assert.deepEqual(humanAnswer("T-1", { outcome: "landed", code: "", without: "git.staging_review is none" }, ""), { withoutReview: '"git.staging_review is none"' });
  assert.deepEqual(humanAnswer("T-1", { outcome: "already-landed", code: "", without: "" }, ""), { withoutReview: "null" });
});

test("a landing that did not happen is a refusal: coded when the landing named a code, plain when it did not", () => {
  const coded = humanAnswer("T-1", { outcome: "", code: "ci-pending", without: "" }, "not landed: CI is still running\nmore\n");
  assert.ok(coded instanceof JigError);
  assert.equal(coded.code, "ci-pending");
  assert.equal(coded.message, "task land: CI is still running");

  const plain = humanAnswer("T-1", { outcome: "", code: "", without: "" }, "not landed: a check failed\n");
  assert.ok(plain instanceof JigError);
  assert.equal(plain.code, "failed");
  assert.equal(plain.message, "task land: T-1 was not landed: a check failed");

  // No `not landed:` line: the first line it said is the reason; nothing said, no reason.
  assert.equal((humanAnswer("T-1", { outcome: "", code: "conflict", without: "" }, "something else\n") as JigError).message, "task land: something else");
  assert.equal((humanAnswer("T-1", { outcome: "", code: "", without: "" }, "") as JigError).message, "task land: T-1 was not landed: no reason given");
  // A code the failure codes do not know reads as `failed`.
  assert.equal((humanAnswer("T-1", { outcome: "", code: "no-such-code", without: "" }, "not landed: x\n") as JigError).code, "failed");
});

// --- the code of a refusal ---------------------------------------------------------------------------------------------

test("a refusal's words give its code, and a reworded guard fails here", () => {
  const code = landRefusalCode;
  assert.equal(code("task land: T-1 is not on the staging flow (git.flow: direct); a task in this project lands with jig task ship"), "wrong-flow");
  assert.equal(code("task land: T-1 is cut from epic/x, not main; the staging flow does not apply to it"), "wrong-flow");
  assert.equal(code("task land: git.staging_land is external, so CI lands task/T-1 on staging; Jig merges nothing there"), "wrong-flow");
  assert.equal(code("task land: pull/9 goes into main, not staging; landing is for a pull request into the staging branch"), "wrong-flow");
  assert.equal(code("task land: T-1 has no pull request into staging; run jig task ship T-1 first"), "no-pull-request");
  assert.equal(code("task land: https://x/pull/9 is closed; ship T-1 again to open a new pull request into staging"), "pull-request-closed");
  assert.equal(code("task land: T-1 runs on autopilot; the agent is on it, wait for it to stop"), "autopilot-running");
  assert.equal(code("task land: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z and lands the pull request itself"), "ship-running");
  assert.equal(code("anything else"), "not-ready");
});

test("otherBranchText names where the pull request goes, and how to merge it when that is the base", () => {
  assert.equal(
    otherBranchText("task land", "T-1", PR, "epic/x", "staging", "main"),
    `task land: ${PR} goes into epic/x, not staging; landing is for a pull request into the staging branch`,
  );
  assert.equal(
    otherBranchText("task ship", "T-1", PR, "main", "staging", "main"),
    `task ship: ${PR} goes into main, not staging; landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human`,
  );
});

// --- a refused push ------------------------------------------------------------------------------------------------------

test("a push origin moved past is stale and is tried again; every other refusal is final", () => {
  assert.equal(pushKind("! [rejected]        abc -> staging (fetch first)\nerror: failed to push"), "stale");
  assert.equal(pushKind("! [rejected]        abc -> staging (non-fast-forward)"), "stale");
  assert.equal(pushKind("! [rejected] abc -> staging (stale info)"), "stale");
  assert.equal(pushKind("stale info"), "stale");
  assert.equal(pushKind("! [remote rejected] abc -> staging (pre-receive hook declined)"), "refused");
  assert.equal(pushKind("remote: protected branch: staging"), "refused");
  assert.equal(pushKind("! [rejected] abc -> staging (fetch first)\nremote: protected branch hook declined"), "refused", "a protected branch is no race, though it names a rejection");
  assert.equal(pushKind("hook declined"), "refused");
  assert.equal(pushKind("fatal: could not read from remote repository"), "refused");
  assert.equal(pushKind(""), "refused");
});
