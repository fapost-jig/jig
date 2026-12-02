// `jig upgrade` in TypeScript (cli/upgrade.ts, core/install/upgrade.ts): the version order, the arguments, a dry run and
// a real run from this checkout, the pending question, and the paths not ported yet refused before anything is written.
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

async function jig(cwd: string, args: readonly string[]): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: args,
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd },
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

test("a dirty tree stops a real run with upgrade-blocked, and --land is refused as not ported", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, "AGENTS.md"), "x\n");
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", repoRoot, "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /"code":"upgrade-blocked"/);
  const land = await jig(dir, ["upgrade", "--land"]);
  assert.equal(land.code, 1);
  assert.match(land.err, /not ported to TypeScript yet/);
});

test("the pending question answers the lines a dry run would place, and 4 for an unreleased source", async (t) => {
  const dir = await installed(t);
  const ctx = { root: dir, exec, clock: systemClock({}), env: cleanEnv({ HOME: dir }), keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  const p = await upgradePending(ctx);
  // This checkout is a source of unreleased code unless it stands clean at its release tag.
  assert.ok(p.code === 0 || p.code === 4);
  if (p.code === 0) assert.deepEqual(p.lines, []);
});
