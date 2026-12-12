// `jig init` in TypeScript (cli/init.ts, core/install/): the pieces bash computes by text (the relative link target, the
// codex rewrite of a skill, the marked section), a whole install from this checkout and its re-run, and the refusals
// that must come before anything is written.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { adapterNamed } from "../src/core/install/adapters.ts";
import { cmdInit, relpathFrom } from "../src/core/install/init.ts";
import { sectionHash, sectionRead, sectionState } from "../src/core/install/section.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { copyFramework, writeBundlePlaceholder } from "./fixture-helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

interface Result {
  code: number;
  out: string;
  err: string;
}

async function jigInit(cwd: string, args: readonly string[]): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: ["init", ...args],
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  });
  return { code, out, err };
}

function freshRepo(t: { after(fn: () => void): void }): string {
  const dir = tmpDir(t);
  proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  proc("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  return dir;
}

test("the relative link target is worked out by text, component by component", () => {
  assert.equal(relpathFrom("/p/.ai", "/src/scripts"), "../../src/scripts");
  assert.equal(relpathFrom("/a/b", "/a/b/c"), "c");
  assert.equal(relpathFrom("/a/b", "/a/b"), ".");
  assert.equal(relpathFrom("/a//b", "/a/c"), "../c");
  assert.equal(relpathFrom("/x/.claude/skills", "/s/skills/jig-task"), "../../../s/skills/jig-task");
});

test("codex rewrites /jig- to $jig- in a skill's SKILL.md only, claude copies it as it is", (t) => {
  const dir = tmpDir(t);
  // The port's own path form, forward slashes on Windows too, as init and upgrade hand it a source's skill.
  const skill = path.join(dir, "jig-demo").replaceAll("\\", "/");
  fs.mkdirSync(path.join(skill, "ref"), { recursive: true });
  fs.writeFileSync(path.join(skill, "SKILL.md"), "/jig-task first\nrun `/jig-verify` and /jig-x, not a/jig-y\n");
  fs.writeFileSync(path.join(skill, "ref", "notes.md"), "/jig-task stays\n");
  const codex = adapterNamed("codex");
  const claude = adapterNamed("claude");
  assert.ok(codex && claude);
  const staged = codex.stageSkill(skill);
  const md = staged.find((s) => s.rel === ".codex/skills/jig-demo/SKILL.md");
  assert.equal(md?.bytes?.toString(), "$jig-task first\nrun `$jig-verify` and $jig-x, not a/jig-y\n");
  const notes = staged.find((s) => s.rel === ".codex/skills/jig-demo/ref/notes.md");
  assert.equal(notes?.copyOf, `${skill}/ref/notes.md`);
  assert.ok(claude.stageSkill(skill).every((s) => s.copyOf !== undefined && s.rel.startsWith(".claude/skills/jig-demo/")));
  assert.equal(adapterNamed("toString"), undefined);
});

test("the marked section: absent, ok or malformed, and its text normalised to LF before it is hashed", async (t) => {
  const dir = tmpDir(t);
  const f = path.join(dir, "AGENTS.md");
  assert.equal(sectionState(f), "absent");
  fs.writeFileSync(f, "intro\r\n<!-- jig:begin --> \r\nline one\r\nline two\r\n<!-- jig:end -->\r\nafter\r\n");
  assert.equal(sectionState(f), "ok");
  assert.equal(sectionRead(f), "line one\nline two\n");
  const lf = path.join(dir, "lf.md");
  fs.writeFileSync(lf, "<!-- jig:begin -->\nline one\nline two\n<!-- jig:end -->\n");
  const ctx = { root: dir, exec };
  assert.equal(await sectionHash(ctx, f), await sectionHash(ctx, lf));
  fs.writeFileSync(f, "<!-- jig:end -->\n<!-- jig:begin -->\n");
  assert.equal(sectionState(f), "malformed");
  fs.writeFileSync(f, "<!-- jig:begin -->\n<!-- jig:begin -->\n<!-- jig:end -->\n");
  assert.equal(sectionState(f), "malformed");
});

test("an install from this checkout places the framework, and a re-run keeps it and reports a changed file as a conflict", async (t) => {
  const root = freshRepo(t);
  const first = await jigInit(root, ["--from", bundledCheckout(), "--unreleased", "--adapters", "claude"]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /jig init: \d+ created, 0 kept, 0 conflict\(s\)/);
  assert.ok(fs.existsSync(path.join(root, ".ai", "scripts", "jig")));
  // Windows keeps no executable bit.
  if (process.platform !== "win32") assert.ok((fs.statSync(path.join(root, ".ai", "scripts", "jig")).mode & 0o100) !== 0, "the dispatcher stays executable");
  assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "jig-task", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(root, ".codex")));
  const manifest = fs.readFileSync(path.join(root, ".ai", "manifest"), "utf8");
  assert.match(manifest, /^jig\.mode: copy$/m);
  assert.match(manifest, /^adapters: \[claude\]$/m);
  assert.match(manifest, /^instructions\.section: [0-9a-f]+ AGENTS\.md$/m);
  assert.match(manifest, / \.ai\/scripts\/jig$/m);
  assert.match(fs.readFileSync(path.join(root, ".ai", "config.yaml"), "utf8"), /^adapters: \[claude\]$/m);

  fs.writeFileSync(path.join(root, ".ai", "scripts", "jig"), "#!/bin/sh\necho changed\n");
  const again = await jigInit(root, ["--from", bundledCheckout(), "--unreleased"]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /jig init: 0 created, \d+ kept, 1 conflict\(s\)\nconflicts \(kept existing content, did not overwrite\):\n {2}\.ai\/scripts\/jig\n/);
  assert.equal(fs.readFileSync(path.join(root, ".ai", "scripts", "jig"), "utf8"), "#!/bin/sh\necho changed\n");
  // The changed file keeps the entry the first run gave it.
  assert.equal(fs.readFileSync(path.join(root, ".ai", "manifest"), "utf8").split("---\n")[1], manifest.split("---\n")[1]);
});

