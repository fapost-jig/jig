// `jig verify` before and around a profile run, end to end in-process on a project `jig init` installed: the shell profile's verdicts, the
// framework staleness gate (refuses before any profile runs; `jig upgrade` resolves it, in copy and in link mode; a source that is not on
// this machine lets the run go on), the profile names a run accepts (traversal refused, nothing executed), a profile that is missing,
// has no verify.sh, exits 2 or has no executable bit, the `--profile` filter and `--list`.
// Moved from tests/verify.t.sh at v0.51.2 (task bash-tests-to-ts-6): the first third of the file.
// Rests on adr-20261117-a-profile-declares-its-checks-in-a-table (the stock profiles run as modules) and
// adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack (a name is validated before the stack is resolved).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { copyProject, noSymlinks } from "./fixture-helpers.ts";
import { git, writeFile } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, installedCopy, installFrom, jigIn, ownJig, probeProfile, releasedSource, shellcheckStub, skipOnWindows, verify, write } from "./verify-gate-helpers.ts";

test("the shell profile through `jig verify`: a clean tree passes, a failing lint fails, and --profile takes a comma list or a repeated flag", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-gate-shell", "shell");
  const bin = `${root}-bin`;
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  shellcheckStub(bin, "1.0.0", 0);
  // generic verifies nothing about the code on its own; shell is what makes the run a pass.
  let r = await verify(root, [], { bin: [bin] });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT generic: skip"), r.out);
  assert.ok(r.out.includes("RESULT shell: pass"), r.out);
  // A verdict names the linter that produced it, so it can be compared across machines.
  assert.ok(r.out.includes("shell: lint (shellcheck): pass (shellcheck 1.0.0)"), r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 1 pass, 0 fail, 1 skip"), r.out);
  for (const args of [["--profile", "generic,shell"], ["--profile", "generic", "--profile", "shell"]]) {
    r = await verify(root, args, { bin: [bin] });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.out.includes("RESULT generic: skip") && r.out.includes("RESULT shell: pass"), r.out);
    assert.ok(r.out.includes("verify: 2 profiles"), r.out);
  }
  // A linter that rejects what it is given: the plumbing under test is that a failing lint becomes `RESULT shell: fail` and a non-zero run.
  writeFile(root, "bad.sh", "#!/usr/bin/env bash\necho $1\n");
  shellcheckStub(bin, "1.0.0", 1);
  r = await verify(root, [], { bin: [bin] });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("RESULT shell: fail"), r.out);
  assert.ok(r.out.includes("shell: lint (shellcheck): fail (shellcheck 1.0.0)"), r.out);
  assert.ok(r.out.includes("verify: 2 profiles, 0 pass, 1 fail, 1 skip"), r.out);
});

/** A project installed from a released source with `generic`, and `profiles: [generic, shell]` written after it: shell is active and not placed. */
async function staleProject(t: { after(fn: () => void): void }, extra: readonly string[] = []): Promise<{ root: string; src: string }> {
  const src = releasedSource();
  const root = await installFrom(t, src, "generic", extra);
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "profiles: [generic, shell]\nadapters: [claude, codex]\n");
  return { root, src };
}

test("copy mode: activating a profile after init is refused as a framework that is not installed, runs no profile, and `jig upgrade` resolves it", skipOnWindows, async (t) => {
  const { root, src } = await staleProject(t);
  const bin = `${root}-bin`;
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  shellcheckStub(bin, "1.0.0", 0);
  probeProfile(root, "probe", "");
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "profiles: [generic, probe, shell]\nadapters: [claude, codex]\n");

  let r = await verify(root, [], { ...ownJig(root), bin: [bin] });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("install .ai/profiles/shell/profile.yaml"), r.out);
  assert.ok(r.out.includes("install .ai/profiles/shell/verify.sh"), r.out);
  assert.ok(r.out.includes("FAIL framework: 2 framework files not installed (run jig upgrade)"), r.out);
  // Nothing ran: a pass from a stale install is meaningless, and the profile that would have run cleanly left no marker.
  assert.ok(!r.out.includes("RESULT") && !r.out.includes("SKIP"), r.out);
  assert.ok(!fs.existsSync(path.join(root, "probe.ran")));

  // `jig upgrade` wants a clean tree: the activation of shell is the person's change, committed first.
  commitAll(root, "activate shell");
  const up = await jigIn(root, ["upgrade", "--from", src], ownJig(root));
  assert.equal(up.code, 0, up.out);
  r = await verify(root, [], { ...ownJig(root), bin: [bin] });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT shell: pass"), r.out);
  // generic verifies nothing about the code and is a skip; probe and shell pass.
  assert.ok(r.out.includes("verify: 3 profiles, 2 pass, 0 fail, 1 skip"), r.out);
  assert.ok(fs.existsSync(path.join(root, "probe.ran")));
});

