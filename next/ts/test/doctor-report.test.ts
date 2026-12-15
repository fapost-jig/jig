// `jig doctor` as a command (cli/doctor.ts, core/doctor): what it refuses, where it runs (outside a repository, in an
// uninitialised one, in a project), the two forms of its report (a pipe's lines, a terminal's problems first), the git
// identity and directory-link checks, and the tally.
//
// Moved from tests/doctor.t.sh (task bash-tests-to-ts-7). The link probe a stub `ln` stood in for is answered by the probe
// `doctor()` is given (doctor.test.ts holds those two scenarios); the git identity is the global configuration of a home the
// test owns. Rests on adr-20261005-output-is-decorated-only-on-a-terminal.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { linkKind } from "../src/core/os/files.ts";
import { tmpDir } from "./helpers.ts";
import { doctorIn, homeWithIdentity, linesStarting, reportOutside } from "./doctor-helpers.ts";
import { commitAll, noSymlinks, plainRepo } from "./fixture-helpers.ts";
import { PATH_NO_JIG, asInstalled, installed } from "./status-head-helpers.ts";
import { git, jig } from "./task-helpers.ts";

const INSTALL_FIX = "      fix: curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash\n";
const LINKS_FIX = "      fix: enable Windows Developer Mode, or use a local NTFS or POSIX filesystem\n";

test("doctor refuses an argument, and help lists the command", async (t) => {
  const dir = tmpDir(t);
  const refused = await jig(dir, ["doctor", "extra"], { env: { PATH: PATH_NO_JIG } });
  assert.equal(refused.code, 1);
  assert.match(refused.err + refused.out, /unknown argument: extra/);
  const help = await jig(dir, ["help"]);
  assert.match(help.out + help.err, /doctor/);
});

test("outside a repository doctor reports the global checks only, and in an uninitialised one it adds the project line", async (t) => {
  const outside = await doctorIn(tmpDir(t));
  assert.equal(outside.code, 0, outside.err);
  assert.match(outside.out, /^ok {4}git: /m);
  assert.match(outside.out, /^doctor: [0-9]+ ok, [0-9]+ warn, 0 fail$/m);
  for (const absent of ["project:", "framework version:", "upgrade check:"]) assert.ok(!outside.out.includes(absent), outside.out);

  const bare = await doctorIn(plainRepo(t));
  assert.equal(bare.code, 0, bare.err);
  assert.match(bare.out, /^warn {2}project: not initialised\n {6}fix: jig init$/m);
  assert.ok(!bare.out.includes("framework version:"), bare.out);
});

test("a pipe gets the report as the plain lines, byte for byte", async (t) => {
  const home = homeWithIdentity(t);
  const { rc, out, gitVersion } = await reportOutside(t, "none", home);
  assert.equal(rc, 0);
  assert.equal(
    out,
    [
      `ok    git: ${gitVersion}\n`,
      "ok    git identity: Doctor Test <doctor@example.com>\n",
      "warn  global jig: not found on PATH\n",
      INSTALL_FIX,
      "warn  directory links: task worktrees are unavailable\n",
      LINKS_FIX,
      "doctor: 2 ok, 2 warn, 0 fail\n",
    ].join(""),
  );
});

test("a terminal gets the problems first and the passing checks in one line, with the level words coloured unless NO_COLOR says not", async (t) => {
  const home = homeWithIdentity(t);
  const plain = await reportOutside(t, "none", home, { JIG_TERMINAL: "1", NO_COLOR: "1" });
  assert.equal(plain.rc, 0);
  assert.equal(
    plain.out,
    [
      "warn  global jig: not found on PATH\n",
      INSTALL_FIX,
      "warn  directory links: task worktrees are unavailable\n",
      LINKS_FIX,
      "\n",
      "ok    2 passed: git, git identity\n",
      "doctor: 2 ok, 2 warn, 0 fail\n",
    ].join(""),
  );

  const esc = "\x1b";
  const coloured = await reportOutside(t, "none", home, { JIG_TERMINAL: "1", TERM: "xterm" });
  assert.equal(coloured.rc, 0);
  assert.ok(coloured.out.includes(`${esc}[33mwarn${esc}[0m  global jig: not found on PATH`), coloured.out);
  assert.ok(coloured.out.includes(`${esc}[32mok${esc}[0m    2 passed: git, git identity`), coloured.out);
});

