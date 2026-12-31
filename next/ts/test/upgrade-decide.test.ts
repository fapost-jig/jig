// What `jig upgrade` and `jig upgrade --land` decide on data (convention-test-layers, layer 1): who merges and at which level, why a
// merge was not made, the four refusals of a second branch for an upgrade still waiting, the words after a run in Jig's tree and in
// the checkout, whether a refused commit is a hook's, whether a run is handed to the source's own jig and in which arguments, the
// data object of `--json` (the run's and the landing's), the choice of the pull request to land, the manual steps of a project that
// ignores the bundle's directory. No repository, no process. Moved from upgrade-merge.test.ts, upgrade-land.test.ts and
// upgrade-handoff.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import {
  effectiveOf,
  handoffPlan,
  hookRefused,
  jsonData,
  lintIgnoreSteps,
  messageText,
  nextWords,
  notMergedReason,
  parseUpgradeFlags,
  supersededNote,
  treeNextWords,
  unmergedRefusal,
} from "../src/core/install/upgrade.ts";
import type { Data, TreeNextFacts } from "../src/core/install/upgrade.ts";
import { parseBranchesFlags } from "../src/core/install/upgrade-branches.ts";
import { landJson, parseLandFlags, pickLanding } from "../src/core/install/upgrade-land.ts";
import type { Landed } from "../src/core/install/upgrade-land.ts";
import { tmpDir } from "./helpers.ts";
import { PR } from "./upgrade-kit.ts";

// --- who merges, and why a merge was not made --------------------------------------------------------------------------

test("upgrade.merge agent merges at any agent.git; human ships at agent.git; a value it does not know merges nothing", () => {
  for (const level of ["none", "commit", "push", "pr", "merge", "nonsense"]) {
    assert.deepEqual(effectiveOf(level, "agent"), { level: "merge", key: "upgrade.merge", by: "agent" }, level);
  }
  assert.deepEqual(effectiveOf("push", "human"), { level: "push", key: "agent.git", by: "human" });
  assert.deepEqual(effectiveOf("merge", "human"), { level: "merge", key: "agent.git", by: "human" });
  // A level that is no level is none.
  assert.deepEqual(effectiveOf("sometimes", "human"), { level: "none", key: "agent.git", by: "human" });
  // "sometimes" is no word of upgrade.merge: the person merges.
  assert.deepEqual(effectiveOf("pr", "sometimes"), { level: "pr", key: "agent.git", by: "human" });
  assert.deepEqual(effectiveOf("merge", ""), { level: "merge", key: "agent.git", by: "human" });
});

test("the reason a merge was not made is the last `not merged:` line of what the merge said", () => {
  assert.equal(notMergedReason("merged https://x\n"), "");
  assert.equal(notMergedReason("waiting\nnot merged: a check failed\n"), "a check failed");
  assert.equal(notMergedReason("not merged: the first\nnot merged: the checks did not finish within 0 minutes\n"), "the checks did not finish within 0 minutes");
  assert.equal(notMergedReason(""), "");
});

// --- a second branch for an upgrade still waiting -----------------------------------------------------------------------

test("a second branch for an upgrade still waiting is refused in the words of what the forge said of its pull request", () => {
  const open = unmergedRefusal("9.9.9", "jig/upgrade-9.9.9", "main", { state: "open", url: PR });
  assert.ok(open instanceof JigError);
  assert.equal(open.code, "not-merged");
  assert.equal(
    open.message,
    `upgrade: the upgrade to 9.9.9 is already on branch jig/upgrade-9.9.9, which has not been merged into main yet; its pull request is open and waits for a merge: ${PR}. Merge it, then run \`jig upgrade --land\` to bring it here; or \`git checkout jig/upgrade-9.9.9\` and run \`jig upgrade\` there to carry it on. Nothing was changed`,
  );

  const merged = unmergedRefusal("9.9.9", "jig/upgrade-9.9.9", "main", { state: "merged", url: PR });
  assert.equal(merged.code, "failed");
  assert.ok(merged.message.includes(`and the forge has merged its pull request (${PR}), but it has not been brought into main here yet: run \`jig upgrade --land\`. Nothing was changed`), merged.message);

  const closed = unmergedRefusal("9.9.9", "jig/upgrade-9.9.9", "main", { state: "closed", url: PR });
  assert.equal(closed.code, "failed");
  assert.ok(closed.message.includes(`its pull request was closed without a merge: ${PR}. Reopen and merge it, or \`git checkout jig/upgrade-9.9.9\` and run \`jig upgrade\` there to carry it on. Nothing was changed`), closed.message);

  // Without an answer the refusal is the one it always was, and says nothing of a pull request.
  const none = unmergedRefusal("9.9.9", "jig/upgrade-9.9.9", "main", undefined);
  assert.equal(none.code, "failed");
  assert.equal(
    none.message,
    "upgrade: the upgrade to 9.9.9 is already on branch jig/upgrade-9.9.9, which has not been merged into main yet. Merge it, or `git checkout jig/upgrade-9.9.9` and run `jig upgrade` there to carry it on. Nothing was changed",
  );
  assert.doesNotMatch(none.message, /pull request/);
});

