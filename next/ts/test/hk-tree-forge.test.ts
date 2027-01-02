// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK3: what a run keeps of the forge's answer
// in the forge cache (lib/forgecache.sh; schemas/json.md), the GitLab merge request of an upgrade that reaches `jig status`, the
// status page a run redraws, and the daily check of the newest release. `jig housekeeping` runs in-process on a project in a real
// git repository, `gh` and `glab` answered from a table that records every call.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hkPlainProject, hkProject, housekeeping, outOf, runtimePath } from "./hk-policy-helpers.ts";
import { cacheRows, ghLists, jigInstalled, rawCacheRows, tabs, withPrograms } from "./hk-tree-helpers.ts";
import { cleanEnv, proc, repoRoot, setDeclaredVersion, tmpDir } from "./helpers.ts";
import { forge, git, jig } from "./task-helpers.ts";
import type { Forge, JigOpts, TestCtx } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");
const cacheFile = (dir: string): string => path.join(dir, ".ai", "runtime", "forge-cache");

// --- the forge cache (lib/forgecache.sh; schemas/json.md) ------------------------------------------------------------------
// What a run heard from the forge is kept for the reads that never ask it: `<head> <base> <state> <ci> <fetched_at> ...` per pull
// request, CI and the review only for the open ones, asked in a second list call.

/** GitHub as the project's forge, with an origin on github.com. */
function onGithub(dir: string): void {
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
}

test("a run keeps the forge's answer in the forge cache, two list calls whatever the number of tasks", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { f, o } = ghLists(
    t,
    [
      tabs("task/a", "main", "OPEN", "aaa", "https://github.com/example/example/pull/1"),
      tabs("task/b", "epic/x", "MERGED", "bbb"),
      tabs("task/c", "main", "CLOSED", "ccc"),
      tabs("task/d", "main", "OPEN", "ddd"),
    ],
    [tabs("task/a", "main", "green", "CONFLICTING"), tabs("task/d", "main", "weird", "UNKNOWN")],
  );

  await housekeeping(dir, [], o);
  // Normalised states; CI for open requests only, and `-` for a word the cache does not know rather than whatever the forge said.
  // The head and the address follow, `-` where the forge said nothing; then whether the forge can merge an open one, `-` where it
  // did not say.
  assert.deepEqual(cacheRows(dir), [
    tabs("task/a", "main", "open", "green", "T", "aaa", "https://github.com/example/example/pull/1", "conflicting", "-", "-"),
    tabs("task/b", "epic/x", "merged", "-", "T", "bbb", "-", "-", "-", "-"),
    tabs("task/c", "main", "closed", "-", "T", "ccc", "-", "-", "-", "-"),
    tabs("task/d", "main", "open", "-", "T", "ddd", "-", "-", "-", "-"),
  ]);
  const lists = f.calls.filter((c) => c.startsWith("gh pr list"));
  assert.equal(lists.length, 2, f.calls.join("\n"));
  const all = f.calls.join("\n");
  assert.ok(all.includes("--state open"), all);
  assert.ok(all.includes("statusCheckRollup,mergeable"), all);
  // No `:` in either call: under Git Bash, MSYS rewrites an argument holding `/` with `:` (conventions/shell.md), and the --jq
  // filters hold `/`.
  assert.ok(!all.includes(":"), all);
  // The review fields are asked in that same call, not in a third.
  assert.ok(all.includes("reviewDecision,latestReviews,reviewRequests"), all);
  assert.deepEqual(fs.readdirSync(path.dirname(cacheFile(dir))).filter((n) => n.startsWith("forge-cache.tmp.")), []);
});

test("the forge cache keeps the states when the checks do not answer", async (t) => {
  // The checks failing to answer leave CI unknown, never the states unwritten.
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { o } = ghLists(t, [tabs("task/a", "main", "OPEN", "aaa")], "FAIL");

  await housekeeping(dir, [], o);
  assert.deepEqual(cacheRows(dir), [tabs("task/a", "main", "open", "-", "T", "aaa", "-", "-", "-", "-")]);
});

