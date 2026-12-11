// `jig pr fetch` end to end (core/pr/fetch.ts, core/pr/common.ts): a GitHub pull request fetched into refs of Jig's own
// and a detached worktree, the person's checkout untouched, nothing of the head run, the issue the pull request
// implements named from the base's pattern, and what fetch refuses. Moved from tests/pr.t.sh (task bash-tests-to-ts-3);
// the forge is the fake of pr-world.ts. Rests on adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PR_URL, PrWorld } from "./pr-world.ts";

const SHA0 = "0123456789012345678901234567890123456789";
const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);

test("fetch reads from GitHub's base when the base took part of the pull request, and the draft and its check agree", async (t) => {
  const w = PrWorld.github(t);
  const main0 = w.rev("main");
  w.g("checkout", "-q", "-b", "two");
  fs.writeFileSync(path.join(w.clone, "x.txt"), "x\n");
  w.g("add", "x.txt");
  w.g("commit", "-q", "-m", "x");
  const x = w.rev("HEAD");
  fs.writeFileSync(path.join(w.clone, "h.txt"), "h\n");
  w.g("add", "h.txt");
  w.g("commit", "-q", "-m", "h");
  const h = w.rev("HEAD");
  w.pushHead("two");
  // origin's main takes the first of the two commits: GitHub's diff still starts at main0, the pull request's own base.
  w.g("push", "-q", w.origin, `${x}:refs/heads/main`);
  w.g("checkout", "-q", "main");
  w.g("branch", "-q", "-D", "two");
  w.setApi({ head: h, base: main0 });
  w.files.set("compare", `${main0}\n`);

  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `merge base: ${main0}`);
  contains(r.out, `diff ${main0} ${h}`);
  // The author's own change against today's main is shown beside it.
  contains(r.out, "own change: git -C");
  contains(r.out, `diff ${x} ${h}`);
  const record = fs.readFileSync(path.join(w.state(), "record"), "utf8");
  contains(record, `merge_base: ${main0}`);
  contains(record, `pr_base_sha: ${main0}`);
  // The check asks GitHub where its diff starts, and the review agrees.
  const d = await w.jig(["pr", "draft", "7", "--from", w.draftFile()]);
  assert.equal(d.code, 0, d.all);
  const c = await w.jig(["pr", "comments", "check", "7"]);
  assert.equal(c.code, 0, c.all);
});

test("fetch runs git as the clone's ssh says, in batch mode, and brings the base commit GitHub names when the clone lacks it", async (t) => {
  const w = PrWorld.github(t);
  w.g("config", "core.sshCommand", "ssh -i /keys/clone");
  // A commit only origin holds, kept on a branch so that it is served; GitHub's diff starts at it.
  const other = path.join(w.top, "other");
  w.g("clone", "-q", "-b", "main", w.origin, other);
  fs.writeFileSync(path.join(other, "elsewhere.txt"), "elsewhere\n");
  w.git(other, "add", "elsewhere.txt");
  w.git(other, "commit", "-q", "-m", "elsewhere");
  const elsewhere = w.git(other, "rev-parse", "HEAD").trim();
  w.git(other, "push", "-q", "origin", "HEAD:refs/heads/kept");
  w.setApi({ head: w.gitOrigin("rev-parse", "refs/pull/7/head"), base: elsewhere });
  assert.throws(() => w.g("cat-file", "-e", `${elsewhere}^{commit}`), "the clone already holds the base commit");

  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  const fetch = w.gitCalls.find((c) => c.args.includes("fetch") && c.args.some((a) => a.includes("refs/pull/7/head")));
  assert.ok(fetch !== undefined, JSON.stringify(w.gitCalls.map((c) => c.args)));
  assert.equal(fetch.env?.["GIT_SSH_COMMAND"], "ssh -i /keys/clone -o BatchMode=yes");
  // GitHub's base commit is fetched by its id and kept until cleanup.
  assert.equal(w.rev("refs/jig/pr/7/pr-base"), elsewhere);
  const c = await w.jig(["pr", "cleanup", "7"]);
  assert.equal(c.code, 0, c.all);
  contains(c.out, "deleted ref refs/jig/pr/7/pr-base");
});

