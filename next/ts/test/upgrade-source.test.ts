// Where a plain `jig upgrade` reads from (core/install/upgrade.ts `plainSource`, `noSourceMessage`): the checkout the running
// jig belongs to, the source the manifest records, and the global jig the PATH selects, which is no stand-in for a recorded
// source that is older than the project; the refusal that says where it looked; the `global` the manifest records; and what
// an upgrade says about the keys the project's config.yaml does not mention.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20261029-the-manifest-names-the-global-framework-not-its-path,
// adr-20261208-the-machine-wide-install-keeps-one-directory-per-version and ADR-0024 (nothing edits the team's config file).
// "The project's own jig" is the run whose entry sits in the project's `.ai/scripts`; the global jig is a framework copy
// whose `scripts` directory is on PATH (no link is made), as the bash tests' `_upgrade_global_path` does where `ln -s` fails.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import {
  both,
  copySource,
  declare,
  exists,
  foreignManifest,
  git,
  installFrom,
  installedProject,
  jig,
  installedOpts,
  plainRepo,
  read,
  recordSource,
  sharedSource,
  sourceV2,
  unitProject,
  upgrade,
  upgradeInstalled,
} from "./upgrade-project-helpers.ts";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-source", SIDE_BY_SIDE, () => {
test("`--from` without a value is a usage error, whatever the project", async (t) => {
  const dir = await installedProject(t);
  const r = await upgrade(dir, ["--from"]);
  assert.equal(r.code, 1);
  assert.match(both(r), /requires a value/);
});

test("a project's own jig with no source of its own reads the one its manifest records", async (t) => {
  const dir = await unitProject(t);
  const r = await upgradeInstalled(dir, []);
  assert.equal(r.code, 0, both(r));
});

test("with the recorded source gone and no global jig the refusal says where it looked, and names no path from another machine", async (t) => {
  const src = copySource(t);
  const dir = await installFrom(t, src);
  fs.rmSync(src, { recursive: true, force: true });
  const gone = await upgradeInstalled(dir, []);
  assert.equal(gone.code, 1);
  assert.match(both(gone), /cannot determine the framework source root/);

  // A path another machine recorded means nothing here: the refusal names where it looked, never that path.
  const other = await unitProject(t);
  foreignManifest(other);
  const r = await upgradeInstalled(other, []);
  assert.equal(r.code, 1);
  assert.match(both(r), /cannot determine the framework source root/);
  assert.match(both(r), /no global jig is on PATH/);
  assert.match(both(r), /pass --from <dir>/);
  assert.doesNotMatch(both(r), /\/nonexistent/);
});

test("a recorded source that is not here is replaced by the global jig, which the manifest then names as `global`", async (t) => {
  const dir = await unitProject(t);
  foreignManifest(dir);
  const global = copySource(t, sourceV2());

  const dry = await upgradeInstalled(dir, ["--dry-run"], global);
  assert.equal(dry.code, 0, both(dry));
  assert.match(dry.out, /^install \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.doesNotMatch(both(dry), /\/nonexistent/);

  const r = await upgradeInstalled(dir, [], global);
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /manifest updated/);
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), true);
  // The foreign path is replaced, and not by this machine's path either.
  assert.match(read(dir, ".ai/manifest"), /^jig\.source: global$/m);
  assert.doesNotMatch(read(dir, ".ai/manifest"), /\/nonexistent/);
  assert.equal(read(dir, ".ai/manifest").includes(global), false);
});

/** A global jig older than every project here: a framework copy declaring 0.0.1. */
const olderGlobal = (t: { after(fn: () => void): void }): string => declare(copySource(t, sourceV2()), "0.0.1");

/** The refusal an older global jig is met with, and that `status` then counts nothing pending for it. */
async function refusedAsOlder(dir: string, global: string): Promise<void> {
  const r = await upgradeInstalled(dir, ["--dry-run"], global);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /older than this project/);
  assert.match(both(r), /jig self-update/);
  assert.doesNotMatch(both(r), /\/nonexistent/);
  const status = await jig(dir, ["status"], installedOpts(dir, global));
  assert.equal(status.code, 0, both(status));
  assert.doesNotMatch(both(status), /pending/);
}