// --- the words after a run in Jig's tree --------------------------------------------------------------------------------

const ff = (outcome: string, extra: { to?: string; message?: string } = {}): TreeNextFacts["ff"] => ({ outcome, from: "", to: extra.to ?? "", message: extra.message ?? "", where: "" });
const facts = (over: Partial<TreeNextFacts>): TreeNextFacts => ({
  state: "merged",
  base: "main",
  branch: "jig/upgrade-9.9.9",
  url: "",
  notMergedReason: "",
  baseOutcome: "fast-forwarded",
  ff: ff("fast-forwarded", { to: "0123456789abcdef0123" }),
  cur: "main",
  have: undefined,
  now: undefined,
  to: "9.9.9",
  ...over,
});

test("after a merge the words say what became of the base here", () => {
  assert.deepEqual(treeNextWords(facts({})), { before: ["upgrade: main here moved to 0123456789ab"], after: [] });
  assert.deepEqual(treeNextWords(facts({ baseOutcome: "up-to-date", ff: ff("up-to-date") })).before, ["upgrade: main here is up to date"]);
  assert.deepEqual(treeNextWords(facts({ baseOutcome: "blocked-by-changes", ff: ff("blocked-by-changes") })).before, [
    "next: your uncommitted changes stand in the way of moving main here; commit or set them aside, then run `jig refresh`",
  ]);
  assert.deepEqual(treeNextWords(facts({ baseOutcome: "verify-running", ff: ff("verify-running", { message: "`jig verify` is running in this checkout, which stands on main" }) })).before, [
    "next: main here has not moved, because `jig verify` is running in this checkout, which stands on main; run `jig refresh` or `jig upgrade --land` when it has finished",
  ]);
  // Anything else: the base's own words, else the outcome's name.
  assert.deepEqual(treeNextWords(facts({ baseOutcome: "checked-out-elsewhere", ff: ff("checked-out-elsewhere", { message: "main is checked out in /w" }) })).before, [
    "next: main here has not moved: main is checked out in /w; `jig refresh` or `jig upgrade --land` brings it",
  ]);
  assert.deepEqual(treeNextWords(facts({ baseOutcome: "diverged", ff: ff("diverged") })).before, ["next: main here has not moved: diverged; `jig refresh` or `jig upgrade --land` brings it"]);
});

test("after a merge the checkout's own branch is named: an old upgrade branch is no longer needed, a task branch takes the upgrade at the next merge", () => {
  assert.deepEqual(treeNextWords(facts({ cur: "jig/upgrade-0.41.0" })).after, [
    "next: jig/upgrade-0.41.0 is an older upgrade branch and is no longer needed; `git checkout main` when you are ready (nothing was switched for you)",
  ]);
  assert.deepEqual(treeNextWords(facts({ cur: "task/elsewhere", have: "0.50.0", now: "9.9.9" })).after, [
    "next: task/elsewhere is still on Jig 0.50.0; it takes Jig 9.9.9 when you next merge main into it (`git merge main`)",
  ]);
  assert.deepEqual(treeNextWords(facts({ cur: "task/elsewhere", have: "", now: "" })).after, [], "a task branch already on the base's version is not told");
  assert.deepEqual(treeNextWords(facts({ cur: "task/elsewhere", have: "", now: "9.9.9" })).after, [
    "next: task/elsewhere is still on Jig unknown; it takes Jig 9.9.9 when you next merge main into it (`git merge main`)",
  ]);
  assert.deepEqual(treeNextWords(facts({ cur: "task/elsewhere", have: "0.50.0", now: "" })).after, [
    "next: task/elsewhere is still on Jig 0.50.0; it takes Jig 9.9.9 when you next merge main into it (`git merge main`)",
  ]);
  assert.deepEqual(treeNextWords(facts({ cur: "" })).after, [], "a detached HEAD is not told");
});

