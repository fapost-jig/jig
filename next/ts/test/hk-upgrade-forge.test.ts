// The forge's part of the sweep of a superseded upgrade branch (`forgeLetsGo` of core/housekeeping/branches.ts,
// adr-20261117-a-superseded-upgrade-branch-leaves-without-landing): what the open pull requests on and onto origin's copy
// decide, what is closed and with which words, and that a dry run lets nothing go. It is asked about the checked commit
// itself, so no branch is built.

import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeLetsGo } from "../src/core/housekeeping/branches.ts";
import { URL, ghRules, glabRules, sweeping, upgradeName } from "./hk-upgrade-kit.ts";
import type { Row, Swept } from "./hk-upgrade-kit.ts";
import { git, repoOnce } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const B = upgradeName("1.5.0");
const SHA = "a".repeat(40);
const KEPT = `housekeeping: kept branch ${B} on origin:`;
const MR = "https://gitlab.com/example/example/-/merge_requests/9";
const open: Row = [B, "main", SHA, URL];
const stacked: Row = ["task/next", B, "abc", "https://github.com/example/example/pull/10"];

const empty = repoOnce("hk-upgrade-forge", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  return dir;
});

interface Asked {
  readonly kind?: "github" | "gitlab" | "none";
  readonly rules?: ReturnType<typeof ghRules>;
  readonly dry?: boolean;
  readonly prRights?: boolean;
}

async function ask(t: TestCtx, a: Asked = {}): Promise<{ r: Swept; goes: boolean }> {
  const r = sweeping(empty(t), { ...(a.kind === undefined ? {} : { kind: a.kind }), ...(a.dry === undefined ? {} : { dry: a.dry }), ...(a.rules === undefined ? {} : { rules: a.rules }) });
  const goes = await forgeLetsGo(r.s, B, SHA, "2.0.0", a.prRights ?? true);
  return { r, goes };
}

test("with no pull request open, the branch is asked of the forge as a head and as a base, and goes", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules() });
  assert.equal(goes, true);
  assert.equal(r.out(), "");
  assert.deepEqual(
    r.ctx.forge.calls.map((c) => c.split(" ").slice(0, 5).join(" ")),
    [`gh pr list --head ${B}`, `gh pr list --base ${B}`],
  );
});

test("the open pull request at the checked commit is closed with a comment, never with --delete-branch, and logged", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open] }) });
  assert.equal(goes, true);
  const calls = r.closes();
  assert.equal(calls.length, 1, calls.join("\n"));
  assert.ok(calls[0]?.startsWith(`gh pr close ${URL} --comment Superseded: main already carries Jig 2.0.0, newer than this upgrade (1.5.0). Closed by Jig housekeeping`), calls[0]);
  assert.ok(!calls[0]?.includes("--delete-branch"), calls[0]);
  assert.equal(r.out(), `housekeeping: closed pull request ${URL}: superseded by Jig 2.0.0\n`);
  assert.ok(r.log().includes(`branch=${B} where=origin action=close-pr`), r.log());
});

test("origin's branch stays when its pull request cannot be closed", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open], closeCode: 1 }) });
  assert.equal(goes, false);
  assert.equal(r.out(), `${KEPT} its pull request ${URL} could not be closed\n`);
  assert.ok(r.log().includes(`branch=${B} where=origin action=keep`), r.log());
});

test("origin's branch stays when the forge does not answer, or there is no forge", async (t) => {
  for (const a of [{ rules: ghRules({ failing: true }) }, { kind: "none" as const }]) {
    const { r, goes } = await ask(t, a);
    assert.equal(goes, false);
    assert.equal(r.out(), `${KEPT} the forge did not say whether a pull request is open on it\n`);
  }
});

test("without the right to close, the open pull request keeps origin's branch and nothing is closed", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open] }), prRights: false });
  assert.equal(goes, false);
  assert.equal(r.out(), `${KEPT} its pull request ${URL} is open; closing it needs agent.git pr or above\n`);
  assert.deepEqual(r.closes(), []);
});

test("one of two pull requests away from the checked commit keeps the branch and neither is closed", async (t) => {
  const other: Row = [B, "main", "b".repeat(40), "https://github.com/example/example/pull/11"];
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open, other] }) });
  assert.equal(goes, false);
  assert.equal(r.out(), `${KEPT} its pull request ${URL} is not at the checked commit\n`);
  assert.deepEqual(r.closes(), []);
});

test("a pull request stacked on the branch keeps it, on GitHub and on GitLab", async (t) => {
  for (const a of [{ rules: ghRules({ rows: [stacked] }) }, { kind: "gitlab" as const, rules: glabRules({ rows: [stacked] }) }]) {
    const { r, goes } = await ask(t, a);
    assert.equal(goes, false);
    assert.equal(r.out(), `${KEPT} a pull request is stacked on it\n`);
    assert.deepEqual(r.closes(), []);
  }
});

test("on GitLab the merge request is noted and then closed, asked for as a source and as a target", async (t) => {
  const { r, goes } = await ask(t, { kind: "gitlab", rules: glabRules({ rows: [[B, "main", SHA, MR]] }) });
  assert.equal(goes, true);
  const calls = r.closes();
  assert.equal(calls.length, 2, calls.join("\n"));
  assert.ok(calls[0]?.startsWith(`glab mr note ${B} -m Superseded: main already carries Jig 2.0.0, newer than this upgrade (1.5.0).`), calls[0]);
  assert.equal(calls[1], `glab mr close ${B}`);
  assert.ok(r.ctx.forge.calls.some((c) => c.startsWith(`glab mr list --source-branch ${B}`)), r.ctx.forge.calls.join("\n"));
  assert.ok(r.ctx.forge.calls.some((c) => c.startsWith(`glab mr list --target-branch ${B}`)), r.ctx.forge.calls.join("\n"));
  assert.equal(r.out(), `housekeeping: closed pull request ${MR}: superseded by Jig 2.0.0\n`);
});

test("a dry run names the pull request it would close and the branch it would delete, and lets nothing go", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open] }), dry: true });
  assert.equal(goes, false);
  assert.equal(r.out(), `would close pull request ${URL}\nwould delete superseded branch ${B} on origin, if it is still at the checked commit\n`);
  assert.deepEqual(r.closes(), []);
  assert.equal(r.log(), "");
});

test("a dry run's kept branch is printed and not logged", async (t) => {
  const { r, goes } = await ask(t, { rules: ghRules({ rows: [open] }), dry: true, prRights: false });
  assert.equal(goes, false);
  assert.equal(r.out(), `${KEPT} its pull request ${URL} is open; closing it needs agent.git pr or above\n`);
  assert.equal(r.log(), "");
});
