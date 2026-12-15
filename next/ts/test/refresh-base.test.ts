// `jig refresh` and the base branch: fast-forwarded where it is checked out (never over a person's changes, which block it
// by name), moved without moving the checkout where it is not, left where another worktree has it, and never moved when it has
// commits origin lacks or diverged; "missing" when origin or the local branch is not there; the configured base is the one
// followed. Moved from tests/refresh.t.sh as of v0.51.2 (task bash-tests-to-ts-7); rests on
// adr-20261112-refresh-brings-the-clone-up-to-origin.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "./owntree-fixture-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { advanceOrigin, originDir, refreshRepo } from "./writes-history-helpers.ts";


const sha = (dir: string, ref = "main"): string => git(dir, "rev-parse", ref).trim();
const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const has = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

/** `jig refresh --json`: its data, parsed, with the text it came as. */
async function refresh(dir: string): Promise<{ out: string; base: { name: string; outcome: string; from: string | null; to: string | null; checked_out_in: string | null; message: string | null }; fetch: { outcome: string; message: string | null; fetched_at: string | null }; writes: unknown[] }> {
  const r = await jig(dir, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  return { out: r.out, ...JSON.parse(r.out).data };
}

test("a clone in step with origin is up to date, and says so in the envelope", async (t) => {
  const dir = refreshRepo(t);
  const old = sha(dir);
  const r = await refresh(dir);
  assert.ok(r.out.includes('"data":{"fetch":{"outcome":"done","message":null,"fetched_at":"'), r.out);
  assert.ok(r.out.includes(`"base":{"name":"main","outcome":"up-to-date","from":"${old}","to":"${old}","checked_out_in":null,"message":null},"writes":[]}}`), r.out);
  assert.equal(sha(dir), old);
});

test("the checked-out base is fast-forwarded with what the clone had not seen fetched, and the files follow", async (t) => {
  const dir = refreshRepo(t);
  const old = sha(dir);
  const origin = advanceOrigin(t, dir);
  assert.notEqual(sha(dir, "origin/main"), origin, "the fixture had fetched already");
  const r = await refresh(dir);
  assert.ok(r.out.includes(`"outcome":"fast-forwarded","from":"${old}","to":"${origin}","checked_out_in":null,"message":null},"writes":[]}}`), r.out);
  assert.equal(sha(dir), origin);
  assert.equal(sha(dir, "origin/main"), origin);
  assert.equal(read(dir, "shared.txt"), "two\n");
  assert.ok(has(dir, "fresh.txt"));
});

test("a change the move would overwrite blocks it by name: unstaged, staged, or an untracked file it would create", async (t) => {
  const cases: Array<{ what: string; make: (dir: string) => void; file: string; kept: (dir: string) => void }> = [
    {
      what: "unstaged",
      make: (dir) => fs.writeFileSync(path.join(dir, "shared.txt"), "mine\n"),
      file: "shared.txt",
      kept: (dir) => {
        assert.equal(read(dir, "shared.txt"), "mine\n");
        assert.equal(has(dir, "fresh.txt"), false);
      },
    },
    {
      what: "staged",
      make: (dir) => {
        fs.writeFileSync(path.join(dir, "shared.txt"), "staged\n");
        git(dir, "add", "shared.txt");
      },
      file: "shared.txt",
      kept: (dir) => {
        assert.equal(read(dir, "shared.txt"), "staged\n");
        assert.equal(git(dir, "diff", "--cached", "--name-only").trim(), "shared.txt");
      },
    },
    {
      what: "untracked",
      make: (dir) => fs.writeFileSync(path.join(dir, "fresh.txt"), "mine\n"),
      file: "fresh.txt",
      kept: (dir) => assert.equal(read(dir, "fresh.txt"), "mine\n"),
    },
  ];
  for (const c of cases) {
    const dir = refreshRepo(t);
    const old = sha(dir);
    advanceOrigin(t, dir);
    c.make(dir);
    const r = await refresh(dir);
    assert.equal(r.base.outcome, "blocked-by-changes", c.what);
    assert.equal(r.base.from, old);
    assert.equal(r.base.to, old);
    assert.ok(r.base.message?.includes(c.file), `${c.what}: ${r.out}`);
    assert.equal(sha(dir), old, c.what);
    c.kept(dir);
  }
});

test("the base moves past changes it does not touch, and they stay", async (t) => {
  const dir = refreshRepo(t);
  fs.writeFileSync(path.join(dir, "README.md"), "mine\n");
  fs.writeFileSync(path.join(dir, "loose.txt"), "loose\n");
  fs.writeFileSync(path.join(dir, "staged.txt"), "staged\n");
  git(dir, "add", "staged.txt");
  const origin = advanceOrigin(t, dir);
  const r = await refresh(dir);
  assert.equal(r.base.outcome, "fast-forwarded");
  assert.equal(sha(dir), origin);
  assert.equal(read(dir, "shared.txt"), "two\n");
  assert.equal(read(dir, "README.md"), "mine\n");
  assert.equal(read(dir, "loose.txt"), "loose\n");
  assert.equal(git(dir, "diff", "--cached", "--name-only").trim(), "staged.txt");
});

test("a base that is not checked out moves without moving the checkout", async (t) => {
  const dir = refreshRepo(t);
  const old = sha(dir);
  git(dir, "checkout", "-q", "-b", "work");
  fs.writeFileSync(path.join(dir, "work.txt"), "mine\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "work");
  fs.appendFileSync(path.join(dir, "work.txt"), "dirty\n");
  fs.writeFileSync(path.join(dir, "loose.txt"), "loose\n");
  const head = sha(dir, "HEAD");
  const before = snapshot(dir);
  const origin = advanceOrigin(t, dir);
  const r = await refresh(dir);
  assert.ok(r.out.includes(`"outcome":"fast-forwarded","from":"${old}","to":"${origin}"`), r.out);
  assert.equal(sha(dir), origin);
  assert.equal(sha(dir, "HEAD"), head);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "work");
  assert.deepEqual(snapshot(dir), before);
  assert.equal(read(dir, "shared.txt"), "one\n");
  assert.equal(has(dir, "fresh.txt"), false);
});

test("a base checked out in another worktree is left there, named, and moves when refresh runs in it", async (t) => {
  const dir = refreshRepo(t);
  const old = sha(dir);
  git(dir, "checkout", "-q", "-b", "work");
  const wt = path.join(dir, "wt-main");
  git(dir, "worktree", "add", "-q", wt, "main");
  const origin = advanceOrigin(t, dir);
  let r = await refresh(dir);
  assert.equal(r.base.outcome, "checked-out-elsewhere");
  assert.equal(r.base.from, old);
  assert.equal(r.base.to, old);
  assert.ok(r.base.checked_out_in?.includes("wt-main"), r.out);
  assert.equal(sha(dir), old);
  assert.equal(read(wt, "shared.txt"), "one\n");
  // Run in it, the base moves.
  r = await refresh(wt);
  assert.equal(r.base.outcome, "fast-forwarded");
  assert.equal(sha(dir), origin);
});

test("a base with commits origin lacks, or one that diverged, is never moved", async (t) => {
  const ahead = refreshRepo(t);
  fs.writeFileSync(path.join(ahead, "local.txt"), "local\n");
  git(ahead, "add", "local.txt");
  git(ahead, "commit", "-q", "-m", "local only");
  const mine = sha(ahead);
  let r = await refresh(ahead);
  assert.equal(r.base.outcome, "diverged");
  assert.equal(sha(ahead), mine);

  const diverged = refreshRepo(t);
  fs.writeFileSync(path.join(diverged, "local.txt"), "local\n");
  git(diverged, "add", "local.txt");
  git(diverged, "commit", "-q", "-m", "local only");
  const own = sha(diverged);
  advanceOrigin(t, diverged);
  r = await refresh(diverged);
  assert.equal(r.base.outcome, "diverged");
  assert.ok(r.out.includes(`"from":"${own}","to":"${own}"`), r.out);
  assert.equal(sha(diverged), own);
  assert.equal(read(diverged, "shared.txt"), "one\n");
});

test("a base origin does not have, or one that is not here, is missing, in words", async (t) => {
  const dir = refreshRepo(t);
  git(originDir(dir), "branch", "-m", "main", "trunk");
  git(originDir(dir), "symbolic-ref", "HEAD", "refs/heads/trunk");
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  let r = await refresh(dir);
  assert.equal(r.base.outcome, "missing");
  assert.equal(r.base.message, "origin/main is not known here");
  assert.equal(r.fetch.outcome, "done");

  const none = refreshRepo(t);
  git(none, "checkout", "-q", "-b", "work");
  git(none, "branch", "-q", "-D", "main");
  r = await refresh(none);
  assert.equal(r.base.outcome, "missing");
  assert.ok(r.out.includes('"from":null,"to":null'), r.out);
  assert.equal(r.base.message, "there is no branch main here");
});

test("the configured base branch is the one followed", async (t) => {
  const dir = refreshRepo(t);
  const config = path.join(dir, ".ai", "config.yaml");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace(/^git\.base_branch: main/m, "git.base_branch: trunk"));
  const r = await refresh(dir);
  assert.ok(r.out.includes('"base":{"name":"trunk","outcome":"missing"'), r.out);
});
