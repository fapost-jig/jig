// The hand-off of `jig upgrade` to newer code (core/install/handoff.ts): a real run whose code is older than its source
// gives the run to the source's own port, and `--land` goes to a newer global jig, as bash's `_upgrade_handoff` and
// `_upgrade_land_handoff` do. The processes are real: the port runs as a program (scripts/jig of this checkout),
// and the newer jig is a framework copy declaring 9.9.9 whose launcher is a stub that says what it was given. Also the
// reader-agent files the framework ships, derived from the adapters (`frameworkAgentFiles`).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { frameworkAgentFiles } from "../src/core/install/adapters.ts";
import { writeBundlePlaceholder } from "./fixture-helpers.ts";
import { baselineJig, cleanEnv, proc, repoRoot, setDeclaredVersion, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

const PORT = path.join(repoRoot, "scripts", "jig");

/** What the newer jig's launcher does: one line on stdout with what it was given, one on stderr, then STUB_EXIT. */
const STUB = `process.stdout.write("STUB " + JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), handed: process.env.JIG_UPGRADE_HANDED_OFF || "" }) + "\\n");
process.stderr.write("STUB-ERR\\n");
process.exit(Number(process.env.STUB_EXIT || 0));
`;

interface Stub {
  argv: string[];
  cwd: string;
  handed: string;
}

function stubOf(out: string): Stub | undefined {
  const line = out.split("\n").find((l) => l.startsWith("STUB "));
  return line === undefined ? undefined : (JSON.parse(line.slice(5)) as Stub);
}

function git(dir: string, args: readonly string[]): string {
  return proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) }).stdout;
}

const running = fs.readFileSync(path.join(repoRoot, "scripts/VERSION"), "utf8").trim();

/** A copy of this checkout's files (tracked, and new ones not ignored) at `dir`, declaring 9.9.9, its port launcher the stub. */
function newerJig(dir: string): string {
  const files = proc("git", ["-C", repoRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard"]).stdout.split("\0").filter((f) => f !== "");
  for (const f of files) {
    const from = path.join(repoRoot, f);
    const st = fs.lstatSync(from, { throwIfNoEntry: false });
    if (st === undefined || st.isDirectory()) continue;
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), path.join(dir, f));
    else fs.copyFileSync(from, path.join(dir, f));
  }
  setDeclaredVersion(dir, "9.9.9");
  fs.writeFileSync(path.join(dir, "scripts/jig"), STUB);
  // A release carries the bundle a copy-mode project runs; an upgrade refuses a source without it before it hands anything over.
  writeBundlePlaceholder(dir);
  return dir;
}

/** The port of this checkout run as a program in `cwd`. */
function port(cwd: string, args: readonly string[], extra: Record<string, string> = {}): { code: number; out: string; err: string } {
  const r = proc(process.execPath, [PORT, ...args], { cwd, env: cleanEnv({ HOME: cwd, PWD: cwd, JIG_NOW: "1764633600", ...extra }) });
  return { code: r.code, out: r.stdout, err: r.stderr };
}

/** A repository installed from this checkout in copy mode and committed. */
function installed(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const r = port(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--adapters", "claude"]);
  assert.equal(r.code, 0, r.err);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "jig"]);
  return dir;
}