test("the forge cache is kept as it was when the forge does not answer", async (t) => {
  // A run that heard nothing (the forge failed, there is none, or the run is dry) leaves the last cache as it is, every entry with
  // the time it was heard.
  const dir = hkPlainProject(t);
  onGithub(dir);
  fs.mkdirSync(path.dirname(cacheFile(dir)), { recursive: true });
  const before = tabs("task/a", "main", "open", "green", "2026-10-01T00:00:00Z");
  fs.writeFileSync(cacheFile(dir), `${before}\n`);
  const failing = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    { cmd: "gh", match: /^pr /, answer: { code: 1 } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);

  await housekeeping(dir, [], { forge: failing, env: withPrograms(t) });
  assert.equal(read(cacheFile(dir)), `${before}\n`);
});

test("the forge cache is not written without a forge", async (t) => {
  const dir = hkPlainProject(t);
  await housekeeping(dir);
  assert.ok(!fs.existsSync(cacheFile(dir)));
});

test("a dry run writes no forge cache and does not ask the checks for one", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { f, o } = ghLists(t, [tabs("task/a", "main", "OPEN", "aaa")], [tabs("task/a", "main", "green")]);

  await housekeeping(dir, ["--dry-run"], o);
  assert.ok(!fs.existsSync(cacheFile(dir)));
  // Nor are the checks asked for a cache that is not written.
  assert.ok(!f.calls.join("\n").includes("--state open"), f.calls.join("\n"));
});

test("the forge cache keeps the review of an open pull request, decided once", async (t) => {
  // The review of every open pull request comes from the open list, in the same call as the checks: a change request wins, a
  // requested reviewer is waited for, and an approval needs nobody waited for. A merged pull request has none; an open one whose row
  // carries no review fields has none either.
  const dir = hkPlainProject(t);
  onGithub(dir);
  const u = "https://github.com/example/example/pull";
  const { f, o } = ghLists(
    t,
    [
      tabs("task/a", "staging", "OPEN", "aaa", `${u}/1`),
      tabs("task/b", "staging", "OPEN", "bbb", `${u}/2`),
      tabs("task/c", "staging", "OPEN", "ccc", `${u}/3`),
      tabs("task/d", "staging", "OPEN", "ddd", `${u}/4`),
      tabs("task/e", "staging", "OPEN", "eee", `${u}/5`),
      tabs("task/f", "staging", "MERGED", "fff", `${u}/6`),
      tabs("task/g", "staging", "OPEN", "1ab", `${u}/7`),
    ],
    [
      tabs("task/a", "staging", "green", "MERGEABLE", "aaa", `${u}/1`, "APPROVED", "APPROVED", "-"),
      tabs("task/b", "staging", "green", "MERGEABLE", "bbb", `${u}/2`, "-", "CHANGES_REQUESTED,APPROVED", "al"),
      tabs("task/c", "staging", "pending", "MERGEABLE", "ccc", `${u}/3`, "REVIEW_REQUIRED", "-", "ann,bo"),
      tabs("task/d", "staging", "none", "-", "ddd", `${u}/4`, "REVIEW_REQUIRED", "-", "-"),
      tabs("task/e", "staging", "none", "-", "eee", `${u}/5`, "-", "APPROVED", "-"),
      tabs("task/g", "staging", "none", "-", "1ab", `${u}/7`, "SOMETHING_NEW", "-", "-"),
    ],
  );

  await housekeeping(dir, [], o);
  assert.deepEqual(cacheRows(dir), [
    tabs("task/a", "staging", "open", "green", "T", "aaa", `${u}/1`, "mergeable", "approved", "-"),
    tabs("task/b", "staging", "open", "green", "T", "bbb", `${u}/2`, "mergeable", "changes", "-"),
    tabs("task/c", "staging", "open", "pending", "T", "ccc", `${u}/3`, "mergeable", "waiting", "ann,bo"),
    tabs("task/d", "staging", "open", "none", "T", "ddd", `${u}/4`, "-", "none", "-"),
    tabs("task/e", "staging", "open", "none", "T", "eee", `${u}/5`, "-", "approved", "-"),
    tabs("task/f", "staging", "merged", "-", "T", "fff", `${u}/6`, "-", "-", "-"),
    tabs("task/g", "staging", "open", "none", "T", "1ab", `${u}/7`, "-", "-", "-"),
  ]);
  assert.equal(f.calls.filter((c) => c.startsWith("gh pr list")).length, 2);
});