test("fetch refuses what it cannot review and fetches nothing then, and a base commit nobody gives", async (t) => {
  const w = PrWorld.github(t);
  let r = await w.jig(["pr", "fetch", "https://gitlab.com/acme/widget/-/merge_requests/7"]);
  assert.equal(r.code, 1);
  contains(r.all, "no remote of this clone reaches acme/widget on gitlab.com");
  r = await w.jig(["pr", "fetch", "https://github.com/acme/widget/issues/7"]);
  assert.equal(r.code, 1);
  contains(r.all, "not a pull request URL");
  r = await w.jig(["pr", "fetch", "https://github.com/acme/widget/pull/07"]);
  assert.equal(r.code, 1);
  r = await w.jig(["pr", "fetch", "https://github.com/acme/other/pull/7"]);
  assert.equal(r.code, 1);
  contains(r.all, "no remote of this clone reaches acme/other on github.com");
  assert.equal(w.hasRef("refs/jig/pr/7/head"), false, "a refusal fetched");

  w.setApi({ head: w.gitOrigin("rev-parse", "refs/pull/7/head"), base: SHA0 });
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 1);
  contains(r.all, `starts below ${SHA0}`);
  assert.equal(fs.existsSync(path.join(w.state(), "record")), false);
});

test("fetch makes refs and a detached worktree and leaves the person's checkout alone, naming the method and the login", async (t) => {
  const w = PrWorld.github(t);
  // The person's own work in progress, on another branch.
  w.g("checkout", "-q", "-b", "mine");
  fs.appendFileSync(path.join(w.clone, "README.md"), "wip\n");
  fs.writeFileSync(path.join(w.clone, "staged.txt"), "staged\n");
  w.g("add", "staged.txt");
  const refs = (): string => w.g("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes");
  const before = { head: w.rev("HEAD"), index: w.g("diff", "--cached", "--name-only"), refs: refs() };

  const r = await w.jig(["pr", "fetch", `${PR_URL}/files`]);
  assert.equal(r.code, 0, r.all);
  const head = w.gitOrigin("rev-parse", "refs/pull/7/head");
  assert.equal(w.rev("refs/jig/pr/7/head"), head);
  assert.equal(w.rev("refs/jig/pr/7/base"), w.rev("main"));
  contains(r.out, `pull request: ${PR_URL} (open)`);
  contains(r.out, `head: ${head} (the reviewed head)`);
  contains(r.out, `merge base: ${w.rev("main")}`);
  contains(r.out, "login: alice");
  // The base holds none of the pull request: there is no change of its own to show.
  lacks(r.out, "own change:");
  // The skill may be installed for the person, away from jig-review: the fetch names the method and the showing rule.
  assert.match(r.out, /^method: \S+skills[\\/]jig-review[\\/]SKILL\.md {3}\(section 2\)$/m);
  assert.match(r.out, /^show: \S+skills[\\/]jig-task[\\/]references[\\/]show-the-document\.md$/m);
  const wt = fs.realpathSync.native(w.top) + "/clone.worktrees/.pr-7";
  contains(r.out.replaceAll("\\", "/"), `worktree: ${wt.replaceAll("\\", "/")}`);
  assert.equal(fs.existsSync(path.join(w.reviewTree, "feature.txt")), true);
  assert.equal(w.git(w.reviewTree, "rev-parse", "HEAD").trim(), head);
  assert.throws(() => w.git(w.reviewTree, "symbolic-ref", "-q", "HEAD"), "the worktree is on a branch");
  assert.equal(w.rev("HEAD"), before.head);
  assert.equal(w.g("symbolic-ref", "--short", "HEAD"), "mine");
  assert.equal(w.g("diff", "--cached", "--name-only"), before.index);
  contains(w.g("diff", "--name-only"), "README.md");
  assert.equal(refs(), before.refs);
  assert.equal(fs.existsSync(path.join(w.gitDir, "FETCH_HEAD")), false);
  // Without Jig here, the record is in the clone's git directory, not its tree.
  const record = fs.readFileSync(path.join(w.state(), "record"), "utf8");
  contains(record, `head: ${head}`);
  contains(record, `merge_base: ${w.rev("main")}`);
  const rest = w.g("status", "--porcelain", "--untracked-files=all").split("\n").filter((l) => l !== "" && !l.includes("README.md") && !l.includes("staged.txt"));
  assert.deepEqual(rest, []);
});

