// Moved from tests/housekeeping.t.sh (live), task bash-tests-to-ts-5, block HK4: the `--jq` filter the forge cache's checks call hands to
// `gh` (CI_JQ of core/housekeeping/housekeeping.ts) prints what the forge row needs. The bash test ran the filter of the bash library
// through jq; this one takes the filter the port really sends, from the call a housekeeping run makes, runs it through jq in place of
// gh's own gojq over one pull request per case, and then lets the run turn what jq printed into the forge cache.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { housekeeping, hkPlainProject, outOf } from "./hk-policy-helpers.ts";
import { rawCacheRows, withPrograms } from "./hk-tree-helpers.ts";
import { proc } from "./helpers.ts";
import { forge, git } from "./task-helpers.ts";
import type { ForgeAnswer } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const hasJq = proc("jq", ["--version"]).code === 0;
const skipJq = { skip: hasJq ? false : "jq is not here to run gh's filters" };

// One pull request per case: no rollup, an empty one, a StatusContext beside a CheckRun, a re-run (the newest run counts), a missing
// workflowName, a name that is null beside a context, no start time, every conclusion, and empty or null words that print as "-".
const PRS = [
  { headRefName: "a", baseRefName: "main", statusCheckRollup: null, mergeable: null, headRefOid: null, url: null, reviewDecision: null, latestReviews: [], reviewRequests: [] },
  { headRefName: "b", baseRefName: "main", statusCheckRollup: [], mergeable: "", headRefOid: "", url: "", reviewDecision: "", latestReviews: [], reviewRequests: [] },
  {
    headRefName: "c",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS" },
      { __typename: "CheckRun", name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "abc",
    url: "u1",
    reviewDecision: "APPROVED",
    latestReviews: [{ state: "APPROVED" }, { state: "COMMENTED" }],
    reviewRequests: [{ login: "bob" }, { slug: "team-x" }, { name: "Nm" }, { __typename: "Mannequin" }],
  },
  {
    headRefName: "d",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z" },
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T01:00:00Z", completedAt: "2026-01-01T01:01:00Z" },
    ],
    mergeable: "CONFLICTING",
    headRefOid: "def",
    url: "u2",
    reviewDecision: "REVIEW_REQUIRED",
    latestReviews: [],
    reviewRequests: [{ login: "x" }],
  },
  {
    headRefName: "e",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "test", workflowName: "W", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z" },
      { __typename: "CheckRun", name: "test", workflowName: "W", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T01:00:00Z", completedAt: "2026-01-01T01:01:00Z" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "e1",
    url: "u3",
    reviewDecision: "CHANGES_REQUESTED",
    latestReviews: [{ state: "CHANGES_REQUESTED" }],
    reviewRequests: [],
  },
  {
    headRefName: "f",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: null, context: "ctxname", status: "IN_PROGRESS", conclusion: null, startedAt: null, completedAt: "2026-01-01T00:00:00Z" },
      { __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "SKIPPED", startedAt: null, completedAt: null },
      { __typename: "CheckRun", name: "y", status: "COMPLETED", conclusion: "NEUTRAL" },
    ],
    mergeable: "UNKNOWN",
    headRefOid: "f1",
    url: "u4",
    reviewDecision: null,
    latestReviews: [],
    reviewRequests: [],
  },
  {
    headRefName: "g",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "s", status: "COMPLETED", conclusion: "SKIPPED" },
      { __typename: "CheckRun", name: "t", status: "COMPLETED", conclusion: "NEUTRAL" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "g1",
    url: "u5",
    reviewDecision: "",
    latestReviews: [],
    reviewRequests: [],
  },
  {
    headRefName: "h",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "StatusContext", context: "s1", state: "PENDING" },
      { __typename: "StatusContext", context: "s2", state: "ERROR" },
      { __typename: "CheckRun", name: "c1", status: "COMPLETED", conclusion: "CANCELLED" },
      { __typename: "CheckRun", name: "c2", status: "COMPLETED", conclusion: "TIMED_OUT" },
      { __typename: "CheckRun", name: "c3", status: "COMPLETED", conclusion: "ACTION_REQUIRED" },
      { __typename: "CheckRun", name: "c4", status: "COMPLETED", conclusion: "STALE" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "h1",
    url: "u6",
    reviewDecision: "APPROVED",
    latestReviews: [{ state: "APPROVED" }],
    reviewRequests: [],
  },
  {
    headRefName: "i",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "q", status: "QUEUED", conclusion: null, startedAt: "2026-01-01T00:00:00Z" },
      { __typename: "StatusContext", context: "z", state: "SUCCESS" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "i1",
    url: "u7",
    reviewDecision: "APPROVED",
    latestReviews: [],
    reviewRequests: [],
  },
  {
    headRefName: "j",
    baseRefName: "main",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "a", workflowName: "W1", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T00:00:00Z" },
      { __typename: "CheckRun", name: "a", workflowName: "W2", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T01:00:00Z" },
    ],
    mergeable: "MERGEABLE",
    headRefOid: "j1",
    url: "u8",
    reviewDecision: "APPROVED",
    latestReviews: [],
    reviewRequests: [],
  },
];

