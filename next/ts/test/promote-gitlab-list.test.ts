// What `jig task promote` reads of GitLab's merge request list (convention-test-layers, layer 1), on the shape a real project
// answers with: the merge request's own address and title, and what a refusal of untested work says of auto-merge when the
// forge does not let it be switched off or even read.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { glabRow, has, lacks, mergeOf, PromoForge, refusal, TIP } from "./promote-kit.ts";

const MR28 = "https://gitlab.example/example/example/-/merge_requests/28";
const ON = '{"iid":28,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
const TITLE = 'Title "in quotes" & <angles>';

/** An open promotion !28 with auto-merge on. */
function open(): PromoForge {
  const f = new PromoForge();
  f.glabList = `[${glabRow(28, TITLE)}]`;
  f.glabMr = ON;
  return f;
}

const refuse = async (f: PromoForge) => {
  const r = mergeOf(f, "gitlab");
  const x = await refusal(r.m.refuseUntested("behind-staging", "task promote: a fix", "task/T-1", "main"));
  assert.equal(x.code, "behind-staging");
  return { ...r, said: x.message };
};

describe("the list of merge requests", () => {
  test("the address is the merge request's and the title is whole", async () => {
    const f = new PromoForge();
    f.glabStagingList = `[${glabRow(28, TITLE, { target: "staging" })}]`;
    const { m } = mergeOf(f, "gitlab");
    assert.deepEqual(await m.prRows("task/T-1", "staging", "all"), [`${MR28}\t${TITLE}`]);
    f.glabList = `[${glabRow(28, TITLE)}]`;
    assert.equal(await m.openUrl("task/T-1", "main"), MR28);
  });

  test("a refusal as untested switches auto-merge off on that merge request", async () => {
    const f = open();
    const { said, out } = await refuse(f);
    has(out(), `auto-merge switched off on ${MR28}`);
    has(said, `Auto-merge on ${MR28} was switched off`);
    assert.deepEqual(f.glabApiLog, ["api -X POST projects/:id/merge_requests/28/cancel_merge_when_pipeline_succeeds"]);
  });
});

describe("a refusal as untested says where auto-merge stands", () => {
  test("it was not on", async () => {
    const f = open();
    f.glabMr = '{"iid":28,"state":"opened","draft":false,"merge_when_pipeline_succeeds":false}';
    const { said } = await refuse(f);
    has(said, `Auto-merge was not on for ${MR28}.`);
    f.glabMr = '{"iid":28,"state":"merged","draft":false}';
    has((await refuse(f)).said, `${MR28} is merged already.`);
    assert.deepEqual(f.glabApiLog, []);
  });

  test("no promotion is open: nothing is said of it", async () => {
    const { said } = await refuse(new PromoForge());
    assert.equal(said, "task promote: a fix");
  });

  test("the list gives no answer", async () => {
    const f = open();
    f.glabListFail = true;
    const { said } = await refuse(f);
    has(said, "Could not tell whether a merge request from task/T-1 into main is open with auto-merge on; look there yourself.");
  });

  test("the merge request cannot be read", async () => {
    const f = open();
    f.glabViewsLeft = 0;
    const { said } = await refuse(f);
    has(said, `Could not check or switch off auto-merge on ${MR28}; look at the merge request yourself.`);
  });

  test("the cancel is refused", async () => {
    const f = open();
    f.glabCancelFail = true;
    const { said, err } = await refuse(f);
    has(err(), "403 Forbidden.");
    has(said, `Could not check or switch off auto-merge on ${MR28}`);
  });

  test("GitLab is merging it: no cancel is sent", async () => {
    const f = open();
    f.glabLockedReads = 99;
    const { said } = await refuse(f);
    has(said, `GitLab is already merging ${MR28}; it cannot be stopped from here.`);
    assert.deepEqual(f.glabApiLog, []);
  });
});

// A `squash` that cannot be cleared, then a forge that stops answering: auto-merge is on, and Jig must not say it is not.
test("auto-merge that could not be switched off is not reported as off", async () => {
  const f = new PromoForge();
  f.glabMr = `{"iid":28,"state":"opened","draft":false,"squash":true,"merge_when_pipeline_succeeds":true,"sha":"${TIP}"}`;
  f.glabPutFail = true;
  f.glabViewsLeft = 2;
  const { m, out } = mergeOf(f, "gitlab");
  await m.merge(MR28, TIP, "main", "auto", true, "merge", false, undefined);
  has(out(), `auto-merge may still be on ${MR28}`);
  lacks(out(), "not switched on");
});

// The forge stops answering around the call that switches auto-merge on: it may be on, so Jig does not say it is not.
describe("a merge request that cannot be read is not reported as without auto-merge", () => {
  const merge = async (viewsLeft: number) => {
    const f = new PromoForge();
    f.glabViewsLeft = viewsLeft;
    const r = mergeOf(f, "gitlab");
    await r.m.merge(MR28, TIP, "main", "auto", true, "merge", false, undefined);
    has(r.out(), `auto-merge may still be on ${MR28}`);
    lacks(r.out(), "not switched on");
    return f;
  };

  test("before anything was sent", async () => {
    assert.deepEqual((await merge(0)).glabMergeLog, []);
  });

  test("after GitLab accepted the call", async () => {
    assert.equal((await merge(2)).glabMergeLog.length, 1);
  });
});