test("fetch runs no hook of the head", { skip: process.platform === "win32" ? "the hook is a POSIX shell script" : false }, async (t) => {
  const w = PrWorld.github(t);
  // The project keeps its hooks in the tree, and the pull request brings one.
  w.g("config", "core.hooksPath", ".githooks");
  w.g("checkout", "-q", "-b", "hook", "main");
  fs.mkdirSync(path.join(w.clone, ".githooks"));
  const ran = path.join(w.top, "hook-ran");
  const hook = path.join(w.clone, ".githooks", "post-checkout");
  fs.writeFileSync(hook, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 });
  w.g("add", ".githooks");
  w.g("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "hook");
  w.pushHead("hook");
  w.g("-c", "core.hooksPath=/dev/null", "checkout", "-q", "main");
  fs.rmSync(ran, { force: true });
  w.setApi({ head: w.rev("hook"), base: w.rev("main") });
  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.existsSync(path.join(w.reviewTree, ".githooks", "post-checkout")), true);
  assert.equal(fs.existsSync(ran), false, "a hook from the pull request ran");
});

test("fetch keeps its state in the workspace when Jig is installed, and finds the remote by ssh and case", async (t) => {
  let w = PrWorld.github(t, { jig: true });
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.existsSync(path.join(w.state(true), "record")), true);
  assert.equal(fs.existsSync(path.join(w.state(), "record")), false);
  assert.equal(w.g("status", "--porcelain"), "");

  w = PrWorld.github(t);
  w.g("remote", "set-url", "origin", "git@github.com:Acme/Widget.git");
  w.g("config", `url.${w.origin.replaceAll("\\", "/")}.insteadOf`, "git@github.com:Acme/Widget.git");
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "remote: origin");
});

test("fetch refuses a head that moved while it fetched, and again moves the worktree to the new head", async (t) => {
  const w = PrWorld.github(t);
  w.setApi({ head: SHA0, base: w.rev("main") });
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 1);
  contains(r.all, "moved while it was fetched");
  assert.equal(fs.existsSync(path.join(w.reviewTree, "feature.txt")), false);

  w.setApi({ head: w.gitOrigin("rev-parse", "refs/pull/7/head"), base: w.rev("main") });
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  w.g("checkout", "-q", "-b", "more", "refs/jig/pr/7/head");
  fs.writeFileSync(path.join(w.clone, "more.txt"), "more\n");
  w.g("add", "more.txt");
  w.g("commit", "-q", "-m", "more");
  w.pushHead("more");
  w.g("checkout", "-q", "main");
  w.setApi({ head: w.rev("more"), base: w.rev("main") });
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  assert.equal(w.git(w.reviewTree, "rev-parse", "HEAD").trim(), w.rev("more"));
  contains(fs.readFileSync(path.join(w.state(), "record"), "utf8"), `head: ${w.rev("more")}`);

  // The same number of another repository is refused until cleanup.
  w.g("remote", "add", "upstream", "https://github.com/other/widget.git");
  r = await w.jig(["pr", "fetch", "https://github.com/other/widget/pull/7"]);
  assert.equal(r.code, 1);
  contains(r.all, `is already ${PR_URL}; jig pr cleanup 7 first`);
});

test("fetch refuses a path in the way of the review tree and leaves it", async (t) => {
  const w = PrWorld.github(t);
  fs.mkdirSync(w.reviewTree, { recursive: true });
  fs.writeFileSync(path.join(w.reviewTree, "notes.txt"), "mine\n");
  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 1);
  contains(r.all, "is in the way");
  assert.equal(fs.existsSync(path.join(w.reviewTree, "notes.txt")), true);
});

