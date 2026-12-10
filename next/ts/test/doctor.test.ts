// `jig doctor` and `jig measure` in-process (core/doctor, core/measure). What they print was held to the bash recordings
// by the parity replay until it was retired; these pin what a replay could not reach: the link kinds a stub `ln` used to stand in
// for, the terminal form's bytes, the newest-release reading and measure's arithmetic.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Ctx } from "../src/core/context.ts";
import { fixedClock } from "../src/core/clock.ts";
import { doctor, bracketList } from "../src/core/doctor/doctor.ts";
import { newestRelease } from "../src/core/release.ts";
import type { DoctorProbes, LauncherChoice } from "../src/core/doctor/doctor.ts";
import { launcherChoice } from "../src/core/doctor/doctor.ts";
import { exec } from "../src/core/exec.ts";
import { floorDays, lowerMedian, measureNum } from "../src/core/measure/measure.ts";
import { Out } from "../src/core/output.ts";
import { tmpDir } from "./helpers.ts";

/** This run's PATH without a directory that holds a `jig`: a maintainer's global copy would be asked of its real origin. */
const PATH_NO_JIG = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")))
  .join(path.delimiter);

/** A doctor run outside any repository, with no global jig, the link probe answering `kind`. */
async function run(
  t: { after(fn: () => void): void },
  kind: ReturnType<DoctorProbes["linkKind"]>,
  env: Record<string, string>,
  launcher?: { launcher: LauncherChoice | undefined },
): Promise<{ rc: number; out: string }> {
  const dir = tmpDir(t);
  const base: Ctx = { root: dir, exec, clock: fixedClock(1790000000), env: { PATH: PATH_NO_JIG, HOME: dir, TMPDIR: dir, ...env } };
  let out = "";
  const rc = await doctor({
    base,
    root: undefined,
    project: () => {
      throw new Error("no project outside a repository");
    },
    stdoutTerminal: false,
    out: (s) => (out += s),
    probes: { linkKind: () => kind },
    ...launcher,
  });
  return { rc, out: out.replace(/^ok    git: git version .*\n/m, "ok    git: <version>\n").replace(/(git identity: ).*\n/, "$1<who>\n") };
}

test("a machine without links warns that task worktrees are unavailable", async (t) => {
  const { rc, out } = await run(t, "none", { JIG_TERMINAL: "0" });
  assert.equal(rc, 0);
  assert.match(out, /^warn  directory links: task worktrees are unavailable\n {6}fix: enable Windows Developer Mode, or use a local NTFS or POSIX filesystem\n/m);
});

test("the engine the launcher chose is named first: the port, from the bundle or the sources", async (t) => {
  const bundle = await run(t, "symlink", { JIG_TERMINAL: "0" }, { launcher: { engine: "bundle", entry: "/x/scripts/jig.mjs" } });
  assert.match(bundle.out, /^ok {4}engine: port \(bundle: \/x\/scripts\/jig\.mjs\)\nok {4}git: /);
  const sources = await run(t, "symlink", { JIG_TERMINAL: "0" }, { launcher: { engine: "sources", entry: "/x/next/ts/src/cli/main.ts" } });
  assert.match(sources.out, /^ok {4}engine: port \(sources: \/x\/next\/ts\/src\/cli\/main\.ts\)$/m);
});

test("a port not started by the launcher (jig-next-ts, a test) names no engine", async (t) => {
  const { out } = await run(t, "symlink", { JIG_TERMINAL: "0" }, { launcher: undefined });
  assert.doesNotMatch(out, /engine:/);
  assert.equal(launcherChoice(), undefined, "node --test is not started by scripts/jig");
});

test("the launcher's record on the process is read as it is set, and anything else is no record", (t) => {
  const g = globalThis as { jigLauncher?: unknown };
  t.after(() => delete g.jigLauncher);
  g.jigLauncher = { engine: "bundle", entry: "/a/jig.mjs" };
  assert.deepEqual(launcherChoice(), { engine: "bundle", entry: "/a/jig.mjs" });
  for (const bad of [null, "bundle", { engine: "bash", entry: "/a" }, { engine: "sources" }]) {
    g.jigLauncher = bad;
    assert.equal(launcherChoice(), undefined, JSON.stringify(bad));
  }
});