test("--link is refused before anything is written where symbolic links cannot be made", async (t) => {
  const root = freshRepo(t);
  const ctx = { root, exec, clock: systemClock({}), env: cleanEnv({ HOME: root }), keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  await assert.rejects(
    cmdInit({ ctx, args: ["--from", bundledCheckout(), "--link"], cwd: root, out: { out: () => {}, err: () => {} }, symlinksWork: () => false }),
    /init: --link needs symbolic links, which cannot be made here; use copy mode \(without --link\)/,
  );
  assert.ok(!fs.existsSync(path.join(root, ".ai")));
});

test("the arguments are checked before the repository is asked for", async (t) => {
  const dir = tmpDir(t);
  const r = await jigInit(dir, ["--from"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: init: --from requires a value\n");
  const s = await jigInit(dir, ["--from", repoRoot]);
  assert.equal(s.err, "jig: error: not inside a git repository\n");
  const u = await jigInit(dir, ["--bogus"]);
  assert.equal(u.err, "jig: error: init: unknown argument: --bogus\n");
});

test("a path traversal in --profiles or --adapters is refused before any write", async (t) => {
  const root = freshRepo(t);
  for (const [flag, value, message] of [
    ["--profiles", "../x", "invalid profile name: ../x"],
    ["--adapters", "claude,../x", "invalid adapter name: ../x"],
  ] as const) {
    const r = await jigInit(root, ["--from", bundledCheckout(), "--unreleased", flag, value]);
    assert.equal(r.code, 1);
    assert.equal(r.err, `jig: error: ${message}\n`);
    assert.ok(!fs.existsSync(path.join(root, ".ai")));
  }
});

/** A framework source cut down to what an install reads, with one reader agent per adapter (or none). */
function agentSource(t: { after(fn: () => void): void }, withAgents: boolean): string {
  const src = tmpDir(t);
  copyFramework(src);
  writeBundlePlaceholder(src);
  for (const a of ["claude", "codex"]) fs.rmSync(path.join(src, "adapters", a, "agents"), { recursive: true, force: true });
  if (withAgents) {
    fs.mkdirSync(path.join(src, "adapters", "claude", "agents"));
    fs.writeFileSync(path.join(src, "adapters", "claude", "agents", "jig-reviewer.md"), "claude reader\n");
    fs.mkdirSync(path.join(src, "adapters", "codex", "agents"));
    fs.writeFileSync(path.join(src, "adapters", "codex", "agents", "jig-reviewer.toml"), "codex reader\n");
  }
  return src;
}

test("stageAgents stages every file under <adapter>/agents as it is, and none without the directory", (t) => {
  const src = agentSource(t, true);
  const claude = adapterNamed("claude");
  const codex = adapterNamed("codex");
  assert.ok(claude && codex);
  assert.equal(claude.agentsDir, ".claude/agents");
  assert.equal(codex.agentsDir, ".codex/agents");
  // The port's own path form, as init and upgrade hand it an adapter's directory.
  const fwd = src.replaceAll("\\", "/");
  assert.deepEqual(claude.stageAgents(`${fwd}/adapters/claude`), [{ rel: ".claude/agents/jig-reviewer.md", copyOf: `${fwd}/adapters/claude/agents/jig-reviewer.md` }]);
  assert.deepEqual(codex.stageAgents(`${fwd}/adapters/codex/`), [{ rel: ".codex/agents/jig-reviewer.toml", copyOf: `${fwd}/adapters/codex/agents/jig-reviewer.toml` }]);
  const bare = agentSource(t, false);
  assert.deepEqual(claude.stageAgents(path.join(bare, "adapters", "claude")), []);
  assert.deepEqual(codex.stageAgents(path.join(bare, "adapters", "codex")), []);
});

test("a copy install places the reader agents and lists them in the manifest; a source without them places none", async (t) => {
  const root = freshRepo(t);
  const r = await jigInit(root, ["--from", agentSource(t, true), "--unreleased", "--adapters", "claude,codex"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(root, ".claude/agents/jig-reviewer.md"), "utf8"), "claude reader\n");
  assert.equal(fs.readFileSync(path.join(root, ".codex/agents/jig-reviewer.toml"), "utf8"), "codex reader\n");
  assert.ok(!fs.lstatSync(path.join(root, ".claude/agents/jig-reviewer.md")).isSymbolicLink());
  const manifest = fs.readFileSync(path.join(root, ".ai", "manifest"), "utf8");
  assert.match(manifest, / \.claude\/agents\/jig-reviewer\.md$/m);
  assert.match(manifest, / \.codex\/agents\/jig-reviewer\.toml$/m);

  const none = freshRepo(t);
  const n = await jigInit(none, ["--from", agentSource(t, false), "--unreleased", "--adapters", "claude,codex"]);
  assert.equal(n.code, 0, n.err);
  assert.ok(!fs.existsSync(path.join(none, ".claude/agents")));
  assert.ok(!fs.existsSync(path.join(none, ".codex/agents")));
});

test("a copy install from a release places its bundle, scripts/jig.mjs, and the project's jig then runs it", async (t) => {
  // A release's scripts/ holds the bundle (.github/scripts/release-tag.sh --bundle); copy mode copies scripts/ whole.
  const src = agentSource(t, false);
  fs.writeFileSync(path.join(src, "scripts", "jig.mjs"), 'console.log("bundled", process.argv.slice(2).join(" "));\n');
  const root = freshRepo(t);
  const r = await jigInit(root, ["--from", src, "--unreleased", "--adapters", "claude"]);
  assert.equal(r.code, 0, r.err);
  const placed = path.join(root, ".ai", "scripts", "jig.mjs");
  assert.ok(fs.lstatSync(placed).isFile());
  assert.match(fs.readFileSync(path.join(root, ".ai", "manifest"), "utf8"), / \.ai\/scripts\/jig\.mjs$/m);
  if (process.platform !== "win32") {
    const ran = proc(path.join(root, ".ai", "scripts", "jig"), ["status"], { cwd: root, env: cleanEnv({ HOME: tmpDir(t) }) });
    assert.equal(ran.stdout, "bundled status\n", ran.stderr);
  }
});

test("a link install links each reader agent file", async (t) => {
  const root = freshRepo(t);
  const src = agentSource(t, true);
  const r = await jigInit(root, ["--from", src, "--unreleased", "--link", "--adapters", "claude,codex"]);
  assert.equal(r.code, 0, r.err);
  for (const [rel, from] of [
    [".claude/agents/jig-reviewer.md", "adapters/claude/agents/jig-reviewer.md"],
    [".codex/agents/jig-reviewer.toml", "adapters/codex/agents/jig-reviewer.toml"],
  ] as const) {
    const link = path.join(root, rel);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), rel);
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(src, from)));
  }
});
