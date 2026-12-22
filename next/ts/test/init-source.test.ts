// `jig init` and where its framework comes from: link mode (relative links, a re-run that keeps or flags a link, the directory
// links of the templates, a source that is the project itself), the source root it cannot find, and a source that is not a
// release (refused in copy mode with the build it is, taken by --unreleased and recorded, a release tag with local changes
// recorded as dirty, never refused in link mode).
// Moved from tests/init.t.sh (task bash-tests-to-ts-7); adr-20261106-copy-mode-projects-take-released-code-only and ADR-0003.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import {
  RUNNING,
  at,
  both,
  copySource,
  git,
  has,
  initIn,
  installedProject,
  jig,
  keyValue,
  manifestBody,
  plainRepo,
  read,
  sharedSource,
  unreleased,
  writeFile,
} from "./init-helpers.ts";
import { asInstalled, foreignManifest, installedOpts } from "./upgrade-project-helpers.ts";

const linkOf = (dir: string, rel: string): string => fs.readlinkSync(at(dir, rel));

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("init-source", SIDE_BY_SIDE, () => {
test("link mode links the framework: relative links to scripts, profiles and every skill, the template directories, and an empty manifest body", noSymlinks, async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir, ["--link"]);
  assert.equal(r.code, 0, r.err);
  for (const rel of [".ai/scripts", ".ai/profiles/generic", ".claude/skills/jig-init", ".codex/skills/jig-init", ".ai/templates/knowledge", ".ai/templates/scheduler", ".ai/templates/spec", ".ai/templates/AGENTS.md"]) {
    assert.ok(fs.lstatSync(at(dir, rel)).isSymbolicLink(), `a link: ${rel}`);
    assert.ok(!path.isAbsolute(linkOf(dir, rel)), `the target of ${rel} is absolute: ${linkOf(dir, rel)}`);
  }
  // The linked tree resolves and works: the templates and scripts are readable through it, and the installed copy's own jig runs.
  for (const rel of [".ai/scripts/lib/version.sh", ".ai/templates/knowledge/feature.md", ".ai/templates/knowledge/adr.md", ".ai/templates/knowledge/convention.md", ".ai/templates/scheduler/README.md", ".ai/templates/spec/spec.md", ".ai/templates/spec/roadmap.md"]) {
    assert.ok(fs.statSync(at(dir, rel)).isFile(), rel);
  }
  const status = await jig(dir, ["status"], asInstalled(dir));
  assert.equal(status.code, 0, status.err);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.mode"), "link");
  assert.deepEqual(manifestBody(dir), [], "a link install records no file hashes");
});

test("a link re-run places nothing; a link that leads to the same directory by other text is kept as it is; one to another directory is a conflict, left alone", noSymlinks, async (t) => {
  const dir = plainRepo(t);
  const src = sharedSource();
  assert.equal((await initIn(dir, ["--link"])).code, 0);
  const again = await initIn(dir, ["--link"]);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /jig init: 0 created, \d+ kept, 0 conflict\(s\)/);

  // An absolute link to the same directory: the platform-independent way to get different text for an identical target
  // (Cygwin reads a relative link back spelled differently).
  const target = fs.realpathSync(path.join(src, "scripts"));
  fs.rmSync(at(dir, ".ai/scripts"));
  fs.symlinkSync(target, at(dir, ".ai/scripts"), "dir");
  const same = await initIn(dir, ["--link"]);
  assert.equal(same.code, 0, same.err);
  assert.match(same.out, /jig init: 0 created, \d+ kept, 0 conflict\(s\)/);
  assert.equal(linkOf(dir, ".ai/scripts"), target, "a link already kept must not be rewritten");

  const other = fs.mkdtempSync(path.join(path.dirname(dir), "jig-other-dir-"));
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  fs.rmSync(at(dir, ".ai/scripts"));
  fs.symlinkSync(other, at(dir, ".ai/scripts"), "dir");
  const different = await initIn(dir, ["--link"]);
  assert.equal(different.code, 0, different.err);
  assert.match(different.out, /1 conflict\(s\)/);
  assert.match(different.out, /^conflicts \(kept existing content, did not overwrite\):\n {2}\.ai\/scripts$/m);
  assert.equal(linkOf(dir, ".ai/scripts"), other, "a conflicting link must be left exactly as it was, never overwritten");
});

test("a re-run reads the profiles from the config in link mode, and the mode from the manifest: no --link needed", noSymlinks, async (t) => {
  const dir = plainRepo(t);
  assert.equal((await initIn(dir, ["--link", "--profiles", "generic"])).code, 0);
  assert.ok(!has(dir, ".ai/profiles/shell"));
  writeFile(dir, ".ai/config.yaml", "profiles: [generic, shell]\nadapters: [claude, codex]\n");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.lstatSync(at(dir, ".ai/profiles/shell")).isSymbolicLink());
  assert.equal(keyValue(dir, ".ai/manifest", "jig.mode"), "link");
});

