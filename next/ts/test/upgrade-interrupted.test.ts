// `jig upgrade` after an interruption, and the two sides of its hash comparison (core/install/upgrade.ts `processPath`,
// `hashTable`, `selfCheck`): files are placed one at a time and the manifest is written once at the end, so a run that dies
// leaves new bytes on disk against the recorded old hash, and the repeat reconciles them (`already-placed`) instead of reading
// them as edits; the staging tree and the project are hashed alike under a clean filter and in a SHA-256 repository; and the
// run asks the install it made whether anything is still missing, and names it.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { readOnlyDirs } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import {
  both,
  commitAll,
  copySource,
  exists,
  git,
  installedProject,
  jig,
  read,
  rerelease,
  sharedSource,
  sourceV2,
  upgrade,
} from "./upgrade-project-helpers.ts";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-interrupted", SIDE_BY_SIDE, () => {
test("a run that died inside the placement loop is finished by its repeat: placed paths are reconciled, new ones adopted", readOnlyDirs, async (t) => {
  const dir = await installedProject(t);
  const src = copySource(t, sourceV2());
  // Sorts after .ai/** and .claude/**, so those are placed before the run dies.
  fs.appendFileSync(path.join(src, "skills/jig-verify/SKILL.md"), "\n# v2 marker\n");
  rerelease(src);

  const locked = path.join(dir, ".codex/skills/jig-verify");
  fs.chmodSync(locked, 0o500);
  let died;
  try {
    died = await upgrade(dir, ["--from", src]);
  } finally {
    fs.chmodSync(locked, 0o700);
  }
  assert.equal(died.code, 1, both(died));
  assert.match(both(died), /could not write/);
  // The state an interruption leaves: placed on disk, the old hash in the manifest.
  assert.match(read(dir, ".ai/templates/spec/spec.md"), /v2 marker/);
  const placedHash = git(dir, "hash-object", "--no-filters", ".ai/templates/spec/spec.md").trim();
  assert.equal(read(dir, ".ai/manifest").includes(placedHash), false);
  // jig-newthing is new in the source and sorts before jig-verify, so the run installed it and never recorded it.
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), true);
  assert.equal(read(dir, ".ai/manifest").includes(".claude/skills/jig-newthing/SKILL.md"), false);

  const repeat = await upgrade(dir, ["--from", src]);
  assert.equal(repeat.code, 0, both(repeat));
  assert.match(repeat.out, /^already-placed \.ai\/templates\/spec\/spec\.md$/m);
  assert.doesNotMatch(repeat.out, /^keep-modified \.ai\/templates\/spec\/spec\.md$/m);
  // A path the new version installs for the first time reads as its own, not as somebody else's file at a framework path.
  assert.match(repeat.out, /^already-placed \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.doesNotMatch(repeat.out, /^keep-conflict \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.match(repeat.out, /^replace \.codex\/skills\/jig-verify\/SKILL\.md$/m);
  assert.match(repeat.out, /manifest updated/);
  assert.match(read(dir, ".ai/manifest"), /\.claude\/skills\/jig-newthing\/SKILL\.md/);

  // Once reconciled it stays reconciled, and says nothing more about it; the install is not adrift.
  const quiet = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.doesNotMatch(quiet.out, /already-placed/);
  assert.doesNotMatch(quiet.out, /keep-modified/);
  assert.doesNotMatch(quiet.out, /^replace \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(both(await jig(dir, ["status"])), /drift: 0 modified, 0 missing/);
});

test("a clean filter over framework paths does not make the project's files read as modified", { skip: process.platform === "win32" ? "the filter is a shell command" : false }, async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  fs.writeFileSync(path.join(dir, ".gitattributes"), ".ai/profiles/** filter=jigtest\n");
  git(dir, "config", "filter.jigtest.clean", 'sed "s/^/# /"');
  commitAll(dir, "clean filter over the framework's profiles");
  assert.equal((await jig(dir, ["init", "--from", sharedSource()])).code, 0);
  // init appends to the tracked .gitattributes; an upgrade starts from a committed tree.
  commitAll(dir, "jig init");
  // The filter has to bite, or this proves nothing.
  const filtered = git(dir, "hash-object", ".ai/profiles/generic/profile.yaml").trim();
  const raw = git(dir, "hash-object", "--no-filters", ".ai/profiles/generic/profile.yaml").trim();
  assert.notEqual(filtered, raw);

  for (let run = 0; run < 2; run++) {
    const r = await upgrade(dir, ["--from", sharedSource()]);
    assert.equal(r.code, 0, both(r));
    assert.doesNotMatch(r.out, /^replace \.ai\/profiles\//m);
    assert.doesNotMatch(r.out, /^keep-modified \.ai\/profiles\//m);
  }
  assert.match(both(await jig(dir, ["status"])), /drift: 0 modified, 0 missing/);
});

test("a SHA-256 repository hashes the installed files and the staged ones alike", async (t) => {
  const dir = tmpDir(t);
  try {
    git(dir, "init", "-q", "--object-format=sha256", ".");
  } catch {
    t.skip("this git cannot make a SHA-256 repository");
    return;
  }
  git(dir, "symbolic-ref", "HEAD", "refs/heads/main");
  fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  commitAll(dir, "init");
  assert.equal((await jig(dir, ["init", "--from", sharedSource()])).code, 0);

  const first = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(first.code, 0, both(first));
  assert.match(first.out, /0 placed/);
  assert.doesNotMatch(first.out, /^replace \.ai\/scripts\//m);
  const second = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(second.code, 0, both(second));
  assert.doesNotMatch(second.out, /^keep-modified \.ai\/scripts\//m);
  assert.match(both(await jig(dir, ["status"])), /drift: 0 modified, 0 missing/);
});

test("a run says what its own install check finds still missing, indented, does not commit, and the repeat the message asks for finishes it", async (t) => {
  const dir = await installedProject(t);
  // A complete run says nothing about leftovers.
  const complete = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(complete.code, 0, both(complete));
  assert.doesNotMatch(both(complete), /still not installed/);

  // The check asks the install the run made, as the project's own jig finds its source (here pinned to another checkout), and
  // that source holds paths the run's source did not place: the run is not complete, and must not be committed as if it were.
  const newer = sourceV2();
  const r = await upgrade(dir, ["--from", sharedSource()], { env: { JIG_SOURCE: newer } });
  assert.equal(r.code, 0, both(r));
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), false);
  assert.match(r.out, /^[0-9]+ item\(s\) still not installed; run `jig upgrade` again$/m);
  // Indented: quoted from another run, and not to be mistaken for this run's own report lines.
  assert.match(r.out, /^ {2}install \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.match(r.out, /not committed, because the install is not complete/);

  // The run the message asks for finishes the job, and says nothing more about leftovers.
  const again = await upgrade(dir, ["--from", newer]);
  assert.equal(again.code, 0, both(again));
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), true);
  assert.doesNotMatch(both(again), /still not installed/);
});
});