test("fetch asks for the login when it is not one: several accounts, a token in the environment, no right to comment", async (t) => {
  const w = PrWorld.github(t);
  w.files.set(
    "auth",
    "github.com\n  ✓ Logged in to github.com account alice (keyring)\n  - Active account: true\n  X Failed to log in to github.com account broken (keyring)\n  ✓ Logged in to github.com account bob (keyring)\n  - Active account: false\n",
  );
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "login: ask (several accounts may comment: alice bob; active: alice)");
  // The right to comment, not to read: on a public repository bob reads, as everybody does, and is not proposed.
  w.files.set("repo.bob", "false true false false false false\n");
  r = await w.jig(["pr", "fetch", PR_URL]);
  contains(r.out, "login: alice");
  w.files.set("auth", "github.com\n  ✓ Logged in to github.com account alice (keyring)\n");
  r = await w.jig(["pr", "fetch", PR_URL], { GH_TOKEN: "secret" });
  contains(r.out, "login: ask (GH_TOKEN in the environment overrides every gh account)");
  lacks(r.out, "secret");
  r = await w.jig(["pr", "fetch", PR_URL]);
  contains(r.out, "login: alice");
});

test("a command of jig pr refuses to run inside a review tree, reviewers too", async (t) => {
  const w = PrWorld.github(t);
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  r = await w.jig(["pr", "cleanup", "7"], {}, w.reviewTree);
  assert.equal(r.code, 1);
  contains(r.all, "is a pull request's review tree; run jig pr in your own checkout");
  assert.equal(fs.existsSync(path.join(w.reviewTree, "feature.txt")), true);
  // `reviewers` too: there the forge and the branches are the author's config.
  r = await w.jig(["pr", "reviewers"], {}, w.reviewTree);
  assert.equal(r.code, 1);
  contains(r.all, "is a pull request's review tree; run jig pr in your own checkout");
});

// --- the issue the pull request implements -----------------------------------------------------------------------

test("fetch names the head branch and the issue candidates of the base's pattern, in the head branch, title and body", async (t) => {
  const w = PrWorld.github(t, { jig: true });
  w.baseConfig('task.issue_pattern: "[A-Z]+-[0-9]+"');
  const fetch = async (text: string): Promise<string> => {
    w.files.set("text", text);
    const r = await w.jig(["pr", "fetch", PR_URL]);
    assert.equal(r.code, 0, r.all);
    return r.out;
  };

  let out = await fetch("task/SRD-2455-fix-login\nFix the login\nIt is broken.\n");
  contains(out, "head branch: task/SRD-2455-fix-login");
  contains(out, "issue: SRD-2455 (head branch)   (a candidate by the base's task.issue_pattern; confirm it with the person)");
  lacks(out, "issue: ask");

  out = await fetch("feature\nSRD-10: add it (SRD-1010x is not it)\nCloses SRD-10, relates to SRD-11, xSRD-12 and SRD-13.\n");
  contains(out, "issue: SRD-10 (title, body)   (");
  contains(out, "issue: SRD-11 (body)   (");
  contains(out, "issue: SRD-13 (body)   (");
  lacks(out, "SRD-1010");
  lacks(out, "xSRD-12");
  lacks(out, "SRD-12 (");

  // At most five are listed.
  out = await fetch("feature\nT\nA-1 B-2 C-3 D-4 E-5 F-6 G-7\n");
  contains(out, "issue: E-5 (body)");
  lacks(out, "F-6");

  // A body longer than the environment allows an argument to be.
  const filler = Array.from({ length: 4000 }, (_, i) => `filler line of prose with no issue in it at all, line ${i} of many, padding padding padding`).join("\n");
  out = await fetch(`feature\nT\n${filler}\nCloses SRD-77\n`);
  contains(out, "issue: SRD-77 (body)");

  // The pattern matches nothing.
  out = await fetch("feature\nAdd a feature\n");
  contains(out, "head branch: feature");
  contains(out, "issue: ask (the base's task.issue_pattern matches nothing in the head branch, title or body; ask the person)");

  // The forge gives no text.
  w.files.delete("text");
  const r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "head branch: unknown");
  contains(r.out, "issue: ask (the forge gave no head branch, title and body to look in");

  // The filter that asks for the text holds no slash, which a shell on Windows would read as a path.
  assert.ok(w.jq.get("text")?.includes(".head.ref"));
  assert.ok(!(w.jq.get("text") ?? "").includes("/"), w.jq.get("text"));
});

