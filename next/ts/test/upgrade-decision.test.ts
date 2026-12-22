// `jig upgrade` in copy mode, the decision table and what it places (core/install/upgrade.ts): replace, keep-modified, install,
// keep-conflict, delete, keep-orphaned-modified and keep-outside; the recorded source and version; the paths a manifest
// holds that the framework may not delete; a profile activated after the install; the names in `.ai/config.yaml` that could
// leave `.ai/`; the knowledge, spec and instructions templates; and the shared-skill references an older install lacks.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); the rules are domains/install's decision table (ADR-0003),
// adr-20260922-upgrade-records-the-source-it-installed-from and adr-20260930-an-upgrade-is-a-unit-of-work.
// Every source here declares the running code's version (see upgrade-project-helpers.ts), so the running code does the work.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { setConfig } from "./config-helpers.ts";
import {
  RUNNING,
  both,
  branchOf,
  copySource,
  exists,
  git,
  installFrom,
  installedProject,
  jig,
  manifestVersion,
  plainRepo,
  read,
  rerelease,
  sharedSource,
  sourceV2,
  unitProject,
  upgrade,
  writeFile,
} from "./upgrade-project-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

const lineOf = (out: string, re: RegExp): boolean => out.split("\n").some((l) => re.test(l));
const manifestLines = (dir: string, rel: string): number => read(dir, ".ai/manifest").split("\n").filter((l) => l.endsWith(` ${rel}`)).length;

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-decision", SIDE_BY_SIDE, () => {
test("a dry run names what a source would replace and install, and changes nothing", async (t) => {
  const dir = await installedProject(t);
  const before = read(dir, ".ai/manifest");
  const r = await upgrade(dir, ["--from", sourceV2(), "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^replace \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(r.out, /^install \.codex\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.equal(read(dir, ".ai/manifest"), before);
  assert.equal(exists(dir, ".codex/skills/jig-newthing"), false);
  assert.doesNotMatch(read(dir, ".ai/templates/spec/spec.md"), /v2 marker/);
});

test("one run takes every row of the decision table, and a repeat of it has nothing to say", async (t) => {
  const dir = await installedProject(t);
  const src = copySource(t, sourceV2());
  // keep-modified: a local edit to a file the source did not change. keep-orphaned-modified: one to a file the source dropped.
  fs.appendFileSync(path.join(dir, ".ai/scripts/jig-notify-hook"), "\n# local edit\n");
  fs.appendFileSync(path.join(dir, ".ai/templates/scheduler/cron.txt"), "\n# local edit\n");
  fs.rmSync(path.join(src, "templates/scheduler/cron.txt"));
  // delete: an unmodified file the source dropped.
  fs.rmSync(path.join(src, "profiles/generic/profile.yaml"));
  rerelease(src);
  // keep-conflict: a path the new skill would install, held by content that is not the source's and not in the manifest.
  writeFile(dir, ".claude/skills/jig-newthing/SKILL.md", "pre-existing, not from jig\n");

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^replace \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(r.out, /^keep-modified \.ai\/scripts\/jig-notify-hook$/m);
  assert.match(r.out, /^keep-orphaned-modified \.ai\/templates\/scheduler\/cron\.txt$/m);
  assert.match(r.out, /^delete \.ai\/profiles\/generic\/profile\.yaml$/m);
  assert.match(r.out, /^keep-conflict \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.match(r.out, /^install \.codex\/skills\/jig-newthing\/SKILL\.md$/m);
  // A file the source did not change is not reported.
  assert.doesNotMatch(r.out, /^replace \.ai\/scripts\/jig$/m);

  assert.match(read(dir, ".ai/templates/spec/spec.md"), /v2 marker/);
  assert.match(read(dir, ".ai/scripts/jig-notify-hook"), /local edit/);
  assert.match(read(dir, ".ai/templates/scheduler/cron.txt"), /local edit/);
  assert.equal(exists(dir, ".ai/profiles/generic/profile.yaml"), false);
  assert.equal(read(dir, ".claude/skills/jig-newthing/SKILL.md"), "pre-existing, not from jig\n");
  assert.match(read(dir, ".codex/skills/jig-newthing/SKILL.md"), /\$jig-newthing/);
  assert.equal(manifestVersion(dir), RUNNING);
  assert.equal(manifestLines(dir, ".claude/skills/jig-newthing/SKILL.md"), 0);
  assert.equal(manifestLines(dir, ".codex/skills/jig-newthing/SKILL.md"), 1);
  assert.equal(manifestLines(dir, ".ai/profiles/generic/profile.yaml"), 0);

  // Re-running against the same source is a no-op from here (the branch the first run made is its own, and carried on).
  const manifest = read(dir, ".ai/manifest");
  const again = await upgrade(dir, ["--from", src]);
  assert.equal(again.code, 0, again.err);
  assert.equal(lineOf(again.out, /^(replace|install|delete) /), false, again.out);
  assert.equal(read(dir, ".ai/manifest"), manifest);
});

test("when nothing was placed the manifest keeps its source and version, and the run names how to move the project", async (t) => {
  const dir = await installedProject(t);
  const src = sourceV2();
  const before = read(dir, ".ai/manifest");
  // Every path the source would place is locally modified or occupied, so the table ends in keep-modified and keep-conflict only.
  fs.appendFileSync(path.join(dir, ".ai/templates/spec/spec.md"), "\n# local edit\n");
  writeFile(dir, ".claude/skills/jig-newthing/SKILL.md", "mine\n");
  writeFile(dir, ".codex/skills/jig-newthing/SKILL.md", "mine\n");

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /0 placed/);
  assert.match(r.out, /manifest unchanged/);
  assert.match(r.out, new RegExp(`jig init --from ${paths.fromOs(src).replace(/[.\\/]/g, "\\$&")}`));
  assert.doesNotMatch(r.out, /jig init --link/);
  assert.equal(read(dir, ".ai/manifest"), before);
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${paths.fromOs(sharedSource()).replace(/[.\\/]/g, "\\$&")}$`, "m"));
});

test("an upgrade that places files from another checkout records it as the project's source", async (t) => {
  const dir = await installedProject(t);
  const src = sourceV2();
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /manifest updated/);
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${paths.fromOs(src).replace(/[.\\/]/g, "\\$&")}$`, "m"));
  assert.equal(manifestVersion(dir), RUNNING);
});

