// What `jig task promote` decides on data (convention-test-layers, layer 1): the merge of a promotion once its pull request
// is open (`PromotionMerge`, adr-20261112-a-promotion-merges-itself-only-where-ci-gates-it) on the fake forge of
// test/promote-kit.ts with no process, who may merge (`mergePlan`), the loop over several tasks (`promoteEach`), the refusal
// that needs a person (`needsPerson`), what `--json` says (`promoteData`), the arguments (`promoteArgs`) and the jq filter
// gh is given for classic branch protection. The git side of a promotion is promote-judge-*.test.ts and promote-send.test.ts;
// the whole command is test/scenario/task-promote.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { waitSeconds } from "../src/core/exec.ts";
import { CLASSIC_PROTECTION_FILTER, mergePlan, NeedsPerson, needsPerson, promoteArgs, promoteData, promoteEach, PromotionMerge } from "../src/core/task/promote.ts";
import { proc } from "./helpers.ts";
import { has, lacks, MR98, MR99, mergeOf, PR5, PR7, PromoForge, refusal, TIP } from "./promote-kit.ts";

const OTHER = "2222222222222222222222222222222222222222";
const RELEASE = { file: "VERSION", old: "1.0.0", now: "1.1.0" };
const MAJOR = { file: "VERSION", old: "1.0.0", now: "2.0.0" };

/** A forge whose pull request shows the head `TIP`, as one just pushed does. */
function forgeAtTip(): PromoForge {
  const f = new PromoForge();
  f.prHead = TIP;
  return f;
}