test("fetch says when more matches than the five shown exist, counts a number only after a hash, and asks when awk cannot read the pattern", async (t) => {
  const w = PrWorld.github(t, { jig: true });
  const fetch = async (pattern: string, text: string): Promise<string> => {
    w.baseConfig(`task.issue_pattern: ${pattern}`);
    w.files.set("text", text);
    const r = await w.jig(["pr", "fetch", PR_URL]);
    assert.equal(r.code, 0, r.all);
    return r.out;
  };
  let out = await fetch('"[A-Z][A-Z0-9]*-[0-9]+"', "feature\nT\nMove from MD-5 to SHA-256, encode as UTF-8, dates as ISO-8601 per RFC-3339. Closes SRD-42.\n");
  contains(out, "issue: RFC-3339 (body)");
  lacks(out, "issue: SRD-42");
  contains(out, "issue: ask (more matches than shown; ask the person which issue the pull request implements)");

  out = await fetch("[0-9]+", "feature\nBump to 7 workers\nFixes #123. We saw 42 errors and version 2.0.\n");
  contains(out, "issue: 123 (body)   (");
  lacks(out, "issue: 42");
  lacks(out, "issue: 7");
  // A branch that starts with the number names it as `jig task new` would.
  out = await fetch("[0-9]+", "456-fix-login\nBump to 7 workers\nNo number here.\n");
  contains(out, "issue: 456 (head branch)   (");

  out = await fetch('"[A-Z"', "task/SRD-2455-fix\nFix SRD-2455\nSRD-2455\n");
  contains(out, "issue: ask (the base's task.issue_pattern is not a pattern awk can read; ask the person)");
});

test("fetch asks when the base sets no issue pattern, ignores one only the head sets, and reads the base's, not this clone's", async (t) => {
  // No pattern at all.
  let w = PrWorld.github(t);
  w.files.set("text", "task/SRD-2455-fix\nFix SRD-2455\nSRD-2455\n");
  let r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "head branch: task/SRD-2455-fix");
  contains(r.out, "issue: ask (the base sets no task.issue_pattern; ask the person for the issue or where to find it)");

  // The author's commit adds the key: the head carries it, the base does not.
  w = PrWorld.github(t, { jig: true });
  w.g("checkout", "-q", "-b", "theirs", "main");
  fs.appendFileSync(path.join(w.clone, ".ai", "config.yaml"), 'task.issue_pattern: "[A-Z]+-[0-9]+"\n');
  w.g("add", ".ai/config.yaml");
  w.g("commit", "-q", "-m", "their pattern");
  w.pushHead("theirs");
  w.g("checkout", "-q", "main");
  w.g("branch", "-q", "-D", "theirs");
  w.setApi({ head: w.gitOrigin("rev-parse", "refs/pull/7/head"), base: w.rev("main") });
  w.files.set("text", "task/SRD-2455-fix\nFix SRD-2455\nSRD-2455\n");
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "issue: ask (the base sets no task.issue_pattern");
  lacks(r.out, "issue: SRD-2455");

  // The person's working tree and local layer name other patterns.
  w = PrWorld.github(t, { jig: true });
  w.baseConfig('task.issue_pattern: "[A-Z]+-[0-9]+"');
  fs.writeFileSync(path.join(w.clone, ".ai", "config.yaml"), 'task.issue_pattern: "[0-9]+"\n');
  fs.writeFileSync(path.join(w.clone, ".ai", "config.local.yaml"), 'task.issue_pattern: "[a-z]+"\n');
  w.files.set("text", "task/SRD-2455-fix\nFix it for 99\nSee #99\n");
  r = await w.jig(["pr", "fetch", PR_URL]);
  assert.equal(r.code, 0, r.all);
  contains(r.out, "issue: SRD-2455 (head branch)");
  lacks(r.out, "issue: 99");
  lacks(r.out, "issue: task");
});
