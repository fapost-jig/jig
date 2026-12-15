// `jig refresh --forge`: what the forge says of the pull requests, read into the forge cache and nothing else — no fetch, no base
// moved. The two `gh pr list` calls, the answer when the forge fails or there is none, the `--json` shape, and the cache a worktree
// that borrows another checkout's tasks directory writes (the owner's). Rests on adr-20261112-refresh-brings-the-clone-up-to-origin.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hkPlainProject } from "./hk-policy-helpers.ts";
import { ghLists, rawCacheRows, tabs, withPrograms } from "./hk-tree-helpers.ts";
import { forge, git, jig, ok } from "./task-helpers.ts";
import { revisionDir } from "./writes-history-helpers.ts";
import type { JigOpts } from "./task-helpers.ts";
import { startFiled } from "./task-worktree-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const cacheFile = (dir: string): string => path.join(dir, ".ai", "runtime", "forge-cache");
const U = "https://github.com/example/example/pull";

function onGithub(dir: string): void {
  setConfig(dir, "forge", "github");
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
}

/** Every git call of the run, to show that none of them fetches or moves a ref. */
function gitCalls(): { calls: string[]; o: Pick<JigOpts, "wrapExec"> } {
  const calls: string[] = [];
  return {
    calls,
    o: {
      wrapExec: (inner) => (cmd, args, opts) => {
        if (cmd === "git") calls.push(args.join(" "));
        return inner(cmd, args, opts);
      },
    },
  };
}

const MOVES = /(^| )(fetch|merge|push|update-ref|branch -f|reset)( |$)/;

test("--forge writes the cache from the two list calls, fetches nothing and moves no ref", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { f, o } = ghLists(
    t,
    [tabs("task/a", "main", "OPEN", "aaa", `${U}/1`), tabs("task/b", "main", "MERGED", "bbb", `${U}/2`), tabs("task/c", "main", "CLOSED", "ccc")],
    [tabs("task/a", "main", "green", "MERGEABLE", "aaa", `${U}/1`, "APPROVED", "APPROVED", "-")],
  );
  const g = gitCalls();
  const refsBefore = git(dir, "for-each-ref", "--format=%(refname) %(objectname)");

  const r = await jig(dir, ["refresh", "--forge"], { ...o, ...g.o });
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.out, "forge: github: 3 pull requests, 1 open\n");
  const rows = rawCacheRows(dir);
  assert.deepEqual(
    rows.map((c) => [c[0], c[1], c[2], c[3], c[5], c[6], c[7], c[8], c[9]]),
    [
      ["task/a", "main", "open", "green", "aaa", `${U}/1`, "mergeable", "approved", "-"],
      ["task/b", "main", "merged", "-", "bbb", `${U}/2`, "-", "-", "-"],
      ["task/c", "main", "closed", "-", "ccc", "-", "-", "-", "-"],
    ],
  );
  assert.equal(f.calls.filter((c) => c.startsWith("gh pr list")).length, 2, f.calls.join("\n"));
  assert.deepEqual(g.calls.filter((c) => MOVES.test(c)), []);
  assert.ok(!fs.existsSync(path.join(dir, ".git", "FETCH_HEAD")));
  assert.equal(git(dir, "for-each-ref", "--format=%(refname) %(objectname)"), refsBefore);
});

test("--forge says one pull request in the singular", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { o } = ghLists(t, [tabs("task/a", "main", "MERGED", "aaa")], []);
  const r = await jig(dir, ["refresh", "--forge"], o);
  assert.equal(r.out, "forge: github: 1 pull request, 0 open\n");
});

