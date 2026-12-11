// `jig status`, the framework versions (task bash-tests-to-ts-5, block ST1): the project's against the machine-wide jig's, which `status`
// reads from its version file and never runs; the hints that follow; what `status --json` offers a program that lists projects; the hint and
// the page's card for a newer release housekeeping recorded; and the pending count of what an upgrade would install. Moved from
// tests/status.t.sh at v0.51.2: the test_status_framework_versions_* scenarios, test_status_json_*, test_status_new_release_hint_*,
// test_status_no_new_release_hint_*, test_status_html_shows_*, and the three test_status_*pending* ones (two of them live tests).

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { exists } from "./fixture-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import {
  asInstalled,
  frameworkSource,
  installFrom,
  installed,
  onPath,
  projectVersion,
  releaseSource,
  report,
  reportLines,
  stubGlobal,
  status,
  unreleaseStub,
} from "./status-head-helpers.ts";
import { git, ok, readFile, writeFile } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

const has = (out: string, line: string): void => assert.ok(reportLines(out).includes(line), `no line ${JSON.stringify(line)} in:\n${out}`);
const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const NO_HINT = "hint: ";

/** `_st_upgrade_item`: `status --json` with a global jig of that version on PATH; its data, and the upgrade-available item or undefined. */
async function upgradeItem(dir: string, t: { after(fn: () => void): void }, version: string, unreleased = false): Promise<{ out: string; item: Record<string, unknown> | undefined }> {
  const g = stubGlobal(t, `JIG_VERSION="${version}"`);
  if (unreleased) unreleaseStub(g.root);
  const r = await status(dir, ["--json"], onPath(g.path));
  assert.equal(r.code, 0, r.err);
  const data = JSON.parse(r.out) as { data: { attention: Array<Record<string, unknown>> } };
  return { out: r.out, item: data.data.attention.find((i) => i["kind"] === "upgrade-available") };
}

