// `jig refresh`: the fetch (skipped with no origin, a failure is an answer and the base is judged on what is known), the
// clone's revision (raised by a refresh that changed what the clone knows of origin or moved the base, left by one that did
// not), the text and JSON forms, the usage refusal and the help; and the two readers `jig status` shares with it, the time of
// the last fetch and how far the base is behind and ahead of origin's copy. Moved from tests/refresh.t.sh as of v0.51.2
// and its live tests (task bash-tests-to-ts-7); rests on adr-20261112-refresh-brings-the-clone-up-to-origin.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig } from "./task-helpers.ts";
import { advanceOrigin, refreshRepo, revisionDir } from "./writes-history-helpers.ts";
import { tmpDir } from "./helpers.ts";

const sha = (dir: string, ref = "main"): string => git(dir, "rev-parse", ref).trim();
const refresh = (dir: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["refresh", ...args]);

function commitLocal(dir: string, file = "local.txt"): void {
  fs.writeFileSync(path.join(dir, file), "local\n");
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", "local only");
}

test("with no origin the fetch is skipped, and the base is judged: missing", async (t) => {
  const dir = refreshRepo(t);
  git(dir, "remote", "remove", "origin");
  const r = await refresh(dir, "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"fetch":{"outcome":"skipped","message":"this clone has no origin","fetched_at":'), r.out);
  assert.ok(r.out.includes('"base":{"name":"main","outcome":"missing"'), r.out);
});

test("a failed fetch is an answer, and the base is judged on what is known", async (t) => {
  const dir = refreshRepo(t);
  git(dir, "remote", "set-url", "origin", path.join(dir, "nowhere.git"));
  let r = await refresh(dir, "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"fetch":{"outcome":"failed","message":"'), r.out);
  assert.ok(!r.out.includes('"fetch":{"outcome":"failed","message":null'), r.out);
  assert.ok(r.out.includes('"outcome":"up-to-date"'), r.out);
  r = await refresh(dir);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("fetch: failed ("), r.out);
  assert.ok(r.out.includes("main: up to date with origin/main"), r.out);
});

test("the revision is raised by a fast-forward, by news of a base it cannot move, and by moving the base in a worktree", async (t) => {
  // A fast-forward.
  let dir = refreshRepo(t);
  advanceOrigin(t, dir);
  let before = revisionDir(dir);
  let r = await refresh(dir, "--json");
  assert.ok(r.out.includes('"outcome":"fast-forwarded"'), r.out);
  assert.ok(revisionDir(dir) > before, `revision stayed at ${before} after a fast-forward`);
  // A base that diverged, with news of origin's main fetched.
  dir = refreshRepo(t);
  commitLocal(dir);
  advanceOrigin(t, dir);
  before = revisionDir(dir);
  r = await refresh(dir, "--json");
  assert.ok(r.out.includes('"outcome":"diverged"'), r.out);
  assert.ok(revisionDir(dir) > before, `revision stayed at ${before} after origin/main moved`);
  // The base moved in the worktree it is checked out in raises the main checkout's revision.
  dir = refreshRepo(t);
  git(dir, "checkout", "-q", "-b", "work");
  const wt = path.join(dir, "wt-main");
  git(dir, "worktree", "add", "-q", wt, "main");
  advanceOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  before = revisionDir(dir);
  r = await refresh(wt, "--json");
  assert.ok(r.out.includes('"outcome":"fast-forwarded"'), r.out);
  assert.ok(revisionDir(dir) > before, `revision stayed at ${before} after the base moved in a worktree`);
});

test("the revision is left by a refresh that changed nothing, by a failed fetch and by a clone with no origin", async (t) => {
  let dir = refreshRepo(t);
  await refresh(dir);
  let before = revisionDir(dir);
  let r = await refresh(dir, "--json");
  assert.ok(r.out.includes('"outcome":"up-to-date"'), r.out);
  assert.equal(revisionDir(dir), before);

  dir = refreshRepo(t);
  git(dir, "remote", "set-url", "origin", path.join(dir, "nowhere.git"));
  await refresh(dir);
  before = revisionDir(dir);
  r = await refresh(dir, "--json");
  assert.ok(r.out.includes('"fetch":{"outcome":"failed"'), r.out);
  assert.equal(revisionDir(dir), before);

  dir = refreshRepo(t);
  git(dir, "remote", "remove", "origin");
  await refresh(dir);
  before = revisionDir(dir);
  r = await refresh(dir, "--json");
  assert.ok(r.out.includes('"fetch":{"outcome":"skipped"'), r.out);
  assert.equal(revisionDir(dir), before);
});

test("the JSON form is one envelope line with the fetch and the base", async (t) => {
  const dir = refreshRepo(t);
  const r = await refresh(dir, "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /^\{"schema":1,"revision":[0-9]+,"generated_at":".*","data":\{"fetch":\{/);
  assert.ok(r.out.includes('"fetch":{"outcome":"done","message":null,"fetched_at":"'), r.out);
  assert.ok(r.out.includes('"base":{"name":"main","outcome":"up-to-date","from":"'), r.out);
  assert.equal(r.out.split("\n").length, 2, "one line");
});

test("the text form says the fetch and the base in words, the range moved, and what blocked it", async (t) => {
  const dir = refreshRepo(t);
  let r = await refresh(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "fetch: done\nmain: up to date with origin/main\n");
  const old = sha(dir);
  const origin = advanceOrigin(t, dir);
  r = await refresh(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`main: fast-forwarded ${old.slice(0, 12)}..${origin.slice(0, 12)}`), r.out);
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  fs.writeFileSync(path.join(dir, "shared.txt"), "mine\n");
  r = await refresh(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("main: blocked-by-changes — "), r.out);
});

test("an unknown argument is refused with a usage code, and help prints the usage", async (t) => {
  const dir = refreshRepo(t);
  let r = await refresh(dir, "bogus");
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("refresh: unexpected argument: bogus; usage: jig refresh [--forge] [--json]"), r.out + r.err);
  r = await refresh(dir, "bogus", "--json");
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('"error":{"code":"usage","message":"refresh: unexpected argument: bogus'), r.out);
  r = await refresh(dir, "--help");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "usage: jig refresh [--forge] [--json]\n");
});