test("a real run older than its source hands the whole run to the source's own port, with the flags bash passes", (t) => {
  const tmp = tmpDir(t);
  const src = newerJig(path.join(tmp, "src"));
  const dir = installed(path.join(tmp, "p"));
  const before = git(dir, ["rev-parse", "HEAD"]);

  const r = port(dir, ["upgrade", "--from", src, "--unreleased"], { STUB_EXIT: "3" });
  assert.equal(r.code, 3, r.err);
  const lines = r.out.split("\n");
  assert.equal(lines[0], `upgrade: this jig is ${running}; handing the upgrade to 9.9.9 from ${src.replaceAll("\\", "/")}`);
  const stub = stubOf(r.out);
  assert.deepEqual(stub, { argv: ["upgrade", "--from", src.replaceAll("\\", "/"), "--unreleased"], cwd: dir, handed: running });
  assert.match(r.err, /^STUB-ERR$/m);
  // The older code changed nothing: no branch, no file.
  assert.equal(git(dir, ["rev-parse", "HEAD"]), before);
  assert.equal(git(dir, ["status", "--porcelain"]), "");
  assert.doesNotMatch(git(dir, ["branch", "--list"]), /jig\/upgrade-/);

  const quiet = port(dir, ["upgrade", "--from", src, "--unreleased", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.err);
  assert.doesNotMatch(quiet.out, /handing the upgrade/);
  assert.deepEqual(stubOf(quiet.out)?.argv, ["upgrade", "--from", src.replaceAll("\\", "/"), "--quiet", "--unreleased"]);
});

test("under --json the source's jig writes the envelope: this run's text is on stderr and nothing else on stdout", (t) => {
  const tmp = tmpDir(t);
  const src = newerJig(path.join(tmp, "src"));
  const dir = installed(path.join(tmp, "p"));
  const r = port(dir, ["upgrade", "--json", "--from", src, "--unreleased"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^STUB \{.*\}\n$/);
  assert.deepEqual(stubOf(r.out)?.argv, ["upgrade", "--from", src.replaceAll("\\", "/"), "--unreleased", "--json"]);
  assert.match(r.err, new RegExp(`^upgrade: this jig is ${running.replace(/[.+]/g, "\\$&")}; handing the upgrade to 9\\.9\\.9 from `, "m"));
});

test("a run handed off already, still older than its source, refuses and starts nothing", (t) => {
  const tmp = tmpDir(t);
  const src = newerJig(path.join(tmp, "src"));
  const dir = installed(path.join(tmp, "p"));
  const r = port(dir, ["upgrade", "--from", src, "--unreleased"], { JIG_UPGRADE_HANDED_OFF: "0.1.0" });
  assert.equal(r.code, 1);
  assert.match(r.err, /holds 9\.9\.9; nothing was changed\. Run `jig self-update`, then `jig upgrade`/);
  assert.equal(stubOf(r.out), undefined);
});

test("a newer source without the port (a Jig 0.51.2: bash only) has no bundle either: refused, and nothing is changed", (t) => {
  const tmp = tmpDir(t);
  const src = newerJig(path.join(tmp, "src"));
  fs.rmSync(path.join(src, "next/ts/src/cli/main.ts"));
  fs.rmSync(path.join(src, "scripts/jig.mjs"));
  assert.ok(fs.existsSync(path.join(src, "scripts/lib/version.sh")), "a version.sh is there, and says nothing about a port");
  const dir = installed(path.join(tmp, "p"));
  const r = port(dir, ["upgrade", "--from", src, "--unreleased"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /carries no scripts\/jig\.mjs, the bundle a copy-mode project runs.*nothing was changed/);
  assert.equal(git(dir, ["status", "--porcelain"]), "");
  assert.doesNotMatch(git(dir, ["branch", "--list"]), /jig\/upgrade-/);
});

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

test("--land goes to a newer global jig, found through its link to a version's file, with the command's own words", (t) => {
  const tmp = tmpDir(t);
  const g = globalInstall(tmp);
  if (g === undefined) {
    t.skip("links to files cannot be made here");
    return;
  }
  const dir = installed(path.join(tmp, "p"));
  const PATH = `${g.bin}${path.delimiter}${process.env["PATH"] ?? ""}`;

  const r = port(dir, ["upgrade", "--land", "--json"], { PATH, STUB_EXIT: "4" });
  assert.equal(r.code, 4, r.err);
  assert.match(r.out, /^STUB \{.*\}\n$/);
  assert.deepEqual(stubOf(r.out), { argv: ["upgrade", "--land", "--json"], cwd: dir, handed: running });
  assert.match(r.err, new RegExp(`^upgrade: this jig is .*; handing --land to 9\\.9\\.9 from ${g.src.replaceAll("\\", "/").replace(/[.\\/]/g, "\\$&")}$`, "m"));

  const quiet = port(dir, ["upgrade", "--land", "--quiet"], { PATH });
  assert.equal(quiet.code, 0, quiet.err);
  assert.doesNotMatch(quiet.err, /handing --land/);
  assert.deepEqual(stubOf(quiet.out)?.argv, ["upgrade", "--land", "--quiet"]);
});

test("--land stays here when the run was handed off, the global jig is not newer, or it has no port launcher", (t) => {
  const tmp = tmpDir(t);
  const g = globalInstall(tmp);
  if (g === undefined) {
    t.skip("links to files cannot be made here");
    return;
  }
  const dir = installed(path.join(tmp, "p"));
  const PATH = `${g.bin}${path.delimiter}${process.env["PATH"] ?? ""}`;
  const here = (extra: Record<string, string> = {}): void => {
    const r = port(dir, ["upgrade", "--land"], { PATH, ...extra });
    assert.equal(r.code, 1);
    assert.equal(stubOf(r.out), undefined);
    assert.doesNotMatch(r.err, /handing --land/);
    // This run lands it itself, and the project has no origin.
    assert.match(r.err, /upgrade --land: no remote named origin/);
  };
  here({ JIG_UPGRADE_HANDED_OFF: "0.1.0" });

  const declared = fs.readFileSync(path.join(g.src, "scripts", "VERSION"), "utf8").trim();
  setDeclaredVersion(g.src, running);
  here();
  setDeclaredVersion(g.src, declared);

  fs.rmSync(path.join(g.src, "next/ts/src/cli/main.ts"));
  fs.rmSync(path.join(g.src, "scripts/jig.mjs"));
  here();
});

function ctxOf(root: string, lib: string | undefined) {
  return { root, exec, clock: systemClock({}), env: cleanEnv({ HOME: root }), keys: KEY_LISTS, lib };
}

test("the reader-agent files are the adapters' agents, and the manifest's when the framework is not here", (t) => {
  const dir = installed(path.join(tmpDir(t), "p"));
  const lib = path.join(repoRoot, "scripts", "lib");
  assert.deepEqual(frameworkAgentFiles(ctxOf(dir, lib)).sort(), [".claude/agents/jig-reviewer.md", ".codex/agents/jig-reviewer.toml"]);

  // A copy-mode project whose source is gone: what the manifest lists under an agents directory.
  const manifest = path.join(dir, ".ai/manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^jig\.source: .*$/m, "jig.source: /nonexistent/jig"));
  assert.deepEqual(frameworkAgentFiles(ctxOf(dir, undefined)), [".claude/agents/jig-reviewer.md"]);
});

/**
 * A copy of this checkout's tracked files at `dir`, declaring 9.9.9 and released as v9.9.9, whose launcher runs the copy's
 * own port: its next/ts takes this checkout's installed dependencies through a link.
 */
function newerPort(dir: string): string {
  newerJig(dir);
  fs.copyFileSync(PORT, path.join(dir, "scripts/jig"));
  // The launcher starts the bundle beside it: here one that runs the copy's own sources, with the dependencies linked below.
  fs.writeFileSync(path.join(dir, "scripts/jig.mjs"), 'import "../next/ts/src/cli/main.ts";\n');
  fs.symlinkSync(path.join(repoRoot, "next", "ts", "node_modules"), path.join(dir, "next", "ts", "node_modules"));
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "release 9.9.9"]);
  git(dir, ["tag", "-a", "v9.9.9", "-m", "v9.9.9"]);
  return dir;
}

test("Jig 0.51.2's own upgrade --json hands the run to a newer source's port and reads back the data and a refusal's code", (t) => {
  // 0.51.2's jig-upgrade skill runs `.ai/scripts/jig upgrade --json` in a copy-mode project, that is 0.51.2's own bash; it
  // reads the newer source's version from scripts/lib/version.sh and hands the run to `bash <source>/scripts/jig upgrade
  // --json` under JIG_UPGRADE_JSON_DATA and _JIG_JSON_CODES, inside the envelope its json_run writes.
  const tmp = tmpDir(t);
  const src = newerPort(path.join(tmp, "src"));
  const dir = installed(path.join(tmp, "p"));
  const env = { PWD: dir, JIG_NOW: "1764633600" };

  // A refusal of the port (the tree is not clean) reaches 0.51.2's envelope with its own code.
  fs.appendFileSync(path.join(dir, "AGENTS.md"), "x\n");
  const refused = baselineJig(dir, ["upgrade", "--from", src, "--json"], env);
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /handing the upgrade to 9\.9\.9/);
  const err = JSON.parse(refused.stdout) as { data?: unknown; error?: { code: string } };
  assert.equal(err.data, undefined, refused.stdout);
  assert.equal(err.error?.code, "upgrade-blocked", refused.stdout);
  assert.doesNotMatch(refused.stderr, /\x1f/, "the code marker is 0.51.2's to strip, never the person's to read");
  git(dir, ["checkout", "--", "AGENTS.md"]);

  // A clean tree: the port upgrades, and 0.51.2's envelope carries the port's data object as its own, not an envelope in one.
  const r = baselineJig(dir, ["upgrade", "--from", src, "--json"], env);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 1, r.stdout);
  const envelope = JSON.parse(lines[0] as string) as { schema: number; data: { schema?: unknown; mode: string; to: string; outcome: string } };
  assert.equal(envelope.schema, 1);
  assert.equal(envelope.data.schema, undefined, "the data object, not a second envelope");
  assert.equal(envelope.data.mode, "copy");
  assert.equal(envelope.data.to, "9.9.9");
  assert.ok(envelope.data.outcome !== "", r.stdout);
});