describe("the merge of a promotion", () => {
  test("a promotion whose merge is a person's says so and asks nothing of the forge", async () => {
    const f = forgeAtTip();
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "human", true, "merge", false, undefined);
    assert.equal(out(), "task promote: the merge is the person's (git.promote_merge: human)\n");
    assert.deepEqual([m.mergeOutcome, m.mergeReason], ["person", "git.promote_merge: human"]);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.mergeLog, []);
  });

  test("auto at merge switches auto-merge on at the promoted tip", async () => {
    const f = forgeAtTip();
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${PR7}: it merges with a merge commit once main's required checks pass`);
    assert.deepEqual(f.mergeLog, [`${PR7} --auto --merge --match-head-commit ${TIP}`]);
    assert.deepEqual([m.mergeOutcome, m.mergeReason], ["auto-merge-on", "it merges with a merge commit once main's required checks pass"]);
  });

  test("the words of the forge's answer may be told by tabs as well as spaces", async () => {
    const f = forgeAtTip();
    f.viewSeparator = "\t";
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${PR7}`);
    assert.deepEqual(f.mergeLog, [`${PR7} --auto --merge --match-head-commit ${TIP}`]);
  });

  test("auto below merge is not switched on", async () => {
    const f = forgeAtTip();
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", false, "pr", false, undefined);
    has(out(), "auto-merge not switched on: agent.git is pr in this clone; switching it on needs merge; the merge is the person's");
    assert.deepEqual(f.mergeLog, []);
    assert.equal(m.mergeOutcome, "not-switched-on");
  });

  test("auto never merges a release", async () => {
    const f = forgeAtTip();
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, RELEASE);
    has(out(), "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 1.1.0); the merge is the person's");
    assert.deepEqual(f.mergeLog, []);
    assert.deepEqual(f.readyLog, []);
  });

  test("a major release opened as a draft is left a draft, and nothing is merged", async () => {
    const f = forgeAtTip();
    f.pr = "OPEN true off";
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", true, MAJOR);
    has(out(), "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 2.0.0)");
    assert.deepEqual(f.mergeLog, []);
    assert.deepEqual(f.readyLog, []);
  });

  test("an open major release with auto-merge on is switched off and made a draft", async () => {
    const f = forgeAtTip();
    f.pr = "OPEN false on";
    const { m, out } = mergeOf(f);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", true, MAJOR);
    has(out(), `auto-merge switched off on ${PR5}: this promotion is a release (VERSION 1.0.0 -> 2.0.0)`);
    has(out(), `task promote: ${PR5} is now a draft: a major release needs a human`);
    has(f.mergeLog.join("\n"), "--disable-auto");
    has(f.readyLog.join("\n"), "--undo");
  });

  test("auto needs auto merge allowed in the repository", async () => {
    const f = forgeAtTip();
    f.repoAnswer = "false true";
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the repository does not allow auto-merge (Settings, General, Allow auto-merge)");
    assert.deepEqual(f.mergeLog, []);
  });

  test("auto needs merge commits", async () => {
    const f = forgeAtTip();
    f.repoAnswer = "true false";
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
    assert.deepEqual(f.mergeLog, []);
  });

  // Without a required check the forge would merge at once: CI would gate nothing.
  test("auto needs a required check on the base, from the rules or from classic protection", async () => {
    const none = forgeAtTip();
    none.rules_ = "0";
    none.protection = "0\n";
    const a = mergeOf(none);
    await a.m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(a.out(), "auto-merge not switched on: main requires no status check, so auto-merge would merge at once and CI would gate nothing");
    assert.deepEqual(none.mergeLog, []);
    const classic = forgeAtTip();
    classic.rules_ = "0";
    classic.protection = "2\n";
    const b = mergeOf(classic);
    await b.m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(b.out(), `auto-merge on ${PR7}`);
  });

  test("auto is not switched on when the checks cannot be read", async () => {
    const f = forgeAtTip();
    f.rulesFail = true;
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: could not tell whether main requires status checks");
    assert.deepEqual(f.mergeLog, []);
  });

  test("a second run finds auto-merge on and leaves it", async () => {
    const f = forgeAtTip();
    f.pr = "OPEN false on";
    const { m, out } = mergeOf(f);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${PR5} (already on)`);
    assert.deepEqual(f.mergeLog, []);
    assert.equal(m.mergeOutcome, "auto-merge-already-on");
  });

  test("auto says what the forge refused", async () => {
    const f = forgeAtTip();
    f.mergeFail = "GraphQL: Resource not accessible by integration\n";
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the forge refused: GraphQL: Resource not accessible by integration; the merge is the person's");
  });

  test("a merge the forge made at once says merged", async () => {
    const f = forgeAtTip();
    f.mergeNow = true;
    const { m, out } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `merged ${PR7}`);
    assert.equal(m.mergeOutcome, "merged");
  });

  test("auto leaves a draft alone", async () => {
    const f = forgeAtTip();
    f.pr = "OPEN true off";
    const { m, out } = mergeOf(f);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the pull request is a draft");
    assert.deepEqual(f.mergeLog, []);
  });

  // The open pull request at another head than the promoted one, auto-merge on: switched off, not left to merge that head.
  test("auto at another head switches auto-merge off", async () => {
    const f = new PromoForge();
    f.pr = "OPEN false on";
    f.prHead = OTHER;
    const { m, out } = mergeOf(f);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge switched off on ${PR5}: the pull request is at ${OTHER}, not at the promoted ${TIP}`);
    has(out(), `auto-merge not switched on: the pull request is at ${OTHER}`);
    assert.deepEqual(f.mergeLog, [`${PR5} --disable-auto`]);
  });

  test("a failed switch off is a warning, and the release is still not merged", async () => {
    const f = forgeAtTip();
    f.pr = "OPEN false on";
    f.disableFail = "HTTP 403: forbidden\n";
    const { m, out, err } = mergeOf(f);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, RELEASE);
    has(err(), `could not switch auto-merge off on ${PR5} (this promotion is a release (VERSION 1.0.0 -> 1.1.0)): HTTP 403: forbidden; switch it off by hand`);
    has(out(), "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 1.1.0)");
  });

  // A fix pushed after the test onto a promotion whose auto-merge is on would reach the base on green CI: the refusal
  // switches it off first.
  test("a refusal as untested switches auto-merge off first and says so", async () => {
    const f = forgeAtTip();
    f.openMain = `${PR5}\n`;
    f.pr = "OPEN false on";
    const { m, out } = mergeOf(f);
    const r = await refusal(m.refuseUntested("behind-staging", "task promote: a fix", "task/T-1", "main"));
    assert.equal(r.code, "behind-staging");
    has(out(), `auto-merge switched off on ${PR5}: task/T-1 is not the commit that was tested`);
    has(r.message, `Auto-merge on ${PR5} was switched off: it would have merged this into main on green CI.`);
    assert.deepEqual(f.mergeLog, [`${PR5} --disable-auto`]);
  });

  test("a refusal as untested with no promotion open only refuses", async () => {
    const f = forgeAtTip();
    const { m } = mergeOf(f);
    const r = await refusal(m.refuseUntested("not-on-staging", "task promote: nothing", "task/T-1", "main"));
    assert.equal(r.message, "task promote: nothing");
    assert.deepEqual(f.mergeLog, []);
  });

  // Several tasks in one run: each one's auto-merge is its own (a Promotion of its own, a forge of its own).
  test("each task's auto-merge is at its own tip", async () => {
    const one = forgeAtTip();
    const two = new PromoForge();
    two.prHead = OTHER;
    await mergeOf(one).m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    await mergeOf(two).m.merge(PR5, OTHER, "main", "auto", true, "merge", false, undefined);
    assert.deepEqual(one.mergeLog, [`${PR7} --auto --merge --match-head-commit ${TIP}`]);
    assert.deepEqual(two.mergeLog, [`${PR5} --auto --merge --match-head-commit ${OTHER}`]);
  });

  test("no forge: the merge of the promotion is the person's, and nothing is asked", async () => {
    const f = new PromoForge();
    const { m, out } = mergeOf(f, "none");
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: no forge available; the merge is the person's");
    assert.deepEqual(f.calls, []);
  });
});

describe("the merge of a promotion on GitLab", () => {
  test("auto-merge is set at the tip", async () => {
    const f = new PromoForge();
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${MR99}`);
    assert.deepEqual(f.glabMergeLog, [`99 --auto-merge --sha ${TIP} --yes`]);
  });

  test("a merge request set to squash is cleared before auto-merge, and one that cannot be is left to the person", async () => {
    const f = new PromoForge();
    f.glabMr = '{"iid":99,"state":"opened","draft":false,"squash":true}';
    const { m } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    assert.deepEqual(f.glabPutLog, ["PUT projects/:id/merge_requests/99 -F squash=false"]);
    assert.equal(f.glabMergeLog.length, 1);

    const g = new PromoForge();
    g.glabMr = '{"iid":99,"state":"opened","draft":false,"squash":true}';
    g.glabPutFail = true;
    const x = mergeOf(g, "gitlab");
    await x.m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(x.out(), "403 Forbidden.");
    assert.deepEqual(g.glabMergeLog, []);
  });

  const SQUASHED_ON = `{"iid":99,"state":"opened","draft":false,"squash":true,"merge_when_pipeline_succeeds":true,"sha":"${TIP}"}`;

  test("already on and squash ticked is cleared, still reported already on", async () => {
    const f = new PromoForge();
    f.glabMr = SQUASHED_ON;
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    assert.deepEqual(f.glabPutLog, ["PUT projects/:id/merge_requests/99 -F squash=false"]);
    has(out(), `auto-merge on ${MR99} (already on)`);
    assert.deepEqual(f.glabApiLog, []);
  });

  test("already on and it cannot be cleared: auto-merge switched off, reason printed", async () => {
    const f = new PromoForge();
    f.glabMr = SQUASHED_ON;
    f.glabPutFail = true;
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge switched off on ${MR99}: could not set squash=false on the merge request: 403 Forbidden.`);
    lacks(out(), "(already on)");
    has(f.glabApiLog.join("\n"), "projects/:id/merge_requests/99/cancel_merge_when_pipeline_succeeds");
    assert.deepEqual(f.glabMergeLog, []);
  });

  // GitLab answers `null` until somebody sets it, and holds a skipped pipeline then too.
  test("only a skipped pipeline that is said to be held lets auto-merge on", async () => {
    const project = (skipped: string): string => `{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true${skipped}}`;
    for (const [skipped, on] of [[',"allow_merge_on_skipped_pipeline":null', true], [',"allow_merge_on_skipped_pipeline":false', true], [',"allow_merge_on_skipped_pipeline":true', false], ["", false]] as const) {
      const f = new PromoForge();
      f.glabProjectJson = project(skipped);
      const { m } = mergeOf(f, "gitlab");
      await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
      assert.equal(f.glabMergeLog.length, on ? 1 : 0, skipped);
    }
    const f = new PromoForge();
    f.glabProjectJson = "not JSON";
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: could not read the project's merge settings");
    assert.deepEqual(f.glabMergeLog, []);
  });

  const AT_TIP = `{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":false,"sha":"${TIP}"}`;

  test("one 405 is tried again and auto-merge ends on", async () => {
    const f = new PromoForge();
    f.glabMr = AT_TIP;
    f.glabRefusals = 1;
    const { m, out, waited } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${MR99}`);
    lacks(out(), "not switched on");
    assert.equal(f.glabMergeLog.length, 2);
    assert.deepEqual(waited, [1]);
  });

  test("a 405 that stays is tried twice more and no longer", async () => {
    const f = new PromoForge();
    f.glabMr = AT_TIP;
    f.glabRefusals = 99;
    const { m, out, waited } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the forge refused: All attempts fail:");
    assert.equal(f.glabMergeLog.length, 3);
    assert.deepEqual(waited, [1, 2]);
  });

  test("after a 405 another head is not given auto-merge", async () => {
    const f = new PromoForge();
    f.glabMr = AT_TIP;
    f.glabRefusals = 1;
    f.glabAfterRefusal = AT_TIP.replace(TIP, OTHER);
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the forge refused");
    assert.equal(f.glabMergeLog.length, 1);
  });

  test("auto-merge found on at another head after a 405 is switched off", async () => {
    const f = new PromoForge();
    f.glabMr = AT_TIP;
    f.glabRefusals = 1;
    f.glabAfterRefusal = AT_TIP.replace(TIP, OTHER).replace('"merge_when_pipeline_succeeds":false', '"merge_when_pipeline_succeeds":true');
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge switched off on ${MR99}: the pull request is at ${OTHER}`);
    assert.equal(f.glabMergeLog.length, 1);
    assert.equal(f.glabApiLog.length, 1);
  });

  /** A call that fails with a 502, and what the merge request reads afterwards. */
  async function badGateway(after: string, viewsLeft?: number) {
    const f = new PromoForge();
    f.glabMr = AT_TIP;
    f.glabMergeError = "502 Bad gateway.";
    f.glabAfterRefusal = after;
    f.glabViewsLeft = viewsLeft;
    const r = mergeOf(f, "gitlab");
    await r.m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    assert.equal(f.glabMergeLog.length, 1, "only a 405 is asked again");
    return { f, ...r };
  }

  test("a 502 after which auto-merge is on says it is on", async () => {
    const { m, out } = await badGateway(AT_TIP.replace('"merge_when_pipeline_succeeds":false', '"merge_when_pipeline_succeeds":true'));
    has(out(), `auto-merge on ${MR99}`);
    lacks(out(), "not switched on");
    assert.equal(m.mergeOutcome, "auto-merge-on");
  });

  test("a 502 after which nothing can be read says it may be on", async () => {
    // Two reads before the call: the state and the squash box.
    const { m, out } = await badGateway(AT_TIP, 2);
    has(out(), `auto-merge may still be on ${MR99} (the forge refused: 502 Bad gateway.)`);
    lacks(out(), "not switched on");
    assert.equal(m.mergeReason, "it may still be on: the forge refused: 502 Bad gateway.");
  });

  test("a 502 after which auto-merge reads off is a refusal", async () => {
    const { out } = await badGateway(AT_TIP);
    has(out(), "auto-merge not switched on: the forge refused: 502 Bad gateway.");
  });

  test("a locked merge request is read again, and once merged says so", async () => {
    const f = new PromoForge();
    f.glabMr = '{"iid":99,"state":"merged","draft":false}';
    f.glabLockedReads = 1;
    const { m, out, waited } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `merged ${MR99}`);
    assert.deepEqual([f.glabMergeLog, f.glabApiLog, waited], [[], [], [1]]);
  });

  test("a merge request that stays locked is sent nothing", async () => {
    const f = new PromoForge();
    f.glabLockedReads = 99;
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `GitLab is merging ${MR99} now`);
    assert.deepEqual([f.glabMergeLog, f.glabApiLog], [[], []]);
  });

  test("auto needs a pipeline to succeed", async () => {
    const f = new PromoForge();
    f.glabProjectJson = '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":false}\n';
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the project does not require a successful pipeline to merge, so auto-merge would merge at once");
    assert.deepEqual(f.glabMergeLog, []);
  });

  test("auto needs skipped pipelines not to count", async () => {
    const f = new PromoForge();
    f.glabProjectJson = '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":true}\n';
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the project lets a skipped pipeline count as a success, so auto-merge could merge with nothing checked");
    assert.deepEqual(f.glabMergeLog, []);
  });

  test("auto needs merge commits, not a semi-linear history", async () => {
    const f = new PromoForge();
    f.glabProjectJson = '{"merge_method":"rebase_merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":false}\n';
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
    assert.deepEqual(f.glabMergeLog, []);
  });

  // On GitLab too: the open merge request at another head than the promoted one, auto-merge on, is switched off, never
  // reported as already on.
  test("auto at another head switches it off", async () => {
    const f = new PromoForge();
    f.glabMr = `{"iid":98,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true,"sha":"${OTHER}","head_pipeline":{"sha":"0000000"}}`;
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR98, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge switched off on ${MR98}: the pull request is at ${OTHER}, not at the promoted ${TIP}`);
    lacks(out(), "(already on)");
    has(f.glabApiLog.join("\n"), "projects/:id/merge_requests/98/cancel_merge_when_pipeline_succeeds");
    assert.deepEqual(f.glabMergeLog, []);
  });

  // A major release found on an open merge request with auto-merge on: switched off and made a draft, through glab.
  test("a major release is switched off and drafted", async () => {
    const f = new PromoForge();
    f.glabMr = '{"iid":98,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
    const { m, out } = mergeOf(f, "gitlab");
    await m.merge(MR98, TIP, "main", "auto", true, "merge", true, MAJOR);
    has(out(), `auto-merge switched off on ${MR98}: this promotion is a release (VERSION 1.0.0 -> 2.0.0)`);
    has(f.glabApiLog.join("\n"), "projects/:id/merge_requests/98/cancel_merge_when_pipeline_succeeds");
    assert.deepEqual(f.glabUpdateLog, ["98 --draft"]);
    assert.deepEqual(f.glabMergeLog, []);
  });
});

// The forge is slow to show a push or a switch-on: the pull request is read again after 1, 2, 3 and 4 seconds, and judged by
// the last answer. That a further read reaches the forge past the run's memory of its answers is promote-whole-auto.test.ts.
describe("a forge slow to show what was done", () => {
  test("the wait before a further read is a real one but in a test", () => {
    assert.equal(new PromotionMerge(new PromoForge().asPromoteForge(), () => undefined, () => undefined).wait, waitSeconds);
  });

  /** An open promotion with auto-merge on, right after a push moved its branch from OTHER to TIP. */
  function justPushed(staleReads: number, kind: "github" | "gitlab" = "github"): { f: PromoForge } & ReturnType<typeof mergeOf> {
    const f = forgeAtTip();
    f.pr = "OPEN false on";
    f.glabMr = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
    f.staleHead = OTHER;
    f.staleReads = staleReads;
    const r = mergeOf(f, kind);
    r.m.pushed = true;
    r.m.priorHead = OTHER;
    return { f, ...r };
  }

  test("the head from before the push is read again, and auto-merge stays on", async () => {
    const { f, m, out, waited } = justPushed(1);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${PR5} (already on)`);
    lacks(out(), "switched off");
    assert.deepEqual(f.mergeLog, []);
    assert.deepEqual(waited, [1]);
  });

  test("on GitLab too", async () => {
    const { f, m, out, waited } = justPushed(1, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${MR99} (already on)`);
    lacks(out(), "switched off");
    assert.deepEqual(f.glabApiLog, []);
    assert.deepEqual(waited, [1]);
  });

  test("an old head that outlasts every read switches auto-merge off", async () => {
    const { f, m, out, waited } = justPushed(99);
    await m.merge(PR5, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge not switched on: the pull request is at ${OTHER}`);
    assert.deepEqual(f.mergeLog, [`${PR5} --disable-auto`]);
    assert.deepEqual(waited, [1, 2, 3, 4]);
  });

  test("a switch-on confirmed late is read again", async () => {
    const f = forgeAtTip();
    f.lateConfirm = 1;
    const { m, out, waited } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${PR7}: it merges with a merge commit once main's required checks pass`);
    lacks(out(), "not switched on");
    assert.deepEqual(waited, [1]);
  });

  test("on GitLab a switch-on confirmed late is read again", async () => {
    const f = new PromoForge();
    f.lateConfirm = 1;
    const { m, out, waited } = mergeOf(f, "gitlab");
    await m.merge(MR99, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), `auto-merge on ${MR99}`);
    lacks(out(), "not switched on");
    assert.deepEqual(waited, [1]);
  });

  test("a switch-on never confirmed is said once the reads are used up", async () => {
    const f = forgeAtTip();
    f.lateConfirm = 99;
    const { m, out, waited } = mergeOf(f);
    await m.merge(PR7, TIP, "main", "auto", true, "merge", false, undefined);
    has(out(), "auto-merge not switched on: the forge did not confirm it; the merge is the person's");
    assert.deepEqual(waited, [1, 2, 3, 4]);
  });
});