test("an upgrade not merged says where it waits, with the reason the merge was not made", () => {
  const w = (over: Partial<TreeNextFacts>): ReturnType<typeof treeNextWords> => treeNextWords(facts({ state: "not-merged", ...over }));
  assert.deepEqual(w({ url: PR }), {
    before: [`next: this upgrade is on branch jig/upgrade-9.9.9 (${PR}); once it is merged into main, run \`jig upgrade --land\` to bring it here`],
    after: [],
  });
  assert.deepEqual(w({ url: PR, notMergedReason: "a check failed" }).before, [
    `next: jig/upgrade-9.9.9 is on origin and its pull request is open (${PR}); Jig did not merge it (a check failed). Run \`jig upgrade\` again to carry it on, or merge it yourself and run \`jig upgrade --land\``,
  ]);
  assert.deepEqual(w({}).before, ["next: this upgrade is on branch jig/upgrade-9.9.9; once it is merged into main, run `jig upgrade --land` to bring it here"]);
  assert.deepEqual(treeNextWords(facts({ state: "pushed" })), {
    before: ["next: this upgrade is pushed on branch jig/upgrade-9.9.9; the pull request is yours; once it is merged into main, run `jig upgrade --land`"],
    after: [],
  });
});

test("an older version's branch is named as superseded, never deleted by this run", () => {
  assert.equal(
    supersededNote("jig/upgrade-0.41.0", "here, origin", "main", "9.9.9"),
    "note: jig/upgrade-0.41.0 (here, origin) is superseded: main now has Jig 9.9.9, which carries what it had; it is no longer needed; housekeeping deletes it, and closes its pull request at agent.git pr or above, when only Jig's commits are on it, and otherwise leaves it to you",
  );
});

// --- the words after a run in the checkout ------------------------------------------------------------------------------

test("in the checkout the words say where the upgrade waits and the way back", () => {
  const n = (over: Partial<Parameters<typeof nextWords>[0]>): string[] =>
    nextWords({ branch: "jig/upgrade-9.9.9", base: "main", merged: false, shipBackOn: "", backOn: "", prev: "task/x", ...over });
  assert.deepEqual(n({ branch: "" }), []);
  assert.deepEqual(n({}), [
    "next: this upgrade is on branch jig/upgrade-9.9.9; once it is merged into main, merge that into the branches still in progress",
    "next: to go back to what you were doing: `git checkout task/x`",
  ]);
  assert.deepEqual(n({ prev: "jig/upgrade-9.9.9" }), ["next: this upgrade is on branch jig/upgrade-9.9.9; once it is merged into main, merge that into the branches still in progress"]);
  assert.deepEqual(n({ backOn: "main" }), [
    "next: this upgrade is on branch jig/upgrade-9.9.9; once it is merged into main, merge that into the branches still in progress",
    "next: to change the upgrade before it is merged: `git checkout jig/upgrade-9.9.9`",
  ]);
  assert.deepEqual(n({ merged: true }), [
    "next: this upgrade is merged into main; merge that into the branches still in progress",
    "next: to go back to what you were doing: `git checkout task/x`",
  ]);
  // A merge this run made leaves the checkout where it was sent back to: only a branch of other work is told of.
  assert.deepEqual(n({ merged: true, shipBackOn: "main" }), ["next: to go back to what you were doing: `git checkout task/x`, then `git merge main` to bring the upgrade into it"]);
  assert.deepEqual(n({ merged: true, shipBackOn: "main", prev: "main" }), []);
  assert.deepEqual(n({ merged: true, shipBackOn: "main", prev: "jig/upgrade-9.9.9" }), []);
});

test("a refused commit in Jig's tree is a hook's when the project names a hooks path or has an executable pre-commit hook", () => {
  assert.equal(hookRefused("", false), false);
  assert.equal(hookRefused(".githooks", false), true);
  assert.equal(hookRefused("", true), true);
});