test("an older global jig is no stand-in for a recorded source that is not here: the refusal names the way forward, and nothing is pending", async (t) => {
  const dir = await unitProject(t);
  foreignManifest(dir);
  await refusedAsOlder(dir, olderGlobal(t));
});

test("the same holds when the manifest records `global` and the global jig is the older one", async (t) => {
  const dir = await unitProject(t);
  recordSource(dir, "global");
  await refusedAsOlder(dir, olderGlobal(t));
});

test("the same holds for a project on unreleased code, which is newer than a released global jig at an older version", async (t) => {
  const dir = await unitProject(t);
  // Code one commit past its release tag: no release contains it, so a copy-mode install takes it only when asked to.
  const unreleased = copySource(t);
  fs.appendFileSync(path.join(unreleased, "profiles/generic/profile.yaml"), "\n# past the release tag\n");
  git(unreleased, "add", "-A");
  git(unreleased, "commit", "-q", "--no-verify", "-m", "past the release tag");
  const taken = await upgrade(dir, ["--from", unreleased, "--unreleased"]);
  assert.equal(taken.code, 0, both(taken));
  assert.match(read(dir, ".ai/manifest"), /^jig\.version: [0-9.]+\+/m);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "took unreleased code");
  foreignManifest(dir);

  const r = await upgradeInstalled(dir, ["--dry-run"], olderGlobal(t));
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /older than this project/);
  assert.match(both(r), /jig self-update/);
});

test("an install made by the global jig records `global`, which each machine reads as its own global jig, or refuses when it has none", async (t) => {
  const global = copySource(t);
  const dir = plainRepo(t);
  // The global jig runs `init` itself: its entry is its own scripts directory, and it is on PATH.
  const init = await jig(dir, ["init"], { entryDir: path.join(global, "scripts"), env: { PATH: [path.join(global, "scripts"), process.env["PATH"] ?? ""].join(path.delimiter) } });
  assert.equal(init.code, 0, both(init));
  assert.match(read(dir, ".ai/manifest"), /^jig\.source: global$/m);
  assert.equal(read(dir, ".ai/manifest").includes(global), false);

  const dry = await upgradeInstalled(dir, ["--dry-run"], global);
  assert.equal(dry.code, 0, both(dry));
  assert.match(dry.out, /manifest unchanged \(dry run\)/);

  // On a machine without a global jig, `global` names nothing: the refusal of a missing path, never a crash.
  const without = await upgradeInstalled(dir, ["--dry-run"]);
  assert.equal(without.code, 1);
  assert.match(both(without), /cannot determine the framework source root/);
});

test("an upgrade names the config keys the project's file does not mention, only in a real run, and changes nothing in the file", async (t) => {
  const dir = await installedProject(t);
  const file = path.join(dir, ".ai/config.yaml");
  const full = read(dir, ".ai/config.yaml");
  const trimmed = full.split("\n").filter((l) => !l.includes("verify.full_run")).join("\n");
  assert.notEqual(trimmed, full);
  fs.writeFileSync(file, trimmed);

  const dry = await upgrade(dir, ["--from", sharedSource(), "--dry-run"]);
  assert.equal(dry.code, 0, both(dry));
  assert.doesNotMatch(both(dry), /does not mention/);

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, both(r));
  assert.match(both(r), /\.ai\/config\.yaml does not mention 1 key\(s\) this version reads, each on its default: verify\.full_run/);
  assert.match(both(r), /hint: `jig config keys` lists them/);
  // An upgrade says what changed underneath and changes nothing in the team's file (ADR-0024).
  assert.equal(fs.readFileSync(file, "utf8"), trimmed);

  // A file that mentions every key has nothing to be told.
  fs.writeFileSync(file, full);
  const complete = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(complete.code, 0, both(complete));
  assert.doesNotMatch(both(complete), /does not mention/);
});
});