test("a replaced framework script is a new file, never the one a running shell is reading", async (t) => {
  const dir = await installedProject(t);
  const src = copySource(t);
  fs.appendFileSync(path.join(src, "scripts/jig"), "\nprintf 'TAIL-EXECUTED\\n'\nexit 42\n");
  rerelease(src);
  const file = path.join(dir, ".ai/scripts/jig");
  const inode = fs.statSync(file).ino;

  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^replace \.ai\/scripts\/jig$/m);
  assert.doesNotMatch(both(r), /TAIL-EXECUTED/);
  assert.match(fs.readFileSync(file, "utf8"), /TAIL-EXECUTED/);
  // `place` copies beside the destination and renames over it: the old inode, which a shell may be executing, is not rewritten.
  assert.notEqual(fs.statSync(file).ino, inode);
});

test("a file the framework installed under an adapter's skills directory is deleted once the source drops it", async (t) => {
  const src = copySource(t);
  writeFile(src, "skills/jig-orphantest/SKILL.md", "---\nname: jig-orphantest\ndescription: fixture skill removed again in the next source\n---\n# jig-orphantest\n");
  rerelease(src);
  const dir = await installFrom(t, src);
  assert.equal(exists(dir, ".claude/skills/jig-orphantest/SKILL.md"), true);

  fs.rmSync(path.join(src, "skills/jig-orphantest"), { recursive: true });
  rerelease(src);
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^delete \.claude\/skills\/jig-orphantest\/SKILL\.md$/m);
  assert.equal(exists(dir, ".claude/skills/jig-orphantest/SKILL.md"), false);
});