// --- handing the run to the source's own jig ----------------------------------------------------------------------------

const hand = (over: Partial<Parameters<typeof handoffPlan>[0]> = {}): ReturnType<typeof handoffPlan> =>
  handoffPlan({ running: "1.3.0", to: "9.9.9", source: "/src/jig", handed: false, launcher: "/src/jig/scripts/jig", quiet: false, unreleased: false, json: false, ...over });

test("a run older than its source hands the whole run to the source's own jig, in the arguments bash passes", () => {
  assert.deepEqual(hand(), { kind: "hand", line: "upgrade: this jig is 1.3.0; handing the upgrade to 9.9.9 from /src/jig", args: ["upgrade", "--from", "/src/jig"], launcher: "/src/jig/scripts/jig" });
  assert.deepEqual((hand({ quiet: true, unreleased: true, json: true }) as { args: string[] }).args, ["upgrade", "--from", "/src/jig", "--quiet", "--unreleased", "--json"]);
  assert.deepEqual((hand({ json: true }) as { args: string[] }).args, ["upgrade", "--from", "/src/jig", "--json"]);
  assert.deepEqual((hand({ unreleased: true }) as { args: string[] }).args, ["upgrade", "--from", "/src/jig", "--unreleased"]);
});

test("a source that is not newer is handed nothing", () => {
  assert.deepEqual(hand({ to: "1.3.0" }), { kind: "none" });
  assert.deepEqual(hand({ to: "1.2.9" }), { kind: "none" });
  assert.deepEqual(hand({ to: "1.3.0+abc1234" }), { kind: "none" });
  // Not newer, whatever else is true of it: no port, or a run handed over already, say nothing here.
  assert.deepEqual(hand({ to: "1.3.0", launcher: undefined, handed: true }), { kind: "none" });
});

test("a run handed over already, still older than its source, refuses; so does a source without the port", () => {
  assert.deepEqual(hand({ handed: true }), {
    kind: "refuse",
    message: "upgrade: this jig is 1.3.0 and /src/jig holds 9.9.9; nothing was changed. Run `jig self-update`, then `jig upgrade`",
  });
  assert.deepEqual(hand({ launcher: undefined }), {
    kind: "refuse",
    message:
      "upgrade: this jig is 1.3.0 and /src/jig holds 9.9.9, which has no TypeScript port to hand the upgrade to; nothing was changed. Run that source's own jig: `bash /src/jig/scripts/jig upgrade --from /src/jig`",
  });
  // A run handed over is refused before the missing port is looked at.
  assert.match((hand({ handed: true, launcher: undefined }) as { message: string }).message, /Run `jig self-update`/);
});

// --- the data object of `--json` -----------------------------------------------------------------------------------------

function data(over: Partial<Data> = {}): Data {
  return {
    mode: "copy",
    dry: false,
    from: "0.50.0",
    to: "9.9.9",
    outcome: "upgraded",
    counts: [3, 1, 0, 0],
    level: "merge",
    levelKey: "upgrade.merge",
    mergeBy: "agent",
    commit: "abc",
    steps: [],
    stops: [],
    pushed: true,
    url: PR,
    merged: false,
    path: "tree",
    ignored: [],
    fellBack: "",
    notMergedCode: "",
    notMergedReason: "",
    base: "",
    superseded: [],
    branches: [],
    hooks: [],
    ...over,
  };
}
const parsed = (s: string): { git: Record<string, unknown> } & Record<string, unknown> => JSON.parse(s) as { git: Record<string, unknown> } & Record<string, unknown>;

test("the data of a run that was not merged says why, with the cache's keys null where nothing is known", () => {
  const j = jsonData(data({ notMergedCode: "ci-red", notMergedReason: "a check failed" }), "jig/upgrade-9.9.9");
  assert.ok(j.includes('"merged":false'), j);
  assert.ok(j.includes('"not_merged":{"code":"ci-red","reason":"a check failed"}'), j);
  assert.ok(j.includes('"merge_by":"agent"'), j);
  assert.ok(j.includes('"level_key":"upgrade.merge"'), j);
  assert.ok(j.includes('"base":null'), j);
  assert.ok(j.includes('"path":"tree","ignored":[],"fell_back":null'), j);
  assert.equal(parsed(j).git["branch"], "jig/upgrade-9.9.9");
  assert.ok(jsonData(data({ notMergedCode: "ci-none", notMergedReason: "checks ran none" }), "b").includes('"code":"ci-none"'));
  assert.ok(jsonData(data(), "b").includes('"not_merged":null'));
});

