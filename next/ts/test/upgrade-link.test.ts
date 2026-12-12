// `jig upgrade` in link mode (core/install/upgrade.ts `link`): what it links, when it writes the manifest and whether it
// moves the recorded source, the refusals (a project directory under a stock profile's name, a name that could leave `.ai/`,
// links that cannot be made), the spec templates and the shared-skill references an older link install lacks, and the marked
// section, which link mode decides exactly as copy mode does.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260922-upgrade-records-the-source-it-installed-from,
// adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack and adr-20260924-jig-owns-a-marked-section-of-the-instructions.
// A link install needs symbolic links, which a Windows run cannot make without a privilege.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { setConfig } from "./config-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import {
  RUNNING,
  both,
  copySource,
  declare,
  exists,
  git,
  installFrom,
  manifestVersion,
  read,
  sharedSource,
  upgrade,
  withSectionChange,
  writeFile,
} from "./upgrade-project-helpers.ts";

const esc = (s: string): string => s.replace(/[.\\/+()]/g, "\\$&");

/** A link install from a copy of the shared source, so a test may change the source and move it. */
async function linked(t: { after(fn: () => void): void }, ...initArgs: string[]): Promise<{ dir: string; src: string }> {
  const src = copySource(t);
  return { dir: await installFrom(t, src, "--link", ...initArgs), src };
}

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-link", SIDE_BY_SIDE, () => {
test("a link upgrade with everything already linked places nothing, writes the manifest, and refreshes the recorded source's version", noSymlinks, async (t) => {
  const { dir, src } = await linked(t);
  const quiet = await upgrade(dir, ["--from", src]);
  assert.equal(quiet.code, 0, quiet.err);
  assert.match(quiet.out, /0 placed/);
  assert.match(quiet.out, /manifest updated/);
  assert.doesNotMatch(quiet.out, /^link \.ai/m);

  // The recorded source may always be written back, placed or not: the project runs that checkout's scripts directly, so
  // jig.version has to keep following it, or `jig status` reports a mismatch no upgrade can clear.
  declare(src, "9.9.9");
  const moved = await upgrade(dir, ["--from", src]);
  assert.equal(moved.code, 0, moved.err);
  assert.match(moved.out, /0 placed/);
  assert.match(moved.out, /manifest updated/);
  assert.equal(manifestVersion(dir), "9.9.9");
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${esc(src)}$`, "m"));
});

test("a link upgrade from another checkout that conflicts on every link keeps the manifest and says how to move the project", noSymlinks, async (t) => {
  const { dir, src } = await linked(t);
  const other = copySource(t);
  const before = read(dir, ".ai/manifest");
  const r = await upgrade(dir, ["--from", other]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^keep-conflict \.ai\/scripts$/m);
  assert.doesNotMatch(r.out, /^link \.ai\/scripts/m);
  assert.match(r.out, /0 placed/);
  assert.match(r.out, /manifest unchanged/);
  assert.match(r.out, new RegExp(`jig init --link --from ${esc(other)}`));
  assert.equal(read(dir, ".ai/manifest"), before, "the manifest changed although nothing was linked");
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${esc(src)}$`, "m"));
});

/** A link install with the shell profile activated after it, which `jig verify` points the person at `jig upgrade` for. */
async function shellActivated(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await installFrom(t, sharedSource(), "--link", "--profiles", "generic");
  assert.equal(exists(dir, ".ai/profiles/shell"), false);
  setConfig(dir, "profiles", "[generic, shell]");
  return dir;
}

test("a link upgrade links a profile activated after the install, with a relative target", noSymlinks, async (t) => {
  const dir = await shellActivated(t);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^link \.ai\/profiles\/shell$/m);
  const link = path.join(dir, ".ai/profiles/shell");
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(path.isAbsolute(fs.readlinkSync(link)), false, `symlink target is absolute: ${fs.readlinkSync(link)}`);
  assert.equal(exists(dir, ".ai/profiles/shell/profile.yaml"), true);
});

test("a project directory under a stock profile's name is refused once, naming both, and kept", noSymlinks, async (t) => {
  const dir = await shellActivated(t);
  writeFile(dir, ".ai/profiles/shell/verify.sh", "pre-existing, not a symlink\n");
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /profile '\.ai\/profiles\/shell' is the project's own, but 'shell' is a stock profile/);
  assert.equal(exists(dir, ".ai/profiles/shell/profile.yaml"), false);
  assert.equal(read(dir, ".ai/profiles/shell/verify.sh"), "pre-existing, not a symlink\n");
});

