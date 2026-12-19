// The hand-off of `jig upgrade` to newer code (core/install/handoff.ts, core/install/upgrade.ts `run`; convention-test-layers,
// layer 2): a real run whose code is older than its source gives the run to the source's own launcher, and `--land` to a newer global jig,
// in the command's own words; a run handed over already is refused, and so is a source without the port. No process of the port is
// started: the newer jig is a directory whose launcher is a stub that writes what it was given (its arguments, its directory, the
// variable that marks a handed-off run) to the file the test names and exits with the status the test names, and says nothing on
// stdout or stderr, which `handToJig` shares with this process. The port's own words on the way out (stdout empty under `--json`) are
// the scenario's (test/scenario/upgrade.test.ts). Also the reader-agent files the framework ships, derived from the adapters
// (`frameworkAgentFiles`). Moved from upgrade-handoff.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { frameworkAgentFiles } from "../src/core/install/adapters.ts";
import { landHandoff } from "../src/core/install/handoff.ts";
import { has, lacks } from "./promote-kit.ts";
import { RUNNING, branchOf, given, listed, manifestText, newerJig, said, tiny, wholeRun } from "./upgrade-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const posix = (p: string): string => p.replaceAll("\\", "/");
const physical = (p: string): string => fs.realpathSync.native(p);

/** The project, a source that is newer, the file the stub writes to, and what a run of the whole command needs of the environment. */
function setup(t: TestCtx, exit = "0"): { dir: string; src: string; out: string; env: Record<string, string> } {
  const dir = tiny("github")(t);
  const src = newerJig(tmpDir(t));
  const out = path.join(tmpDir(t), "given.json");
  return { dir, src, out, env: { STUB_OUT: out, STUB_EXIT: exit } };
}

test("a real run older than its source hands the whole run to the source's own launcher, with the flags bash passes, and changes nothing", async (t) => {
  const { dir, src, out, env } = setup(t, "3");
  const head = git(dir, "rev-parse", "HEAD");
  const r = await wholeRun(dir, ["--from", src, "--unreleased"], { env });
  assert.equal(r.refused, undefined, said(r));
  assert.equal(r.handedOff, 3, "the exit status of the new code is the command's");
  assert.equal(r.out, `upgrade: this jig is ${RUNNING}; handing the upgrade to 9.9.9 from ${posix(src)}\n`);
  const stub = given(out);
  assert.deepEqual(stub?.argv, ["upgrade", "--from", posix(src), "--unreleased"]);
  assert.equal(physical(stub?.cwd ?? ""), physical(dir));
  assert.equal(stub?.handed, RUNNING);
  // The older code changed nothing: no branch, no file.
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(listed(dir, "jig/upgrade-*"), "");
  assert.equal(branchOf(dir), "main");
});

test("--quiet says nothing of the hand-off and is passed on; --json is passed on too, and the new code answers in the envelope", async (t) => {
  const { dir, src, out, env } = setup(t);
  const quiet = await wholeRun(dir, ["--from", src, "--unreleased", "--quiet"], { env });
  assert.equal(quiet.handedOff, 0);
  lacks(said(quiet), "handing the upgrade");
  assert.deepEqual(given(out)?.argv, ["upgrade", "--from", posix(src), "--quiet", "--unreleased"]);

  // A relative `--from` is handed on as the directory it names, in the form the run knows it by.
  fs.rmSync(out);
  const relative = await wholeRun(dir, ["--from", path.relative(dir, src), "--unreleased"], { env });
  assert.equal(relative.handedOff, 0);
  assert.deepEqual(given(out)?.argv, ["upgrade", "--from", posix(src), "--unreleased"]);
  has(relative.out, `handing the upgrade to 9.9.9 from ${posix(src)}\n`);

  fs.rmSync(out);
  const json = await wholeRun(dir, ["--from", src, "--unreleased"], { env, json: true });
  assert.equal(json.handedOff, 0);
  assert.equal(json.data, undefined, "this run answered with data of its own");
  assert.deepEqual(given(out)?.argv, ["upgrade", "--from", posix(src), "--unreleased", "--json"]);
  has(json.out, `upgrade: this jig is ${RUNNING}; handing the upgrade to 9.9.9 from `);
});

test("a run handed off already, still older than its source, refuses and starts nothing", async (t) => {
  const { dir, src, out, env } = setup(t);
  const r = await wholeRun(dir, ["--from", src, "--unreleased"], { env: { ...env, JIG_UPGRADE_HANDED_OFF: "0.1.0" } });
  assert.equal(r.refused?.code, "failed");
  assert.match(r.refused?.message ?? "", /holds 9\.9\.9; nothing was changed\. Run `jig self-update`, then `jig upgrade`/);
  assert.equal(given(out), undefined);
  assert.equal(r.handedOff, undefined);
});