describe("who merges a promotion", () => {
  test("a runner's pipeline may switch auto-merge on with no agent.git", () => {
    assert.deepEqual(mergePlan({ pm: "auto", runner: true, level: "", byHuman: false, major: false }), { pm: "auto", may: true, draft: false });
  });

  test("a checkout may only at agent.git merge, or for a person's own promotion", () => {
    const plan = (level: string, byHuman: boolean): boolean => mergePlan({ pm: "auto", runner: false, level, byHuman, major: false }).may;
    assert.equal(plan("merge", false), true);
    assert.equal(plan("pr", false), false);
    assert.equal(plan("none", false), false);
    assert.equal(plan("", true), true, "a person's promotion switches it on without agent.git merge");
  });

  test("a major release is a draft only where auto-merge would have been switched on", () => {
    assert.equal(mergePlan({ pm: "auto", runner: true, level: "", byHuman: false, major: true }).draft, true);
    assert.equal(mergePlan({ pm: "human", runner: true, level: "", byHuman: false, major: true }).draft, false, "a human merge opens a major release as it is");
    assert.equal(mergePlan({ pm: "auto", runner: false, level: "pr", byHuman: false, major: true }).draft, false, "no right to merge: nothing to guard");
    assert.equal(mergePlan({ pm: "auto", runner: true, level: "", byHuman: false, major: false }).draft, false);
  });

  test("any value of git.promote_merge but auto is a person's merge", () => {
    assert.equal(mergePlan({ pm: "human", runner: true, level: "merge", byHuman: true, major: false }).pm, "human");
    assert.equal(mergePlan({ pm: "whatever", runner: true, level: "merge", byHuman: true, major: false }).pm, "human");
  });
});