test("the forge cache adds an open pull request the full list lacks", async (t) => {
  // A pull request open but older than the newest 200 is not in the list of all: the open list still has it, and it gets its own row
  // after the others.
  const dir = hkPlainProject(t);
  onGithub(dir);
  const u = "https://github.com/example/example/pull";
  const { o } = ghLists(
    t,
    [tabs("task/a", "main", "OPEN", "aaa", `${u}/1`)],
    [
      tabs("task/a", "main", "green", "-", "aaa", `${u}/1`, "-", "-", "-"),
      tabs("task/old", "staging", "red", "CONFLICTING", "0a1d", `${u}/9`, "APPROVED", "APPROVED", "-"),
    ],
  );

  await housekeeping(dir, [], o);
  assert.deepEqual(cacheRows(dir), [
    tabs("task/a", "main", "open", "green", "T", "aaa", `${u}/1`, "-", "none", "-"),
    tabs("task/old", "staging", "open", "red", "T", "0a1d", `${u}/9`, "conflicting", "approved", "-"),
  ]);
});

// --- GitLab: no approvals in its list, no pipeline, the review of staging merge requests asked once ----------------------------

const MR = "https://gitlab.com/example/example/-/merge_requests";

/** GitLab as the project's forge, an origin on gitlab.com, and a `glab` answering from `answer`; every call is recorded. */
function onGitlab(t: TestCtx, dir: string, answer: (args: readonly string[]) => { code: number; stdout?: string }): { f: Forge; o: JigOpts } {
  setConfig(dir, "forge", "gitlab");
  git(dir, "remote", "add", "origin", "https://gitlab.com/example/example.git");
  const f = forge([
    { cmd: "glab", match: /^auth/, answer: { code: 0 } },
    { cmd: "glab", match: /^/, answer },
  ]);
  return { f, o: { forge: f, env: withPrograms(t) } };
}

const STAGING_CONFIG = "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\ngit.flow: staging\ngit.staging_branch: staging\n";

test("the forge cache asks GitLab for the review of staging merge requests, once for each that qualifies", async (t) => {
  // GitLab's list has no approvals: on the staging flow each open merge request into the staging branch is asked about once, and
  // no other row is.
  const dir = hkProject(t, STAGING_CONFIG);
  const { f, o } = onGitlab(t, dir, (args) => {
    if (args[0] === "mr" && args[1] === "list") {
      return {
        code: 0,
        stdout: `[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"aaa","web_url":"${MR}/1"},{"iid":2,"source_branch":"task/b","target_branch":"main","state":"opened","sha":"bbb","web_url":"${MR}/2"},{"iid":3,"source_branch":"task/c","target_branch":"staging","state":"merged","sha":"ccc","web_url":"${MR}/3"}]\n`,
      };
    }
    if (args[0] === "mr") return { code: 0, stdout: '{"iid":1,"reviewers":[]}\n' };
    if (args[0] === "api") return { code: 0, stdout: '{"approved_by":[{"user":{"username":"ann"}}],"approvals_left":0}\n' };
    return { code: 0 };
  });

  await housekeeping(dir, [], o);
  assert.deepEqual(cacheRows(dir), [
    tabs("task/a", "staging", "open", "-", "T", "aaa", `${MR}/1`, "-", "approved", "-", "T"),
    tabs("task/b", "main", "open", "-", "T", "bbb", `${MR}/2`, "-", "-", "-"),
    tabs("task/c", "staging", "merged", "-", "T", "ccc", `${MR}/3`, "-", "-", "-"),
  ]);
  // One approvals call, for the one merge request that qualifies.
  assert.equal(f.calls.filter((c) => c.startsWith("glab api ")).length, 1, f.calls.join("\n"));
});