test("a junction is enough for task worktrees", async (t) => {
  const { out } = await run(t, "junction", { JIG_TERMINAL: "0" });
  assert.match(out, /^ok {4}directory links: junction \(symlinks unavailable\)$/m);
});

test("a terminal gets the problems first and the passing checks in one line", async (t) => {
  const { rc, out } = await run(t, "none", { JIG_TERMINAL: "1", NO_COLOR: "1" });
  assert.equal(rc, 0);
  const lines = out.replace(/\n$/, "").split("\n");
  const gap = lines.indexOf("");
  assert.ok(gap > 0, "a blank line parts the problems from the passing checks");
  const problems = lines.slice(0, gap);
  assert.ok(problems.every((l) => /^(warn  |fail  |      fix: )/.test(l)), problems.join("\n"));
  assert.ok(problems.includes("warn  global jig: not found on PATH"));
  assert.ok(problems.includes("warn  directory links: task worktrees are unavailable"));
  assert.match(lines[gap + 1] ?? "", /^ok    [0-9]+ passed: git(, git identity)?$/);
  assert.match(lines[gap + 2] ?? "", /^doctor: [0-9]+ ok, [0-9]+ warn, 0 fail$/);
  assert.equal(lines.length, gap + 3);
});

test("the terminal form colours the level words unless NO_COLOR or a dumb TERM says not to", () => {
  const colour = new Out({ JIG_TERMINAL: "1", TERM: "xterm" }, false);
  assert.equal(colour.status("warn", "x: y"), "\x1b[33mwarn\x1b[0m  x: y\n");
  assert.equal(colour.status("fail", "x: y"), "\x1b[1;31mfail\x1b[0m  x: y\n");
  assert.equal(colour.status("ok", "x: y"), "\x1b[32mok\x1b[0m    x: y\n");
  assert.equal(colour.detail("fix", "z"), "      \x1b[1mfix:\x1b[0m z\n");
  assert.equal(colour.summary("doctor: 1 ok"), "\x1b[1mdoctor: 1 ok\x1b[0m\n");
  assert.equal(new Out({ JIG_TERMINAL: "1", TERM: "dumb" }, false).status("ok", "a"), "ok    a\n");
  assert.equal(new Out({ JIG_TERMINAL: "1", NO_COLOR: "1" }, false).status("ok", "a"), "ok    a\n");
  assert.equal(new Out({ JIG_TERMINAL: "0" }, true).terminal, false);
  assert.equal(new Out({}, true).terminal, true);
  assert.equal(new Out({ JIG_TERMINAL: "1" }, false).group("ok", "2 passed", []), "");
});

test("the newest release is the highest release tag, peeled tags and other names left out", () => {
  const ls = ["a\trefs/tags/v0.9.0", "b\trefs/tags/v0.10.0", "c\trefs/tags/v0.10.0^{}", "d\trefs/tags/nightly", "e\trefs/tags/v1.0"].join("\n");
  assert.equal(newestRelease(ls), "v0.10.0");
  assert.equal(newestRelease("x\trefs/tags/latest\n"), undefined);
  assert.equal(newestRelease(""), undefined);
});

test("a manifest's adapter list reads as words", () => {
  assert.deepEqual(bracketList("[claude, codex]"), ["claude", "codex"]);
  assert.deepEqual(bracketList(""), []);
});

test("measure reads numbers by position across the lines a prefix starts", () => {
  assert.equal(measureNum("x\nknowledge check: 12 documents, 1 invalid, 3 warnings\n", "knowledge check: ", 3), 3);
  assert.equal(measureNum("knowledge stale: 4 with paths\n", "knowledge stale: ", 2), 0);
  assert.equal(measureNum("", "knowledge paths: ", 1), 0);
  assert.equal(lowerMedian([5, 1, 3, 2]), 2);
  assert.equal(lowerMedian([]), 0);
  assert.equal(floorDays(-1), -1);
  assert.equal(floorDays(86399), 0);
  assert.equal(floorDays(-86400), -1);
});