describe("several tasks", () => {
  const sh = "abc1234";
  const staging = "staging";
  const go = async (results: Record<string, number | JigError>, ids: readonly string[]): Promise<{ rc: number; out: string; err: string; asked: string[] }> => {
    let out = "";
    let err = "";
    const asked: string[] = [];
    const rc = await promoteEach(
      { out: (s) => (out += s), err: (s) => (err += s) },
      ids,
      { all: false, sh, base: "main", staging },
      (id) => {
        asked.push(id);
        const r = results[id] ?? 0;
        return r instanceof JigError ? Promise.reject(r) : Promise.resolve(r);
      },
    );
    return { rc, out, err, asked };
  };

  test("each id is promoted on its own, and the run says so", async () => {
    const r = await go({}, ["T-1", "T-2"]);
    assert.equal(r.rc, 0);
    has(r.out, "task promote: promoting T-1");
    has(r.out, "task promote: T-1: promoted");
    has(r.out, "task promote: T-2: promoted");
    has(r.out, `task promote: 2 promoted, 0 refused, 0 need a person (tested commit ${sh} of staging)`);
    assert.deepEqual(r.asked, ["T-1", "T-2"]);
  });

  test("a refused task does not stop the others, and the run exits 1", async () => {
    const r = await go({ "T-2": new JigError("failed", "task promote: task/T-2 is not in the tested commit") }, ["T-2", "T-1"]);
    assert.equal(r.rc, 1);
    has(r.err, "jig: error: task promote: task/T-2 is not in the tested commit");
    has(r.out, "task promote: T-2: refused");
    has(r.out, "task promote: T-1: promoted");
    has(r.out, "task promote: 1 promoted, 1 refused, 0 need a person");
    assert.deepEqual(r.asked, ["T-2", "T-1"]);
  });

  test("a task that needs a person exits 3 when nothing was refused", async () => {
    const r = await go({ "T-1": 3 }, ["T-1", "T-2"]);
    assert.equal(r.rc, 3);
    has(r.out, "task promote: T-1: needs a person");
    has(r.out, "task promote: T-2: promoted");
    has(r.out, "task promote: 1 promoted, 0 refused, 1 need a person");
  });

  test("a refusal outweighs a person needed", async () => {
    const r = await go({ "T-1": 3, "T-2": 1 }, ["T-1", "T-2"]);
    assert.equal(r.rc, 1);
    has(r.out, "task promote: T-1: needs a person");
    has(r.out, "task promote: T-2: refused");
  });

  test("an error that is no refusal stops the run", async () => {
    await assert.rejects(
      promoteEach({ out: () => undefined, err: () => undefined }, ["T-1"], { all: false, sh, base: "main", staging }, () => Promise.reject(new Error("boom"))),
      /boom/,
    );
  });

  test("--all with no task left says so, asks nobody and exits 0", async () => {
    let out = "";
    const rc = await promoteEach({ out: (s) => (out += s), err: () => undefined }, [], { all: true, sh, base: "main", staging }, () => assert.fail("no task to promote"));
    assert.equal(rc, 0);
    assert.equal(out, `task promote: no task branch on origin is in the tested commit ${sh} of staging and not yet in main; nothing to promote\n`);
  });
});

