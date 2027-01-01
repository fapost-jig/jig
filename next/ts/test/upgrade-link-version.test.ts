// The version a link-mode upgrade records (core/install/upgrade.ts `link`; convention-test-layers, layer 2): the project runs
// the scripts `.ai/scripts` leads to, so a link that leads elsewhere keeps the recorded version until it is moved away.
// adr-20260922-upgrade-records-the-source-it-installed-from, amendment of 2027-01-01.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { has, lacks } from "./promote-kit.ts";
import { RUNNING, bumpManifest, read, said, wholeRun } from "./upgrade-kit.ts";
import { commitAll, copyFramework, coreCtx, git, writeBundlePlaceholder, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const noSymlinks = { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false };
const version = (dir: string): string => /^jig\.version: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1] ?? "";

/** Put a link to `target` where `rel` of the project is. */
function relink(dir: string, rel: string, target: string): void {
  fs.rmSync(path.join(dir, rel));
  fs.symlinkSync(target, path.join(dir, rel));
}

test("a link upgrade keeps the recorded version while .ai/scripts leads elsewhere, and only then", noSymlinks, async (t) => {
  const src = tmpDir(t, "jig-link-src-");
  copyFramework(src);
  writeBundlePlaceholder(src);
  const dir = tmpDir(t, "jig-link-");
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, "README.md", "# a project\n");
  commitAll(dir, "init");
  assert.equal(await cmdInit({ ctx: coreCtx(dir), args: ["--link", "--from", src], cwd: dir, out: { out: () => undefined, err: () => undefined } }), 0);
  bumpManifest(dir, "0.50.0");
  relink(dir, ".ai/scripts", tmpDir(t, "jig-link-other-"));
  const line = `version: the manifest still says 0.50.0: .ai/scripts is not a link into ${fs.realpathSync.native(src)}; move it away and run \`jig upgrade --from ${fs.realpathSync.native(src)}\` again`;

  for (const args of [["--dry-run"], []]) {
    const r = await wholeRun(dir, [...args, "--from", src], { json: true });
    assert.equal(r.refused, undefined, said(r));
    has(said(r), line);
    has(r.data ?? "", '"to":"0.50.0"');
    assert.equal(version(dir), "0.50.0");
  }

  // The link moved away, the repeat records the new version; a skill's link that leads elsewhere holds nothing back.
  fs.rmSync(path.join(dir, ".ai/scripts"));
  relink(dir, ".claude/skills/jig-task", tmpDir(t, "jig-link-skill-"));
  const moved = await wholeRun(dir, ["--from", src]);
  assert.equal(moved.refused, undefined, said(moved));
  has(moved.out, "keep-conflict .claude/skills/jig-task");
  lacks(said(moved), "version: the manifest still says");
  assert.equal(version(dir), RUNNING);

  // A checkout nothing would be linked to records nothing, so `to` is the version that stays.
  const newer = tmpDir(t, "jig-link-newer-");
  copyFramework(newer);
  writeBundlePlaceholder(newer);
  writeFile(newer, "scripts/VERSION", "99.0.0\n");
  for (const args of [["--dry-run"], []]) {
    const r = await wholeRun(dir, [...args, "--from", newer], { json: true });
    assert.equal(r.refused, undefined, said(r));
    has(r.data ?? "", `"to":"${RUNNING}"`);
    assert.equal(version(dir), RUNNING);
  }
});
