// What `jig doctor` says of an initialised project (core/doctor): the tracked entry points' executable bit, the upgrade
// check against the framework source and the framework version beside it, the session hook, the instruction files, the local
// settings file, the profiles, the config keys, agent.git and agent.git_staging.
//
// Moved from tests/doctor.t.sh (task bash-tests-to-ts-7). The project is the one `jig init --from` of a released source makes
// (status-head-helpers.ts `installed`); a check that has several states is run through them on one copy of it, each state
// written over the one before. Rests on adr-20261106-copy-mode-projects-take-released-code-only and
// adr-20260924-jig-owns-a-marked-section-of-the-instructions.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, copyProject, prototype } from "./fixture-helpers.ts";
import { doctorIn, linesStarting } from "./doctor-helpers.ts";
import { CHECK_HOOK_FIX } from "../src/core/doctor/doctor.ts";
import { PATH_NO_JIG, asInstalled, installed, sharedSource } from "./status-head-helpers.ts";
import { copySource, installFrom, installedOpts, rerelease } from "./upgrade-project-helpers.ts";
import { git } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const write = (dir: string, rel: string, text: string): void => fs.writeFileSync(path.join(dir, rel), text);
/** The lines of a report that start with `start`, as one text. */
const only = (out: string, start: string): string => linesStarting(out, start).join("\n");
/** One doctor run that must exit 0, its report. */
async function report(dir: string, o: Parameters<typeof doctorIn>[1] = {}): Promise<string> {
  const r = await doctorIn(dir, o);
  assert.equal(r.code, 0, r.out + r.err);
  return r.out;
}

const NEW_SKILL = `---
name: jig-newthing
description: fixture skill added to the source after init
---
# jig-newthing
Run \`/jig-newthing\` to do the thing.
`;

test("the executable bit is read from the index: not committed yet, kept, then lost", async (t) => {
  const dir = await installed(t);
  assert.match(await report(dir), /^ok {4}executable bits: not committed yet$/m);

  commitAll(dir, "snapshot");
  // On Windows git adds files without the bit (core.fileMode is false there): the index is given it as a clone would have it.
  // Elsewhere the bit comes from what init wrote, so the whole chain is held.
  if (process.platform === "win32") {
    // The stock profile scripts too, while the framework still ships them.
    const stockScript = ".ai/profiles/generic/verify.sh";
    const scripts = fs.existsSync(path.join(dir, stockScript)) ? [stockScript] : [];
    git(dir, "update-index", "--chmod=+x", ...scripts, ".ai/scripts/jig", ".ai/scripts/jig-session-hook");
    git(dir, "commit", "-q", "--amend", "--no-edit", "--allow-empty");
  }
  assert.match(await report(dir), /^ok {4}executable bits: tracked entry points executable$/m);

  git(dir, "update-index", "--chmod=-x", ".ai/scripts/jig");
  const out = await report(dir);
  assert.match(out, /^warn {2}executable bits: missing \+x: .*\.ai\/scripts\/jig/m);
  assert.match(out, /^ {6}fix: git add --chmod=\+x .*\.ai\/scripts\/jig/m);
});

// --- the upgrade check ---------------------------------------------------------------------------------------------

test("the upgrade check fails when the source the install was made from is gone, and the tally says so", async (t) => {
  const src = copySource(t);
  const dir = await installFrom(t, src);
  fs.rmSync(src, { recursive: true, force: true });

  const r = await doctorIn(dir, installedOpts(dir));
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /^fail {2}upgrade check: cannot determine pending state$/m);
  assert.ok(r.out.includes("fix: run `jig upgrade --dry-run` to see the error"), r.out);
  assert.match(r.out, /^doctor: [0-9]+ ok, [0-9]+ warn, [1-9][0-9]* fail$/m);
});

test("an install is not measured against code no release contains: a warning, with no pending items counted", async (t) => {
  const src = copySource(t);
  fs.appendFileSync(path.join(src, "profiles", "generic", "profile.yaml"), "\n# past the release tag\n");
  git(src, "add", "-A");
  git(src, "commit", "-q", "--no-verify", "-m", "past the release tag");
  const dir = await installFrom(t, src, "--unreleased");

  const r = await doctorIn(dir, installedOpts(dir));
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^warn {2}upgrade check: not measured: the framework source is not a release$/m);
  assert.ok(r.out.includes("fix: run `jig upgrade --dry-run` to see where it stands"), r.out);
  assert.ok(!r.out.includes("fail  upgrade check"), r.out);
  assert.ok(!r.out.includes("pending item"), r.out);
});