describe("a promotion only a person can finish", () => {
  test("in the text form the message goes to stderr and the signal is exit 3", () => {
    let err = "";
    const e = needsPerson({ json: false, err: (s) => (err += s) }, "base-conflict", "task promote: a conflict");
    assert.ok(e instanceof NeedsPerson);
    assert.equal(err, "task promote: a conflict\n");
  });

  test("under --json it is a coded refusal", () => {
    let err = "";
    assert.throws(
      () => needsPerson({ json: true, err: (s) => (err += s) }, "base-conflict", "task promote: a conflict in shared.txt"),
      (e: unknown) => e instanceof JigError && e.code === "base-conflict" && e.message.includes("shared.txt"),
    );
    assert.equal(err, "");
  });
});

describe("what --json says of a promotion", () => {
  const done = { url: PR7, alreadyOpen: false, pushed: false, tested: TIP, inBase: false, mergeOutcome: "person", mergeReason: "git.promote_merge: human" };

  test("a pull request opened at agent.git none, the merge the person's", () => {
    assert.equal(
      promoteData('{"id":"T-1"}', done),
      `{"task":{"id":"T-1"},"promote":{"pull_request":"${PR7}","already_open":false,"pushed":false,"tested_commit":"${TIP}","in_base":false,"merge":{"outcome":"person","reason":"git.promote_merge: human"}}}\n`,
    );
  });

  test("a pull request that was open already says so", () => {
    has(promoteData("null", { ...done, url: PR5, alreadyOpen: true }), `"pull_request":"${PR5}","already_open":true`);
  });

  test("a task already in the base has no pull request and no merge", () => {
    const data = promoteData("null", { url: "", alreadyOpen: false, pushed: false, tested: TIP, inBase: true, mergeOutcome: "", mergeReason: "" });
    has(data, '"promote":{"pull_request":null,"already_open":false,"pushed":false,');
    has(data, '"in_base":true,"merge":null}}');
  });
});