test("link mode: the same refusal names the link to place, and `jig upgrade` makes the profile installed", { ...noSymlinks, ...skipOnWindows }, async (t) => {
  const { root, src } = await staleProject(t, ["--link"]);
  // In the project, as the bash test has it: a link-mode install keeps no script of its own, so the stub is the one script to lint.
  const bin = path.join(root, "stub-bin");
  shellcheckStub(bin, "1.0.0", 0);

  let r = await verify(root, [], { ...ownJig(root), bin: [bin] });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("link .ai/profiles/shell"), r.out);
  assert.ok(r.out.includes("FAIL framework: 1 framework file not installed (run jig upgrade)"), r.out);
  assert.ok(!r.out.includes("RESULT"), r.out);

  commitAll(root, "activate shell");
  const up = await jigIn(root, ["upgrade", "--from", src], ownJig(root));
  assert.equal(up.code, 0, up.out);
  r = await verify(root, ["--list", "--profile", "shell"], ownJig(root));
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("shell: installed"), r.out);
  r = await verify(root, [], { ...ownJig(root), bin: [bin] });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT shell: pass"), r.out);
  assert.ok(!r.out.includes("not installed"), r.out);
});

test("a copy-mode install whose source is no longer on this machine runs its profiles instead of refusing", async (t) => {
  // A source of this test's own, deleted after the install: the pending state is unknown, which is no staleness.
  const src = path.join(tmpDir(t), "src");
  fs.cpSync(releasedSource(), src, { recursive: true });
  const root = await installFrom(t, src, "generic");
  fs.rmSync(src, { recursive: true, force: true });
  const r = await verify(root, [], ownJig(root));
  // The fixture's generic profile declares `detect: always`, which is what a fallback is: nothing here covers a stack, so the run says
  // nothing was checked and does not refuse.
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("RESULT generic: skip"), r.out);
  assert.ok(r.out.includes("verify: nothing here checks this project"), r.out);
  assert.ok(!r.out.includes("FAIL framework"), r.out);
});

test("a profile name is refused before the stack is read: `..`, a path, a dot, a space and an empty name, from the flag and from the config, and nothing executes", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-gate-generic", "generic");
  for (const bad of ["..", "../x", ".hidden", "a b", ""]) {
    const r = await verify(root, ["--profile", bad]);
    assert.equal(r.code, 1, `verify accepted profile [${bad}]: ${r.out}`);
    assert.ok(r.out.includes(`invalid profile name: ${bad}`), r.out);
  }
  // A verify.sh outside the project, named by a path out of it: the name is rejected, the script never starts.
  const evil = tmpDir(t);
  write(evil, "verify.sh", `#!/usr/bin/env bash\ntouch "${path.join(evil, "ran")}"\n`, 0o755);
  const r = await verify(root, ["--profile", path.join("..", "..", "..", path.basename(evil))]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("invalid profile name"), r.out);
  assert.ok(!fs.existsSync(path.join(evil, "ran")));
  // The same name reached through the config, with no flag at all.
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "profiles: [.., generic]\nadapters: [claude, codex]\n");
  const c = await verify(root, []);
  assert.equal(c.code, 1, c.out);
  assert.ok(c.out.includes("invalid profile name"), c.out);
});

test("a profile that is missing, has no verify.sh, exits 2 or has no executable bit; --list names a profile that is not installed", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-gate-generic", "generic");

  let r = await verify(root, ["--profile", "does-not-exist"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("FAIL does-not-exist: not installed (run jig upgrade)"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 1 fail, 0 skip"), r.out);

  // Every profile skipped: the run checked nothing and says so (3).
  fs.mkdirSync(path.join(root, ".ai", "profiles", "noverify"));
  r = await verify(root, ["--profile", "noverify"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("SKIP noverify: no verify.sh"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 0 fail, 1 skip"), r.out);

  write(root, ".ai/profiles/fake/verify.sh", '#!/usr/bin/env bash\necho "fake: nothing to do: skip"\nexit 2\n', 0o755);
  r = await verify(root, ["--profile", "fake"]);
  assert.equal(r.code, 3, r.out);
  assert.ok(r.out.includes("RESULT fake: skip"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 0 pass, 0 fail, 1 skip"), r.out);

  // A profile checked out where unix modes are not kept has verify.sh at 644: it runs through bash, so the bit does not matter.
  write(root, ".ai/profiles/noexec/profile.yaml", "name: noexec\ndescription: fixture profile with a non-executable verify.sh.\ndetect: always\n");
  // An unscoped run shows a profile's own lines as they are written, not in the answer: the marker file is the proof it ran.
  write(root, ".ai/profiles/noexec/verify.sh", '#!/usr/bin/env bash\ntouch noexec.ran\nexit 0\n', 0o644);
  fs.chmodSync(path.join(root, ".ai", "profiles", "noexec", "verify.sh"), 0o644);
  r = await verify(root, ["--profile", "noexec"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(root, "noexec.ran")), "the profile did not run");
  assert.ok(r.out.includes("RESULT noexec: pass"), r.out);
  assert.ok(r.out.includes("verify: 1 profiles, 1 pass, 0 fail, 0 skip"), r.out);

  r = await verify(root, ["--list", "--profile", "generic,ghost"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("generic: installed") && r.out.includes("ghost: not installed"), r.out);
});

test("a project profile that requires php, with php not active, is warned about", skipOnWindows, async (t) => {
  const root = await installedCopy(t, "verify-gate-php", "php");
  write(root, ".ai/profiles/needy/profile.yaml", "name: needy\ndescription: a project profile that needs php.\ndetect: always\nrequires: [php]\n");
  write(root, ".ai/profiles/needy/verify.sh", "#!/usr/bin/env bash\nexit 0\n", 0o755);
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "profiles: [needy]\n");
  const r = await verify(root, ["--profile", "needy"]);
  assert.ok(r.out.includes("requires 'php', which is not active"), r.out);
});
