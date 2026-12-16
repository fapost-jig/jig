// `jig status`, an upgrade's pull request (task bash-tests-to-ts-5, block ST3). Moved from the section "an upgrade's pull request" of
// tests/status.t.sh at v0.51.2: names_an_upgrade_pull_request_waiting_for_its_merge, names_a_merged_upgrade_not_brought_here,
// names_an_upgrade_pull_request_that_returns_to_the_release, upgrade_pull_request_items_read_only_the_newest_into_the_base,
// json_holds_upgrade_available_back_while_an_upgrade_waits, json_says_upgrade_on_base_for_a_branch_behind_its_base,
// upgrade_waiting_is_quiet_once_the_base_has_its_version and json_offers_a_newer_upgrade_beside_an_old_waiting_one.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { installed, onPath, projectVersion, status, stubGlobal } from "./status-head-helpers.ts";
import { savedCounts, statusJson } from "./status-out-helpers.ts";
import { git, writeFile, readFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

const T = "\t";

/**
 * `_st_upgrade_pr_repo`: an installed project committed on main, no global jig on PATH, saved counts with nothing to decide, and a forge
 * cache holding the lines given.
 */
async function upgradeRepo(t: TestCtx, ...cache: string[]): Promise<string> {
  const dir = await installed(t);
  commitAll(dir, "jig init");
  savedCounts(dir);
  writeFile(dir, ".ai/runtime/forge-cache", `${cache.join("\n")}\n`);
  return dir;
}

/** The manifest of the project says it runs `version`. */
function runsVersion(dir: string, version: string): void {
  writeFile(dir, ".ai/manifest", readFile(dir, ".ai/manifest").replace(/^jig\.version: .*$/m, `jig.version: ${version}`));
}

/** `_st_upgrade_item`: `jig status --json` with a global jig of `version` on PATH; the data, and the upgrade-available item or nothing. */
async function upgradeItem(t: TestCtx, dir: string, version: string): Promise<{ out: string; item: string }> {
  const stub = stubGlobal(t, `JIG_VERSION="${version}"`);
  const r = await status(dir, ["--json"], onPath(stub.path));
  const found = (JSON.parse(r.out) as { data: { attention: Array<{ kind: string }> } }).data.attention.find((i) => i.kind === "upgrade-available");
  return { out: r.out, item: found === undefined ? "" : JSON.stringify(found) };
}

test("status names an upgrade pull request waiting for its merge", async (t) => {
  const dir = await upgradeRepo(
    t,
    `jig/upgrade-9.9.9${T}main${T}open${T}pending${T}2026-10-20T10:00:00Z${T}abc123${T}https://github.com/o/r/pull/12`,
    `task/other${T}main${T}open${T}green${T}2026-10-20T10:00:00Z${T}def456${T}https://github.com/o/r/pull/11`,
  );
  const json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  hasPart(
    json.text,
    '"attention":[{"kind":"upgrade-pull-request-waiting","subject":{"type":"project","id":null},"tasks":[],"title":"An upgrade of Jig waits for its pull request to be merged","detail":"jig/upgrade-9.9.9 into main, open as of 2026-10-20T10:00:00Z","todo":"Review and merge the pull request, then run jig upgrade --land to bring it here.","url":"https://github.com/o/r/pull/12","pull_request":{"branch":"jig/upgrade-9.9.9","base":"main","state":"open","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":"9.9.9"}}]',
  );
  const text = await status(dir);
  assert.equal(text.code, 0, text.err);
  hasPart(
    text.out,
    "upgrade pull request: jig/upgrade-9.9.9 into main open as of 2026-10-20T10:00:00Z (https://github.com/o/r/pull/12); merge it, then run `jig upgrade --land`",
  );
});

test("status names a merged upgrade not brought here, and drops it once main here has the version", async (t) => {
  // A cache line written before the head and url columns existed still reads, with no url.
  const dir = await upgradeRepo(t, `jig/upgrade-9.9.9-2${T}main${T}merged${T}-${T}2026-10-20T10:00:00Z`);
  const version = projectVersion(dir);
  let json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  hasPart(
    json.text,
    `{"kind":"upgrade-pull-request-merged","subject":{"type":"project","id":null},"tasks":[],"title":"An upgrade of Jig was merged but is not here yet","detail":"jig/upgrade-9.9.9-2 merged into main as of 2026-10-20T10:00:00Z; main here is still at ${version}","todo":"jig upgrade --land","url":null,"pull_request":{"branch":"jig/upgrade-9.9.9-2","base":"main","state":"merged","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":"9.9.9"}}`,
  );
  hasPart(
    (await status(dir)).out,
    `upgrade pull request: jig/upgrade-9.9.9-2 merged into main as of 2026-10-20T10:00:00Z, main here is still at ${version}; run \`jig upgrade --land\``,
  );

  // Once main here carries the version, the merged upgrade is history.
  runsVersion(dir, "9.9.9");
  commitAll(dir, "landed");
  json = await statusJson(dir);
  lacks(json.text, "upgrade-pull-request");
  lacks((await status(dir)).out, "upgrade pull request:");
});

test("status names an upgrade pull request that returns to the release", async (t) => {
  // A return to a release: main records unreleased code (9.9.9+abc1234) and the upgrade branch, named for 9.9.9 alone, records 9.9.9. Open, it
  // waits; merged and not here, it is to be landed (task dev-channel-stays-out-of-projects, F8).
  const dir = await upgradeRepo(t, `jig/upgrade-9.9.9${T}main${T}open${T}pending${T}2026-10-20T10:00:00Z${T}abc123${T}https://github.com/o/r/pull/12`);
  runsVersion(dir, "9.9.9+abc1234");
  commitAll(dir, "took unreleased 9.9.9+abc1234");
  git(dir, "checkout", "-q", "-b", "jig/upgrade-9.9.9");
  runsVersion(dir, "9.9.9");
  commitAll(dir, "Upgrade Jig to 9.9.9");
  git(dir, "checkout", "-q", "main");

  let json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  hasPart(json.text, '"kind":"upgrade-pull-request-waiting"');

  writeFile(dir, ".ai/runtime/forge-cache", `jig/upgrade-9.9.9${T}main${T}merged${T}-${T}2026-10-21T10:00:00Z\n`);
  json = await statusJson(dir);
  hasPart(json.text, '"kind":"upgrade-pull-request-merged"');
  hasPart(json.text, "main here is still at 9.9.9+abc1234");

  // Landed: main records what the branch records, and the item is history.
  git(dir, "merge", "-q", "--ff-only", "jig/upgrade-9.9.9");
  json = await statusJson(dir);
  lacks(json.text, "upgrade-pull-request");
});

test("upgrade pull request items read only the newest into the base", async (t) => {
  // Only Jig's own upgrade branches into the base, and only their newest pull request: a closed one, one into another base and a branch of
  // somebody else's make no item.
  const dir = await upgradeRepo(
    t,
    `jig/upgrade-9.9.9${T}main${T}closed${T}-${T}2026-10-21T10:00:00Z${T}-${T}-`,
    `jig/upgrade-9.9.9${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-`,
    `jig/upgrade-8.8.8${T}develop${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-`,
    `my/upgrade-7.7.7${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-`,
  );
  const json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  lacks(json.text, "upgrade-pull-request");
});

test("status --json holds upgrade-available back while an upgrade waits", async (t) => {
  // A second `jig upgrade` would only cut a second branch for it (fapost-core #322 and #323).
  const dir = await upgradeRepo(t, `jig/upgrade-9.0.0${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}https://github.com/o/r/pull/12`);
  let r = await upgradeItem(t, dir, "9.0.0");
  assert.equal(r.item, "", "upgrade-available was offered beside the waiting upgrade");
  hasPart(r.out, '"kind":"upgrade-pull-request-waiting"');
  fs.rmSync(path.join(dir, ".ai", "runtime", "forge-cache"), { force: true });
  r = await upgradeItem(t, dir, "9.0.0");
  hasPart(r.item, '"kind":"upgrade-available"');
});

test("status --json says upgrade-on-base for a branch behind its base", async (t) => {
  // A checkout on a task's branch whose Jig is older than this machine's, while the base branch here already records it (an upgrade merged and
  // the base moved): the way forward is to merge the base, not `jig upgrade`, which would answer "nothing changed" there. `upgrade-on-base`
  // replaces `upgrade-available`; on the base itself, or while the base is behind too, nothing changes.
  const dir = await installed(t);
  commitAll(dir, "jig init");
  git(dir, "checkout", "-q", "-b", "task/behind");
  // Work of its own: a branch whose work the base already holds is a finished one, which the checkout leaves instead.
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  commitAll(dir, "work on the branch");
  git(dir, "checkout", "-q", "main");
  const version = projectVersion(dir);
  runsVersion(dir, "9.0.0");
  commitAll(dir, "the base took the upgrade");
  git(dir, "checkout", "-q", "task/behind");

  let r = await upgradeItem(t, dir, "9.0.0");
  assert.equal(r.item, "", "upgrade-available was offered although the base has the upgrade");
  hasPart(r.out, '"kind":"upgrade-on-base"');
  hasPart(r.out, '"todo":"git merge main"');
  hasPart(r.out, `"versions":{"from":"${version}","to":"9.0.0"}`);

  // The machine is newer than the base too: an upgrade is still what is missing.
  r = await upgradeItem(t, dir, "9.1.0");
  hasPart(r.item, '"kind":"upgrade-available"');
  lacks(r.out, '"kind":"upgrade-on-base"');

  // On the base, behind the machine: `jig upgrade` it is.
  git(dir, "checkout", "-q", "main");
  r = await upgradeItem(t, dir, "9.1.0");
  hasPart(r.item, '"kind":"upgrade-available"');
  lacks(r.out, '"kind":"upgrade-on-base"');
});

test("status --json leaves the checkout of a finished branch to its own item, not to upgrade-on-base", async (t) => {
  const dir = await installed(t);
  commitAll(dir, "jig init");
  git(dir, "branch", "task/done");
  runsVersion(dir, "9.0.0");
  commitAll(dir, "the base took the upgrade");
  git(dir, "checkout", "-q", "task/done");

  const r = await upgradeItem(t, dir, "9.0.0");
  assert.equal(r.item, "");
  lacks(r.out, '"kind":"upgrade-on-base"');
  hasPart(r.out, '"kind":"checkout-on-finished-branch"');

  // Where the base is behind the machine too, an upgrade is still what is missing.
  hasPart((await upgradeItem(t, dir, "9.1.0")).item, '"kind":"upgrade-available"');
});

test("an upgrade waiting is quiet once the base has its version, and a branch name with no version reads as no version", async (t) => {
  // Right after `jig upgrade --land` the cache may still say open: a base here that already records the version makes no item.
  const dir = await upgradeRepo(
    t,
    `jig/upgrade-9.9.9${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-`,
    `jig/upgrade-later${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-`,
  );
  runsVersion(dir, "9.9.9");
  commitAll(dir, "landed");
  const json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  lacks(json.text, '"branch":"jig/upgrade-9.9.9"');
  hasPart(
    json.text,
    '"pull_request":{"branch":"jig/upgrade-later","base":"main","state":"open","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":null}}',
  );
});

test("status --json offers a newer upgrade beside an old waiting one, and not beside one to this machine's version or a newer", async (t) => {
  // An upgrade pull request for an older version than this machine's Jig, one nobody merged or closed, does not hide the newer upgrade; one for
  // this machine's version, or a newer one, still does (task upgrade-land-followups, F6).
  const dir = await upgradeRepo(t, `jig/upgrade-8.0.0${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}https://github.com/o/r/pull/12`);
  let r = await upgradeItem(t, dir, "9.0.0");
  hasPart(r.out, '"kind":"upgrade-pull-request-waiting"');
  hasPart(r.item, '"kind":"upgrade-available"');
  hasPart(r.out, `"versions":{"from":"${projectVersion(dir)}","to":"9.0.0"}`);

  writeFile(dir, ".ai/runtime/forge-cache", `jig/upgrade-9.1.0${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-\n`);
  r = await upgradeItem(t, dir, "9.0.0");
  assert.equal(r.item, "", "upgrade-available was offered beside an upgrade to a newer version");
});

test("status does not call a build's upgrade branch the merged upgrade of the release it is named for", async (t) => {
  // The release's own upgrade was merged long ago; a later upgrade from unreleased code stands on `jig/upgrade-<v>+<sha>`, a name of its own.
  const dir = await upgradeRepo(t);
  const v = projectVersion(dir);
  writeFile(dir, ".ai/runtime/forge-cache", `jig/upgrade-${v}${T}main${T}merged${T}-${T}2026-10-20T10:00:00Z${T}-${T}-\n`);
  git(dir, "checkout", "-q", "-b", `jig/upgrade-${v}+abc1234`);
  runsVersion(dir, `${v}+abc1234`);
  commitAll(dir, "Upgrade Jig to a build");
  git(dir, "checkout", "-q", "main");

  const json = await statusJson(dir);
  assert.equal(json.code, 0, json.err);
  lacks(json.text, "upgrade-pull-request");
  lacks((await status(dir)).out, "jig upgrade --land");

  // The build's own pull request is still read: its name holds the release it is for.
  writeFile(dir, ".ai/runtime/forge-cache", `jig/upgrade-${v}+abc1234${T}main${T}open${T}-${T}2026-10-20T10:00:00Z${T}-${T}-\n`);
  hasPart((await statusJson(dir)).text, '"kind":"upgrade-pull-request-waiting"');
});
