// `jig upgrade` in TypeScript (cli/upgrade.ts, core/install/upgrade.ts, upgrade-land.ts): the version order, the
// arguments, a dry run and a real run from this checkout, a run built in Jig's own tree and pushed, the terminal form,
// `--land`'s refusals, and the pending question.
// Parity with bash is tests/parity-upgrade-ts.t.sh.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { parseUpgradeFlags, upgradePending, versionNewer } from "../src/core/install/upgrade.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";

interface Result {
  code: number;
  out: string;
  err: string;
}

async function jig(cwd: string, args: readonly string[], extra: Record<string, string> = {}): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: args,
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd, ...extra },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  });
  return { code, out, err };
}

function git(dir: string, args: readonly string[]): string {
  return proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) }).stdout;
}

/** A repository with one commit, installed from this checkout in copy mode and committed. */
async function installed(t: { after(fn: () => void): void }): Promise<string> {
  const dir = tmpDir(t);
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const r = await jig(dir, ["init", "--from", repoRoot, "--unreleased", "--adapters", "claude"]);
  assert.equal(r.code, 0, r.err);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "jig"]);
  return dir;
}

test("a release is newer by its numbers; a build part takes no part, and anything else is never newer", () => {
  assert.equal(versionNewer("0.52.0", "0.51.9"), true);
  assert.equal(versionNewer("0.51.10", "0.51.9"), true);
  assert.equal(versionNewer("0.51.2+abc1234", "0.51.2"), false);
  assert.equal(versionNewer("1.0.0", "0.99.99"), true);
  assert.equal(versionNewer("0.51.2", "0.51.2"), false);
  assert.equal(versionNewer("next", "0.1.0"), false);
});

test("the arguments: --from needs a value, an unknown one is a usage error", () => {
  assert.deepEqual(parseUpgradeFlags(["--dry-run", "--from", "x", "--quiet", "--unreleased"]), { from: "x", dryRun: true, unreleased: true, quiet: true });
  assert.throws(() => parseUpgradeFlags(["--from"]), /--from requires a value/);
  assert.throws(() => parseUpgradeFlags(["--nope"]), /unknown argument: --nope/);
});

test("a dry run names what a real one would place, and changes nothing", async (t) => {
  const dir = await installed(t);
  fs.rmSync(path.join(dir, ".ai/scripts/lib/upgrade.sh"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const before = git(dir, ["rev-parse", "HEAD"]);
  const r = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", repoRoot]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/scripts\/lib\/upgrade\.sh$/m);
  assert.match(r.out, /manifest unchanged \(dry run\)$/m);
  assert.equal(fs.existsSync(path.join(dir, ".ai/scripts/lib/upgrade.sh")), false);
  assert.equal(git(dir, ["rev-parse", "HEAD"]), before);
});

test("a real run at agent.git none works on a branch of its own and leaves the change staged", async (t) => {
  const dir = await installed(t);
  fs.rmSync(path.join(dir, ".ai/scripts/lib/upgrade.sh"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", repoRoot]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^upgrade: working on branch jig\/upgrade-[0-9.]+, cut from main$/m);
  assert.match(r.out, /^upgrade: the change is staged; commit it with `git commit -F \.ai\/runtime\/upgrade\/message`$/m);
  assert.equal(fs.existsSync(path.join(dir, ".ai/scripts/lib/upgrade.sh")), true);
  assert.match(git(dir, ["diff", "--cached", "--name-only"]), /\.ai\/scripts\/lib\/upgrade\.sh/);
  assert.match(fs.readFileSync(path.join(dir, ".ai/runtime/upgrade/message"), "utf8"), /^Upgrade Jig /);
});

test("--json keeps stdout for the envelope and reports a dry run's plan", async (t) => {
  const dir = await installed(t);
  const r = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", repoRoot, "--json"]);
  assert.equal(r.code, 0, r.err);
  const env = JSON.parse(r.out) as { data: { mode: string; dry_run: boolean; outcome: string; git: unknown } };
  assert.equal(env.data.mode, "copy");
  assert.equal(env.data.dry_run, true);
  assert.equal(env.data.outcome, "planned");
  assert.equal(env.data.git, null);
  assert.match(r.err, /manifest unchanged \(dry run\)/);
});

test("a dirty tree stops a real run with upgrade-blocked; --land takes no other argument and needs an origin", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, "AGENTS.md"), "x\n");
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", repoRoot, "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /"code":"upgrade-blocked"/);
  const usage = await jig(dir, ["upgrade", "--land", "--dry-run", "--json"]);
  assert.equal(usage.code, 1);
  assert.match(usage.out, /"code":"usage"/);
  assert.match(usage.err, /--land takes no other argument: --dry-run/);
  const land = await jig(dir, ["upgrade", "--land"]);
  assert.equal(land.code, 1);
  assert.match(land.err, /upgrade --land: no remote named origin/);
});

test("at a terminal each line carries its level word, and a dry run's plain form does not", async (t) => {
  const dir = await installed(t);
  fs.rmSync(path.join(dir, ".ai/scripts/lib/upgrade.sh"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const term = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", repoRoot], { JIG_TERMINAL: "1", NO_COLOR: "1" });
  assert.equal(term.code, 0, term.err);
  assert.match(term.out, /^ok    install \.ai\/scripts\/lib\/upgrade\.sh$/m);
  const plain = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", repoRoot], { JIG_TERMINAL: "0" });
  assert.match(plain.out, /^install \.ai\/scripts\/lib\/upgrade\.sh$/m);
});

test("with an origin, at a level that pushes, the upgrade is built in Jig's tree and its branch pushed; the checkout stays", async (t) => {
  const dir = await installed(t);
  const remote = tmpDir(t);
  git(remote, ["init", "-q", "--bare", "."]);
  git(dir, ["remote", "add", "origin", remote]);
  fs.rmSync(path.join(dir, ".ai/scripts/lib/upgrade.sh"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  git(dir, ["push", "-q", "origin", "main"]);
  assert.equal((await jig(dir, ["config", "set", "--local", "agent.git", "push", "upgrade.merge", "human"])).code, 0);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", repoRoot, "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: { outcome: string; git: { path: string; pushed: boolean; branch: string; level_key: string } } }).data;
  assert.equal(data.outcome, "upgraded");
  assert.equal(data.git.path, "tree");
  assert.equal(data.git.pushed, true);
  assert.equal(data.git.level_key, "agent.git");
  assert.match(r.err, /^upgrade: shipping at push \(agent\.git\)$/m);
  assert.match(r.err, /^pushed jig\/upgrade-[0-9.]+$/m);
  assert.match(r.err, /^next: this upgrade is pushed on branch jig\/upgrade-/m);
  assert.equal(git(dir, ["symbolic-ref", "--short", "HEAD"]).trim(), "main");
  assert.equal(fs.existsSync(path.join(dir, ".ai/scripts/lib/upgrade.sh")), false);
  assert.match(git(remote, ["branch", "--list", "jig/upgrade-*"]), /jig\/upgrade-/);
  assert.equal(fs.existsSync(path.join(dir, ".git/jig/tree")), false);
});

test("the pending question answers the lines a dry run would place, and 4 for an unreleased source", async (t) => {
  const dir = await installed(t);
  const ctx = { root: dir, exec, clock: systemClock({}), env: cleanEnv({ HOME: dir }), keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  const p = await upgradePending(ctx);
  // This checkout is a source of unreleased code unless it stands clean at its release tag.
  assert.ok(p.code === 0 || p.code === 4);
  if (p.code === 0) assert.deepEqual(p.lines, []);
});