test("a terminal puts a failure before every warning, and the exit status is the plain form's", async (t) => {
  // The framework source the project was installed from is gone: upgrade's dry run cannot say what is pending.
  const dir = await installed(t);
  const manifest = path.join(dir, ".ai", "manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^jig\.source:.*$/m, `jig.source: ${path.join(tmpDir(t), "gone")}`));

  const r = await doctorIn(dir, { ...asInstalled(dir), env: { JIG_TERMINAL: "1", NO_COLOR: "1" } });
  assert.equal(r.code, 1, r.out + r.err);
  assert.equal(r.out.split("\n")[0], "fail  upgrade check: cannot determine pending state");
  assert.ok(!r.out.includes("ok    upgrade check"), r.out);
  assert.match(r.out, / passed: /);
});

test("a pipe gets no escape, no grouped line, and only the line shapes doctor always had", async (t) => {
  const dir = await installed(t);
  const r = await doctorIn(dir, { env: { TERM: "xterm" } });
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("\x1b"), "no escape byte");
  assert.ok(!r.out.includes(" passed: "), "no grouped line");
  const odd = r.out.split("\n").filter((l) => l !== "" && !/^(ok {4}|warn {2}|fail {2}| {6}fix: |doctor: [0-9]+ ok, [0-9]+ warn, [0-9]+ fail$)/.test(l));
  assert.deepEqual(odd, []);
});

test("the git identity is a warning naming what is unset with its fix, and a line with the person when it is set", async (t) => {
  const unset = await doctorIn(tmpDir(t));
  assert.equal(unset.code, 0, unset.err);
  assert.match(unset.out, /^warn {2}git identity: not set: user\.name, user\.email$/m);
  assert.ok(unset.out.includes('fix: git config --global user.name "Your Name"; git config --global user.email you@example.com'), unset.out);

  const set = await doctorIn(tmpDir(t), { env: { HOME: homeWithIdentity(t) } });
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /^ok {4}git identity: Doctor Test <doctor@example\.com>$/m);
});

test("on a machine that makes symbolic links, doctor says the directory links are symlinks", noSymlinks, async (t) => {
  const r = await doctorIn(tmpDir(t));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ok {4}directory links: symlink$/m);
});

test("the real link probe names what it made and leaves nothing behind in the directory it was given", (t) => {
  const dir = tmpDir(t);
  assert.ok(["symlink", "junction"].includes(linkKind(dir)) || process.platform === "win32");
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(linkKind(path.join(dir, "no-such-directory")), "none");
});

test("an initialised project reports no failure, and the installed copy of jig reports the same", async (t) => {
  const dir = await installed(t);
  commitAll(dir, "snapshot");
  const r = await doctorIn(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(linesStarting(r.out, "fail  ").length, 0, r.out);
  for (const word of ["framework version:", "upgrade check:", "executable bits:", "doctor: "]) assert.ok(r.out.includes(word), `${word} in ${r.out}`);

  const copy = await doctorIn(dir, asInstalled(dir));
  assert.equal(copy.code, 0, copy.out + copy.err);
  assert.equal(linesStarting(copy.out, "fail  ").length, 0, copy.out);
});

test("the tally counts every line the report printed", async (t) => {
  const dir = await installed(t);
  commitAll(dir, "snapshot");
  git(dir, "update-index", "--chmod=-x", ".ai/scripts/jig");
  const r = await doctorIn(dir);
  assert.equal(r.code, 0, r.out + r.err);
  const n = (start: string): number => linesStarting(r.out, start).length;
  assert.ok(r.out.includes(`doctor: ${n("ok    ")} ok, ${n("warn  ")} warn, ${n("fail  ")} fail`), r.out);
  assert.ok(n("warn  ") > 0);
});