const WANT = [
  "a~main~none~-~-~-~-~-~-",
  "b~main~none~-~-~-~-~-~-",
  "c~main~green~MERGEABLE~abc~u1~APPROVED~APPROVED,COMMENTED~bob,team-x,Nm",
  "d~main~green~CONFLICTING~def~u2~REVIEW_REQUIRED~-~x",
  "e~main~red~MERGEABLE~e1~u3~CHANGES_REQUESTED~CHANGES_REQUESTED~-",
  "f~main~pending~UNKNOWN~f1~u4~-~-~-",
  "g~main~none~MERGEABLE~g1~u5~-~-~-",
  "h~main~red~MERGEABLE~h1~u6~APPROVED~APPROVED~-",
  "i~main~pending~MERGEABLE~i1~u7~APPROVED~-~-",
  "j~main~red~MERGEABLE~j1~u8~APPROVED~-~-",
].map((l) => l.replaceAll("~", "\t"));

test("the filter of the checks call prints what the forge row needs, and the run turns it into the forge cache", skipJq, async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  const input = path.join(dir, "forge-ci.json");
  fs.writeFileSync(input, JSON.stringify(PRS));
  let filter = "";
  const checks = (args: readonly string[]): ForgeAnswer => {
    filter = args[args.indexOf("--jq") + 1] ?? "";
    const r = proc("jq", ["-r", filter, input]);
    return { code: r.code, stdout: r.stdout.replaceAll("\r", ""), stderr: r.stderr };
  };
  const f = forge([
    { cmd: "gh", match: "auth", answer: { code: 0 } },
    { cmd: "gh", match: "statusCheckRollup", answer: checks },
    { cmd: "gh", match: /^pr /, answer: { code: 0 } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);

  const r = await housekeeping(dir, [], { forge: f, env: withPrograms(t) });
  assert.equal(r.code, 0, outOf(r));
  assert.ok(filter.includes("statusCheckRollup"), "the filter was not found in the call");
  // The filter's own rows, as gh would hand them over.
  const printed = proc("jq", ["-r", filter, input]).stdout.replaceAll("\r", "").replace(/\n$/, "");
  assert.equal(printed, WANT.join("\n"), "the row of a pull request changed");
  // What the run made of them (a head commit that is not hexadecimal is `-`): the checks and the mergeable word of each, newest first as the filter printed them.
  const rows = rawCacheRows(dir).map((c) => [c[0], c[1], c[2], c[3], c[5], c[6], c[7], c[8], c[9]]);
  const byHead = new Map(rows.map((c) => [c[0] as string, c]));
  const want = (head: string, ci: string, oid: string, url: string, mergeable: string, review: string, waiting: string): void =>
    assert.deepEqual(byHead.get(head), [head, "main", "open", ci, oid, url, mergeable, review, waiting], head);
  want("a", "none", "-", "-", "-", "none", "-");
  want("c", "green", "abc", "u1", "mergeable", "waiting", "bob,team-x,Nm");
  want("d", "green", "def", "u2", "conflicting", "waiting", "x");
  want("e", "red", "e1", "u3", "mergeable", "changes", "-");
  want("f", "pending", "f1", "u4", "-", "none", "-");
  want("h", "red", "-", "u6", "mergeable", "approved", "-");
  want("j", "red", "-", "u8", "mergeable", "approved", "-");
});
