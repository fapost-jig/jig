// `jig init` and the profiles: which are detected and activated on a first run, what an explicit flag or an existing config
// makes of detection (a suggestion only), the base branch a first config declares, profile stacks (a layer installs its base
// and only the top layer is listed), what a re-run reads back from the config, and the refusals (no value, an unknown name, a
// path out of .ai/).
// Moved from tests/init.t.sh (task bash-tests-to-ts-7); adr-20260918-init-activates-detected-profiles and
// adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack.

import assert from "node:assert/strict";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { addOrigin } from "./fixture-helpers.ts";
import {
  both,
  cfgAdapters,
  cfgBaseBranch,
  cfgProfiles,
  git,
  has,
  initIn,
  installedProject,
  keyValue,
  plainRepo,
  read,
  initStackSource,
  unbornRepo,
  writeFile,
} from "./init-helpers.ts";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("init-profiles", SIDE_BY_SIDE, () => {
test("a first init activates what it detects and lists the top layers only: php and python, and laravel with php as its base", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "composer.json", "{}\n");
  writeFile(dir, "pyproject.toml", '[project]\nname = "x"\n');
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^detected profiles: php python$/m);
  assert.doesNotMatch(r.out, /suggested profiles:/);
  assert.equal(cfgProfiles(dir), "[generic, php, python]");
  assert.ok(has(dir, ".ai/profiles/php/profile.yaml"));
  assert.ok(has(dir, ".ai/profiles/python/profile.yaml"));

  // laravel's own detect glob (artisan) matches and nothing matches php's: php, which laravel extends, is installed unlisted.
  const laravel = plainRepo(t);
  writeFile(laravel, "artisan", "");
  const l = await initIn(laravel);
  assert.equal(l.code, 0, l.err);
  assert.match(l.out, /^detected profiles: laravel$/m);
  assert.doesNotMatch(l.out, /suggested profiles:/);
  assert.equal(cfgProfiles(laravel), "[generic, laravel]");
  assert.ok(has(laravel, ".ai/profiles/laravel/profile.yaml"));
  assert.ok(has(laravel, ".ai/profiles/php/profile.yaml"));
});

test("a first init that detects nothing is generic and silent about it", async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /detected profiles:/);
  assert.equal(cfgProfiles(dir), "[generic]");
});

test("dependency directories and jig's own installed scripts are not the project's stack", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "node_modules/pkg/build.sh", "#!/bin/sh\n");
  writeFile(dir, "vendor/bin/tool.sh", "#!/bin/sh\n");
  const first = await initIn(dir);
  assert.equal(first.code, 0, first.err);
  assert.equal(cfgProfiles(dir), "[generic]");
  // The scripts jig installed under .ai/ are there now, and detect nothing either.
  const again = await initIn(dir);
  assert.doesNotMatch(again.out, /suggested profiles: shell/);
});

test("an explicit --profiles is a choice: detection only suggests, and a selection that covers it suggests nothing", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "composer.json", "{}\n");
  const r = await initIn(dir, ["--profiles", "generic"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^suggested profiles: php \(run again with --profiles php or edit \.ai\/config\.yaml\)$/m);
  assert.doesNotMatch(r.out, /detected profiles:/);
  assert.equal(cfgProfiles(dir), "[generic]");
  assert.ok(!has(dir, ".ai/profiles/php"));

  const covered = plainRepo(t);
  writeFile(covered, "composer.json", "{}\n");
  const c = await initIn(covered, ["--profiles", "php"]);
  assert.equal(c.code, 0, c.err);
  assert.doesNotMatch(c.out, /suggested profiles:/);
  assert.ok(has(covered, ".ai/profiles/php/profile.yaml"));
});

test("a config that exists is a choice too: a re-run never adds to it, it suggests", async (t) => {
  const dir = await installedProject(t);
  writeFile(dir, "composer.json", "{}\n");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^suggested profiles: php/m);
  assert.doesNotMatch(r.out, /detected profiles:/);
  assert.equal(cfgProfiles(dir), "[generic]");
});

