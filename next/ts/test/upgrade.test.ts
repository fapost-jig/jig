// `jig upgrade` in TypeScript (cli/upgrade.ts, core/install/upgrade.ts, upgrade-land.ts): the version order, the
// arguments, a dry run and a real run from this checkout, a run built in Jig's own tree and pushed, the terminal form,
// `--land`'s refusals, and the pending question.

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
import { bundledCheckout } from "./status-head-helpers.ts";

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
  const r = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--adapters", "claude"]);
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
  fs.rmSync(path.join(dir, ".ai/templates/scheduler/cron.txt"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const before = git(dir, ["rev-parse", "HEAD"]);
  const r = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/templates\/scheduler\/cron\.txt$/m);
  assert.match(r.out, /manifest unchanged \(dry run\)$/m);
  assert.equal(fs.existsSync(path.join(dir, ".ai/templates/scheduler/cron.txt")), false);
  assert.equal(git(dir, ["rev-parse", "HEAD"]), before);
});

test("a real run at agent.git none works on a branch of its own and leaves the change staged", async (t) => {
  const dir = await installed(t);
  fs.rmSync(path.join(dir, ".ai/templates/scheduler/cron.txt"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", bundledCheckout()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^upgrade: working on branch jig\/upgrade-[0-9.]+(?:\+[0-9a-f]+)?, cut from main$/m);
  assert.match(r.out, /^upgrade: the change is staged; commit it with `git commit -F \.ai\/runtime\/upgrade\/message`$/m);
  assert.equal(fs.existsSync(path.join(dir, ".ai/templates/scheduler/cron.txt")), true);
  assert.match(git(dir, ["diff", "--cached", "--name-only"]), /\.ai\/templates\/scheduler\/cron\.txt/);
  assert.match(fs.readFileSync(path.join(dir, ".ai/runtime/upgrade/message"), "utf8"), /^Upgrade Jig /);
});

test("--json keeps stdout for the envelope and reports a dry run's plan", async (t) => {
  const dir = await installed(t);
  const r = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout(), "--json"]);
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
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", bundledCheckout(), "--json"]);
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
  fs.rmSync(path.join(dir, ".ai/templates/scheduler/cron.txt"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  const term = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout()], { JIG_TERMINAL: "1", NO_COLOR: "1" });
  assert.equal(term.code, 0, term.err);
  assert.match(term.out, /^ok    install \.ai\/templates\/scheduler\/cron\.txt$/m);
  const plain = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout()], { JIG_TERMINAL: "0" });
  assert.match(plain.out, /^install \.ai\/templates\/scheduler\/cron\.txt$/m);
});

test("with an origin, at a level that pushes, the upgrade is built in Jig's tree and its branch pushed; the checkout stays", async (t) => {
  const dir = await installed(t);
  const remote = tmpDir(t);
  git(remote, ["init", "-q", "--bare", "."]);
  git(dir, ["remote", "add", "origin", remote]);
  fs.rmSync(path.join(dir, ".ai/templates/scheduler/cron.txt"));
  git(dir, ["commit", "-q", "-am", "gone"]);
  git(dir, ["push", "-q", "origin", "main"]);
  assert.equal((await jig(dir, ["config", "set", "--local", "agent.git", "push", "upgrade.merge", "human"])).code, 0);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", bundledCheckout(), "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: { outcome: string; git: { path: string; pushed: boolean; branch: string; level_key: string } } }).data;
  assert.equal(data.outcome, "upgraded");
  assert.equal(data.git.path, "tree");
  assert.equal(data.git.pushed, true);
  assert.equal(data.git.level_key, "agent.git");
  assert.match(r.err, /^upgrade: shipping at push \(agent\.git\)$/m);
  assert.match(r.err, /^pushed jig\/upgrade-[0-9.]+(?:\+[0-9a-f]+)?$/m);
  assert.match(r.err, /^next: this upgrade is pushed on branch jig\/upgrade-/m);
  assert.equal(git(dir, ["symbolic-ref", "--short", "HEAD"]).trim(), "main");
  assert.equal(fs.existsSync(path.join(dir, ".ai/templates/scheduler/cron.txt")), false);
  assert.match(git(remote, ["branch", "--list", "jig/upgrade-*"]), /jig\/upgrade-/);
  assert.equal(fs.existsSync(path.join(dir, ".git/jig/tree")), false);
});

test("the pending question answers the lines a dry run would place, 4 for an unreleased source and 5 for one without the bundle", async (t) => {
  const dir = await installed(t);
  const ctx = { root: dir, exec, clock: systemClock({}), env: cleanEnv({ HOME: dir }), keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  const p = await upgradePending(ctx);
  // This checkout carries no scripts/jig.mjs unless one was built here (5), and is a source of unreleased code unless it
  // stands clean at its release tag (4).
  assert.ok(p.code === 0 || p.code === 4 || p.code === 5, String(p.code));
  if (p.code === 0) assert.deepEqual(p.lines, []);
});

/** A framework source cut down to what an install reads, carrying one reader agent for the claude adapter. */
function agentSource(t: { after(fn: () => void): void }): string {
  const src = tmpDir(t);
  for (const d of ["scripts", "skills", "templates", "profiles", "adapters"]) fs.cpSync(path.join(repoRoot, d), path.join(src, d), { recursive: true });
  fs.writeFileSync(path.join(src, "scripts/jig.mjs"), "// bundle placeholder\n");
  fs.rmSync(path.join(src, "adapters/codex/agents"), { recursive: true, force: true });
  fs.mkdirSync(path.join(src, "adapters/claude/agents"), { recursive: true });
  fs.writeFileSync(path.join(src, "adapters/claude/agents/jig-reviewer.md"), "reader v1\n");
  return src;
}

async function installedFrom(t: { after(fn: () => void): void }, src: string, extra: readonly string[] = []): Promise<string> {
  const dir = tmpDir(t);
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const r = await jig(dir, ["init", "--from", src, "--unreleased", "--adapters", "claude", ...extra]);
  assert.equal(r.code, 0, r.err);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "jig"]);
  return dir;
}