test("a forge that does not answer is an answer: the old cache is byte-identical, exit 0", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  fs.mkdirSync(path.dirname(cacheFile(dir)), { recursive: true });
  const before = `${tabs("task/a", "main", "open", "green", "2026-10-01T00:00:00Z")}\n`;
  fs.writeFileSync(cacheFile(dir), before);
  const failing = forge([
    { cmd: "gh", match: /^auth/, answer: { code: 0 } },
    { cmd: "gh", match: /^pr /, answer: { code: 1 } },
    { cmd: "gh", match: /^/, answer: { code: 0 } },
  ]);
  const o: JigOpts = { forge: failing, env: withPrograms(t) };

  let r = await jig(dir, ["refresh", "--forge"], o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.out, "forge: unavailable (the forge did not answer)\n");
  assert.equal(fs.readFileSync(cacheFile(dir), "utf8"), before);

  r = await jig(dir, ["refresh", "--forge", "--json"], o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"data":{"forge":{"kind":"github","outcome":"unavailable","message":"the forge did not answer","pull_requests":0,"open":0,"fetched_at":null}}'), r.out);
  assert.equal(fs.readFileSync(cacheFile(dir), "utf8"), before);
});

test("with no forge the answer is none and no cache is made", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "forge", "none");
  const r = await jig(dir, ["refresh", "--forge"], { env: withPrograms(t) });
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.out, "forge: none (no forge configured (forge: none))\n");
  assert.ok(!fs.existsSync(cacheFile(dir)));
  const j = await jig(dir, ["refresh", "--forge", "--json"], { env: withPrograms(t) });
  assert.ok(j.out.includes('"forge":{"kind":"none","outcome":"none","message":"no forge configured (forge: none)","pull_requests":0,"open":0,"fetched_at":null}'), j.out);
});

test("--json: the envelope holds only the forge object, with the stamp written into the rows", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  const { o } = ghLists(t, [tabs("task/a", "main", "OPEN", "aaa"), tabs("task/b", "main", "OPEN", "bbb")], [tabs("task/a", "main", "red", "-", "aaa", "-", "-", "-", "-")]);
  const r = await jig(dir, ["refresh", "--forge", "--json"], o);
  assert.equal(r.code, 0, r.err + r.out);
  const env = JSON.parse(r.out) as { schema: number; data: Record<string, unknown> };
  assert.equal(env.schema, 1);
  assert.deepEqual(Object.keys(env.data), ["forge"]);
  const f = env.data.forge as Record<string, unknown>;
  assert.deepEqual(Object.keys(f), ["kind", "outcome", "message", "pull_requests", "open", "fetched_at"]);
  assert.equal(f.kind, "github");
  assert.equal(f.outcome, "written");
  assert.equal(f.message, null);
  assert.equal(f.pull_requests, 2);
  assert.equal(f.open, 2);
  assert.equal(f.fetched_at, rawCacheRows(dir)[0]?.[4]);
  assert.match(String(f.fetched_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});

test("the usage names --forge, and a stray argument is still refused", async (t) => {
  const dir = hkPlainProject(t);
  const h = await jig(dir, ["refresh", "--help"]);
  assert.equal(h.out, "usage: jig refresh [--forge] [--json]\n");
  const r = await jig(dir, ["refresh", "--forge", "bogus"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("refresh: unexpected argument: bogus; usage: jig refresh [--forge] [--json]"), r.out + r.err);
});

test("from a worktree that borrows the tasks directory, the owner's cache is written", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  // The worktree is cut from the commit, so the forge setting has to be in it.
  git(dir, "commit", "-q", "-am", "forge");
  await ok(dir, ["task", "new", "x1"]);
  const { r: started, wt } = await startFiled(dir, "x1");
  assert.equal(started.code, 0, started.err);
  assert.ok(fs.lstatSync(path.join(wt, ".ai", "workspace", "tasks")).isSymbolicLink(), "the worktree borrows the tasks directory");
  const { o } = ghLists(t, [tabs("task/a", "main", "MERGED", "aaa", `${U}/1`)], []);

  const r = await jig(wt, ["refresh", "--forge"], o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.out, "forge: github: 1 pull request, 0 open\n");
  assert.deepEqual(rawCacheRows(dir).map((c) => c.slice(0, 3)), [["task/a", "main", "merged"]]);
  assert.ok(!fs.existsSync(cacheFile(wt)), "the worktree has no cache of its own");
});

test("housekeeping still leaves a borrowing worktree's cache alone", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  // The worktree is cut from the commit, so the forge setting has to be in it.
  git(dir, "commit", "-q", "-am", "forge");
  await ok(dir, ["task", "new", "x1"]);
  const { wt } = await startFiled(dir, "x1");
  const { o } = ghLists(t, [tabs("task/a", "main", "MERGED", "aaa")], []);
  await jig(wt, ["housekeeping"], o);
  assert.ok(!fs.existsSync(cacheFile(dir)));
});