test("the forge cache reuses a GitLab review while the head commit is unchanged and the ask is recent", async (t) => {
  // A merge request whose head commit has not changed and whose review the cache heard a moment ago is not asked about again:
  // housekeeping makes no call of its own for it. A new head commit, or an entry heard long ago, is asked.
  const dir = hkProject(t, STAGING_CONFIG);
  let sha = "aaa";
  let approvals = '{"approved_by":[],"approvals_left":1}\n';
  const { f, o } = onGitlab(t, dir, (args) => {
    if (args[0] === "mr" && args[1] === "list") {
      return { code: 0, stdout: `[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"${sha}","web_url":"${MR}/1"}]\n` };
    }
    if (args[0] === "mr") return { code: 0, stdout: '{"iid":1,"reviewers":[]}\n' };
    if (args[0] === "api") return { code: 0, stdout: approvals };
    return { code: 0 };
  });
  const count = (prefix: string): number => f.calls.filter((c) => c.startsWith(prefix)).length;
  const review = (): string | undefined => cacheRows(dir)[0]?.split("\t")[8];
  const stamp = (): string | undefined => rawCacheRows(dir)[0]?.[10];

  await housekeeping(dir, [], o);
  assert.equal(review(), "none");
  assert.equal(count("glab api "), 1);
  const views = count("glab mr view");

  // Unchanged and fresh: the review is kept, nothing is asked, and the stamp of the ask is carried, not renewed.
  const first = stamp();
  assert.match(first ?? "", /^20/);
  approvals = '{"approved_by":[{"user":{"username":"ann"}}],"approvals_left":0}\n';
  await housekeeping(dir, [], o);
  assert.equal(review(), "none", "the review was asked again inside the window");
  assert.equal(count("glab api "), 1);
  assert.equal(count("glab mr view"), views);
  assert.equal(stamp(), first, "the reused review's stamp slid");

  // A new head commit: asked again, and the new answer is read.
  sha = "bbb";
  await housekeeping(dir, [], o);
  assert.equal(review(), "approved");
  assert.equal(count("glab api "), 2);

  // Asked long ago by its own stamp (the row's fetched_at is fresh): asked again, and a changed review is read.
  approvals = '{"approved_by":[],"approvals_left":1}\n';
  const rows = read(cacheFile(dir)).split("\n").map((l) => {
    if (l === "" || l.startsWith("#")) return l;
    const cols = l.split("\t");
    cols[10] = "2020-01-01T00:00:00Z";
    return cols.join("\t");
  });
  fs.writeFileSync(cacheFile(dir), rows.join("\n"));
  await housekeeping(dir, [], o);
  assert.equal(count("glab api "), 3);
  assert.equal(review(), "none");
});

test("the forge cache asks GitLab for no review off the staging flow", async (t) => {
  const dir = hkPlainProject(t);
  const { f, o } = onGitlab(t, dir, (args) =>
    args[0] === "mr"
      ? { code: 0, stdout: `[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"aaa","web_url":"${MR}/1"}]\n` }
      : { code: 0 },
  );

  await housekeeping(dir, [], o);
  assert.deepEqual(cacheRows(dir), [tabs("task/a", "staging", "open", "-", "T", "aaa", `${MR}/1`, "-", "-", "-")]);
  assert.equal(f.calls.filter((c) => c.startsWith("glab api ")).length, 0, f.calls.join("\n"));
});

