// `jig upgrade` and the marked section of AGENTS.md (core/install/upgrade.ts `doSection`, core/install/section.ts): the
// same outcomes as any framework-owned path (replace, keep-modified, install) applied to the region between the markers,
// the cases a person's own AGENTS.md produces (unmarked, a removed marker, a doubled one, markers jig did not write), and
// the reconciliation of an interrupted run, whose record lives in the manifest header written at the end of the run.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260924-jig-owns-a-marked-section-of-the-instructions and
// adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import {
  RUNNING,
  both,
  installFrom,
  installedProject,
  jig,
  manifestVersion,
  plainRepo,
  read,
  sharedSource,
  sourceV2,
  sourceV2Section,
  upgrade,
  writeFile,
} from "./upgrade-project-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

const SECTION = "AGENTS.md (Jig section)";
const SENTENCE = "A brand new sentence from source-v2.";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-section", SIDE_BY_SIDE, () => {
test("a changed section is replaced, and everything outside the markers stays", async (t) => {
  const dir = await installedProject(t);
  const r = await upgrade(dir, ["--from", sourceV2Section()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^replace ${SECTION.replace(/[()]/g, "\\$&")}$`, "m"));
  assert.match(read(dir, "AGENTS.md"), new RegExp(SENTENCE.replace(/\./g, "\\.")));
  assert.match(read(dir, "AGENTS.md"), /## Working rules/);
  assert.match(read(dir, ".ai/manifest"), /^instructions\.section: /m);
});

test("a section a person edited, or whose markers they removed, is kept as it is", async (t) => {
  const dir = await installedProject(t);
  const edited = read(dir, "AGENTS.md").replace(/^## Read first$/m, "## Read first (our version)");
  assert.notEqual(edited, read(dir, "AGENTS.md"));
  fs.writeFileSync(path.join(dir, "AGENTS.md"), edited);
  const r = await upgrade(dir, ["--from", sourceV2Section()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^keep-modified AGENTS\.md \(Jig section\)$/m);
  assert.doesNotMatch(r.out, /^replace AGENTS\.md/m);
  assert.equal(read(dir, "AGENTS.md"), edited);

  // Removed on purpose stays removed, as a deleted session-hook line does.
  const other = await installedProject(t);
  const stripped = read(other, "AGENTS.md").split("\n").filter((l) => !/jig:begin|jig:end/.test(l)).join("\n");
  fs.writeFileSync(path.join(other, "AGENTS.md"), stripped);
  const dry = await upgrade(other, ["--from", sourceV2Section(), "--dry-run"]);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /^keep-modified AGENTS\.md \(Jig section\)$/m);
  assert.equal(read(other, "AGENTS.md"), stripped);
});

test("an AGENTS.md without markers is reported keep-unmarked, left as it is, and recorded nowhere", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "AGENTS.md", "# Our own rules\n\nUse tabs.\n");
  assert.equal((await jig(dir, ["init", "--from", sharedSource()])).code, 0);

  const r = await upgrade(dir, ["--from", sourceV2Section()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^keep-unmarked AGENTS\.md$/m);
  assert.equal(read(dir, "AGENTS.md"), "# Our own rules\n\nUse tabs.\n");
  assert.doesNotMatch(read(dir, ".ai/manifest"), /instructions\.section/);
});

test("a second begin marker is reported keep-malformed, and markers jig did not write keep-conflict; neither is written", async (t) => {
  const dir = await installedProject(t);
  // A second begin marker: jig cannot tell which region is its own, so it refuses rather than guesses.
  fs.appendFileSync(path.join(dir, "AGENTS.md"), "<!-- jig:begin -->\n");
  const before = read(dir, "AGENTS.md");
  const r = await upgrade(dir, ["--from", sourceV2Section(), "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^keep-malformed AGENTS\.md \(Jig section\)$/m);
  assert.equal(read(dir, "AGENTS.md"), before);

  // Markers that appear after init recorded nothing: jig never wrote them, so it does not adopt them.
  const own = plainRepo(t);
  writeFile(own, "AGENTS.md", "# Our own rules\n");
  assert.equal((await jig(own, ["init", "--from", sharedSource()])).code, 0);
  fs.appendFileSync(path.join(own, "AGENTS.md"), "<!-- jig:begin -->\nsomething\n<!-- jig:end -->\n");
  const mine = read(own, "AGENTS.md");
  const c = await upgrade(own, ["--from", sourceV2Section(), "--dry-run"]);
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, /^keep-conflict AGENTS\.md \(Jig section\)$/m);
  assert.equal(read(own, "AGENTS.md"), mine);
});

test("a dry run names the section replacement among the pending lines and leaves the section alone; an unmarked AGENTS.md is never pending", async (t) => {
  const dir = await installedProject(t);
  const before = read(dir, "AGENTS.md");
  const r = await upgrade(dir, ["--from", sourceV2Section(), "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  // `jig status` and `jig verify` count the install, link and replace lines: the section's report reuses `replace`.
  const pending = r.out.split("\n").filter((l) => /^(install|link|replace) /.test(l));
  assert.ok(pending.includes(`replace ${SECTION}`), pending.join("\n"));
  assert.equal(read(dir, "AGENTS.md"), before);

  const own = plainRepo(t);
  writeFile(own, "AGENTS.md", "# Our own rules\n");
  assert.equal((await jig(own, ["init", "--from", sharedSource()])).code, 0);
  const unmarked = await upgrade(own, ["--from", sharedSource(), "--dry-run"]);
  assert.match(unmarked.out, /^keep-unmarked AGENTS\.md$/m);
  assert.deepEqual(unmarked.out.split("\n").filter((l) => /^(install|link|replace) /.test(l)), []);
});

test("a section an interrupted run had written is reconciled, not read as an edit, and the record then sticks", async (t) => {
  const dir = await installedProject(t);
  const src = sourceV2Section();
  const manifestBefore = read(dir, ".ai/manifest");
  const first = await upgrade(dir, ["--from", src]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^replace AGENTS\.md \(Jig section\)$/m);
  assert.match(read(dir, "AGENTS.md"), new RegExp(SENTENCE.replace(/\./g, "\\.")));

  // The manifest write is undone: the section is the source's, the record is old; what an interruption between the two leaves.
  fs.writeFileSync(path.join(dir, ".ai/manifest"), manifestBefore);
  const second = await upgrade(dir, ["--from", src]);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^already-placed AGENTS\.md \(Jig section\)$/m);
  assert.doesNotMatch(second.out, /^keep-modified AGENTS\.md/m);
  assert.match(second.out, /manifest updated/);

  const third = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.doesNotMatch(third.out, /already-placed AGENTS\.md/);
  assert.doesNotMatch(third.out, /keep-modified AGENTS\.md/);
});

test("a reconciliation alone is enough to write the manifest, and leaves the install with no drift", async (t) => {
  const dir = await installedProject(t);
  const src = sourceV2();
  const manifestBefore = read(dir, ".ai/manifest");
  const first = await upgrade(dir, ["--from", src]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^replace \.ai\/templates\/spec\/spec\.md$/m);

  // Undo only the manifest write, leaving the files of the run in place: nothing is left to place from the source.
  fs.writeFileSync(path.join(dir, ".ai/manifest"), manifestBefore);
  const second = await upgrade(dir, ["--from", src]);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /0 placed/);
  assert.match(second.out, /^already-placed \.ai\/templates\/spec\/spec\.md$/m);
  assert.match(second.out, /manifest updated/);
  assert.equal(manifestVersion(dir), RUNNING);
  assert.match(read(dir, ".ai/manifest"), new RegExp(`^jig\\.source: ${paths.fromOs(src).replace(/[.\\/]/g, "\\$&")}$`, "m"));

  const third = await upgrade(dir, ["--from", src, "--dry-run"]);
  assert.doesNotMatch(third.out, /already-placed/);
  assert.doesNotMatch(third.out, /keep-modified/);
  const status = await jig(dir, ["status"]);
  assert.match(both(status), /drift: 0 modified, 0 missing/);
});
});
