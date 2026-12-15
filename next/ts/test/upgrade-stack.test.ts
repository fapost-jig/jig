// What `jig upgrade` does with the profile stack (core/install/upgrade.ts `stack`, the profile resolver): a profile listed in
// `.ai/config.yaml` that extends a stock base installs the base too, in copy and in link mode, though it never writes the list; a base the
// manifest remembers is not deleted; a stack that does not resolve is refused before any file is placed; a profile directory of the
// project's own under a stock name is refused, unless it is files an interrupted run placed (the manifest, written once at the end,
// does not know them); a layer of the project's own is not the manifest's to track.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back. The project
// is installed from the shared source with the generic profile only, nothing committed, as the bash tests leave it; the source is that one
// with a base profile `zbase` and a top one `ztop` that extends it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { prototype } from "./fixture-helpers.ts";
import { stackSource } from "./upgrade-scenario-helpers.ts";
import { both, copyProject, exists, installFrom, plainRepo, read, sharedSource, ok, upgrade, writeFile } from "./upgrade-project-helpers.ts";
import type { TestCtx } from "./upgrade-project-helpers.ts";

const LIST = "profiles: [generic, ztop]\nadapters: [claude, codex]\n";

/** The stack source with a base `zbase` and a top `ztop` extending it, built once and never changed. */
const stack = (): string => prototype("upgrade-scenario-stack-source", (t) => stackSource(t));

/** A project installed from the shared source with the generic profile only, copied from one built once. */
async function generic(t: TestCtx): Promise<string> {
  const base = await (prototype("upgrade-scenario-generic", async (c) => {
    const dir = plainRepo(c);
    await ok(dir, ["init", "--from", sharedSource(), "--profiles", "generic"]);
    return dir;
  }) as Promise<string>);
  return copyProject(t, base);
}

const config = (dir: string, text: string): void => fs.writeFileSync(path.join(dir, ".ai/config.yaml"), text);

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-stack", SIDE_BY_SIDE, () => {
test("the base of a listed layer is installed and the profiles list is left alone; a repeat does not delete the base the manifest remembers", async (t) => {
  const dir = await generic(t);
  config(dir, LIST);
  const src = stack();

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.equal(exists(dir, ".ai/profiles/ztop/profile.yaml"), true);
  assert.equal(exists(dir, ".ai/profiles/zbase/profile.yaml"), true);
  assert.equal(exists(dir, ".ai/profiles/zbase/verify.sh"), true);
  assert.match(read(dir, ".ai/manifest"), /\.ai\/profiles\/zbase\/verify\.sh/);
  // Upgrade installs the stack; it never writes the list.
  assert.match(read(dir, ".ai/config.yaml"), /^profiles: \[generic, ztop\]$/m);

  const again = await upgrade(dir, ["--from", src]);
  assert.equal(again.code, 0, both(again));
  assert.doesNotMatch(both(again), /remove \.ai\/profiles\/zbase/);
  assert.equal(exists(dir, ".ai/profiles/zbase/verify.sh"), true);
  assert.match(read(dir, ".ai/manifest"), /\.ai\/profiles\/zbase\/verify\.sh/);
});

test("a stack that does not resolve is refused before any file is placed, in copy mode", async (t) => {
  const dir = await generic(t);
  const src = stackSource(t, "name: ztop\nextends: ghost\n");
  config(dir, LIST);
  const manifest = read(dir, ".ai/manifest");

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /ztop: extends 'ghost', which is neither shipped with jig nor in \.ai\/profiles/);
  assert.match(both(r), /Nothing was changed/);
  assert.equal(exists(dir, ".ai/profiles/ztop"), false);
  assert.equal(exists(dir, ".ai/profiles/zbase"), false);
  assert.equal(read(dir, ".ai/manifest"), manifest);
});

test("a stack that does not resolve is refused before any link is made, in link mode", noSymlinks, async (t) => {
  const src = stackSource(t, "name: ztop\nextends: ghost\n");
  const dir = await installFrom(t, src, "--link", "--profiles", "generic");
  config(dir, LIST);
  const manifest = read(dir, ".ai/manifest");

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /ztop: extends 'ghost'/);
  assert.equal(exists(dir, ".ai/profiles/ztop"), false);
  assert.equal(read(dir, ".ai/manifest"), manifest);
});

test("in link mode the base of a listed layer is linked too", noSymlinks, async (t) => {
  const src = stackSource(t);
  const dir = await installFrom(t, src, "--link", "--profiles", "generic");
  config(dir, LIST);

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  for (const p of ["ztop", "zbase"]) assert.equal(fs.lstatSync(path.join(dir, ".ai/profiles", p)).isSymbolicLink(), true, `${p} is not a link`);
});

test("a profile of the project's own under a stock name is refused and kept", async (t) => {
  const dir = await generic(t);
  // The project wrote its own `zbase` before the release shipped one.
  writeFile(dir, ".ai/profiles/zbase/profile.yaml", "name: zbase\ndetect: [mine.txt]\n");
  config(dir, "profiles: [generic, zbase]\nadapters: [claude, codex]\n");

  const r = await upgrade(dir, ["--from", stack()]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), /profile '\.ai\/profiles\/zbase' is the project's own, but 'zbase' is a stock profile/);
  assert.match(read(dir, ".ai/profiles/zbase/profile.yaml"), /mine\.txt/);
});

test("an interrupted base install is finished, not refused: files a run placed that the manifest does not know are the framework's", async (t) => {
  const dir = await generic(t);
  const src = stack();
  // An upgrade that died after placing zbase: its files are here, the manifest (written once, at the end) does not know them.
  fs.cpSync(path.join(src, "profiles/zbase"), path.join(dir, ".ai/profiles/zbase"), { recursive: true });
  config(dir, LIST);

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /is the project's own/);
  assert.match(read(dir, ".ai/manifest"), /\.ai\/profiles\/zbase\/profile\.yaml/);
  assert.equal(exists(dir, ".ai/profiles/ztop/profile.yaml"), true);
});

test("a layer of the project's own over a stock base installs the base, and is not the manifest's to track", async (t) => {
  const dir = await generic(t);
  writeFile(dir, ".ai/profiles/mine/profile.yaml", "name: mine\nextends: zbase\n");
  config(dir, "profiles: [generic, mine]\nadapters: [claude, codex]\n");

  const r = await upgrade(dir, ["--from", stack()]);
  assert.equal(r.code, 0, both(r));
  assert.equal(exists(dir, ".ai/profiles/zbase/verify.sh"), true);
  assert.equal(read(dir, ".ai/manifest").includes(".ai/profiles/mine/"), false);
});
});