test("the forge cache from GitLab has no CI and costs one call, with the merge request's own address", async (t) => {
  // GitLab's list carries states and no pipeline: CI stays unknown, and no call per merge request is made to learn it.
  const dir = hkPlainProject(t);
  const { f, o } = onGitlab(t, dir, (args) =>
    args[0] === "mr"
      ? {
          code: 0,
          stdout: `[{"iid":1,"source_branch":"task/a","target_branch":"main","state":"opened","author":{"web_url":"https://gitlab.com/someone"},"sha":"aaa","web_url":"${MR}/1","detailed_merge_status":"conflict","has_conflicts":true},{"iid":2,"source_branch":"task/b","target_branch":"main","state":"merged","sha":"bbb"}]\n`,
        }
      : { code: 0 },
  );

  await housekeeping(dir, [], o);
  // The merge request's own address, not its author's, which comes first.
  assert.deepEqual(cacheRows(dir), [
    tabs("task/a", "main", "open", "-", "T", "aaa", `${MR}/1`, "conflicting", "-", "-"),
    tabs("task/b", "main", "merged", "-", "T", "bbb", "-", "-", "-", "-"),
  ]);
  assert.equal(f.calls.filter((c) => c.startsWith("glab mr ")).length, 1, f.calls.join("\n"));
});

test("a GitLab merge request of an upgrade reaches the status page, in text and in JSON", async (t) => {
  // The GitLab project sees its upgrade waiting for a merge request as a GitHub project sees its pull request: GitLab's `opened` is
  // open in the cache, and `jig status` names it. The list asks for GitLab's largest page, so an upgrade behind 30 newer merge
  // requests stays in the cache.
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  const { f, o } = onGitlab(t, dir, (args) =>
    args[0] === "mr"
      ? {
          code: 0,
          stdout: `[{"iid":157,"source_branch":"jig/upgrade-9.9.9","target_branch":"main","state":"opened","author":{"web_url":"https://gitlab.com/someone"},"sha":"abc123","web_url":"${MR}/157","detailed_merge_status":"mergeable"}]\n`,
        }
      : { code: 0 },
  );

  await housekeeping(dir, [], o);
  assert.ok(f.calls.join("\n").includes("glab mr list --all --per-page 100 --output json"), f.calls.join("\n"));

  const json = await jig(dir, ["status", "--json"], o);
  assert.equal(json.code, 0, json.err);
  assert.ok(json.out.includes('"kind":"upgrade-pull-request-waiting"'), json.out);
  assert.ok(json.out.includes(`"url":"${MR}/157"`), json.out);
  const text = outOf(await jig(dir, ["status"], o));
  assert.ok(text.includes("upgrade pull request: jig/upgrade-9.9.9 into main open as of"), text);
  assert.ok(text.includes(`(${MR}/157)`), text);
});

// --- the live status page (jig_status_page_touch, common.sh) ---------------------------------------------------------------
// A non-dry run does a full redraw (`status --html`) when the page exists; `--dry-run` never creates or changes it; a run with no
// page creates none.

test("a run redraws an existing status page", async (t) => {
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  await jig(dir, ["status", "--html"]);
  assert.ok(read(runtimePath(dir, "status.html")).includes("Housekeeping has not run yet"));

  await housekeeping(dir);
  const page = read(runtimePath(dir, "status.html"));
  assert.ok(page.includes("Housekeeping last ran at"), page);
  assert.ok(!page.includes("Housekeeping has not run yet"), page);
});

test("a dry run does not create the status page", async (t) => {
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  const r = await housekeeping(dir, ["--dry-run"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(runtimePath(dir, "status.html")));
});

test("a dry run does not change an existing status page", async (t) => {
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  await jig(dir, ["status", "--html"]);
  const before = read(runtimePath(dir, "status.html"));

  await housekeeping(dir, ["--dry-run"]);
  assert.equal(read(runtimePath(dir, "status.html")), before);
});

test("a run without a status page creates none", async (t) => {
  const dir = hkPlainProject(t);
  jigInstalled(dir);
  await housekeeping(dir);
  assert.ok(!fs.existsSync(runtimePath(dir, "status.html")));
});

// --- the daily latest-release check (task status-says-a-newer-jig-exists) --------------------------------------------------
// housekeeping asks the same question doctor does (the newest release tag at the global framework checkout's origin), but
// unattended and once a run, writing the answer to .ai/runtime/latest-release for `jig status` to read without a network call of its
// own. The mechanics are proven against doctor and `jig version --json` already; these tests are about housekeeping's own wiring:
// gated on housekeeping.fetch exactly like its own fetch, and it must not fail the run when the network does not answer.

/** This run's PATH without a directory that holds a `jig`: a maintainer's global copy would be asked of its real origin. */
const PATH_NO_JIG = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")))
  .join(path.delimiter);

const gitIn = (dir: string, ...args: string[]): void => {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r.code, 0, r.stderr);
};