test("a global jig of the project's version is current, a newer one is a mismatch with its hint, an older one sends the machine to self-update; the global jig is read, never run", async (t) => {
  const dir = await installed(t);
  const version = projectVersion(dir);
  let g = stubGlobal(t, `JIG_VERSION="${version}"`);
  let out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version} global=${version} current`);
  lacks(out, NO_HINT);
  // Read, never run: a hanging global checkout must not be able to hang status.
  assert.ok(!exists(g.root, "executed"), "status executed the global jig");

  g = stubGlobal(t, 'JIG_VERSION="9.0.0"');
  out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version} global=9.0.0 mismatch`);
  has(out, "hint: the global framework is newer; run `jig upgrade --dry-run`");

  g = stubGlobal(t, 'JIG_VERSION="0.0.1"');
  out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version} global=0.0.1 mismatch`);
  has(out, "hint: the project is newer than the global framework; run `jig self-update`");
});

test("a global checkout that is no release is the development channel: a version that is no number, code past its tag, and a checkout without git", async (t) => {
  const dir = await installed(t);
  const version = projectVersion(dir);

  // A declared version that is no release number is unreleased code whatever its tag: named by its build, with no direction.
  let g = stubGlobal(t, 'JIG_VERSION="dev"');
  let out = await report(dir, onPath(g.path));
  hasPart(out, `framework versions: project=${version} global=dev+`);
  hasPart(out, " mismatch");
  hasPart(out, "hint: the global jig is on the development channel");

  // A checkout one commit past its tag declares a released number and holds code no release has: "the same number" is not "current".
  g = stubGlobal(t, `JIG_VERSION="${version}"`);
  unreleaseStub(g.root);
  const sha = git(g.root, "rev-parse", "--short=7", "HEAD").trim();
  out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version} global=${version}+${sha} mismatch`);
  hasPart(out, "hint: the global jig is on the development channel");
  hasPart(out, "copy-mode projects take releases only");
  assert.ok(!exists(g.root, "executed"), "status executed the global jig");

  g = stubGlobal(t, `JIG_VERSION="${version}"`);
  fs.rmSync(path.join(g.root, ".git"), { recursive: true, force: true });
  out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version} global=${version}+unknown mismatch`);
  hasPart(out, "hint: the global jig is on the development channel (not a git checkout)");
});

test("a project that took unreleased code says so, and is measured by the release number it was built on", async (t) => {
  const dir = await installed(t);
  const version = projectVersion(dir);
  const manifest = path.join(dir, ".ai", "manifest");
  fs.writeFileSync(manifest, readFile(dir, ".ai/manifest").replace(/^jig\.version: .*$/m, `jig.version: ${version}+abc1234`));
  const g = stubGlobal(t, `JIG_VERSION="${version}"`);
  const out = await report(dir, onPath(g.path));
  has(out, `framework versions: project=${version}+abc1234 global=${version} mismatch`);
  hasPart(out, `hint: this project carries unreleased Jig (${version}+abc1234)`);
  lacks(out, "development channel");

  // The release it can upgrade to is measured from that number.
  const { out: json, item } = await upgradeItem(dir, t, "9.0.0");
  assert.ok(json.includes(`"versions":{"from":"${version}","to":"9.0.0"}`), json);
  assert.equal(item?.["detail"], `this project runs ${version}; this machine has 9.0.0`);
});

test("status --json names a project behind this machine's jig with both versions, and only an older project: not an up-to-date, a newer, a non-release or an unreleased global", async (t) => {
  const dir = await installed(t);
  const version = projectVersion(dir);
  const { out, item } = await upgradeItem(dir, t, "9.0.0");
  assert.deepEqual(item?.["subject"], { type: "project", id: null });
  assert.equal(item?.["detail"], `this project runs ${version}; this machine has 9.0.0`);
  assert.equal(item?.["todo"], "jig upgrade");
  assert.ok(out.includes(`"versions":{"from":"${version}","to":"9.0.0"}`), out);

  assert.equal((await upgradeItem(dir, t, version)).item, undefined, "an up-to-date project was told to upgrade");
  assert.equal((await upgradeItem(dir, t, "0.0.1")).item, undefined, "a project newer than this machine was told to upgrade");
  assert.equal((await upgradeItem(dir, t, "dev")).item, undefined, "a non-release global named a direction");
  // A release the project could upgrade to is a release; unreleased code is not something to offer.
  const past = await upgradeItem(dir, t, "9.0.0", true);
  assert.ok(!past.out.includes('"kind":"upgrade-available"'), past.out);
});

test("no global jig, one that is no framework checkout, two declared versions and a malformed version file are all global=unavailable, with no hint", async (t) => {
  const dir = await installed(t);
  const version = projectVersion(dir);
  const line = `framework versions: project=${version} global=unavailable`;

  let out = await report(dir);
  has(out, line);
  lacks(out, NO_HINT);

  // A `jig` that is not a framework checkout's dispatcher.
  const plain = tmpDir(t);
  writeFile(plain, "jig", "#!/bin/sh\n[ \"$1\" = version ] && printf 'jig 9.9.9\\n'\n");
  fs.chmodSync(path.join(plain, "jig"), 0o755);
  out = await report(dir, onPath(plain));
  has(out, line);
  lacks(out, NO_HINT);

  // Two declarations are not one version: exactly one `JIG_VERSION="<version>"` line is accepted.
  out = await report(dir, onPath(stubGlobal(t, `JIG_VERSION="${version}"\nJIG_VERSION="9.9.9"`).path));
  has(out, line);
  lacks(out, NO_HINT);

  // Unquoted: not the shape version.sh declares, so it is not read as a version.
  out = await report(dir, onPath(stubGlobal(t, "JIG_VERSION=9.9.9").path));
  has(out, line);
  lacks(out, NO_HINT);
});

test("in link mode the global jig can be the very checkout the project links against, which is current", noSymlinks, async (t) => {
  const src = frameworkSource(t);
  const dir = await installFrom(t, src, "--link");
  const version = projectVersion(dir);
  const bin = tmpDir(t);
  fs.symlinkSync(path.join(src, "scripts", "jig"), path.join(bin, "jig"));
  const out = await report(dir, onPath(bin));
  has(out, `framework versions: project=${version} global=${version} current`);
});

test("the mismatch guidance is diagnostic: a status that names it changes nothing in the project", async (t) => {
  const dir = await installed(t);
  const hashes = (): string => {
    const h = crypto.createHash("sha1");
    h.update(git(dir, "status", "--porcelain"));
    const walk = (rel: string): void => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const r = `${rel}/${e.name}`;
        // The two records a checkout keeps about itself: every jig run rewrites them and they say nothing about the project.
        if (r === ".ai/runtime/checkout" || r.startsWith(".ai/runtime/working/")) continue;
        if (e.isDirectory()) walk(r);
        else h.update(`${r}\0`).update(fs.readFileSync(path.join(dir, r)));
      }
    };
    walk(".ai");
    return h.digest("hex");
  };
  const g = stubGlobal(t, 'JIG_VERSION="9.0.0"');
  const before = hashes();
  const out = await report(dir, onPath(g.path));
  hasPart(out, "mismatch");
  assert.equal(hashes(), before, "jig status must not mutate the project");
});

test("a newer release housekeeping recorded is a hint, and a card on the page, only while it is newer than the global jig", async (t) => {
  const recorded = "latest=0.2.0\nchecked_at=2026-09-30T00:00:00Z\n";
  const dir = await installed(t);
  const old = stubGlobal(t, 'JIG_VERSION="0.1.0"');

  // No file: nothing.
  lacks(await report(dir, onPath(old.path)), "is out");
  writeFile(dir, ".ai/runtime/latest-release", recorded);
  has(await report(dir, onPath(old.path)), "hint: jig v0.2.0 is out; run `jig self-update`, then `jig upgrade`");

  // The page carries it as a card that needs the person.
  const html = await status(dir, ["--html"], onPath(old.path));
  assert.equal(html.code, 0, html.err);
  const needs = needsSection(readFile(dir, ".ai/runtime/status.html"));
  hasPart(needs, "jig v0.2.0 is out");
  hasPart(needs, "jig self-update, then jig upgrade");

  // A check that failed records no version.
  writeFile(dir, ".ai/runtime/latest-release", "failed\nchecked_at=2026-09-30T00:00:00Z\n");
  lacks(await report(dir, onPath(old.path)), "is out");

  // The global jig already has it: no hint, no card.
  const current = stubGlobal(t, 'JIG_VERSION="0.2.0"');
  writeFile(dir, ".ai/runtime/latest-release", recorded);
  lacks(await report(dir, onPath(current.path)), "is out");
  const page = await status(dir, ["--html"], onPath(current.path));
  assert.equal(page.code, 0, page.err);
  lacks(needsSection(readFile(dir, ".ai/runtime/status.html")), "is out");
});

/** `status_page_section <page> needs`: the page's "needs you" section. */
function needsSection(page: string): string {
  const m = /<section[^>]*id="needs"[^>]*>[\s\S]*?<\/section>/.exec(page);
  assert.ok(m !== null, `the page has no needs section:\n${page.slice(0, 2000)}`);
  return m[0];
}

test("pending counts what an upgrade would install: nothing, then one per default adapter once a skill is added to the source, then nothing after the upgrade", async (t) => {
  const src = frameworkSource(t);
  const dir = await installFrom(t, src);
  let out = await report(dir, asInstalled(dir));
  hasPart(out, "drift: 0 modified, 0 missing, 0 pending");

  writeFile(src, "skills/jig-newthing/SKILL.md", "---\nname: jig-newthing\ndescription: fixture skill added to the source after init\n---\n# jig-newthing\nRun `/jig-newthing` to do the thing.\n");
  // Released again: a source with local changes is no release.
  releaseSource(src);
  // Two pending items: one per default adapter (claude, codex), each with its own installed copy of the skill.
  out = await report(dir, asInstalled(dir));
  hasPart(out, "drift: 0 modified, 0 missing, 2 pending");

  await ok(dir, ["upgrade"], asInstalled(dir));
  out = await report(dir, asInstalled(dir));
  hasPart(out, "drift: 0 modified, 0 missing, 0 pending");
});

test("in link mode a skill added to the source is pending too, though the manifest carries no path lines to drift against", noSymlinks, async (t) => {
  const src = frameworkSource(t);
  const dir = await installFrom(t, src, "--link");
  hasPart(await report(dir, asInstalled(dir)), "drift: 0 modified, 0 missing, 0 pending");
  writeFile(src, "skills/jig-newthing/SKILL.md", "---\nname: jig-newthing\ndescription: fixture skill added to the source after init (link mode)\n---\n# jig-newthing\nRun `/jig-newthing` to do the thing.\n");
  hasPart(await report(dir, asInstalled(dir)), "drift: 0 modified, 0 missing, 2 pending");
  await ok(dir, ["upgrade"], asInstalled(dir));
  hasPart(await report(dir, asInstalled(dir)), "drift: 0 modified, 0 missing, 0 pending");
});

test("a copy-mode install whose source is gone from this machine has no pending count at all, rather than 0", async (t) => {
  const src = frameworkSource(t);
  const dir = await installFrom(t, src);
  fs.rmSync(src, { recursive: true, force: true });
  // No global jig either: with one, the upgrade reads from it.
  const out = await report(dir, asInstalled(dir));
  hasPart(out, "drift: 0 modified, 0 missing");
  lacks(out, "pending");
});