/** A project installed from a source that was then released again with one more skill, and that source: built once. */
const pendingPair = (): Promise<string> =>
  prototype("doctor-pending-pair", async (c: TestCtx) => {
    const src = copySource(c);
    const dir = await installFrom(c, src);
    fs.mkdirSync(path.join(src, "skills", "jig-newthing"), { recursive: true });
    fs.writeFileSync(path.join(src, "skills", "jig-newthing", "SKILL.md"), NEW_SKILL);
    rerelease(src);
    return JSON.stringify({ src, dir });
  });

async function pending(t: TestCtx): Promise<{ src: string; dir: string }> {
  const { src, dir } = JSON.parse(await pendingPair()) as { src: string; dir: string };
  return { src, dir: copyProject(t, dir) };
}

test("pending items against a source released again are a warning that points at jig upgrade", async (t) => {
  const { dir } = await pending(t);
  const r = await doctorIn(dir, installedOpts(dir));
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^warn {2}upgrade check: [0-9]+ pending item\(s\)/m);
  assert.match(r.out, /^ {6}fix: jig upgrade$/m);
});

test("at the same version the pending line names the source it measured against, as the manifest recorded it", async (t) => {
  const { src, dir } = await pending(t);
  const out = await report(dir, installedOpts(dir, src));
  assert.match(out, /^ok {4}framework version: .* current/m);
  const version = /^jig\.version: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1];
  const recorded = /^jig\.source: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1];
  assert.ok(out.includes(`although the version is the same (${version}): pending measures this install against its source, ${recorded}`), out);
  assert.match(out, /^ {6}fix: jig upgrade$/m);
});

test("at a different version the version line carries the explanation and the pending line stays plain", async (t) => {
  const { src, dir } = await pending(t);
  write(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(/^jig\.version: .*$/m, "jig.version: 0.0.1"));
  const out = await report(dir, installedOpts(dir, src));
  assert.match(out, /^warn {2}framework version: project=0\.0\.1 .*mismatch/m);
  assert.match(out, /^warn {2}upgrade check:/m);
  assert.ok(!out.includes("although the version is the same"), out);
});

// --- the session hook ----------------------------------------------------------------------------------------------

test("the claude session hook is a warning until it is installed, and codex has none to install", async (t) => {
  const dir = await installed(t);
  const before = await report(dir);
  assert.match(before, /^warn {2}session hook \(claude\): not installed$/m);
  assert.match(before, /^ {6}fix: jig init --session-hook$/m);
  assert.match(before, /^ok {4}session hook \(codex\): not applicable to this runtime$/m);

  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  write(
    dir,
    ".claude/settings.json",
    [
      '{ "hooks": {',
      '  "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],',
      '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-session-end-hook" } ] } ]',
      "} }",
      "",
    ].join("\n"),
  );
  // An install whose bundle is gone has none beside its launcher, so the hook would reach bash, which does nothing: said, with the fix.
  fs.rmSync(path.join(dir, ".ai", "scripts", "jig.mjs"));
  const silent = await report(dir);
  assert.match(silent, /^warn {2}session hook \(claude\): installed, but does nothing: \.ai\/scripts\/jig cannot start Jig here$/m, silent);
  assert.match(silent, /^ {6}fix: install Node 24\.15 or newer, or jig upgrade from a release, which carries scripts\/jig\.mjs$/m);
  write(dir, ".ai/scripts/jig.mjs", "");
  const after = await report(dir);
  assert.match(after, /^ok {4}session hook \(claude\): installed$/m, after);
});

test("the check-on-edit hook is a warning naming where its lines are until a settings file names it", async (t) => {
  const dir = await installed(t);
  // The project as an older Jig left it: init connected the hook, so take the files and the records out.
  fs.rmSync(path.join(dir, ".claude/settings.json"));
  fs.rmSync(path.join(dir, ".codex/hooks.json"));
  fs.writeFileSync(path.join(dir, ".ai/manifest"), fs.readFileSync(path.join(dir, ".ai/manifest"), "utf8").replace(/^hook\..*\n/gm, ""));
  const before = await report(dir);
  assert.match(before, /^warn {2}check-on-edit hook \(claude\): not installed$/m);
  assert.match(before, /^warn {2}check-on-edit hook \(codex\): not installed$/m);
  assert.ok(before.includes(`fix: ${CHECK_HOOK_FIX}`), before);
  // Doctor keeps to its line shapes: the snippet is jig init's to print.
  assert.doesNotMatch(before, /"matcher"/);
  write(dir, ".claude/settings.json", '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-check-hook" } ] } ] } }\n');
  write(dir, ".codex/hooks.json", '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash .ai/scripts/jig-check-hook" } ] } ] } }\n');
  const after = await report(dir);
  assert.match(after, /^ok {4}check-on-edit hook \(claude\): installed$/m);
  assert.match(after, /^ok {4}check-on-edit hook \(codex\): installed$/m);
});

