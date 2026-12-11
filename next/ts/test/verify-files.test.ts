// `jig verify --files <list>|-`: the named files replace the computed changed list, a full set is never started (profiles are told
// `ci` whatever verify.full_run says), a profile that cannot narrow is skipped, and the list is read, normalised and refused in
// the ways the bash `jig verify` did. The probe profile's own verify.sh runs through bash in an installed project.
// Moved from tests/verify.t.sh (task bash-tests-to-ts-6): the `--files` tests. The path reader itself (relative, collapsed, sorted,
// unique, refusals) is held by verify-profiles.test.ts; this file holds what the command does with it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, skipOnWindows, write } from "./verify-gate-helpers.ts";
import { git } from "./task-helpers.ts";
import { exists, genericProject, verifyAll as verify } from "./verify-project-profiles.ts";

const has = (out: string, text: string): void => assert.ok(out.includes(text), `missing ${JSON.stringify(text)} in:\n${out}`);
const lacks = (out: string, text: string): void => assert.ok(!out.includes(text), `unexpected ${JSON.stringify(text)} in:\n${out}`);

/** `_fixture_files_profile`: reports the list, JIG_VERIFY_FULL_RUN and JIG_VERIFY_BASE it received, and says its full set was left to CI. */
function filesProfile(root: string, name: string, ...lines: string[]): void {
  write(root, `.ai/profiles/${name}/profile.yaml`, `name: ${name}\ndescription: fixture profile reporting what --files hands it.\ndetect: always\n${lines.map((l) => `${l}\n`).join("")}`);
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
  echo "PLAN ${name}: tests: filtered (named files)"
  exit 0
fi
touch "${name}.ran"
echo "${name}: full-run=\${JIG_VERIFY_FULL_RUN:-<unset>} base=[\${JIG_VERIFY_BASE:-}]"
if [ -n "\${JIG_VERIFY_FILES:-}" ]; then
  sed 's/^/${name}: file /' "\$JIG_VERIFY_FILES"
fi
echo "${name}: tests: pass (scope: 1 filters, full set left to CI)"
exit 0
`,
    0o755,
  );
}

/** An installed project with a committed `probe` profile that narrows (`scope: [changed, explain]`). */
async function filesProject(t: { after(fn: () => void): void }): Promise<string> {
  const root = await genericProject(t);
  filesProfile(root, "probe", "scope: [changed, explain]");
  commitAll(root, "add probe profile");
  return root;
}

const files = (root: string, ...args: string[]) => verify(root, ["--files", ...args, "--profile", "probe"]);

test("the profile gets exactly the named files, told the full set is left to CI, with a header and a summary that say so", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  fs.appendFileSync(path.join(root, "README.md"), "x\n");
  write(root, "untracked.txt", "y\n");
  let r = await files(root, "src/a.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, "probe: file src/a.sh");
  lacks(r.out, "README.md");
  lacks(r.out, "untracked.txt");
  has(r.out, "RESULT probe: pass (scope: changed, 1 files)");

  r = await files(root, "a.sh,b.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: scope named files (--files, 2 files); a full set is never started here — run jig verify before declaring done");
  has(r.out, "verify: 1 check(s) left their full set to the task's jig verify (--files)");
  lacks(r.out, "verify.full_run: ci");
  lacks(r.out, "jig verify --full runs it here");
});

test("--files - reads one path per line, blanks and padding dropped, duplicates once", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  const r = await verify(root, ["--files", "-", "--profile", "probe"], { stdin: "b.sh\n\n  a.sh  \nb.sh\n" });
  assert.equal(r.code, 0, r.out);
  has(r.out, "probe: file a.sh");
  has(r.out, "probe: file b.sh");
  has(r.out, "RESULT probe: pass (scope: changed, 2 files)");
});

test("the list is normalised: ./, absolute paths, repeated and trailing slashes, a backslash path; a file that is gone is still named", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  const abs = fs.realpathSync(root);
  let r = await files(root, `./a.sh,${abs}/dir/b.sh, ././c.sh ,a.sh,,gone-file.sh`);
  assert.equal(r.code, 0, r.out);
  for (const f of ["a.sh", "dir/b.sh", "c.sh", "gone-file.sh"]) has(r.out, `probe: file ${f}\n`);
  has(r.out, "RESULT probe: pass (scope: changed, 4 files)");

  r = await files(root, `dir//b.sh,dir/./a.sh,${abs}/dir//./c.sh,sub/,sub//,./sub/./`);
  assert.equal(r.code, 0, r.out);
  for (const f of ["dir/b.sh", "dir/a.sh", "dir/c.sh", "sub"]) has(r.out, `probe: file ${f}\n`);
  has(r.out, "RESULT probe: pass (scope: changed, 4 files)");

  r = await files(root, "src\\a.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, "probe: file src/a.sh");
});