// --- the readers it shares with status ---------------------------------------------------------------------------------

/** The `origin` of `jig status --json`: the time of the last fetch and the counts against origin's copy of the base. */
async function origin(dir: string): Promise<{ base: string; fetched_at: string | null; behind: number | null; ahead: number | null }> {
  const r = await jig(dir, ["status", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  return JSON.parse(r.out).data.origin;
}

/** What `jig` prints for a time in UTC. */
const utc = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

test("the time of the last fetch ignores an empty FETCH_HEAD, and the newest non-empty one in a worktree wins", async (t) => {
  const dir = refreshRepo(t);
  const fh = path.join(dir, ".git", "FETCH_HEAD");
  // Only a failed fetch shows: an empty FETCH_HEAD says nothing.
  fs.writeFileSync(fh, "");
  assert.equal((await origin(dir)).fetched_at, null, "an empty FETCH_HEAD was read as a fetch");
  fs.writeFileSync(fh, "abc\t\tbranch main of origin\n");
  fs.utimesSync(fh, new Date("2026-01-02T03:04:05Z"), new Date("2026-01-02T03:04:05Z"));
  assert.equal((await origin(dir)).fetched_at, utc(fs.statSync(fh).mtimeMs));
  // An empty, newer one in a worktree does not hide it.
  const wt = path.join(tmpDir(t), "wt");
  git(dir, "worktree", "add", "-q", wt, "-b", "wtb");
  const wfh = path.join(dir, ".git", "worktrees", "wt", "FETCH_HEAD");
  fs.writeFileSync(wfh, "");
  assert.equal((await origin(dir)).fetched_at, utc(fs.statSync(fh).mtimeMs));
  // A non-empty newer one in a worktree wins.
  fs.writeFileSync(wfh, "abc\t\tbranch main of origin\n");
  fs.utimesSync(wfh, new Date("2026-02-03T04:05:06Z"), new Date("2026-02-03T04:05:06Z"));
  assert.equal((await origin(dir)).fetched_at, "2026-02-03T04:05:06Z");
});

test("the counts against origin are behind and ahead, or nothing when a branch is missing", async (t) => {
  const dir = refreshRepo(t);
  let o = await origin(dir);
  assert.deepEqual([o.behind, o.ahead], [0, 0]);
  advanceOrigin(t, dir);
  git(dir, "fetch", "-q", "origin");
  o = await origin(dir);
  assert.deepEqual([o.behind, o.ahead], [1, 0]);
  commitLocal(dir, "l.txt");
  o = await origin(dir);
  assert.deepEqual([o.behind, o.ahead], [1, 1]);
  // A base that is not there has no counts.
  const config = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace(/^git\.base_branch: main/m, "git.base_branch: nope"));
  o = await origin(dir);
  assert.equal(o.base, "nope");
  assert.deepEqual([o.behind, o.ahead], [null, null]);
});