test("the data of a run that fell back to the checkout names the path, what is ignored and why", () => {
  const j = jsonData(data({ level: "merge", levelKey: "agent.git", path: "checkout", ignored: [".codex/skills/jig-newthing/SKILL.md"], fellBack: "gitignored", merged: true }), "jig/upgrade-9.9.9");
  assert.ok(j.includes('"level":"merge"'), j);
  assert.ok(j.includes('"level_key":"agent.git","path":"checkout","ignored":[".codex/skills/jig-newthing/SKILL.md"],"fell_back":"gitignored","merge_by":"agent"'), j);
  assert.ok(jsonData(data({ path: "checkout", fellBack: "pre-commit-hook", mergeBy: "human" }), "b").includes('"path":"checkout","ignored":[],"fell_back":"pre-commit-hook","merge_by":"human"'));
});

test("the data of a run that staged and a run that did nothing, and the base's outcome", () => {
  const staged = jsonData(data({ outcome: "staged", commit: "", level: "none", levelKey: "agent.git", pushed: false, url: "" }), "");
  assert.equal(parsed(staged)["outcome"], "staged");
  assert.equal(parsed(staged).git["level"], "none");
  assert.equal(parsed(staged).git["pushed"], false);
  assert.equal(parsed(staged).git["branch"], null);
  // No commit and not staged: no git object at all.
  const nothing = jsonData(data({ outcome: "nothing-to-do", commit: "" }), "");
  assert.equal(parsed(nothing)["git"], null);
  assert.ok(jsonData(data({ merged: true, base: "verify-running" }), "b").includes('"base":"verify-running"'));
  assert.ok(jsonData(data({ superseded: ["jig/upgrade-0.41.0"] }), "b").includes('"superseded":["jig/upgrade-0.41.0"]'));
  // A dry run lists what would stop it, and its manual steps lose their dash.
  const dry = jsonData(data({ dry: true, outcome: "planned", commit: "", stops: ["the working tree has uncommitted changes"], steps: ["- Do the thing."] }), "");
  assert.ok(dry.includes('"dry_run":true'), dry);
  assert.ok(dry.includes('"would_stop":["the working tree has uncommitted changes"]'), dry);
  assert.ok(dry.includes('"manual_steps":["Do the thing."]'), dry);
  assert.ok(jsonData(data({ from: "" }), "b").includes('"from":null'));
});

test("the commit message of an upgrade names both versions, its summary and its manual steps", () => {
  assert.equal(messageText("0.50.0", "9.9.9", "jig upgrade: 1 placed", ["- Do the thing."]), "Upgrade Jig 0.50.0 -> 9.9.9\n\njig upgrade: 1 placed\n\nManual steps:\n- Do the thing.\n\nUpgrading: https://jig.fapost.in/upgrading\n");
  assert.ok(messageText("", "9.9.9", "s", []).startsWith("Upgrade Jig unknown -> 9.9.9\n"));
});

// --- what a project that lints its tree is told ---------------------------------------------------------------------------

test("a project that lints its tree is told to ignore the bundle, one step for each tool it configures", (t) => {
  const dir = tmpDir(t);
  assert.deepEqual(lintIgnoreSteps(dir), []);
  fs.writeFileSync(path.join(dir, "eslint.config.mjs"), "export default [];\n");
  const eslint = lintIgnoreSteps(dir);
  assert.equal(eslint.length, 1);
  assert.ok((eslint[0] ?? "").startsWith("- Add `.ai/scripts/**` to ESLint's ignores (`globalIgnores` or `ignores` in eslint.config"), eslint.join("\n"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ prettier: {} }));
  fs.writeFileSync(path.join(dir, "biome.json"), "{}\n");
  const steps = lintIgnoreSteps(dir);
  assert.equal(steps.length, 3);
  assert.ok(steps[1]?.includes("Prettier's ignores (.prettierignore)"), steps.join("\n"));
  assert.ok(steps[2]?.includes("Biome's ignores"), steps.join("\n"));
  // The key of package.json configures ESLint, and a file Prettier, as well.
  fs.rmSync(path.join(dir, "eslint.config.mjs"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ eslintConfig: {} }));
  fs.writeFileSync(path.join(dir, ".prettierrc"), "{}\n");
  assert.deepEqual(lintIgnoreSteps(dir).map((s) => /to (\w+)'s/.exec(s)?.[1]), ["ESLint", "Prettier", "Biome"]);
  // An unreadable package.json configures nothing.
  fs.rmSync(path.join(dir, ".prettierrc"));
  fs.rmSync(path.join(dir, "biome.json"));
  fs.writeFileSync(path.join(dir, "package.json"), "not json");
  assert.deepEqual(lintIgnoreSteps(dir), []);
});