test("a manifest entry outside .ai/ and the adapters' directories, or with a `..`, is kept and reported keep-outside", async (t) => {
  const dir = await installedProject(t);
  writeFile(dir, "docs/x.md", "not framework-owned\n");
  const hash = git(dir, "hash-object", "docs/x.md").trim();
  // The `..` path is named after this test's own directory, so no file another process left in the shared temporary
  // directory can stand at it.
  const outside = `../${path.basename(dir)}-outside`;
  fs.appendFileSync(path.join(dir, ".ai/manifest"), `${hash} docs/x.md\n0000000000000000000000000000000000000000 ${outside}\n`);

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^keep-outside docs\/x\.md$/m);
  assert.ok(r.out.split("\n").includes(`keep-outside ${outside}`), r.out);
  assert.ok(!r.out.split("\n").some((l) => l === "delete docs/x.md" || l === `delete ${outside}`), r.out);
  assert.equal(read(dir, "docs/x.md"), "not framework-owned\n");
  // A line the framework did not write stays in the manifest as it was, whatever the path.
  assert.match(read(dir, ".ai/manifest"), /docs\/x\.md/);
  assert.ok(read(dir, ".ai/manifest").split("\n").some((l) => l.endsWith(` ${outside}`)));
});

test("a profile activated after the install is installed by the next upgrade, with the hash of the source's file", async (t) => {
  const dir = await installFrom(t, sharedSource(), "--profiles", "generic");
  assert.equal(exists(dir, ".ai/profiles/shell"), false);
  setConfig(dir, "profiles", "[generic, shell]");

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/profiles\/shell\/profile\.yaml$/m);
  assert.equal(exists(dir, ".ai/profiles/shell/profile.yaml"), true);
  const want = git(sharedSource(), "hash-object", "profiles/shell/profile.yaml").trim();
  const got = /^(.*) \.ai\/profiles\/shell\/profile\.yaml$/m.exec(read(dir, ".ai/manifest"))?.[1];
  assert.equal(got, want);
});

test("a profile or adapter name in .ai/config.yaml that could leave .ai/ is refused before anything is written", async (t) => {
  const dir = await installFrom(t, sharedSource(), "--profiles", "generic");
  setConfig(dir, "profiles", "[.., generic]");
  const profile = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(profile.code, 1);
  assert.match(both(profile), /invalid profile name/);
  assert.equal(exists(dir, ".ai/docs"), false);
  assert.equal(exists(dir, ".ai/tests"), false);

  setConfig(dir, "profiles", "[generic]");
  setConfig(dir, "adapters", "[.., claude]");
  const adapter = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(adapter.code, 1);
  assert.match(both(adapter), /invalid adapter name/);
});

test("a changed knowledge template is replaced", async (t) => {
  const dir = await installedProject(t);
  const src = copySource(t);
  fs.appendFileSync(path.join(src, "templates/knowledge/feature.md"), "\n<!-- v2 template marker -->\n");
  rerelease(src);
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^replace \.ai\/templates\/knowledge\/feature\.md$/m);
  assert.match(read(dir, ".ai/templates/knowledge/feature.md"), /v2 template marker/);
});

/** An install that predates the spec templates: the copy and its manifest lines are gone, as a frozen older install would be. */
async function withoutSpecTemplates(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await unitProject(t);
  fs.rmSync(path.join(dir, ".ai/templates/spec"), { recursive: true });
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.includes(".ai/templates/spec/")).join("\n"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "an install from before the spec templates");
  return dir;
}

