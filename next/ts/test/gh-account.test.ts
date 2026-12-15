// `jig gh` and the GitHub account of a clone, as the command line gives them: which account gh is run as (the one named,
// the one remembered, the only one, the one that may push), what is remembered and where, what `jig status` says of it,
// and that a token stays in the child's environment. The world is gh-helpers.ts: a real clone, the command in-process,
// gh answered by a fake runner (core/gh and test/gh.test.ts hold the resolution itself, one call at a time).
//
// Moved from tests/gh.t.sh (task bash-tests-to-ts-7): test_gh_config_account_*, test_gh_detects_*, test_gh_several_*,
// test_gh_no_account_*, test_gh_one_account_*, test_gh_a_token_*, test_gh_a_memory_*, test_gh_a_remembered_*,
// test_gh_a_new_github_account_*, test_gh_reads_host_*, test_gh_a_refusal_*, test_gh_status_*, test_gh_a_task_worktree_*,
// test_gh_a_worktree_that_detects_*.
// Rests on adr-20261110-a-clone-names-its-github-account.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { noSymlinks } from "./fixture-helpers.ts";
import { ORIGIN, TOKEN_VARS, called, ghWorld } from "./gh-helpers.ts";
import type { GhCall, GhWorld } from "./gh-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git } from "./task-helpers.ts";

/** The one call that ran the user's command (the one that took the stdio). */
function ran(w: GhWorld): GhCall {
  const c = w.calls.filter((x) => x.inherit);
  assert.equal(c.length, 1, w.calls.map((x) => x.line).join("\n"));
  return c[0] as GhCall;
}

const named = (c: GhCall): string => c.env?.["GH_TOKEN"] ?? c.env?.["GH_ENTERPRISE_TOKEN"] ?? "";
const memoLine = (login: string, how: string, url = ORIGIN): string => `${url}\t${login}\t${how}\n`;
const ALICE_BOB = [{ login: "alice", active: true }, { login: "bob" }];

test("github.account set through the command: gh runs under its token whatever is active, asks nothing of GitHub and remembers nothing", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB });
  assert.equal((await w.jig(["config", "set", "github.account", "bob", "--local"])).code, 0);
  assert.equal((await w.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(w)), "tok-bob");
  // Every other token variable is cleared for the call: the one account is the only token gh sees.
  for (const v of TOKEN_VARS.slice(1)) assert.ok(v in (ran(w).env ?? {}) && ran(w).env?.[v] === undefined, v);
  assert.deepEqual(called(w.calls, "auth", "switch"), [], "jig must never switch the active account");
  assert.deepEqual(called(w.calls, "api"), [], "a named account is not checked against the repository");
  assert.equal(w.memo(), "");
});

test("a github.account gh holds no token for is refused before gh runs: naming what gh holds, and an older gh is not quietly replaced by the active account", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB });
  await w.jig(["config", "set", "github.account", "carol", "--local"]);
  let r = await w.jig(["gh", "pr", "list"]);
  assert.equal(r.code, 1, r.out + r.err);
  for (const part of ["github.account", "carol", "accounts gh holds: alice bob"]) assert.ok(r.err.includes(part), r.err);
  assert.equal(w.calls.filter((c) => c.inherit).length, 0, "gh ran the real command under an account nobody named");
  assert.deepEqual(called(w.calls, "auth", "switch"), []);

  // gh older than 2.40 has no `auth token --user`: bob is held but gives no token, though alice may push.
  const old = ghWorld(t, { accounts: [{ login: "alice", active: true }, { login: "bob", token: false }], pushers: ["alice"] });
  await old.jig(["config", "set", "github.account", "bob", "--local"]);
  r = await old.jig(["gh", "pr", "list"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.err.includes("github.account is bob"), r.err);
  assert.ok(r.err.includes("2.40"), r.err);
  assert.equal(old.calls.filter((c) => c.inherit).length, 0);
});

test("the one account that may push is detected and remembered with its origin, and a second run asks neither GitHub nor gh's accounts", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  assert.equal((await w.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(w)), "tok-bob");
  assert.equal(w.memo(), memoLine("bob", "detected"));
  assert.deepEqual(called(w.calls, "auth", "switch"), []);
  w.reset();
  assert.equal((await w.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(w)), "tok-bob");
  assert.deepEqual(called(w.calls, "api"), [], "the remembered account was checked again");
  assert.deepEqual(called(w.calls, "auth", "status"), [], "the remembered account was looked up again");
});