/** `_hk_release_source`: a minimal framework source root tagged v<version>. */
function releaseSource(t: TestCtx, version: string): string {
  const dir = tmpDir(t);
  for (const d of ["scripts", "skills", "templates"]) fs.cpSync(path.join(repoRoot, d), path.join(dir, d), { recursive: true });
  setDeclaredVersion(dir, version);
  gitIn(dir, "init", "-q", ".");
  gitIn(dir, "symbolic-ref", "HEAD", "refs/heads/main");
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-q", "-m", `v${version}`);
  gitIn(dir, "tag", "-a", `v${version}`, "-m", `v${version}`);
  return dir;
}

/** The environment in which the `jig` on PATH is the one of the framework checkout `src`. */
const globalJig = (src: string): Record<string, string> => ({ PATH: `${path.join(src, "scripts")}${path.delimiter}${PATH_NO_JIG}` });

test("the latest-release check records a newer release when there is one", async (t) => {
  const dir = hkProject(t, "git.base_branch: main\nforge: none\nhousekeeping.fetch: true\n");
  const src = releaseSource(t, "0.1.0");
  const upstream = `${src}.upstream`;
  t.after(() => fs.rmSync(upstream, { recursive: true, force: true }));
  gitIn(src, "init", "-q", "--bare", upstream);
  gitIn(upstream, "symbolic-ref", "HEAD", "refs/heads/main");
  gitIn(src, "remote", "add", "origin", upstream);
  gitIn(src, "push", "-q", "origin", "main", "--tags");
  const newer = tmpDir(t);
  gitIn(newer, "clone", "-q", upstream, ".");
  setDeclaredVersion(newer, "0.2.0");
  gitIn(newer, "add", "-A");
  gitIn(newer, "commit", "-q", "-m", "v0.2.0");
  gitIn(newer, "tag", "-a", "v0.2.0", "-m", "v0.2.0");
  gitIn(newer, "push", "-q", "origin", "main", "--tags");

  const r = await housekeeping(dir, [], { env: globalJig(src) });
  assert.equal(r.code, 0, outOf(r));
  const rec = read(runtimePath(dir, "latest-release"));
  assert.ok(rec.includes("latest=0.2.0"), rec);
  assert.ok(rec.includes("checked_at="), rec);
});

test("the latest-release check records failed when origin is unreachable", async (t) => {
  const dir = hkProject(t, "git.base_branch: main\nforge: none\nhousekeeping.fetch: true\n");
  const src = releaseSource(t, "0.1.0");
  gitIn(src, "remote", "add", "origin", path.join(src, "does-not-exist.git"));

  const r = await housekeeping(dir, [], { env: globalJig(src) });
  assert.equal(r.code, 0, outOf(r));
  const rec = read(runtimePath(dir, "latest-release"));
  assert.ok(rec.includes("failed"), rec);
  assert.ok(rec.includes("checked_at="), rec);
  assert.ok(!rec.includes("latest="), rec);
});

test("the latest-release check makes no request when housekeeping.fetch is false", async (t) => {
  const dir = hkPlainProject(t);
  const src = releaseSource(t, "0.1.0");
  gitIn(src, "remote", "add", "origin", path.join(src, "does-not-exist.git"));

  const r = await housekeeping(dir, [], { env: globalJig(src) });
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(runtimePath(dir, "latest-release")));
});