test("a dry run reports the spec templates an older install lacks as pending, and places none", async (t) => {
  const dir = await withoutSpecTemplates(t);
  const r = await upgrade(dir, ["--from", sharedSource(), "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(r.out, /^install \.ai\/templates\/spec\/roadmap\.md$/m);
  assert.equal(exists(dir, ".ai/templates/spec/spec.md"), false);
});

test("a real run installs the spec templates an older install lacks, and `spec new` finds them once the upgrade is merged", async (t) => {
  const dir = await withoutSpecTemplates(t);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(r.out, /^install \.ai\/templates\/spec\/roadmap\.md$/m);
  assert.equal(exists(dir, ".ai/templates/spec/spec.md"), true);
  assert.equal(exists(dir, ".ai/templates/spec/roadmap.md"), true);
  assert.match(read(dir, ".ai/manifest"), /\.ai\/templates\/spec\/spec\.md/);
  assert.match(read(dir, ".ai/manifest"), /\.ai\/templates\/spec\/roadmap\.md/);

  // An upgrade is a unit of work: it left this checkout on its own branch with the change staged. Commit and merge it back,
  // the way its own `next` line says, so main is clean again; then `spec new` finds the reinstalled template.
  const branch = branchOf(dir);
  assert.match(branch, /^jig\/upgrade-/);
  git(dir, "commit", "-q", "-F", ".ai/runtime/upgrade/message");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", branch);
  assert.equal((await jig(dir, ["spec", "new", "idea-x"])).code, 0);
});

test("the instructions template an older install lacks is installed", async (t) => {
  const dir = await installedProject(t);
  fs.rmSync(path.join(dir, ".ai/templates/AGENTS.md"));
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.endsWith(" .ai/templates/AGENTS.md")).join("\n"));

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/templates\/AGENTS\.md$/m);
  assert.equal(exists(dir, ".ai/templates/AGENTS.md"), true);
});

test("the package.json that makes the launcher CommonJS, which an older install lacks, is installed", async (t) => {
  const dir = await installedProject(t);
  fs.rmSync(path.join(dir, ".ai/scripts/package.json"));
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.endsWith(" .ai/scripts/package.json")).join("\n"));

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^install \.ai\/scripts\/package\.json$/m);
  assert.equal(read(dir, ".ai/scripts/package.json"), '{ "type": "commonjs" }\n');
});

const REFERENCES = [
  "skills/jig-task/references/requirements-and-planning.md",
  "skills/jig-task/references/handoff.md",
  "skills/jig-task/references/ui-states.md",
  "skills/jig-task/references/show-the-document.md",
  "skills/jig-analyze/references/ambiguity.md",
  "skills/jig-review/references/change-scope.md",
];

test("an upgrade adds the shared references an older install lacks, in both adapters, and keeps a skill a person edited", async (t) => {
  const old = copySource(t);
  for (const f of REFERENCES) fs.rmSync(path.join(old, f));
  rerelease(old);
  const dir = await installFrom(t, old);
  for (const runtime of [".claude", ".codex"]) assert.equal(exists(dir, `${runtime}/${REFERENCES[2]}`), false);
  fs.appendFileSync(path.join(dir, ".codex/skills/jig-review/SKILL.md"), "User-owned review instruction\n");

  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 0, r.err);
  for (const runtime of [".claude", ".codex"]) {
    for (const f of REFERENCES) assert.equal(exists(dir, `${runtime}/${f}`), true, `${runtime}/${f}`);
    // The links a skill reads its neighbours' references through.
    assert.equal(exists(dir, `${runtime}/skills/jig-accept/../jig-task/references/show-the-document.md`), true);
    assert.equal(exists(dir, `${runtime}/skills/jig-review/../jig-task/references/ui-states.md`), true);
    assert.equal(exists(dir, `${runtime}/skills/jig-implement/../jig-review/references/change-scope.md`), true);
  }
  assert.match(read(dir, ".codex/skills/jig-review/SKILL.md"), /User-owned review instruction/);
  assert.match(read(dir, ".ai/manifest"), /\.codex\/skills\/jig-task\/references\/ui-states\.md/);
});

test("a project that is not initialised is refused, naming it", async (t) => {
  const dir = plainRepo(t);
  const r = await upgrade(dir, ["--from", sharedSource()]);
  assert.equal(r.code, 1);
  assert.match(both(r), /not initialised/);
});
});