describe("the arguments of jig task promote", () => {
  const usage = (args: string[], json = false): string => {
    try {
      promoteArgs(args, json, "/nowhere", () => true);
    } catch (e) {
      if (e instanceof JigError) {
        assert.equal(e.code, "usage", e.message);
        return e.message;
      }
      throw e;
    }
    return assert.fail(`${args.join(" ")} was not refused`);
  };

  test("no task is a usage refusal that shows the command", () => {
    const m = usage([]);
    assert.ok(m.startsWith("usage: jig task promote <id>"), m);
    has(m, "jig task promote --commit <sha> --all");
  });

  test("mixed or incomplete several are refused", () => {
    has(usage(["--all"]), "task promote: --all needs --commit <sha>, the staging commit that was tested");
    has(usage(["--commit", "abc", "--all", "T-1"]), "give ids or --all, not both");
    has(usage(["--title", "One title", "T-1", "T-2"]), "task promote: --title and --body-file are for one task");
    has(usage(["--commit", "abc", "--all", "--body-file", "body.md"]), "task promote: --title and --body-file are for one task");
  });

  test("the same id twice is one task, --title included", () => {
    const a = promoteArgs(["T-1", "T-1", "--title", "The title"], false, "/nowhere");
    assert.deepEqual(a.ids, ["T-1"]);
    assert.equal(a.many, false);
    assert.equal(a.title, "The title");
    assert.equal(promoteArgs(["T-1", "T-2", "T-1"], false, "/nowhere").many, true);
  });

  test("--json and a person's promotion take exactly one task", () => {
    for (const argv of [["T-1", "T-2", "--by", "human"], ["--all", "--commit", "abc", "--by", "human"], ["--by", "human"], ["T-1", "--by", "bob"]]) usage(argv, true);
    has(usage(["T-1", "T-2"], true), "a person's promotion and --json take exactly one task id");
  });

  test("a value is needed, an unknown argument is refused, --by takes human", () => {
    has(usage(["T-1", "--commit"]), "task promote: --commit requires a value");
    has(usage(["T-1", "--frobnicate"]), "task promote: unknown argument: --frobnicate");
    has(usage(["T-1", "--by", "bob"]), "task promote: --by takes human, not bob");
  });

  test("a revision is for a person's promotion, and must be one", () => {
    has(usage(["T-1", "--revision", "4"]), "task promote: --revision is for a person's promotion: add --by human");
    has(usage(["T-1", "--by", "human", "--revision", "x"], true), "task promote: --revision is not a revision: x");
    const a = promoteArgs(["T-1", "--by", "human", "--revision", "4", "--json"], true, "/nowhere");
    assert.deepEqual([a.by, a.rev, a.revGiven], ["human", "4", true]);
  });

  test("a body file must exist, and is taken against the working directory", () => {
    assert.throws(() => promoteArgs(["T-1", "--body-file", "body.md"], false, "/nowhere", () => false), (e: unknown) => e instanceof JigError && e.message === "task promote: --body-file: no such file: body.md");
    const a = promoteArgs(["T-1", "--body-file", "body.md"], false, "/work", () => true);
    assert.ok(a.bodyPath.endsWith("body.md") && a.bodyPath !== "body.md", a.bodyPath);
  });
});