test("several may push: the active one among them is the one; when it is not, the run is refused with nothing run, and naming one is the way out", async (t) => {
  const among = ghWorld(t, { accounts: [{ login: "alice" }, { login: "bob", active: true }], pushers: ["alice", "bob"] });
  assert.equal((await among.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(among)), "tok-bob");
  assert.equal(among.memo(), memoLine("bob", "detected"));

  const w = ghWorld(t, { accounts: [{ login: "alice", active: true }, { login: "bob" }, { login: "carol" }], pushers: ["bob", "carol"] });
  let r = await w.jig(["gh", "pr", "list"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.err.includes("several gh accounts may push to acme/widget (bob carol)"), r.err);
  assert.ok(r.err.includes("jig config set --local github.account"), r.err);
  assert.equal(w.calls.filter((c) => c.inherit).length, 0);
  assert.equal(w.memo(), "");
  await w.jig(["config", "set", "github.account", "carol", "--local"]);
  w.reset();
  r = await w.jig(["gh", "pr", "list"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(named(ran(w)), "tok-carol");
});

test("a token gh gives for no account, and no account at all: gh runs as it is, and nothing is remembered", async (t) => {
  const one = ghWorld(t, { accounts: [{ login: "alice", active: true, token: false }] });
  assert.equal((await one.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(ran(one).env, undefined);
  assert.equal(one.memo(), "");
  const none = ghWorld(t, { accounts: [] });
  assert.equal((await none.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(ran(none).env, undefined);
  assert.equal(none.memo(), "");
});

test("a token in the environment is what gh sees, over github.account and the accounts gh holds, and gh is asked nothing", async (t) => {
  for (const variable of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
    assert.equal((await w.jig(["gh", "pr", "list"], { [variable]: "from-the-environment" })).code, 0, variable);
    assert.equal(ran(w).env, undefined, `${variable}: gh runs as it is`);
    assert.deepEqual(called(w.calls, "auth"), [], `${variable}: gh was asked about accounts although the environment named a token`);
    assert.deepEqual(called(w.calls, "api"), [], variable);
    assert.equal(w.memo(), "", variable);
    // It wins over github.account too.
    await w.jig(["config", "set", "github.account", "bob", "--local"]);
    w.reset();
    await w.jig(["gh", "pr", "list"], { [variable]: "from-the-environment" });
    assert.equal(ran(w).env, undefined, `${variable}: github.account`);
    assert.deepEqual(called(w.calls, "auth"), [], `${variable}: github.account`);
  }
});

test("a memory of another origin is ignored and replaced; one gh no longer gives a token for is found again; github.account overrides a memory", async (t) => {
  const seed = (w: GhWorld, line: string): void => {
    fs.mkdirSync(path.join(w.dir, ".ai", "runtime"), { recursive: true });
    fs.writeFileSync(path.join(w.dir, ".ai", "runtime", "gh-account"), line);
  };
  const other = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  seed(other, memoLine("alice", "detected", "https://github.com/other/thing.git"));
  assert.equal((await other.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(other)), "tok-bob");
  assert.equal(called(other.calls, "api").length, 2, "an account of another origin was believed");
  assert.equal(other.memo(), memoLine("bob", "detected"));

  const gone = ghWorld(t, { accounts: [{ login: "alice", active: true, token: false }, { login: "bob" }], pushers: ["bob"] });
  seed(gone, memoLine("alice", "detected"));
  assert.equal((await gone.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(gone)), "tok-bob");
  assert.equal(gone.memo(), memoLine("bob", "detected"));

  const set = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  seed(set, memoLine("alice", "detected"));
  await set.jig(["config", "set", "github.account", "bob", "--local"]);
  assert.equal((await set.jig(["gh", "pr", "list"])).code, 0);
  assert.equal(named(ran(set)), "tok-bob");
});

test("every form of an origin URL names the host and the repository, and the memory holds the URL as it was written", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  for (const url of [
    "git@github.com:o/r.git",
    "git@github.com:o/r",
    "ssh://git@github.com/o/r.git",
    "ssh://git@ssh.github.com:443/o/r.git",
    "https://user@github.com/o/r/",
    "HTTPS://GitHub.com/o/r.git",
  ]) {
    git(w.dir, "remote", "set-url", "origin", url);
    w.reset();
    const r = await w.jig(["gh", "pr", "list"]);
    assert.equal(r.code, 0, `${url}: ${r.err}`);
    assert.deepEqual(called(w.calls, "api")[0]?.args.slice(0, 4), ["api", "--hostname", "github.com", "repos/o/r"], url);
    assert.equal(named(ran(w)), "tok-bob", url);
    assert.equal(w.memo(), memoLine("bob", "detected", url), url);
  }
});

test("a token is never printed, never written down and never an argument, and a refusal prints none", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  const all: string[] = [];
  const keep = (r: { out: string; err: string }): void => void all.push(r.out, r.err);
  keep(await w.jig(["gh", "pr", "list"]));
  await w.jig(["config", "set", "github.account", "bob", "--local"]);
  keep(await w.jig(["gh", "pr", "list"]));
  keep(await w.jig(["status"]));
  keep(await w.jig(["config", "show", "--local"]));
  for (const text of all) assert.ok(!text.includes("tok-"), text);
  const written = (rel: string): string => (fs.existsSync(path.join(w.dir, rel)) ? fs.readFileSync(path.join(w.dir, rel), "utf8") : "");
  assert.ok(!written(".ai/runtime/gh-account").includes("tok-"));
  assert.ok(!written(".ai/config.local.yaml").includes("tok-"));
  assert.ok(!written(".ai/config.yaml").includes("tok-"));
  for (const c of w.calls) assert.ok(!c.args.some((a) => a.includes("tok-")), `a token was an argument: ${c.line}`);

  // A refusal says what to do, and no token.
  const refused = ghWorld(t, { accounts: [{ login: "alice", active: true }, { login: "bob" }, { login: "carol" }], pushers: ["bob", "carol"] });
  const r = await refused.jig(["gh", "pr", "list"]);
  assert.equal(r.code, 1);
  assert.ok(!(r.out + r.err).includes("tok-"), r.err);
});

test("jig status shows the account Jig found among several, only until it is named; it asks gh nothing and says nothing of the only account", async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  let r = await w.jig(["status"]);
  assert.ok(!r.out.includes("github.account:"), r.out);
  await w.jig(["gh", "pr", "list"]);
  w.reset();
  r = await w.jig(["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("github.account: bob (found:"), r.out);
  assert.ok(r.out.includes("jig config set --local github.account"), r.out);
  // Status reads what was remembered; it asks gh nothing.
  assert.deepEqual(called(w.calls, "api"), []);
  assert.deepEqual(called(w.calls, "auth"), []);
  // Once the account is named, the line goes.
  await w.jig(["config", "set", "github.account", "bob", "--local"]);
  r = await w.jig(["status"]);
  assert.ok(!r.out.includes("github.account: bob (found:"), r.out);

  const solo = ghWorld(t, { accounts: [{ login: "alice", active: true }] });
  await solo.jig(["gh", "pr", "list"]);
  assert.ok(solo.memo().includes("\tonly"), solo.memo());
  r = await solo.jig(["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("github.account:"), r.out);
});

test("a task worktree uses the account its clone remembered, and one that detects first leaves the memory with its clone", noSymlinks, async (t) => {
  const w = ghWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  const trees = tmpDir(t);
  const tree = path.join(trees, "wt-remembered");
  const first = path.join(trees, "wt-first");
  git(w.dir, "worktree", "add", "-q", "-b", "wt-first", first);

  // A worktree that detects first: the memory is written in the clone, not inside the worktree.
  assert.equal((await w.jig(["gh", "pr", "list"], {}, first)).code, 0);
  assert.equal(fs.existsSync(path.join(first, ".ai", "runtime", "gh-account")), false, "the memo was written inside the worktree");
  assert.equal(w.memo(), memoLine("bob", "detected"));

  // A worktree made after: it finds the clone's memory and asks nothing again.
  git(w.dir, "worktree", "add", "-q", "-b", "wt-side", tree);
  w.reset();
  assert.equal((await w.jig(["gh", "pr", "list"], {}, tree)).code, 0);
  assert.equal(named(ran(w)), "tok-bob");
  assert.deepEqual(called(w.calls, "api"), [], "the worktree asked GitHub about the repository again");
  assert.deepEqual(called(w.calls, "auth", "status"), [], "the worktree looked up gh's accounts again");
  assert.equal(fs.existsSync(path.join(tree, ".ai", "runtime", "gh-account")), false, "the worktree kept a memo of its own");
});