test("git.base_branch on a first init: an unborn HEAD names its branch, main and master are told apart, origin/HEAD outranks both", async (t) => {
  for (const branch of ["master", "trunk"]) {
    const dir = unbornRepo(t, branch);
    const r = await initIn(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(cfgBaseBranch(dir), branch, `an unborn ${branch}`);
  }

  const main = plainRepo(t);
  assert.equal((await initIn(main)).code, 0);
  assert.equal(cfgBaseBranch(main), "main");

  const master = plainRepo(t);
  git(master, "branch", "-m", "main", "master");
  assert.equal((await initIn(master)).code, 0);
  assert.equal(cfgBaseBranch(master), "master");

  // origin/HEAD is the one signal that names what the remote calls its default branch.
  const origin = plainRepo(t);
  git(origin, "checkout", "-q", "-b", "develop");
  addOrigin(origin);
  git(origin, "checkout", "-q", "main");
  git(origin, "remote", "set-head", "origin", "develop");
  assert.equal((await initIn(origin)).code, 0);
  assert.equal(cfgBaseBranch(origin), "develop");
});

test("a re-run keeps the base branch the config declares, even when the branches would now suggest another", async (t) => {
  const dir = await installedProject(t);
  writeFile(dir, ".ai/config.yaml", "profiles: [generic]\nadapters: [claude, codex]\ngit.base_branch: custom-base\n");
  git(dir, "checkout", "-q", "-b", "master");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(cfgBaseBranch(dir), "custom-base");
});

test("a re-run installs the profiles the config lists, and leaves the config as it is", async (t) => {
  const dir = await installedProject(t);
  assert.ok(!has(dir, ".ai/profiles/shell"));
  writeFile(dir, ".ai/config.yaml", "profiles: [generic, shell]\nadapters: [claude, codex]\n");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(has(dir, ".ai/profiles/shell/profile.yaml"));
  assert.equal(cfgProfiles(dir), "[generic, shell]");
});

test("an explicit --profiles or --adapters that disagrees with the config rewrites that line", async (t) => {
  const dir = await installedProject(t);
  const p = await initIn(dir, ["--profiles", "generic,shell"]);
  assert.equal(p.code, 0, p.err);
  assert.ok(has(dir, ".ai/profiles/shell/profile.yaml"));
  assert.equal(cfgProfiles(dir), "[generic, shell]");

  const narrow = plainRepo(t);
  assert.equal((await initIn(narrow, ["--adapters", "claude"])).code, 0);
  assert.ok(!has(narrow, ".codex"));
  const a = await initIn(narrow, ["--adapters", "claude,codex"]);
  assert.equal(a.code, 0, a.err);
  assert.ok(has(narrow, ".codex/skills/jig-init/SKILL.md"));
  assert.equal(cfgAdapters(narrow), "[claude, codex]");
});

test("--adapters and --profiles without a value are refused, and a profile that is nowhere is refused naming the source", async (t) => {
  const dir = plainRepo(t);
  for (const flag of ["--adapters", "--profiles"]) {
    const r = await initIn(dir, [flag]);
    assert.equal(r.code, 1, flag);
    assert.match(both(r), /requires a value/, flag);
  }
  const unknown = await initIn(dir, ["--profiles", "does-not-exist"]);
  assert.equal(unknown.code, 1);
  assert.match(both(unknown), /not found in source/);
  const ghost = await initIn(dir, ["--profiles", "generic,ghost"]);
  assert.equal(ghost.code, 1);
  assert.match(both(ghost), /profile 'ghost' not found in source/);
  assert.ok(!has(dir, ".ai/manifest"));
});

test("a path out of .ai/ in a profile or adapter name is refused, from a flag and from the config of a re-run, and nothing is copied", async (t) => {
  for (const name of ["..", "../x"]) {
    const dir = plainRepo(t);
    const r = await initIn(dir, ["--profiles", name]);
    assert.equal(r.code, 1, name);
    assert.match(both(r), /invalid profile name/);
    assert.ok(!has(dir, ".ai/docs") && !has(dir, ".ai/tests") && !has(dir, ".ai/config.yaml"), name);
  }
  const adapters = plainRepo(t);
  const a = await initIn(adapters, ["--adapters", ".."]);
  assert.equal(a.code, 1);
  assert.match(both(a), /invalid adapter name/);

  // The same names reached through .ai/config.yaml on a flag-less re-run.
  const dir = await installedProject(t);
  writeFile(dir, ".ai/config.yaml", "profiles: [.., generic]\nadapters: [claude, codex]\n");
  const r = await initIn(dir);
  assert.equal(r.code, 1);
  assert.match(both(r), /invalid profile name/);
  assert.ok(!has(dir, ".ai/docs") && !has(dir, ".ai/tests"));
});

test("a first init writes only the top layer of what it detects, and installs its base all the same", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "zb.txt", "");
  writeFile(dir, "zt.txt", "");
  const r = await initIn(dir, [], initStackSource());
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^detected profiles: ztop$/m);
  assert.doesNotMatch(r.out, /suggested profiles:/);
  assert.equal(cfgProfiles(dir), "[generic, ztop]");
  assert.ok(has(dir, ".ai/profiles/ztop/profile.yaml"));
  assert.ok(has(dir, ".ai/profiles/zbase/verify.sh"));
});

test("a re-run with a profile layer of the project's own does not look for it in the source, and what the layer reaches is not suggested", async (t) => {
  const dir = plainRepo(t);
  const src = initStackSource();
  assert.equal((await initIn(dir, ["--profiles", "generic"], src)).code, 0);
  writeFile(dir, ".ai/profiles/mine/profile.yaml", "name: mine\nextends: zbase\n");
  writeFile(dir, ".ai/config.yaml", "profiles: [generic, mine]\nadapters: [claude, codex]\n");

  const r = await initIn(dir, [], src);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(both(r), /not found in source/);
  assert.ok(has(dir, ".ai/profiles/zbase/verify.sh"));
  assert.match(read(dir, ".ai/profiles/mine/profile.yaml"), /extends: zbase/);

  // zb.txt matches the base the layer extends: the layer covers it, so nothing is suggested.
  writeFile(dir, "zb.txt", "");
  const covered = await initIn(dir, [], src);
  assert.equal(covered.code, 0, covered.err);
  assert.doesNotMatch(covered.out, /suggested profiles:/);

  // Without the layer, the base it would have brought is the suggestion.
  writeFile(dir, ".ai/config.yaml", "profiles: [generic]\nadapters: [claude, codex]\n");
  const without = await initIn(dir, [], src);
  assert.equal(without.code, 0, without.err);
  assert.match(without.out, /^suggested profiles: zbase/m);
});

test("a layer whose base is in neither the source nor the project is refused, naming the base", async (t) => {
  const dir = await installedProject(t);
  writeFile(dir, ".ai/profiles/mine/profile.yaml", "name: mine\nextends: ghost\n");
  writeFile(dir, ".ai/config.yaml", "profiles: [generic, mine]\nadapters: [claude, codex]\n");
  const r = await initIn(dir);
  assert.equal(r.code, 1);
  assert.match(both(r), /mine: extends 'ghost'/);
  assert.equal(keyValue(dir, ".ai/config.yaml", "profiles"), "[generic, mine]");
});
});
