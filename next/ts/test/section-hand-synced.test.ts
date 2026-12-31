// The marked section of AGENTS.md brought level with the template by hand, while the manifest still records the older
// hash (a task that edits templates/AGENTS.md and copies the edit, in this repository's link install): `jig status` and
// `jig doctor` (sectionReportState) read it as Jig's own text and `jig upgrade` (doSection) rewrites the record. A real
// edit stays "modified" and is kept. adr-20260924-jig-owns-a-marked-section-of-the-instructions.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sectionHash, sectionReportState } from "../src/core/install/section.ts";
import { ctxFor, tmpDir } from "./helpers.ts";
import { writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { manifestText, read, upgradeRun } from "./upgrade-kit.ts";

const STALE = "0000000000000000000000000000000000000000 AGENTS.md";
const marked = (body: string): string => `# Project\n<!-- jig:begin -->\n${body}\n<!-- jig:end -->\n## Own rules\n`;

/** A project whose installed template says `now` and whose AGENTS.md says `mine`, and a source with the same template. */
function project(t: TestCtx, mine: string): { dir: string; source: string } {
  const dir = tmpDir(t);
  const source = tmpDir(t);
  writeFile(source, "templates/AGENTS.md", marked("now"));
  writeFile(dir, ".ai/templates/AGENTS.md", marked("now"));
  writeFile(dir, ".ai/manifest", manifestText("1.0.0", "link").replace("\n---\n", `\ninstructions.section: ${STALE}\n---\n`));
  writeFile(dir, "AGENTS.md", marked(mine));
  return { dir, source };
}

const state = (dir: string, source: string, recorded = STALE): Promise<string> =>
  sectionReportState(ctxFor(dir), `${dir}/AGENTS.md`, recorded, `${source}/templates/AGENTS.md`);

test("a section equal to the template is current under a stale record, and upgrade rewrites the record", async (t) => {
  const { dir, source } = project(t, "now");
  assert.equal(await state(dir, source), "current");
  assert.equal(await state(dir, source, ""), "unmarked", "a section Jig never recorded is not adopted");
  const run = upgradeRun(dir);
  await run.u.doSection(source, false);
  assert.match(run.out(), /^already-placed AGENTS\.md \(Jig section\)$/m);
  assert.equal(run.u.section.record, `${await sectionHash(ctxFor(dir), `${dir}/AGENTS.md`)} AGENTS.md`);
  assert.equal(read(dir, "AGENTS.md"), marked("now"));
});

test("a person's edit stays modified and upgrade keeps it; an emptied section is one even with no template", async (t) => {
  const { dir, source } = project(t, "my own words");
  assert.equal(await state(dir, source), "modified");
  const run = upgradeRun(dir);
  await run.u.doSection(source, false);
  assert.match(run.out(), /^keep-modified AGENTS\.md \(Jig section\)$/m);
  assert.equal(run.u.section.record, STALE);
  assert.equal(read(dir, "AGENTS.md"), marked("my own words"));

  const bare = tmpDir(t);
  writeFile(bare, "AGENTS.md", "<!-- jig:begin -->\n<!-- jig:end -->\n");
  assert.equal(await state(bare, tmpDir(t)), "modified");
});

// In copy mode the installed copy lags a newer source: upgrade judges by the source, so the report must too.
test("a section equal to the installed copy only, not the recorded source's template, is modified, as upgrade keeps it", async (t) => {
  const { dir, source } = project(t, "now");
  writeFile(source, "templates/AGENTS.md", marked("newer"));
  assert.equal(await state(dir, source), "modified");
  const run = upgradeRun(dir);
  await run.u.doSection(source, false);
  assert.match(run.out(), /^keep-modified AGENTS\.md \(Jig section\)$/m);
});
