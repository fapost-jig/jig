// What `jig task land` sends to the forge (convention-test-layers, layer 2): `Landing.approvalGate` and `Landing.send` on a
// shipped project when the pull request merges cleanly, with the forge's answers a field of the fake. The merge with a merge
// commit, the line, the forge cache and the comment with the person's word, a draft or a mergeability the forge cannot say, the
// pull request a person lands (CI looked at once, a stale revision, a refused merge), and GitLab's reading. Moved from
// task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { revisionRead } from "../src/core/storage/revision.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { MR, PR, SENDS, cacheRows, configSet, facts, landBase, landRun, localSet, refusal, rewriteState, shippedHead, stateOf, wordFile } from "./land-kit.ts";
import type { LandRun } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import type { Landing } from "../src/core/task/land.ts";
import type { LandFacts } from "../src/core/task/land.ts";

const base = landBase("shipped");
const LANDED = `landed ${PR} on staging (merged on the forge)`;

/** The landing as the phases after the gates see it: review, then send, the way `Landing.land` goes on. */
async function sendIt(dir: string, o: { stub?: Stub; who?: string; byHuman?: boolean; expected?: string; f?: Partial<LandFacts>; ci?: string } = {}): Promise<{ r: LandRun; l: Landing; landed: boolean }> {
  const r = landRun(dir, o.stub === undefined ? {} : { stub: o.stub });
  const l = r.landing({ ...(o.byHuman === undefined ? {} : { byHuman: o.byHuman }), ...(o.expected === undefined ? {} : { expected: o.expected }) });
  r.forge.shipSends = SENDS;
  if (o.ci !== undefined) r.forge.ciTimeoutOverride = o.ci;
  const f = facts(o.f);
  const who = o.who ?? "task land";
  const landed = await l.approvalGate(who, "T-1", f);
  if (landed) await l.send(who, "T-1", f, shippedHead(dir));
  return { r, l, landed };
}

test("an approved pull request is merged on the forge with a merge commit, and the cache says merged", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  // A repository that allows no merge commit is not landed: a squash would lose the ancestry the merge keeps.
  stub.repo = "false true true";
  const squash = await sendIt(dir, { stub });
  assert.equal(squash.r.out(), "not landed: the repository does not allow merge commits, and this merge keeps its ancestry only with one\n");
  assert.equal(stub.mergeArgv, undefined);
  stub.repo = "true true true";
  const { r, l } = await sendIt(dir, { stub });
  assert.equal(r.out(), `${LANDED}\n`);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "task/T-1", "the task's branch stays, checked out, until promotion");
  assert.equal(l.outcome, "landed");
  assert.equal(l.rc, 0);
  assert.equal(stub.mergeArgv, `${PR}\n--match-head-commit\n${shippedHead(dir)}\n--merge\n`);
  assert.equal(stub.commentBody, undefined, "an approved landing needs no comment");
  // The forge cache already says the pull request is merged, without a list call.
  const row = cacheRows(dir)[0] ?? [];
  assert.deepEqual([...row.slice(0, 3), row[6]], ["task/T-1", "staging", "merged", PR]);
});

test("the person's word lands without review: the line, the comment on the pull request, the cache", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const { r, l } = await sendIt(dir, { stub, f: { without: true } });
  assert.equal(r.out(), `task land: landing ${PR} without an approval (no review), at the person's word (--without-review)\n${LANDED}\n`);
  assert.equal(l.without, "at the person's word");
  assert.equal(stub.commentBody, "Landed on staging.\n\nLanded without an approval, at the person's word.\n");
  assert.deepEqual(cacheRows(dir)[0]?.slice(0, 3), ["task/T-1", "staging", "merged"]);
});

test("git.staging_review none lands without asking the forge for an approval", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const { r } = await sendIt(dir, { stub, f: { review: "none" } });
  assert.equal(r.out(), `task land: landing ${PR} without an approval: git.staging_review is none\n${LANDED}\n`);
  lacks(r.ctx.forge.calls.join("\n"), "reviewDecision");
  assert.equal(stub.commentBody, "Landed on staging.\n\nLanded without an approval: git.staging_review is none.\n");
});

test("an agent that finds nobody approved asks the person and sends nothing", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const { r, l, landed } = await sendIt(dir, { stub });
  assert.equal(landed, false);
  assert.equal(l.rc, 3);
  has(r.out(), `task land: ${PR} is not approved (no review). Ask the person: land without review — jig task land T-1 --without-review — or wait for review (the pull request stays open)`);
  assert.equal(stub.mergeArgv, undefined);
});

test("where nobody answers an unapproved pull request waits for review, in the words of the ship that landed it", async (t) => {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\nautopilot_mode: unattended\n$1"));
  const stub = new Stub(dir);
  const { r, l, landed } = await sendIt(dir, { stub, who: "task ship" });
  assert.equal(landed, false);
  assert.equal(l.rc, 0);
  assert.equal(l.code, "not-approved");
  assert.equal(r.out(), `not landed: ${PR} is not approved (no review) and an unattended run waits; T-1 waits for review\n`);
  assert.equal(stub.mergeArgv, undefined);
});

test("under require an unapproved pull request waits, and the person's word cannot land it", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const { r, l, landed } = await sendIt(dir, { stub, f: { review: "require" } });
  assert.equal(landed, false);
  assert.equal(l.code, "not-approved");
  assert.equal(r.out(), `not landed: ${PR} is not approved (no review) and git.staging_review is require; T-1 waits for review\n`);
  stub.review = "APPROVED|APPROVED";
  assert.equal((await sendIt(dir, { stub, f: { review: "require" } })).r.out(), `${LANDED}\n`);
});

