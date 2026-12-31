// The lines of .gitignore and .gitattributes a project lacks, as `jig upgrade` tells them (core/install/upgrade.ts
// `manualSteps`, the note after a real run; convention-test-layers, layer 2): in the text, the manual steps and the commit
// message, in link mode in the text only, never by changing either file, and not in the dry run `status` and `verify` count.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Upgrade } from "../src/core/install/upgrade.ts";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, exists, manifestText, merging, read, runCtx, tiny, touchTree, upgradeRun } from "./upgrade-kit.ts";
import { copyFramework, git, writeBundlePlaceholder, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const ATTRIBUTES = [".ai/manifest", ".ai/scripts/**", ".ai/profiles/**", ".ai/templates/**", ".claude/skills/**", ".codex/skills/**"];
const KEEP = "To keep a line out, leave it commented (`# <line>`); the upgrade then stops naming it.";
const STEPS = [
  `- Add to .gitignore: \`.ai/workspace\`, \`.claude/worktrees/\`. Without them git shows what Jig or your agent's runtime writes there as new files, and \`git add -A\` commits it. ${KEEP}`,
  `- Add to .gitattributes: ${ATTRIBUTES.map((p) => `\`${p} text eol=lf\``).join(", ")}. Without them Git on Windows can check Jig's files out with CRLF, and its scripts do not run. ${KEEP}`,
];
const IGNORE_NOTE = "\n.gitignore does not cover 2 path(s) Jig or your agent's runtime writes, so git can commit them: .ai/workspace, .claude/worktrees/\n";
const ATTRIBUTE_NOTE = `.gitattributes does not pin 6 of Jig's paths to LF, so Git on Windows can check them out with CRLF: ${ATTRIBUTES.map((p) => `${p} text eol=lf`).join("; ")}\n`;
const HINT = "hint: add the line(s) yourself; to keep one out, leave it commented (`# <line>`) and the upgrade stops naming it\n";

/** This machine's own ignore and attributes files must not answer for the project. */
function pinned(dir: string): string {
  git(dir, "config", "core.excludesFile", "no-such-excludes");
  git(dir, "config", "core.attributesFile", "no-such-attributes");
  return dir;
}

const project = tiny("github");
const github = (t: TestCtx): string => pinned(project(t));

test("a run in the checkout names the lines after its self-check and in its commit message, and changes neither file", async (t) => {
  const dir = github(t);
  localSet(dir, "agent.git", "none");
  const before = read(dir, ".gitignore");
  const r = upgradeRun(dir);
  r.u.d.mode = "copy";
  touchTree(r.u);
  await r.u.finish(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  has(r.out(), `${IGNORE_NOTE}${ATTRIBUTE_NOTE}${HINT}`);
  assert.equal(r.out().split("hint: add the line").length, 2, "the hint is said once");
  assert.deepEqual(r.u.d.steps.filter((s) => s.startsWith("- Add to .git")), STEPS);
  has(read(dir, ".ai/runtime/upgrade/message"), STEPS.join("\n"));
  assert.equal(read(dir, ".gitignore"), before);
  assert.equal(exists(dir, ".gitattributes"), false);
  assert.deepEqual(git(dir, "diff", "--cached", "--name-only").trim().split("\n"), [".ai/manifest"]);
});

test("a run in Jig's tree judges what is committed there, and its commit carries the lines", async (t) => {
  const { dir, gh } = merging(t, "push");
  pinned(dir);
  localSet(dir, "upgrade.merge", "human");
  // Only in the person's checkout: it covers nothing in the commit.
  writeFile(dir, ".gitignore", `${read(dir, ".gitignore")}.claude/worktrees/\n`);
  const r = upgradeRun(dir, { gh });
  r.u.d.mode = "copy";
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  touchTree(r.u);
  await r.u.finishTree(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  has(r.out(), IGNORE_NOTE);
  has(git(dir, "log", "-1", "--format=%B", BRANCH), STEPS.join("\n"));
  assert.equal(git(dir, "show", "--name-only", "--format=", BRANCH).trim(), ".ai/manifest");
  assert.equal(exists(dir, ".gitattributes"), false);
});

test("a dry run lists them as steps and prints no note", async (t) => {
  const dir = github(t);
  const r = upgradeRun(dir);
  r.u.d.mode = "copy";
  assert.deepEqual(await r.u.manualSteps(FROM), STEPS);
  await r.u.linesNote(true);
  assert.equal(r.out(), "");
});

test("the dry run `status` and `verify` count asks git nothing about these lines and names none", async (t) => {
  const dir = github(t);
  const asked = async (skipPreflight: boolean): Promise<{ probes: number; steps: string[]; out: string }> => {
    const ctx = runCtx(dir);
    let out = "";
    const u = new Upgrade(ctx, { out: (s) => void (out += s), err: () => undefined }, { quiet: false, unreleased: false, skipPreflight });
    u.d.mode = "copy";
    const steps = await u.manualSteps(FROM);
    await u.linesNote(false);
    return { probes: ctx.gitCalls.filter((c) => / check-(ignore|attr) /.test(c)).length, steps, out };
  };
  assert.deepEqual(await asked(true), { probes: 0, steps: [], out: "" });
  const real = await asked(false);
  assert.equal(real.probes, 2, "the steps and the note ask once between them");
  assert.deepEqual(real.steps, STEPS);
  has(real.out, IGNORE_NOTE.slice(1));
});

test("a link upgrade says the ignore lines in its text, and no attribute line", { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false }, async (t) => {
  const dir = github(t);
  const src = tmpDir(t, "jig-upgrade-source-");
  copyFramework(src);
  writeBundlePlaceholder(src);
  writeFile(dir, ".ai/manifest", manifestText(FROM, "link"));
  writeFile(dir, ".ai/config.yaml", `${read(dir, ".ai/config.yaml")}profiles: [generic]\nadapters: [claude]\n`);
  const r = upgradeRun(dir, { from: src, unreleased: true });
  await r.u.run({ from: src, dryRun: false, unreleased: true, quiet: false }, dir, undefined);
  has(r.out(), IGNORE_NOTE);
  has(r.out(), HINT);
  lacks(r.out(), ".gitattributes does not pin");
  assert.equal(exists(dir, ".gitattributes"), false);
  assert.equal(fs.lstatSync(path.join(dir, ".ai/scripts")).isSymbolicLink(), true);
});