test("a newer source without the port (a Jig 0.51.2: bash only) has no bundle either: refused, and nothing is changed", async (t) => {
  const { dir, src, out, env } = setup(t);
  fs.rmSync(path.join(src, "scripts/jig.mjs"));
  const r = await wholeRun(dir, ["--from", src, "--unreleased"], { env });
  assert.equal(r.refused?.code, "source-without-bundle");
  assert.match(r.refused?.message ?? "", /carries no scripts\/jig\.mjs, the bundle a copy-mode project runs.*nothing was changed/);
  assert.equal(given(out), undefined);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(listed(dir, "jig/upgrade-*"), "");
});

// --- `--land` goes to a newer global jig -------------------------------------------------------------------------------------

/** The machine-wide install of 0.51.2's successor: `bin/jig` a relative link to the file `versions/9.9.9/scripts/jig`. */
function globalInstall(tmp: string): { bin: string; src: string } | undefined {
  const src = newerJig(path.join(tmp, "share", "versions", "9.9.9"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  try {
    fs.symlinkSync(path.join("..", "share", "versions", "9.9.9", "scripts", "jig"), path.join(bin, "jig"));
  } catch {
    return undefined;
  }
  return { bin, src };
}

const lib = path.join(repoRoot, "scripts", "lib");

test("--land goes to a newer global jig, found through its link to a version's file, with the command's own words", async (t) => {
  const g = globalInstall(tmpDir(t));
  if (g === undefined) {
    t.skip("links to files cannot be made here");
    return;
  }
  const dir = tiny("github")(t);
  const out = path.join(tmpDir(t), "given.json");
  const env = { PATH: g.bin, STUB_OUT: out, STUB_EXIT: "4" };
  let err = "";
  const rc = await landHandoff(["--land", "--json"], env, dir, lib, (s) => void (err += s));
  assert.equal(rc, 4, err);
  const stub = given(out);
  assert.deepEqual(stub?.argv, ["upgrade", "--land", "--json"]);
  assert.equal(physical(stub?.cwd ?? ""), physical(dir));
  assert.equal(stub?.handed, RUNNING);
  assert.equal(err, `upgrade: this jig is ${RUNNING}; handing --land to 9.9.9 from ${posix(physical(g.src))}\n`);

  fs.rmSync(out);
  let quietErr = "";
  const quiet = await landHandoff(["--land", "--quiet"], { ...env, STUB_EXIT: "0" }, dir, lib, (s) => void (quietErr += s));
  assert.equal(quiet, 0);
  assert.equal(quietErr, "");
  assert.deepEqual(given(out)?.argv, ["upgrade", "--land", "--quiet"]);
});

test("--land stays here when the run was handed off, the global jig is not newer, or it has no port launcher", async (t) => {
  const g = globalInstall(tmpDir(t));
  if (g === undefined) {
    t.skip("links to files cannot be made here");
    return;
  }
  const dir = tiny("github")(t);
  const head = git(dir, "rev-parse", "HEAD");
  const out = path.join(tmpDir(t), "given.json");
  const env: Record<string, string> = { PATH: g.bin, STUB_OUT: out };
  const here = async (extra: Record<string, string> = {}): Promise<void> => {
    let err = "";
    const rc = await landHandoff(["--land"], { ...env, ...extra }, dir, lib, (s) => void (err += s));
    assert.equal(rc, undefined, "the run was handed over");
    assert.equal(err, "");
    assert.equal(given(out), undefined);
  };
  await here({ JIG_UPGRADE_HANDED_OFF: "0.1.0" });
  // Not newer: the global jig declares the running version.
  fs.writeFileSync(path.join(g.src, "scripts/VERSION"), `${RUNNING}\n`);
  await here();
  fs.writeFileSync(path.join(g.src, "scripts/VERSION"), "9.9.9\n");
  // No port: neither the bundle nor the sources of one.
  fs.rmSync(path.join(g.src, "scripts/jig.mjs"));
  await here();
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "status", "--porcelain"), "", "the project was touched");
});

// --- the reader-agent files --------------------------------------------------------------------------------------------------

test("the reader-agent files are the adapters' agents, and the manifest's when the framework is not here", (t) => {
  const dir = tmpDir(t);
  writeFile(dir, ".ai/manifest", manifestText("0.50.0", "copy", ["0123 .claude/agents/jig-reviewer.md", "4567 .ai/scripts/jig"]));
  const ctx = coreCtx(dir);
  assert.deepEqual(frameworkAgentFiles(ctx).sort(), [".claude/agents/jig-reviewer.md", ".codex/agents/jig-reviewer.toml"]);

  // A copy-mode project whose source is gone: what the manifest lists under an agents directory.
  const manifest = path.join(dir, ".ai/manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^jig\.source: .*$/m, "jig.source: /nonexistent/jig"));
  assert.deepEqual(frameworkAgentFiles({ ...ctx, lib: undefined }), [".claude/agents/jig-reviewer.md"]);
});