// --- the landing --------------------------------------------------------------------------------------------------------

const row = (head: string, state: string, extra: { sha?: string; url?: string } = {}): { head: string; state: string; sha: string; url: string } => ({ head, state, sha: extra.sha ?? "abc", url: extra.url ?? `https://x/${head}` });
const pick = (prs: ReturnType<typeof row>[], o: { cur?: string; have?: string; local?: string[]; isJigs?: (b: string) => boolean } = {}): ReturnType<typeof pickLanding> =>
  pickLanding(prs, { cur: o.cur ?? "main", have: o.have ?? "0.50.0", local: new Set(o.local ?? []), isJigs: o.isJigs ?? (() => true) });

test("the landing is the newest merged upgrade that has something left to do here", () => {
  // Newer than the base: landed.
  assert.equal(pick([row("jig/upgrade-9.9.9", "merged")]).pick?.head, "jig/upgrade-9.9.9");
  // Not newer than the base, and no branch of it here: nothing to do.
  assert.equal(pick([row("jig/upgrade-0.50.0", "merged")]).pick, undefined);
  assert.equal(pick([row("jig/upgrade-0.40.0", "merged")], { have: "0.50.0" }).pick, undefined);
  // Not newer, but this clone still has the branch (only the set of local branches decides it).
  assert.equal(pick([row("jig/upgrade-0.50.0", "merged")], { local: ["jig/upgrade-0.50.0"] }).pick?.head, "jig/upgrade-0.50.0");
  assert.equal(pick([row("jig/upgrade-0.50.0", "merged")], { local: ["jig/upgrade-1.0.0"] }).pick, undefined);
  // Standing on its branch: its own, whatever the base has.
  assert.equal(pick([row("jig/upgrade-0.50.0", "merged")], { cur: "jig/upgrade-0.50.0" }).pick?.head, "jig/upgrade-0.50.0");
  // A base that records no version takes any version.
  assert.equal(pick([row("jig/upgrade-0.1.0", "merged")], { have: "" }).pick?.head, "jig/upgrade-0.1.0");
  // The first one that qualifies: the forge lists the newest first.
  assert.equal(pick([row("jig/upgrade-0.40.0", "merged"), row("jig/upgrade-9.9.9", "merged"), row("jig/upgrade-9.9.8", "merged")]).pick?.head, "jig/upgrade-9.9.9");
});

test("on an upgrade branch only its own pull request counts; a branch that is not Jig's never does", () => {
  const prs = [row("jig/upgrade-9.9.9", "merged"), row("jig/upgrade-9.9.8", "merged")];
  assert.equal(pick(prs, { cur: "jig/upgrade-9.9.8" }).pick?.head, "jig/upgrade-9.9.8");
  assert.equal(pick(prs, { cur: "jig/upgrade-9.9.7" }).pick, undefined);
  assert.equal(pick(prs, { isJigs: (b) => b !== "jig/upgrade-9.9.9" }).pick?.head, "jig/upgrade-9.9.8");
});

test("an upgrade whose pull request is open is named when nothing else can be landed, the first open one", () => {
  const prs = [row("jig/upgrade-9.9.9", "open", { url: "u1" }), row("jig/upgrade-9.9.8", "open", { url: "u2" }), row("jig/upgrade-9.9.7", "closed")];
  assert.deepEqual(pick(prs), { pick: undefined, openHead: "jig/upgrade-9.9.9", openUrl: "u1" });
  // A merged one beside it is landed, and the open one is still named.
  const both = pick([row("jig/upgrade-9.9.9", "open", { url: "u1" }), row("jig/upgrade-9.9.8", "merged")]);
  assert.equal(both.pick?.head, "jig/upgrade-9.9.8");
  assert.equal(both.openHead, "jig/upgrade-9.9.9");
  assert.deepEqual(pick([]), { pick: undefined, openHead: "", openUrl: "" });
});