test("a project that is itself a framework source root, run without --from, installs from itself and records `.` as its source", noSymlinks, async (t) => {
  // Dogfooding: the fixture repository holds a copy of the framework and runs its own dispatcher, which finds the source above it.
  const dir = plainRepo(t);
  for (const d of ["scripts", "skills", "templates", "profiles", "adapters"]) fs.cpSync(path.join(sharedSource(), d), at(dir, d), { recursive: true });
  const entryDir = path.join(dir, "scripts");
  const r = await jig(dir, ["init", "--link"], { entryDir });
  assert.equal(r.code, 0, r.err);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.source"), ".");
  const status = await jig(dir, ["status"], { entryDir });
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, /^initialised: yes$/m);
  assert.ok(status.out.includes(`source=${fs.realpathSync(dir)}`), status.out);
});

test("an installed copy run without --from, with no source anywhere, cannot tell the framework source root and says so", async (t) => {
  const dir = await installedProject(t);
  foreignManifest(dir);
  const r = await jig(dir, ["init"], installedOpts(dir));
  assert.equal(r.code, 1);
  assert.match(both(r), /cannot determine the framework source root; pass --from <dir>/);
});

test("copy mode refuses an unreleased source naming the build it is and the flag that takes it, and writes nothing", async (t) => {
  const dir = plainRepo(t);
  const { dir: src, sha } = unreleased(t);
  const r = await initIn(dir, [], src);
  assert.equal(r.code, 1);
  assert.match(both(r), /is not a release/);
  assert.match(both(r), /--unreleased/);
  assert.ok(both(r).includes(`+${sha}`), both(r));
  assert.ok(!has(dir, ".ai/manifest") && !has(dir, ".ai/config.yaml") && !has(dir, ".ai/scripts/jig"));
});

test("a source that is no git checkout cannot say what it is: refused as +unknown", async (t) => {
  const dir = plainRepo(t);
  const src = copySource(t);
  fs.rmSync(path.join(src, ".git"), { recursive: true, force: true });
  const r = await initIn(dir, [], src);
  assert.equal(r.code, 1);
  assert.match(both(r), /is not a release/);
  assert.match(both(r), /not a git checkout/);
  assert.match(both(r), /\+unknown/);
  assert.ok(!has(dir, ".ai/manifest"));
});

test("--unreleased installs the build and records it as X.Y.Z+sha, and leaves the source's index alone", async (t) => {
  const dir = plainRepo(t);
  const { dir: src, sha } = unreleased(t);
  // Stale stat info: a bare `git status` would refresh (rewrite) the index, and a parallel copy of the source would meet index.lock.
  const old = new Date("2030-01-01T00:00:00Z");
  const touch = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) touch(p);
      else if (e.isFile()) fs.utimesSync(p, old, old);
    }
  };
  touch(src);
  const before = fs.readFileSync(path.join(src, ".git", "index"));
  const r = await initIn(dir, ["--unreleased"], src);
  assert.equal(r.code, 0, r.err);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.version"), `${RUNNING}+${sha}`);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.mode"), "copy");
  assert.deepEqual(fs.readFileSync(path.join(src, ".git", "index")), before);
});

test("--unreleased changes nothing for a released source: the plain version is recorded", async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir, ["--unreleased"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.version"), RUNNING);
});

test("a release tag with local changes, an edited file or an untracked one, is refused as unreleased code; --unreleased records it dirty", async (t) => {
  const edited = copySource(t);
  const sha = git(edited, "rev-parse", "--short=7", "HEAD").trim();
  fs.appendFileSync(path.join(edited, "profiles", "generic", "profile.yaml"), "\n# edited at the tag\n");
  const dir = plainRepo(t);
  const r = await initIn(dir, [], edited);
  assert.equal(r.code, 1);
  for (const word of ["is not a release", "at its release tag with uncommitted changes", ".dirty", "--unreleased"]) assert.ok(both(r).includes(word), word);
  assert.ok(!has(dir, ".ai/manifest") && !has(dir, ".ai/scripts/jig"));

  // Even when someone's git hides untracked files from a plain status.
  const untracked = copySource(t);
  git(untracked, "config", "status.showUntrackedFiles", "no");
  writeFile(untracked, "skills/jig-task/extra.md", "not in the release\n");
  const u = await initIn(plainRepo(t), [], untracked);
  assert.equal(u.code, 1);
  assert.match(both(u), /at its release tag with uncommitted changes/);

  const taken = await initIn(dir, ["--unreleased"], edited);
  assert.equal(taken.code, 0, taken.err);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.version"), `${RUNNING}+${sha}.dirty`);
});

test("link mode is not refused for an unreleased source: links lead to the checkout, whatever it is", noSymlinks, async (t) => {
  const dir = plainRepo(t);
  const { dir: src } = unreleased(t);
  const r = await initIn(dir, ["--link"], src);
  assert.equal(r.code, 0, r.err);
  assert.ok(has(dir, ".ai/manifest"));
  assert.equal(keyValue(dir, ".ai/manifest", "jig.mode"), "link");
  assert.equal(read(dir, ".ai/manifest").includes("jig.mode: copy"), false);
});
});