test("a pull request waiting for a review that changes were requested on is not landed by a person", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "CHANGES_REQUESTED|CHANGES_REQUESTED";
  const { l, r, landed } = await sendIt(dir, { stub, byHuman: true });
  assert.equal(landed, false);
  assert.equal(l.code, "not-approved");
  has(r.out(), "is not approved (changes requested); land it without review, or wait for review");
  assert.equal(stub.mergeArgv, undefined);
});

test("a person's word is no word the conflict stop keeps: nothing is written for the next attempt", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const { l } = await sendIt(dir, { stub, byHuman: true, f: { without: true } });
  assert.equal(l.without, "at the person's word");
  assert.equal(stub.commentBody, "Landed on staging.\n\nLanded without an approval, at the person's word.\n");
  assert.equal(fs.existsSync(wordFile(dir)), false);
});

test("a draft is never landed and a mergeability the forge cannot say is asked again", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  stub.draft = "true";
  let x = await sendIt(dir, { stub });
  assert.equal(x.r.out(), `not landed: ${PR} is a draft; a draft is never landed\n`);
  assert.equal(x.l.code, "draft");

  stub.draft = "false";
  stub.mergeable = "UNKNOWN";
  x = await sendIt(dir, { stub });
  assert.equal(x.r.out(), `not landed: the forge could not say whether ${PR} merges cleanly into staging; run jig task land T-1 again\n`);
  assert.equal(x.l.code, "mergeable-unknown");
  assert.equal(stub.mergeArgv, undefined);
  assert.equal(x.l.outcome, "");
});

// --- a person's landing ---------------------------------------------------------------------------------------------------

test("a person's landing merges an approved pull request, with --merge and no comment", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const { r, l } = await sendIt(dir, { stub, byHuman: true, ci: "0" });
  assert.equal(l.outcome, "landed");
  assert.equal(r.out(), `${LANDED}\n`);
  has(stub.mergeArgv ?? "", "--merge");
  assert.equal(stub.commentBody, undefined);
});

test("a person's landing looks at CI once, and says what the forge said: pending, red, none, a refusal", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.ci_timeout", "2");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const code = async (): Promise<string> => (await sendIt(dir, { stub, byHuman: true, ci: "0" })).l.code;

  stub.checks = "pending";
  assert.equal(await code(), "ci-pending");
  assert.equal(stub.mergeArgv, undefined);
  stub.checks = "fail";
  assert.equal(await code(), "ci-red");
  stub.checks = "";
  assert.equal(await code(), "ci-none");
  assert.equal(stub.mergeArgv, undefined);

  stub.checks = "pass";
  stub.mergeRc = 1;
  const refused = await sendIt(dir, { stub, byHuman: true, ci: "0" });
  assert.equal(refused.l.code, "forge-refused");
  has(refused.r.out(), "not landed: the forge refused: GraphQL: Base branch policy prohibits the merge");
});

test("a person's landing with a stale revision sends nothing, and with the revision it read lands", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const rev = revisionRead(dir);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));

  const stale = landRun(dir, { stub });
  stale.forge.shipSends = SENDS;
  const sent = stale.landing({ byHuman: true, expected: String(rev + 7) });
  const err = await refusal(sent.send("task land", "T-1", facts({ recordInto: "staging" }), shippedHead(dir)));
  assert.deepEqual(err, { code: "stale-revision", message: `task land: the clone changed since revision ${rev + 7}; read again and retry` });
  assert.equal(stub.mergeArgv, undefined);
  assert.equal(stub.commentBody, undefined);
  lacks(stateOf(dir), "pr_into:");

  const { l } = await sendIt(dir, { stub, byHuman: true, expected: String(rev), ci: "0" });
  assert.equal(l.outcome, "landed");
  assert.notEqual(stub.mergeArgv, undefined);
});

test("a person's landing records where the pull request goes only when it sends", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));
  await sendIt(dir, { stub, byHuman: true, ci: "0", f: { recordInto: "staging" } });
  has(stateOf(dir), "pr_into: staging");
});

// --- GitLab ------------------------------------------------------------------------------------------------------------

test("GitLab: who approved reads from approved_by", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.approvals = '{"approved":false,"approvals_required":0,"approved_by":[]}';
  let x = await sendIt(dir, { stub, f: { pr: MR } });
  assert.equal(x.landed, false);
  assert.equal(x.l.rc, 3);
  has(x.r.out(), "is not approved (no review). Ask the person");

  stub.approvals = '{"approved":true,"approvals_required":0,"approved_by":[{"user":{"id":7}}]}';
  x = await sendIt(dir, { stub, f: { pr: MR } });
  assert.equal(x.r.out(), `landed ${MR} on staging (merged on the forge)\n`);
  assert.notEqual(stub.glabMergeArgv, undefined);
});

test("GitLab: a project without merge commits is not landed", async (t) => {
  // Semi-linear history merges only a branch level with staging, and its "Rebase" rewrites the commits the merge keeps the
  // ancestry of: not a merge-commit project.
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.approvals = '{"approved":true,"approved_by":[{"user":{"id":7}}]}';
  stub.project = "rebase_merge default_off";
  const x = await sendIt(dir, { stub, f: { pr: MR } });
  has(x.r.out(), "not landed: the project does not merge with a merge commit, and this merge keeps its ancestry only with one");
  assert.equal(stub.glabMergeArgv, undefined);
  assert.equal(x.l.outcome, "");
});