const landed = (over: Partial<Landed> = {}): Landed => ({
  outcome: "landed",
  from: "0.50.0",
  to: "9.9.9",
  branch: "jig/upgrade-9.9.9",
  url: PR,
  commit: "abc123",
  level: "commit",
  base: "main",
  onBase: true,
  deleted: true,
  deletedOrigin: false,
  ...over,
});

test("the data of a landing is one object in the shape of `jig upgrade --json` with `land` beside it", () => {
  assert.equal(
    landJson(landed(), "copy"),
    `{"mode":"copy","dry_run":false,"from":"0.50.0","to":"9.9.9","outcome":"landed","files":null,"git":{"level":"commit","branch":"jig/upgrade-9.9.9","commit":"abc123","pushed":true,"pull_request":"${PR}","merged":true},"land":{"base":"main","checkout_on_base":true,"branch_deleted":true,"origin_branch_deleted":false},"manual_steps":[],"would_stop":[]}`,
  );
  const stayed = landJson(landed({ onBase: false, deletedOrigin: true, deleted: false, url: "", commit: "" }), "");
  assert.ok(stayed.includes('"mode":null'), stayed);
  assert.ok(stayed.includes('"commit":null,"pushed":true,"pull_request":null'), stayed);
  assert.ok(stayed.includes('"land":{"base":"main","checkout_on_base":false,"branch_deleted":false,"origin_branch_deleted":true}'), stayed);
  assert.equal(
    landJson(landed({ outcome: "nothing-to-do", branch: "" }), "copy"),
    '{"mode":"copy","dry_run":false,"from":"0.50.0","to":"9.9.9","outcome":"nothing-to-do","files":null,"git":null,"land":null,"manual_steps":[],"would_stop":[]}',
  );
});

// --- `--accept-commits` --------------------------------------------------------------------------------------------------

const SHA = "a1".repeat(20);

test("--accept-commits takes a full commit id, never with --dry-run, and --land and --branches take none", () => {
  assert.equal(parseUpgradeFlags(["--accept-commits", SHA]).accept, SHA);
  const refused = (args: readonly string[], words: RegExp): void => {
    assert.throws(
      () => parseUpgradeFlags(args),
      (e: unknown) => e instanceof JigError && e.code === "usage" && words.test(e.message),
      args.join(" "),
    );
  };
  refused(["--accept-commits"], /requires the full commit id/);
  refused(["--accept-commits", SHA.slice(0, 12)], /requires the full commit id/);
  refused(["--accept-commits", SHA, "--dry-run"], /cannot be combined with --dry-run/);
  assert.throws(() => parseLandFlags(["--land", "--accept-commits", SHA]), JigError);
  assert.throws(() => parseBranchesFlags(["--branches", "--accept-commits", SHA]), JigError);
});

test("a run handed to a newer jig keeps the flag, and the words after an unmerged run repeat it", () => {
  assert.deepEqual((hand({ accept: SHA, unreleased: true, json: true }) as { args: string[] }).args, [
    "upgrade",
    "--from",
    "/src/jig",
    "--unreleased",
    "--accept-commits",
    SHA,
    "--json",
  ]);
  const retry = `jig upgrade --accept-commits ${SHA} --from /src/jig`;
  const words = treeNextWords(facts({ state: "not-merged", notMergedReason: "the checks failed", retry })).before[0] as string;
  assert.ok(words.includes(`Run \`${retry}\` again to carry it on`), words);
});

test("after a merge, a branch that is still checked out is said to be kept, with how to remove it", () => {
  const branch = facts({}).branch;
  const here = treeNextWords(facts({ cur: branch, openAt: "/p" })).after.join("\n");
  assert.match(here, /this checkout stands on .*kept it, here and on origin/);
  assert.ok(here.includes(`git push origin --delete ${branch}`), here);
  assert.doesNotMatch(here, /older upgrade branch/);
  const elsewhere = treeNextWords(facts({ cur: "main", openAt: "/w/fix" })).after.join("\n");
  assert.match(elsewhere, /checked out in \/w\/fix.*kept it, here and on origin/);
});
