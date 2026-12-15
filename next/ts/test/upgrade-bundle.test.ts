// A copy-mode `jig init` and `jig upgrade` refuse a source without `scripts/jig.mjs` (core/install/bundled-source.ts): the
// project's own jig runs that bundle, so a project installed from such a source could not start it. Link mode is not
// affected, and an upgrade from unreleased code is named by the build it takes (`jig/upgrade-<version>+<sha>`).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { upgradePending } from "../src/core/install/upgrade.ts";
import { cleanEnv } from "./helpers.ts";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import {
  RUNNING,
  both,
  branchOf,
  branches,
  copySource,
  exists,
  git,
  installFrom,
  jig,
  plainRepo,
  read,
  PATH_NO_JIG,
  recordSource,
  rerelease,
  sharedSource,
  unitProject,
  upgrade,
} from "./upgrade-project-helpers.ts";
import type { TestCtx } from "./upgrade-project-helpers.ts";

/** A released source with no bundle: what a checkout of the sources, not an installed release, is. */
function sourceWithoutBundle(t: TestCtx): string {
  const dir = copySource(t);
  fs.rmSync(path.join(dir, "scripts", "jig.mjs"));
  return rerelease(dir);
}

describe("upgrade-bundle", SIDE_BY_SIDE, () => {
test("an upgrade from a source without scripts/jig.mjs is refused, dry run and --json included, and nothing is changed", async (t) => {
  const dir = await unitProject(t);
  const src = sourceWithoutBundle(t);
  const head = git(dir, "rev-parse", "HEAD");
  const manifest = read(dir, ".ai/manifest");
  const unchanged = (): void => {
    assert.equal(git(dir, "rev-parse", "HEAD"), head);
    assert.equal(branchOf(dir), "main");
    assert.equal(branches(dir, "jig/upgrade-*"), "", "a refused upgrade made a branch");
    assert.equal(git(dir, "status", "--porcelain"), "", "a refused upgrade changed the tree");
    assert.equal(read(dir, ".ai/manifest"), manifest);
  };

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 1, both(r));
  // The source as the run names it: on Windows a temporary directory may come back in another form (slashes, long name).
  assert.match(both(r), new RegExp(`upgrade: [^\\n]*${path.basename(src)} carries no scripts/jig\\.mjs, the bundle a copy-mode project runs`), both(r));
  assert.match(both(r), /nothing was changed/);
  assert.match(both(r), /npm ci --ignore-scripts && npm run bundle/);
  assert.match(both(r), /run the installer/);
  assert.match(both(r), /jig self-update/);
  unchanged();

  const dry = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.equal(dry.code, 1, both(dry));
  assert.match(both(dry), /carries no scripts\/jig\.mjs/);
  assert.doesNotMatch(both(dry), /dry run/);
  unchanged();

  const json = await upgrade(dir, ["--from", src, "--json"]);
  assert.equal(json.code, 1);
  assert.match(json.out, /"code":"source-without-bundle"/);
  unchanged();
});

test("init in copy mode from a source without scripts/jig.mjs is refused and places nothing; --link from it works", noSymlinks, async (t) => {
  const src = sourceWithoutBundle(t);
  const dir = plainRepo(t);
  const r = await jig(dir, ["init", "--from", src]);
  assert.equal(r.code, 1, both(r));
  assert.match(both(r), new RegExp(`init: [^\\n]*${path.basename(src)} carries no scripts/jig\\.mjs`), both(r));
  assert.match(both(r), /jig self-update/);
  assert.ok(!exists(dir, ".ai/manifest"), "a refused init wrote the manifest");
  assert.ok(!exists(dir, ".ai/scripts"), "a refused init placed scripts");

  const link = await jig(dir, ["init", "--from", src, "--link"]);
  assert.equal(link.code, 0, both(link));
  assert.ok(exists(dir, ".ai/manifest"));
});

test("a link-mode project's upgrade from a source without scripts/jig.mjs is not refused", noSymlinks, async (t) => {
  const src = copySource(t);
  const dir = await installFrom(t, src, "--link");
  fs.rmSync(path.join(src, "scripts", "jig.mjs"));
  rerelease(src);
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(both(r), /carries no scripts\/jig\.mjs/);
});

test("an upgrade from unreleased code cuts the branch named for the build: jig/upgrade-<version>+<sha>", async (t) => {
  const dir = await unitProject(t);
  const src = copySource(t, sharedSource());
  fs.appendFileSync(path.join(src, "profiles/generic/profile.yaml"), "\n# past the release tag\n");
  git(src, "add", "-A");
  git(src, "commit", "-q", "--no-verify", "-m", "past the release tag");
  const sha = git(src, "rev-parse", "--short=7", "HEAD").trim();

  const r = await upgrade(dir, ["--from", src, "--unreleased"]);
  assert.equal(r.code, 0, both(r));
  assert.ok(both(r).includes(`jig/upgrade-${RUNNING}+${sha}`), both(r));
  assert.equal(branches(dir, `jig/upgrade-${RUNNING}+${sha}`).replace(/^[*+ ]+/, ""), `jig/upgrade-${RUNNING}+${sha}`);
  assert.equal(branches(dir, `jig/upgrade-${RUNNING}`), "", "the release's own name was taken by an unreleased build");
});

test("a second build of the release is refused while the first build's upgrade waits, and the first branch is the only one", async (t) => {
  const dir = await unitProject(t);
  const build = (marker: string): { src: string; sha: string } => {
    const src = copySource(t, sharedSource());
    fs.appendFileSync(path.join(src, "profiles/generic/profile.yaml"), `\n# ${marker}\n`);
    git(src, "add", "-A");
    git(src, "commit", "-q", "--no-verify", "-m", marker);
    return { src, sha: git(src, "rev-parse", "--short=7", "HEAD").trim() };
  };
  const a = build("build a");
  const b = build("build b");
  assert.notEqual(a.sha, b.sha);

  const first = await upgrade(dir, ["--from", a.src, "--unreleased"]);
  assert.equal(first.code, 0, both(first));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "upgrade from build a");
  git(dir, "checkout", "-q", "main");

  const second = await upgrade(dir, ["--from", b.src, "--unreleased"]);
  assert.equal(second.code, 1, both(second));
  assert.match(both(second), new RegExp(`already on branch jig/upgrade-${RUNNING.replace(/\./g, "\\.")}\\+${a.sha}, which has not been merged into main`));
  assert.equal(branchOf(dir), "main");
  assert.equal(branches(dir, "jig/upgrade-*").replace(/^[*+ ]+/gm, ""), `jig/upgrade-${RUNNING}+${a.sha}`);
});

test("the pending question is 5 for a copy-mode project whose source has no scripts/jig.mjs, and doctor says it was not measured", async (t) => {
  const dir = await unitProject(t);
  const src = sourceWithoutBundle(t);
  recordSource(dir, src);
  const ctx = {
    root: dir,
    exec,
    clock: systemClock({}),
    env: cleanEnv({ HOME: dir, PATH: PATH_NO_JIG }),
    keys: KEY_LISTS,
    lib: path.join(dir, ".ai", "scripts", "lib"),
  };
  const p = await upgradePending(ctx);
  assert.equal(p.code, 5);
  assert.deepEqual(p.lines, []);

  const d = await jig(dir, ["doctor"], { env: { PATH: PATH_NO_JIG } });
  assert.match(d.out, /upgrade check: not measured: the framework source carries no scripts\/jig\.mjs/);
  assert.match(d.out, /run `jig upgrade --dry-run` to see the ways out/);
});
});