const AGENT = ".claude/agents/jig-reviewer.md";

test("a copy-mode upgrade installs a missing reader agent file and leaves a person's own agent alone", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src);
  fs.rmSync(path.join(dir, AGENT));
  fs.writeFileSync(path.join(dir, ".claude/agents/mine.md"), "mine\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "agent gone"]);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(dir, AGENT), "utf8"), "reader v1\n");
  assert.equal(fs.readFileSync(path.join(dir, ".claude/agents/mine.md"), "utf8"), "mine\n");
});

test("a copy-mode upgrade keeps a person's different reader agent file as a conflict", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src);
  fs.writeFileSync(path.join(dir, AGENT), "my reader\n");
  fs.writeFileSync(path.join(src, "adapters/claude/agents/jig-reviewer.md"), "reader v2\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "mine"]);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(dir, AGENT), "utf8"), "my reader\n");
  assert.match(r.out + r.err, /conflict/);
});

test("a copy-mode upgrade deletes a manifest-listed reader agent the source dropped, and only that", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src);
  fs.writeFileSync(path.join(dir, ".claude/agents/mine.md"), "mine\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "mine"]);
  fs.rmSync(path.join(src, "adapters/claude/agents"), { recursive: true });
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.existsSync(path.join(dir, AGENT)), false);
  assert.equal(fs.readFileSync(path.join(dir, ".claude/agents/mine.md"), "utf8"), "mine\n");
});

test("a link-mode upgrade links a missing reader agent file", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src, ["--link"]);
  fs.rmSync(path.join(dir, AGENT));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "agent gone"]);
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.lstatSync(path.join(dir, AGENT)).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(dir, AGENT), "utf8"), "reader v1\n");
});

test("a link-mode self-check asks the checkout the project's scripts lead to, not the source the manifest records", async (t) => {
  const linked = agentSource(t);
  const dir = await installedFrom(t, linked, ["--link"]);
  const other = agentSource(t);
  const template = path.join(other, "templates/AGENTS.md");
  fs.writeFileSync(template, fs.readFileSync(template, "utf8").replace(/^## Workflow$/m, "## Workflow\n\nA sentence from the other source."));
  const r = await jig(dir, ["upgrade", "--unreleased", "--from", other]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^replace AGENTS\.md \(Jig section\)$/m);
  // The project's own jig is still the linked checkout's, and its plain `jig upgrade` would put that checkout's section
  // back: the run is not complete, though the manifest now names the other source.
  assert.ok(fs.readFileSync(path.join(dir, ".ai/manifest"), "utf8").includes(`jig.source: ${other.replaceAll("\\", "/")}\n`));
  assert.match(r.out, /^1 item\(s\) still not installed; run `jig upgrade` again$/m);
  assert.match(r.out, /^ {2}replace AGENTS\.md \(Jig section\)$/m);
});

test("the pending question does not list a reader agent file the project lacks", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src);
  fs.rmSync(path.join(dir, AGENT));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "agent gone"]);
  // The pending question reads a released source only: this one stands clean at the tag it declares.
  const version = /^JIG_VERSION="(.+)"$/m.exec(fs.readFileSync(path.join(src, "scripts/lib/version.sh"), "utf8"))?.[1];
  git(src, ["init", "-q", "-b", "main", "."]);
  git(src, ["add", "-A"]);
  git(src, ["commit", "-q", "-m", "source"]);
  git(src, ["tag", `v${version}`]);
  const dry = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", src]);
  assert.match(dry.out, /^install \.claude\/agents\/jig-reviewer\.md$/m);
  const ctx = {
    root: dir,
    exec,
    clock: systemClock({}),
    env: cleanEnv({ HOME: dir }),
    keys: KEY_LISTS,
    lib: path.join(src, "scripts", "lib"),
  };
  const p = await upgradePending(ctx);
  assert.equal(p.code, 0);
  assert.ok(!p.lines.some((l) => l.includes(".claude/agents/")), p.lines.join("\n"));
});

test("the pending question lists a reader agent file the source changed", async (t) => {
  const src = agentSource(t);
  const dir = await installedFrom(t, src);
  fs.writeFileSync(path.join(src, "adapters/claude/agents/jig-reviewer.md"), "reader v2\n");
  const version = /^JIG_VERSION="(.+)"$/m.exec(fs.readFileSync(path.join(src, "scripts/lib/version.sh"), "utf8"))?.[1];
  git(src, ["init", "-q", "-b", "main", "."]);
  git(src, ["add", "-A"]);
  git(src, ["commit", "-q", "-m", "source"]);
  git(src, ["tag", `v${version}`]);
  const ctx = {
    root: dir,
    exec,
    clock: systemClock({}),
    env: cleanEnv({ HOME: dir }),
    keys: KEY_LISTS,
    lib: path.join(src, "scripts", "lib"),
  };
  const p = await upgradePending(ctx);
  assert.equal(p.code, 0);
  assert.ok(p.lines.includes(`replace ${AGENT}`), p.lines.join("\n"));
});
