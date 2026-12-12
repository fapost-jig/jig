// Which directory is the install root of a framework source (core/install/global-skill.ts `installRoot`): only a source
// named for a release, `<root>/versions/<X.Y.Z>`, is a version of its root, as the launchers' `heal_root_of` takes it. A
// clone that merely sits in a directory named `versions` is its own root, and a link into a sibling that is no release
// is not a moved one.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installRoot, skillOwner } from "../src/core/install/global-skill.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";

test("a source at <dir>/versions/foo is its own root; <dir>/versions/1.2.3 has root <dir>", (t) => {
  // The port's own path form (`C:/…` on Windows), under a real directory, so the same strings mean the same on every system.
  const p = paths.fromOs(tmpDir(t, "jig-gsr-"));
  assert.equal(installRoot(`${p}/versions/foo`), `${p}/versions/foo`);
  assert.equal(installRoot(`${p}/versions/1.2.3`), p);
  assert.equal(installRoot(`${p}/versions/1.2.3+abc`), `${p}/versions/1.2.3+abc`);
  assert.equal(installRoot(`${p}/versions/1.2`), `${p}/versions/1.2`);
  assert.equal(installRoot(`${p}/versions/v1.2.3`), `${p}/versions/v1.2.3`);
  assert.equal(installRoot(`${p}/other/1.2.3`), `${p}/other/1.2.3`);
  assert.equal(installRoot(`${p}/fw`), `${p}/fw`);
});

test("a link into a sibling of the source is a moved link only when the sibling is named for a release", { skip: process.platform === "win32" }, (t) => {
  const home = tmpDir(t, "jig-gsr-");
  const skill = (v: string): string => path.join(home, "root", "versions", v, "skills", "jig-pr-review");
  const mk = (v: string): void => {
    fs.mkdirSync(skill(v), { recursive: true });
  };
  mk("2.0.0");
  const source = path.join(home, "root", "versions", "2.0.0");
  const link = path.join(home, "link");

  // A version the install left, now gone: a moved link.
  fs.symlinkSync(skill("1.0.0"), link);
  assert.equal(skillOwner(link, source), "moved-link");
  fs.rmSync(link);

  // A directory under `versions` that is no release is not a version of the root.
  fs.symlinkSync(skill("foo"), link);
  assert.equal(skillOwner(link, source), "foreign");
  fs.rmSync(link);

  // A clone named `foo` is its own root: a link into the install's other versions is foreign to it.
  const clone = path.join(home, "root", "versions", "foo");
  mk("foo");
  fs.symlinkSync(skill("1.0.0"), link);
  assert.equal(skillOwner(link, clone), "foreign");
});