test("--files refuses the project root in any spelling, a path outside the project, a .. path and a drive path, and runs nothing", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  const abs = fs.realpathSync(root);
  for (const spelling of [".", "./", "./.", abs, `${abs}/`, `${abs}/.`, `${abs}//`]) {
    const r = await files(root, spelling);
    assert.equal(r.code, 1, `${spelling}: ${r.out}`);
    has(r.out, "--files names the project root");
  }
  for (const bad of ["/etc/hosts", "a.sh,../x.sh", "dir/../x.sh", "C:\\x\\a.sh,c:/y/b.sh"]) {
    const r = await files(root, bad);
    assert.equal(r.code, 1, `${bad}: ${r.out}`);
    has(r.out, "outside the project");
  }
  assert.ok(!exists(root, "probe.ran"), "the probe ran");
});

test("a backslash path is read as a path of the project, and a drive path is outside it", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  let r = await files(root, "src\\a.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, "probe: file src/a.sh");
  fs.rmSync(path.join(root, "probe.ran"), { force: true });
  r = await files(root, "C:\\x\\a.sh,c:/y/b.sh");
  assert.equal(r.code, 1, r.out);
  has(r.out, "outside the project");
  assert.ok(!exists(root, "probe.ran"), "the probe ran");
});

test("--files refuses an empty list, a missing value and --full, --changed and --base, and runs nothing", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  let r = await files(root, " , ,");
  assert.equal(r.code, 1, r.out);
  has(r.out, "verify: --files is empty");
  r = await verify(root, ["--files", "-", "--profile", "probe"], { stdin: "\n\n" });
  assert.equal(r.code, 1, r.out);
  has(r.out, "verify: --files is empty");

  for (const [args, flag] of [
    [["--files", "a.sh", "--full"], "--full"],
    [["--files", "a.sh", "--changed"], "--changed"],
    [["--files", "a.sh", "--base", "HEAD"], "--base"],
    [["--base", "HEAD", "--files", "a.sh"], "--base"],
  ] as const) {
    r = await verify(root, args);
    assert.equal(r.code, 1, r.out);
    has(r.out, `--files cannot be combined with ${flag}`);
  }
  assert.ok(!exists(root, "probe.ran"), "the probe ran");

  r = await verify(root, ["--files"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, "verify: --files requires a value");
});

test("verify.full_run: local still tells the profile the full set is left to CI, and the base is the merge base with the default branch", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  fs.appendFileSync(path.join(root, ".ai", "config.yaml"), "verify.full_run: local\n");
  let r = await files(root, "a.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, "probe: full-run=ci");

  const mb = git(root, "rev-parse", "HEAD").trim();
  git(root, "checkout", "-q", "-b", "work");
  write(root, "c.txt", "c\n");
  commitAll(root, "work");
  r = await files(root, "a.sh");
  assert.equal(r.code, 0, r.out);
  has(r.out, `base=[${mb}]`);
  // The base never widens the list.
  lacks(r.out, "c.txt");
});

test("a profile that cannot narrow is skipped and says so, even when it covers a check of one that runs", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  filesProfile(root, "wide");
  commitAll(root, "add wide profile");
  let r = await verify(root, ["--files", "a.sh", "--profile", "wide"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT wide: skip (scope: --files, profile cannot narrow; full set left to the task's jig verify)");
  has(r.out, "verify: every check in scope skipped or left its full set to the task's jig verify, so this run verified nothing here");
  lacks(r.out, "install the project's tools");
  assert.ok(!exists(root, "wide.ran"));

  // `top` covers low's tests but cannot narrow: it does not stand down for it, so `low` runs.
  filesProfile(root, "low", "scope: [changed, explain]", "checks: [tests]");
  filesProfile(root, "top", "covers: [low:tests]");
  commitAll(root, "add covering profiles");
  r = await verify(root, ["--files", "a.sh", "--profile", "low,top"]);
  assert.ok(exists(root, "low.ran"));
  assert.ok(!exists(root, "top.ran"));
  has(r.out, "RESULT low: pass");
  has(r.out, "RESULT top: skip (scope: --files, profile cannot narrow");
  lacks(r.out, "covered by");
});

test("--explain plans the named files and starts nothing", skipOnWindows, async (t) => {
  const root = await filesProject(t);
  const r = await verify(root, ["--explain", "--files", "a.sh", "--profile", "probe"]);
  assert.equal(r.code, 0, r.out);
  has(r.out, "verify: scope named files (--files, 1 files)");
  has(r.out, "verify: 1 profiles explained");
  assert.ok(!exists(root, "probe.ran"));
});