// Without jq here gh's filters cannot be run.
const jqHere = proc("jq", ["--version"]);
test("the classic protection filter counts the required checks", { skip: jqHere.code === 0 ? false : "jq is not here to run gh's filters" }, () => {
  has(CLASSIC_PROTECTION_FILTER, "enforcement_level");
  const count = (json: string): string => {
    const r = proc("jq", ["-r", CLASSIC_PROTECTION_FILTER], { input: json });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.replace(/\r/g, "").trim();
  };
  const rsc = (v: string): string => `{"protection":{"required_status_checks":${v}}}`;
  assert.equal(count('{"name":"m"}'), "0", "no protection key");
  assert.equal(count(rsc("null")), "0", "required_status_checks null");
  assert.equal(count(rsc('{"enforcement_level":"off","contexts":["a"],"checks":[{"context":"b"}]}')), "0", "enforcement off ignores what is listed");
  assert.equal(count(rsc('{"contexts":["a"],"checks":[{"context":"b"},{"context":"c"}]}')), "3", "contexts and checks count together");
  assert.equal(count(rsc('{"enforcement_level":"everyone","contexts":null,"checks":null}')), "0", "both null");
  assert.equal(count(rsc('{"enforcement_level":"non_admins","contexts":["a","b"],"checks":null}')), "2", "enforcement_level non_admins with contexts only");
  assert.equal(count(rsc('{"contexts":null,"checks":[{"context":"x"}]}')), "1", "contexts null, one check");
  assert.equal(count(rsc("{}")), "0", "required_status_checks empty");
});