// --- the settings and the instructions -----------------------------------------------------------------------------

test("config.local is fine while git ignores it and a warning when it can be committed", async (t) => {
  const dir = await installed(t);
  write(dir, ".ai/config.local.yaml", "housekeeping.cadence: 3d\n");
  assert.match(await report(dir), /^ok {4}config\.local: ignored by git$/m);

  write(dir, ".gitignore", read(dir, ".gitignore").split("\n").filter((l) => !l.includes("config.local.yaml")).join("\n"));
  const out = await report(dir);
  assert.match(out, /^warn {2}config\.local: not ignored by git, can be committed$/m);
  assert.match(out, /^ {6}fix: jig init$/m);
});

test("the instruction files: present and current after init, then a foreign file, an unmarked section and a changed one", async (t) => {
  const dir = await installed(t);
  const agents = read(dir, "AGENTS.md");
  const claude = read(dir, "CLAUDE.md");
  const fresh = await report(dir);
  assert.match(fresh, /^ok {4}instructions \(codex\): Jig section present/m);
  assert.match(fresh, /^ok {4}instructions \(claude\): Jig section present/m);

  write(dir, "AGENTS.md", "# Our own rules\n");
  const foreignAgents = await report(dir);
  assert.match(foreignAgents, /^warn {2}instructions \(codex\): no Jig section in AGENTS\.md$/m);
  assert.match(foreignAgents, /^ {6}fix: run the jig-init skill/m);

  write(dir, "AGENTS.md", agents);
  write(dir, "CLAUDE.md", "# Notes for Claude\n");
  const foreignClaude = await report(dir);
  assert.match(foreignClaude, /^warn {2}instructions \(claude\): no Jig section in CLAUDE\.md$/m);
  assert.match(foreignClaude, /^ok {4}instructions \(codex\): Jig section present/m);

  write(dir, "CLAUDE.md", claude);
  write(dir, "AGENTS.md", agents.split("\n").filter((l) => !/jig:begin|jig:end/.test(l)).join("\n"));
  const unmarked = await report(dir);
  assert.match(unmarked, /^warn {2}instructions \(codex\): Jig section in AGENTS\.md is not marked/m);
  assert.match(unmarked, /^ {6}fix: run the jig-init skill/m);

  write(dir, "AGENTS.md", agents.replace(/^## Read first$/m, "## Read first (ours)"));
  assert.match(await report(dir), /^ok {4}instructions \(codex\): Jig section changed here/m);
});

// --- the profiles --------------------------------------------------------------------------------------------------

test("a profile directory profiles: does not reach is named, and a stack that does not resolve names nothing else", async (t) => {
  const dir = await installed(t);
  assert.match(await report(dir), /^ok {4}profiles: every profile under \.ai\/profiles is active$/m);

  fs.mkdirSync(path.join(dir, ".ai", "profiles", "warehouse"), { recursive: true });
  write(dir, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\n");
  const unreached = await report(dir);
  assert.match(unreached, /^warn {2}profiles: warehouse under \.ai\/profiles not reached by profiles: or extends, never run$/m);
  assert.match(unreached, /^ {6}fix: add it to profiles: in \.ai\/config\.yaml, or remove \.ai\/profiles\/<name>$/m);

  fs.mkdirSync(path.join(dir, ".ai", "profiles", "stray"), { recursive: true });
  write(dir, ".ai/profiles/stray/profile.yaml", "name: stray\n");
  write(dir, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\nextends: missing\n");
  write(dir, ".ai/config.yaml", read(dir, ".ai/config.yaml").replace(/^profiles:.*$/m, "profiles: [generic, warehouse]"));
  // jig upgrade's dry run cannot work out a stack that does not resolve either, so the exit status is not the question here.
  const broken = (await doctorIn(dir)).out;
  assert.ok(
    broken.includes("warn  profiles: the profile stack does not resolve: warehouse: extends 'missing', which is not installed (run jig upgrade)"),
    broken,
  );
  assert.ok(!broken.includes("stray under .ai/profiles"), broken);
});

// --- the config keys -----------------------------------------------------------------------------------------------

test("config keys: silent when the template mentions all (a commented line is a mention), then the keys the file lacks, never a local-only one", async (t) => {
  const dir = await installed(t);
  const original = read(dir, ".ai/config.yaml");
  assert.ok(original.includes("# verify.full_run:"), "the template ships verify.full_run commented out");
  const silent = await report(dir);
  assert.ok(!silent.includes("config keys:"), silent);
  assert.ok(!silent.includes("verify.full_run"), silent);

  const without = (...keys: string[]): string =>
    original
      .split("\n")
      .filter((l) => !keys.some((k) => l.includes(k)))
      .join("\n");
  write(dir, ".ai/config.yaml", without("verify.full_run"));
  assert.match(await report(dir), /^ok {4}config keys: 1 not mentioned in \.ai\/config\.yaml, each on its default: verify\.full_run \(jig config keys\)$/m);

  write(dir, ".ai/config.yaml", without("verify.full_run", "worktree.carry"));
  const two = await report(dir);
  assert.ok(two.includes("config keys: 2 not mentioned in .ai/config.yaml, each on its default: worktree.carry, verify.full_run"), two);
  for (const localOnly of ["agent.ci_timeout", "autopilot.unattended", "autopilot.parallel", "autopilot.runner"]) assert.ok(!two.includes(localOnly), `${localOnly} in ${two}`);
});

test("config keys: a key jig does not read is a warning, a misspelling inside a comment is not", async (t) => {
  const dir = await installed(t);
  const original = read(dir, ".ai/config.yaml");
  write(dir, ".ai/config.yaml", `${original}# git.branch_tempalte: a note to self\n`);
  assert.ok(!(await report(dir)).includes("git.branch_tempalte"));

  write(dir, ".ai/config.yaml", `${original}git.branch_tempalte: task/{id}\n`);
  const out = await report(dir);
  assert.match(out, /^warn {2}config keys: \.ai\/config\.yaml sets keys jig does not read: git\.branch_tempalte$/m);
  assert.ok(out.includes("fix: correct the spelling, or remove the lines (jig config keys lists every key)"), out);
});

// --- agent.git and agent.git_staging -------------------------------------------------------------------------------

test("agent.git: its level, a value set where it is ignored, an invalid one, and both at once", async (t) => {
  const dir = await installed(t);
  const original = read(dir, ".ai/config.yaml");
  assert.match(await report(dir), /^ok {4}agent\.git: none$/m);

  write(dir, ".ai/config.local.yaml", "agent.git: push\n");
  assert.match(await report(dir), /^ok {4}agent\.git: push$/m);

  fs.rmSync(path.join(dir, ".ai", "config.local.yaml"));
  write(dir, ".ai/config.yaml", `${original}agent.git: pr\n`);
  const ignored = await report(dir);
  assert.match(ignored, /^warn {2}agent\.git: set in \.ai\/config\.yaml, ignored there$/m);
  assert.match(ignored, /^ {6}fix: move it to \.ai\/config\.local\.yaml$/m);

  write(dir, ".ai/config.yaml", original);
  write(dir, ".ai/config.local.yaml", "agent.git: yolo\n");
  const invalid = await report(dir);
  assert.match(invalid, /^warn {2}agent\.git: invalid value: yolo \(expected none\|commit\|push\|pr\|merge\)$/m);
  assert.match(invalid, /^ {6}fix: set agent\.git to none, commit, push, pr or merge in \.ai\/config\.local\.yaml$/m);

  write(dir, ".ai/config.yaml", `${original}agent.git: pr\n`);
  const both = await report(dir);
  assert.match(both, /^warn {2}agent\.git: set in \.ai\/config\.yaml, ignored there$/m);
  assert.match(both, /^warn {2}agent\.git: invalid value: yolo \(expected none\|commit\|push\|pr\|merge\)$/m);
});

test("agent.git_staging: silent while unset or valid, a warning where it is ignored or invalid", async (t) => {
  const dir = await installed(t);
  const original = read(dir, ".ai/config.yaml");
  assert.ok(!(await report(dir)).includes("agent.git_staging"));

  write(dir, ".ai/config.local.yaml", "agent.git_staging: merge\n");
  assert.ok(!(await report(dir)).includes("agent.git_staging"));

  write(dir, ".ai/config.local.yaml", "agent.git_staging: yolo\n");
  assert.match(await report(dir), /^warn {2}agent\.git_staging: invalid value: yolo \(expected none\|commit\|push\|pr\|merge\)$/m);

  fs.rmSync(path.join(dir, ".ai", "config.local.yaml"));
  write(dir, ".ai/config.yaml", `${original}agent.git_staging: merge\n`);
  const ignored = await report(dir);
  assert.match(ignored, /^warn {2}agent\.git_staging: set in \.ai\/config\.yaml, ignored there$/m);
  assert.match(ignored, /^ {6}fix: move it to \.ai\/config\.local\.yaml$/m);
});
