// `jig staging ack` (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged): the person's own commits
// on the staging branch that no live task branch holds are named by `jig status` until acknowledged, by content, in this
// clone only. Moved from tests/staging.t.sh and, for the refusals, from v0.51.2:tests/staging.t.sh (task
// bash-tests-to-ts-2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, proc } from "./helpers.ts";
import { Park } from "./park-helpers.ts";
import { gitEnv, jig, taskProject } from "./task-helpers.ts";
import { linkScene } from "./task-worktree-helpers.ts";

/** `_sg_commit`: a commit straight onto origin's staging branch, by the test's author unless `env` says otherwise, fetched back. */
function sgCommit(p: Park, message: string, env: Record<string, string> = {}, file = `${message.replaceAll(" ", "-")}.txt`): void {
  const e = cleanEnv({ ...gitEnv(p.dir), ...env });
  const g = (...args: string[]): void => {
    const r = proc("git", args, { cwd: p.dir, env: e });
    assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  g("checkout", "-q", "-B", "staging", "origin/staging");
  fs.writeFileSync(path.join(p.dir, file), `${message}\n`);
  g("add", file);
  g("commit", "-q", "-m", message);
  g("push", "-q", "origin", "staging");
  g("checkout", "-q", "main");
  g("branch", "-D", "-q", "staging");
  g("fetch", "-q", "origin");
}

const OF_YOURS = "of yours on staging";

test("an acknowledgement silences what it acknowledged and names what is new; a count that moved refuses the ack the reader was shown", async (t) => {
  const p = new Park(t);
  sgCommit(p, "first fix");
  sgCommit(p, "second fix");
  let r = await p.jig("staging", "ack", "--dry-run");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("second fix") && r.out.includes("first fix"), r.out);
  assert.ok(r.out.includes("staging: 2 commit(s) of yours on staging would be acknowledged (jig staging ack)"), r.out);
  assert.ok(!fs.existsSync(p.file(".ai/runtime/staging-acked")), "a dry run writes nothing");
  r = await p.jig("staging", "ack");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("staging: 2 commit(s) of yours on staging acknowledged; jig status names only new ones"), r.out);
  assert.ok(fs.existsSync(p.file(".ai/runtime/staging-acked")));
  r = await p.jig("status");
  assert.ok(!r.out.includes(OF_YOURS), r.out);
  r = await p.jig("staging", "ack");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("staging: nothing of yours on staging to acknowledge"), r.out);

  // A new commit of one's own is named again, alone.
  sgCommit(p, "third fix");
  r = await p.jig("status");
  assert.ok(r.out.includes("staging: 1 commit(s) of yours on staging"), r.out);
  r = await p.jig("status", "--json");
  const sha = p.git("rev-parse", "origin/staging").trim();
  assert.ok(r.out.includes(`"staging":{"commits":1,"list":[{"sha":"${sha}","subject":"third fix"`), r.out);
  assert.ok(!r.out.includes("first fix"), r.out);
  assert.ok(r.out.includes('"ack":"jig staging ack --expect 1"'), r.out);

  // A commit that arrived after the read refuses the ack the reader was shown.
  sgCommit(p, "fourth fix");
  r = await p.jig("staging", "ack", "--expect", "1");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("staging ack: 2 commit(s) of yours on staging now, not 1; read jig status again"), r.all);
  r = await p.jig("status");
  assert.ok(r.out.includes("staging: 2 commit(s) of yours on staging"), r.out);
  r = await p.jig("staging", "ack", "--expect", "2");
  assert.equal(r.code, 0, r.all);
  r = await p.jig("staging", "ack", "--expect", "0");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("nothing of yours on staging to acknowledge"), r.out);
});