test("a link project where symbolic links cannot be made is refused, run or dry, and nothing changes", noSymlinks, async (t) => {
  const dir = await shellActivated(t);
  const before = git(dir, "status", "--porcelain");
  // The probe makes its link under the temporary directory; one that cannot be entered stands for a place links cannot be made.
  const env = { TMPDIR: path.join(dir, "no-such-directory", "tmp") };
  for (const args of [[], ["--dry-run"]]) {
    const r = await upgrade(dir, ["--from", sharedSource(), ...args], { env });
    assert.equal(r.code, 1, r.out);
    assert.match(both(r), /installed in link mode, which needs symbolic links/);
    assert.equal(exists(dir, ".ai/profiles/shell"), false);
    assert.equal(git(dir, "status", "--porcelain"), before, "a refused upgrade must change nothing");
  }
});

test("a profile name in .ai/config.yaml that could leave .ai/ is refused in link mode too", noSymlinks, async (t) => {
  const dir = await installFrom(t, sharedSource(), "--link", "--profiles", "generic");
  setConfig(dir, "profiles", "[.., generic]");
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /invalid profile name/);
  assert.equal(exists(dir, ".ai/docs"), false);
  assert.equal(exists(dir, ".ai/tests"), false);
});

test("a link upgrade links the spec templates an older install lacks, and the shared-skill directory a person removed", noSymlinks, async (t) => {
  const dir = await installFrom(t, sharedSource(), "--link");
  fs.rmSync(path.join(dir, ".ai/templates/spec"));
  fs.rmSync(path.join(dir, ".codex/skills/jig-task"));
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^link \.ai\/templates\/spec$/m);
  assert.ok(fs.lstatSync(path.join(dir, ".ai/templates/spec")).isSymbolicLink());
  assert.equal(exists(dir, ".ai/templates/spec/spec.md"), true);
  assert.equal(exists(dir, ".ai/templates/spec/roadmap.md"), true);
  assert.ok(fs.lstatSync(path.join(dir, ".codex/skills/jig-task")).isSymbolicLink());
  for (const runtime of [".claude", ".codex"]) {
    for (const f of ["skills/jig-task/references/requirements-and-planning.md", "skills/jig-task/references/ui-states.md", "skills/jig-analyze/references/ambiguity.md", "skills/jig-review/references/change-scope.md"]) {
      assert.equal(exists(dir, `${runtime}/${f}`), true, `${runtime}/${f}`);
    }
    assert.equal(exists(dir, `${runtime}/skills/jig-implement/../jig-review/references/change-scope.md`), true);
  }
});

test("link mode decides the marked section as copy mode does: replaced once, and a reconciled one leaves the source where it was", noSymlinks, async (t) => {
  const { dir, src } = await linked(t);
  assert.match(read(dir, ".ai/manifest"), /^instructions\.section: /m);
  const manifestBefore = read(dir, ".ai/manifest");

  // The template the project links to moves with the source: the section the project holds is now the older one.
  withSectionChange(src);
  const other = copySource(t, src);
  const first = await upgrade(dir, ["--from", src]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^replace AGENTS\.md \(Jig section\)$/m);
  assert.match(read(dir, "AGENTS.md"), /A brand new sentence from source-v2\./);
  assert.match(read(dir, "AGENTS.md"), /## Working rules/);

  // The state an interruption leaves: section written, header not. Reconciled from a checkout nothing links to.
  fs.writeFileSync(path.join(dir, ".ai/manifest"), manifestBefore);
  const second = await upgrade(dir, ["--from", other]);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^already-placed AGENTS\.md \(Jig section\)$/m);
  assert.match(second.out, /manifest updated/);
  // The record was kept ...
  const third = await upgrade(dir, ["--from", other]);
  assert.doesNotMatch(third.out, /already-placed AGENTS\.md/);
  // ... and the source was not moved onto a checkout nothing links to.
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${esc(src)}$`, "m"));
  assert.equal(manifestVersion(dir), RUNNING);
});
});