test("a poll that hears nothing new leaves the revision; a changed row raises it", async (t) => {
  // A program polls --forge while it holds a revision it read; a fetched_at moving alone must not make that revision stale.
  const dir = hkPlainProject(t);
  onGithub(dir);
  const all = [tabs("task/a", "main", "OPEN", "aaa", `${U}/1`)];
  const green = [tabs("task/a", "main", "green", "MERGEABLE", "aaa", `${U}/1`, "-", "-", "-")];
  let r = await jig(dir, ["refresh", "--forge"], ghLists(t, all, green).o);
  assert.equal(r.code, 0, r.err + r.out);
  const first = revisionDir(dir);
  r = await jig(dir, ["refresh", "--forge"], ghLists(t, all, green).o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(revisionDir(dir), first);
  const red = [tabs("task/a", "main", "red", "MERGEABLE", "aaa", `${U}/1`, "-", "-", "-")];
  r = await jig(dir, ["refresh", "--forge"], ghLists(t, all, red).o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(revisionDir(dir) > first, `revision stayed at ${first} after CI went red`);
});

test("checks that do not answer keep the last ones heard at the same commit, and the states are written", async (t) => {
  const dir = hkPlainProject(t);
  onGithub(dir);
  fs.mkdirSync(path.dirname(cacheFile(dir)), { recursive: true });
  fs.writeFileSync(
    cacheFile(dir),
    `${tabs("task/a", "main", "open", "green", "2026-10-01T00:00:00Z", "aaa", `${U}/1`, "mergeable", "approved", "-")}\n${tabs("task/b", "main", "open", "green", "2026-10-01T00:00:00Z", "old", `${U}/2`, "mergeable", "-", "-")}\n`,
  );
  const { o } = ghLists(t, [tabs("task/a", "main", "OPEN", "aaa", `${U}/1`), tabs("task/b", "main", "OPEN", "0b0b", `${U}/2`), tabs("task/c", "main", "MERGED", "ccc", `${U}/3`)], "FAIL");
  const r = await jig(dir, ["refresh", "--forge"], o);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(r.out, "forge: github: 3 pull requests, 2 open (the checks did not answer; the last ones heard are kept)\n");
  assert.deepEqual(
    rawCacheRows(dir).map((c) => [c[0], c[2], c[3], c[5], c[7], c[8]]),
    [
      ["task/a", "open", "green", "aaa", "mergeable", "approved"],
      ["task/b", "open", "-", "0b0b", "-", "-"],
      ["task/c", "merged", "-", "ccc", "-", "-"],
    ],
  );
});

test("a reviewed_at renewed alone is a time, not a fact: the revision stays", async (t) => {
  // GitLab renews a staging review's reviewed_at when its reuse lapses with the review unchanged; the comparison leaves it out.
  const dir = hkPlainProject(t);
  onGithub(dir);
  const lists = (): JigOpts => ghLists(t, [tabs("task/a", "main", "OPEN", "aaa", `${U}/1`)], [tabs("task/a", "main", "green", "MERGEABLE", "aaa", `${U}/1`, "-", "-", "-")]).o;
  let r = await jig(dir, ["refresh", "--forge"], lists());
  assert.equal(r.code, 0, r.err + r.out);
  const text = fs.readFileSync(cacheFile(dir), "utf8").replace(/\n$/, "\t2026-10-01T00:00:00Z\n");
  fs.writeFileSync(cacheFile(dir), text);
  const before = revisionDir(dir);
  r = await jig(dir, ["refresh", "--forge"], lists());
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(revisionDir(dir), before);
});