test("an acknowledgement holds across a rewrite of staging: by content, and a commit with no diff by its sha", async (t) => {
  const p = new Park(t);
  sgCommit(p, "a fix");
  p.git("checkout", "-q", "-B", "staging", "origin/staging");
  p.git("commit", "-q", "--allow-empty", "-m", "an empty note");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "main");
  p.git("branch", "-D", "-q", "staging");
  p.git("fetch", "-q", "origin");
  let r = await p.jig("status");
  assert.ok(r.out.includes("staging: 2 commit(s) of yours on staging"), r.out);
  r = await p.jig("staging", "ack");
  assert.equal(r.code, 0, r.all);
  r = await p.jig("status");
  assert.ok(!r.out.includes(OF_YOURS), r.out);
  // Staging rewritten: the fix cherry-picked anew on top of its parent.
  const fix = p.git("rev-parse", "origin/staging~1").trim();
  p.git("checkout", "-q", "-B", "staging", "origin/staging~2");
  fs.writeFileSync(p.file("unrelated.txt"), "unrelated\n");
  p.git("add", "unrelated.txt");
  const colleague = cleanEnv({ ...gitEnv(p.dir), GIT_AUTHOR_NAME: "colleague", GIT_AUTHOR_EMAIL: "colleague@test" });
  assert.equal(proc("git", ["commit", "-q", "-m", "a colleague first"], { cwd: p.dir, env: colleague }).code, 0);
  p.git("cherry-pick", fix);
  p.git("push", "-q", "-f", "origin", "staging");
  p.git("checkout", "-q", "main");
  p.git("branch", "-D", "-q", "staging");
  p.git("fetch", "-q", "origin");
  assert.equal(p.git("log", "-1", "--format=%s", "origin/staging").trim(), "a fix", "fixture: the fix was not replayed");
  assert.notEqual(p.git("rev-parse", "origin/staging").trim(), fix, "fixture: the fix kept its sha");
  r = await p.jig("status");
  assert.ok(!r.out.includes(OF_YOURS), r.out);
});

test("an acknowledgement made in a task worktree is the clone's: the main checkout reads the same file",
  linkScene,
  async (t) => {
    const p = new Park(t);
    sgCommit(p, "a fix");
    assert.equal((await p.jig("task", "new", "T-1")).code, 0);
    const started = await p.jig("task", "start", "T-1", "--worktree");
    assert.equal(started.code, 0, started.err);
    const wt = started.out.trim();
    assert.ok(fs.existsSync(wt), "no worktree");
    let r = await p.jig("status");
    assert.ok(r.out.includes("staging: 1 commit(s) of yours on staging"), r.out);
    const ack = await jig(wt, ["staging", "ack"], { env: p.env, forge: p.forge });
    assert.equal(ack.code, 0, "ack in the worktree failed: " + ack.err);
    r = await p.jig("status");
    assert.ok(!r.out.includes(OF_YOURS), r.out);
  },
);

test("a name is matched as written: a backslash in it is no escape, and the same name under another email is the same person", async (t) => {
  const p = new Park(t);
  const env = { GIT_AUTHOR_NAME: "CORP\\ivan" };
  sgCommit(p, "a fix", env);
  sgCommit(p, "another fix", { ...env, GIT_AUTHOR_EMAIL: "elsewhere@test" });
  // Jig reads who the person is from git's own environment, here the one that wrote the commits.
  const r = await jig(p.dir, ["status"], {
    env: p.env,
    forge: p.forge,
    wrapExec: (inner) => (cmd, args, opts = {}) => inner(cmd, args, { ...opts, env: { ...(opts.env ?? {}), ...env } }),
  });
  assert.ok(r.out.includes("staging: 2 commit(s) of yours on staging"), r.out);
});

test("ack is refused off the staging flow, and a bad subcommand or argument is named", async (t) => {
  const dir = taskProject(t);
  let r = await jig(dir, ["staging", "ack"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("not on a sound staging flow"), r.out + r.err);
  r = await jig(dir, ["staging"]);
  assert.ok((r.out + r.err).includes("usage: jig staging ack [--dry-run] [--expect <n>]"), r.out + r.err);
  r = await jig(dir, ["staging", "ack", "--all"]);
  assert.ok((r.out + r.err).includes("unexpected argument: --all"), r.out + r.err);
  r = await jig(dir, ["staging", "list"]);
  assert.ok((r.out + r.err).includes("staging: unknown subcommand: list"), r.out + r.err);
  r = await jig(dir, ["staging", "ack", "--expect"]);
  assert.ok((r.out + r.err).includes("staging ack: --expect needs a count"), r.out + r.err);
  r = await jig(dir, ["staging", "ack", "--expect", "many"]);
  assert.ok((r.out + r.err).includes("--expect takes a count, not 'many'"), r.out + r.err);
});
