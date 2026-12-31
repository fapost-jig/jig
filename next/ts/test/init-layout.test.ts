// `jig init` in copy mode: the layout it places (directories, knowledge, templates, scripts, skills per adapter), the
// .gitignore and .gitattributes rules it merges, the manifest it writes, what a re-run keeps, reinstalls or reports as a
// conflict, the session hook that is installed on request only, a project path with shell metacharacters, the instructions
// files the project already had and the marked section of AGENTS.md, and the offer of the staging flow.
// Moved from tests/init.t.sh (task bash-tests-to-ts-7); adr-20260924-jig-owns-a-marked-section-of-the-instructions,
// adr-20261106-copy-mode-projects-take-released-code-only (the fixture source is a release), ADR-0003 and adr-20261221-jig-connects-its-hooks-into-the-runtime-config.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { exec } from "../src/core/exec.ts";
import { sectionHash, sectionRead } from "../src/core/install/section.ts";
import { commitAll } from "./fixture-helpers.ts";
import {
  at,
  copySource,
  git,
  has,
  initIn,
  installedProject,
  jig,
  linesOf,
  manifestBody,
  manifestHash,
  plainRepo,
  read,
  rerelease,
  sharedSource,
  both,
  writeFile,
  keyValue,
  cfgAdapters,
} from "./init-helpers.ts";
import { paths } from "../src/core/os/paths.ts";

const HOOK = ".ai/scripts/jig-session-hook";

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("init-layout", SIDE_BY_SIDE, () => {
test("a first init places the layout: knowledge, directories, scripts, profiles, skills of both adapters and the ignore rules", async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  for (const f of ["AGENTS.md", "CLAUDE.md", ".ai/config.yaml", ".ai/manifest", ".ai/knowledge/GLOSSARY.md", ".ai/knowledge/ARCHITECTURE.md", ".ai/knowledge/RULES.md"]) {
    assert.ok(fs.statSync(at(dir, f)).isFile(), f);
  }
  assert.match(read(dir, "CLAUDE.md"), /@AGENTS\.md/);
  for (const d of ["features", "conventions", "adr"]) assert.ok(fs.statSync(at(dir, `.ai/knowledge/${d}/.gitkeep`)).isFile(), d);
  assert.ok(fs.statSync(at(dir, ".ai/workspace/tasks")).isDirectory());
  assert.ok(fs.statSync(at(dir, ".ai/runtime")).isDirectory());
  assert.ok(fs.statSync(at(dir, ".ai/scripts/jig")).isFile());
  assert.ok(fs.statSync(at(dir, ".ai/profiles/generic/profile.yaml")).isFile());
  assert.ok(fs.statSync(at(dir, ".claude/skills/jig-init/SKILL.md")).isFile());
  assert.ok(fs.statSync(at(dir, ".codex/skills/jig-init/SKILL.md")).isFile());
  if (process.platform !== "win32") {
    assert.ok((fs.statSync(at(dir, ".ai/scripts/jig")).mode & 0o100) !== 0, "the installed dispatcher is not executable");
  }

  // Whole lines (a substring would accept a typo'd rule), and no trailing slash on the workspace and runtime rules.
  const ignore = linesOf(dir, ".gitignore");
  for (const rule of [".ai/workspace", ".ai/runtime", "*.log", ".claude/worktrees/", ".ai/config.local.yaml"]) assert.ok(ignore.includes(rule), `.gitignore lacks the exact rule ${rule}`);
  assert.match(r.out, /^next:/m);
});

test("a .gitkeep is placed only in the knowledge directories that are empty", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, ".ai/knowledge/adr/0001-x.md", "# adr\n");
  assert.equal((await initIn(dir)).code, 0);
  assert.ok(!has(dir, ".ai/knowledge/adr/.gitkeep"));
  assert.ok(has(dir, ".ai/knowledge/features/.gitkeep"));
  assert.ok(has(dir, ".ai/knowledge/conventions/.gitkeep"));
});

test("the workspace rule covers a workspace that is a directory link, which git sees as a file", async (t) => {
  // A coordinator in a second worktree shares another checkout's workspace this way; `.ai/workspace/` matches a directory only.
  const dir = plainRepo(t);
  assert.equal((await initIn(dir)).code, 0);
  const shared = fs.mkdtempSync(path.join(dir, "..", "jig-shared-workspace-"));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true }));
  fs.mkdirSync(path.join(shared, "tasks"));
  fs.rmSync(at(dir, ".ai/workspace"), { recursive: true });
  // As jig makes one: a symbolic link, else an NTFS junction ("junction" is ignored off Windows).
  fs.symlinkSync(shared, at(dir, ".ai/workspace"), "junction");
  assert.equal(git(dir, "check-ignore", ".ai/workspace").trim(), ".ai/workspace");
});

test("the framework's templates, entry points and instructions template are copied byte for byte and recorded on the manifest", async (t) => {
  const dir = plainRepo(t);
  const src = sharedSource();
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  const copied = [
    ".ai/templates/knowledge/feature.md",
    ".ai/templates/knowledge/adr.md",
    ".ai/templates/knowledge/convention.md",
    ".ai/templates/scheduler/README.md",
    ".ai/templates/scheduler/cron.txt",
    ".ai/templates/scheduler/launchd.plist",
    ".ai/templates/scheduler/systemd.timer",
    ".ai/templates/spec/spec.md",
    ".ai/templates/spec/roadmap.md",
    ".ai/templates/AGENTS.md",
    HOOK,
    ".ai/scripts/jig.cmd",
    ".ai/scripts/package.json",
  ];
  const body = manifestBody(dir);
  for (const rel of copied) {
    assert.ok(fs.lstatSync(at(dir, rel)).isFile(), `a regular file, not a link: ${rel}`);
    assert.ok(body.some((l) => l.endsWith(` ${rel}`)), `the manifest lists ${rel}`);
  }
  // The Windows entry point reaches a copy-mode install with no code of its own: whole scripts/ is copied.
  assert.deepEqual(fs.readFileSync(at(dir, ".ai/scripts/jig.cmd")), fs.readFileSync(path.join(src, "scripts", "jig.cmd")));
  assert.equal(manifestHash(dir, ".ai/scripts/jig.cmd"), git(src, "hash-object", "scripts/jig.cmd").trim());
  // The launcher is loaded as CommonJS by every Node, whatever the project's package.json says: its package.json travels with it.
  assert.deepEqual(fs.readFileSync(at(dir, ".ai/scripts/package.json")), fs.readFileSync(path.join(src, "scripts", "package.json")));
});

test("the manifest records the version, the source, the mode, the day and the adapters, and the hash of each file", async (t) => {
  const dir = plainRepo(t);
  const src = sharedSource();
  assert.equal((await initIn(dir)).code, 0);
  const head = read(dir, ".ai/manifest");
  assert.match(head, /^jig\.version: \S+$/m);
  assert.equal(keyValue(dir, ".ai/manifest", "jig.source"), paths.fromOs(src));
  assert.equal(keyValue(dir, ".ai/manifest", "jig.mode"), "copy");
  assert.match(head, /^installed_at: \d{4}-\d{2}-\d{2}$/m);
  assert.match(head, /^---$/m);
  assert.equal(keyValue(dir, ".ai/manifest", "adapters"), "[claude, codex]");
  assert.equal(manifestHash(dir, ".ai/scripts/jig"), git(src, "hash-object", "scripts/jig").trim());
});

test("a repeat init changes nothing: 0 created, 0 conflicts, the same manifest", async (t) => {
  const dir = await installedProject(t);
  const before = read(dir, ".ai/manifest");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /jig init: 0 created, \d+ kept, 0 conflict\(s\)/);
  assert.equal(read(dir, ".ai/manifest"), before, "the manifest changed on a no-op re-run");
});

test("a framework file that is already there with other content is a conflict: kept as it is and not tracked", async (t) => {
  // Nothing tracked yet: the changed file is a conflict, kept as it is, and no manifest line names it.
  const dir = plainRepo(t);
  writeFile(dir, ".ai/scripts/jig", "#!/bin/sh\necho hacked\n");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /conflict/);
  assert.match(r.out, /^ {2}\.ai\/scripts\/jig$/m);
  assert.match(read(dir, ".ai/scripts/jig"), /hacked/);
  // A whole path, not a substring: `.ai/scripts/jig` prefixes its siblings (jig-session-hook).
  assert.ok(!manifestBody(dir).some((l) => l.endsWith(" .ai/scripts/jig")), "the conflicted path is listed in the manifest");
});

test("a re-run keeps the manifest entry of a file somebody changed, so status and upgrade still see it as modified", async (t) => {
  const dir = await installedProject(t);
  const lib = ".ai/templates/scheduler/cron.txt";
  const hash = manifestHash(dir, lib);
  assert.ok(hash !== undefined);
  fs.appendFileSync(at(dir, lib), "\n# local edit\n");
  const before = await jig(dir, ["status"]);
  assert.match(before.out, /drift: 1 modified/);

  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ {2}\.ai\/templates\/scheduler\/cron\.txt$/m);
  assert.match(read(dir, lib), /local edit/);
  assert.equal(manifestHash(dir, lib), hash, "the original hash is the one the entry keeps");
  const after = await jig(dir, ["status"]);
  assert.match(after.out, /drift: 1 modified/);

  const up = await jig(dir, ["upgrade", "--from", sharedSource(), "--dry-run"]);
  assert.equal(up.code, 0, up.err);
  assert.match(up.out, /^keep-modified \.ai\/templates\/scheduler\/cron\.txt$/m);
  assert.doesNotMatch(up.out, /keep-conflict \.ai\/templates\/scheduler\/cron\.txt/);
});

test("a re-run reinstalls a tracked file the person deleted, and the manifest keeps tracking it", async (t) => {
  const dir = await installedProject(t);
  const lib = ".ai/templates/scheduler/cron.txt";
  fs.rmSync(at(dir, lib));
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.ok(has(dir, lib));
  assert.ok(manifestHash(dir, lib) !== undefined);
  assert.match((await jig(dir, ["status"])).out, /drift: 0 modified, 0 missing/);
});

test("the ignore rules are merged line by line without duplicating: an older slashed workspace rule gets the unslashed one beside it", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, ".gitignore", ".ai/workspace\nnode_modules/\n");
  assert.equal((await initIn(dir)).code, 0);
  let lines = linesOf(dir, ".gitignore");
  assert.ok(lines.includes("node_modules/"));
  assert.ok(lines.includes(".ai/runtime"));
  assert.equal(lines.filter((l) => l === ".ai/workspace").length, 1);

  // `jig upgrade` never touches .gitignore; a re-run of init brings the new line in beside the project's own.
  const older = plainRepo(t);
  writeFile(older, ".gitignore", ".ai/workspace/\nnode_modules/\n");
  assert.equal((await initIn(older)).code, 0);
  lines = linesOf(older, ".gitignore");
  assert.ok(lines.includes(".ai/workspace"), "init did not add the unslashed .ai/workspace rule");
  assert.ok(lines.includes(".ai/workspace/"), "init dropped the project's own rule");
  assert.equal((await initIn(older)).code, 0);
  lines = linesOf(older, ".gitignore");
  assert.equal(lines.filter((l) => l === ".ai/workspace").length, 1);
  assert.equal(lines.filter((l) => l === ".ai/workspace/").length, 1);
});

test("a .gitignore that predates .ai/config.local.yaml gets that rule once, across re-runs", async (t) => {
  const dir = await installedProject(t);
  const stripped = read(dir, ".gitignore").split("\n").filter((l) => !l.includes("config.local.yaml")).join("\n");
  fs.writeFileSync(at(dir, ".gitignore"), stripped);
  assert.ok(!read(dir, ".gitignore").includes(".ai/config.local.yaml"));
  assert.equal((await initIn(dir)).code, 0);
  assert.ok(linesOf(dir, ".gitignore").includes(".ai/config.local.yaml"));
  assert.equal((await initIn(dir)).code, 0);
  assert.equal(linesOf(dir, ".gitignore").filter((l) => l === ".ai/config.local.yaml").length, 1);
});

test("the .gitattributes rules pin the framework's line endings, keep the project's own and are not duplicated by a repeat", async (t) => {
  // A clone made with core.autocrlf=true must still check the manifest out LF, or it stops taking upgrades.
  const dir = plainRepo(t);
  writeFile(dir, ".gitattributes", "*.png binary\n.ai/scripts/** text eol=lf\n");
  assert.equal((await initIn(dir)).code, 0);
  let lines = linesOf(dir, ".gitattributes");
  assert.ok(lines.includes("*.png binary"), "an existing rule was lost");
  assert.ok(lines.includes(".claude/skills/** text eol=lf"), "the skills rule was not added");
  assert.equal(lines.filter((l) => l === ".ai/manifest text eol=lf").length, 1);
  assert.equal((await initIn(dir)).code, 0);
  lines = linesOf(dir, ".gitattributes");
  assert.equal(lines.filter((l) => l === ".ai/manifest text eol=lf").length, 1, "a repeat init must not duplicate a rule");
  assert.match(git(dir, "check-attr", "eol", "--", ".ai/manifest"), /: lf$/m);
});

test("--adapters claude places no codex skills and records the choice", async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir, ["--adapters", "claude"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(has(dir, ".claude/skills/jig-init/SKILL.md"));
  assert.ok(!has(dir, ".codex"));
  assert.equal(cfgAdapters(dir), "[claude]");
});

test("a skill is copied for claude as it is and for codex with its /jig- invocations rewritten to $jig-", async (t) => {
  const src = copySource(t);
  writeFile(src, "skills/jig-demo/SKILL.md", "---\nname: jig-demo\ndescription: fixture skill for the codex transform test\n---\n# jig-demo\nRun `/jig-demo` to start.\n");
  rerelease(src);
  const dir = plainRepo(t);
  const r = await initIn(dir, ["--adapters", "claude,codex", "--profiles", "generic"], src);
  assert.equal(r.code, 0, r.err);
  assert.match(read(dir, ".claude/skills/jig-demo/SKILL.md"), /`\/jig-demo`/);
  const codex = read(dir, ".codex/skills/jig-demo/SKILL.md");
  assert.match(codex, /\$jig-demo/);
  assert.doesNotMatch(codex, /\/jig-demo/);
});

test("init connects the check hook itself and offers the session hook: the flag adds it, to a file that is there too", async (t) => {
  // adr-20261221-jig-connects-its-hooks-into-the-runtime-config: running init is the consent for check-on-edit; the session hooks
  // start a background process at every session, so they stay behind the flag.
  const plain = plainRepo(t);
  const r = await initIn(plain);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\.ai\/scripts\/jig-session-hook/);
  assert.match(r.out, /Jig connects no session-start hook in Codex/);
  assert.match(r.out, /not triggered automatically/);
  assert.match(r.out, /^install \.claude\/settings\.json \(check-on-edit hook\)$/m);
  assert.match(r.out, /^install \.codex\/hooks\.json \(check-on-edit hook\)$/m);
  assert.doesNotMatch(r.out, /check hook: not connected/);
  assert.match(read(plain, ".claude/settings.json"), /"PostToolUse"[\s\S]*jig-check-hook/);
  assert.doesNotMatch(read(plain, ".claude/settings.json"), /SessionStart/);
  assert.match(read(plain, ".ai/manifest"), /^hook\.codex\.check-on-edit: [0-9a-f]{40} \.codex\/hooks\.json$/m);

  const mine = plainRepo(t);
  writeFile(mine, ".claude/settings.json", '{\n  "mine": true\n}\n');
  const asked = await initIn(mine, ["--session-hook"]);
  assert.equal(asked.code, 0, asked.err);
  const settings = JSON.parse(read(mine, ".claude/settings.json")) as { mine: boolean; hooks: Record<string, unknown> };
  assert.equal(settings.mine, true);
  assert.deepEqual(Object.keys(settings.hooks), ["SessionStart", "SessionEnd", "PostToolUse"]);
  assert.ok(read(mine, ".claude/settings.json").startsWith('{\n  "mine": true,\n  "hooks": {'), "the person's key moved");
  assert.doesNotMatch(asked.out, /not triggered automatically/);

  const dir = plainRepo(t);
  const on = await initIn(dir, ["--session-hook"]);
  assert.equal(on.code, 0, on.err);
  assert.match(read(dir, ".claude/settings.json"), /jig-session-hook/);
  assert.match(read(dir, ".claude/settings.json"), /"PostToolUse"[\s\S]*jig-check-hook|jig-check-hook[\s\S]*"PostToolUse"/);
  assert.match(on.out, /^install \.claude\/settings\.json \(session-start hook\)$/m);
  assert.doesNotMatch(on.out, /not triggered automatically/);
  // The hook is installed: status no longer says "not installed". This copy has no bundle beside its launcher, so the hook
  // would reach bash, which the port does not run: status says so (status-report-lines.test.ts holds the words).
  assert.match((await jig(dir, ["status"])).out, /^session hook \(claude\): does nothing/m);

  const before = read(dir, ".claude/settings.json");
  const again = await initIn(dir, ["--session-hook"]);
  assert.equal(again.code, 0, again.err);
  assert.equal(read(dir, ".claude/settings.json"), before);
});

test("init keeps an existing settings.json's own keys, the file is the project's (no manifest entry), and an upgrade does not bring back a removed hook", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, ".claude/settings.json", '{ "mine": true }\n');
  assert.equal((await initIn(dir)).code, 0);
  assert.equal((JSON.parse(read(dir, ".claude/settings.json")) as { mine: boolean }).mine, true);

  const owned = plainRepo(t);
  assert.equal((await initIn(owned, ["--session-hook"])).code, 0);
  assert.doesNotMatch(read(owned, ".ai/manifest").split("\n---\n")[1] ?? "", /settings\.json/);
  fs.rmSync(at(owned, ".claude/settings.json"));
  const up = await jig(owned, ["upgrade", "--from", sharedSource()]);
  assert.equal(up.code, 0, both(up));
  assert.match(up.out, /^keep-removed \.claude\/settings\.json \(check-on-edit hook\)$/m);
  assert.ok(!has(owned, ".claude/settings.json"));
});

test("--session-hook takes no value", async (t) => {
  const dir = plainRepo(t);
  const r = await initIn(dir, ["--session-hook=yes"]);
  assert.equal(r.code, 1);
  assert.match(both(r), /unknown argument/);
});

test("a project path with shell metacharacters installs a whole manifest whose hashes match the files", async (t) => {
  // R&D, AT&T, "Smith & Co": `&` in a sed replacement once corrupted every manifest entry (here the port builds the paths by text too).
  const parent = plainRepo(t);
  const dir = path.join(parent, "R&D & Co");
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, "README.md", "# fixture\n");
  commitAll(dir, "init");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  const body = manifestBody(dir);
  assert.ok(body.length > 10, `manifest body has only ${body.length} entries`);
  const paths = body.map((l) => l.slice(l.indexOf(" ") + 1));
  const hashes = git(dir, "hash-object", "--", ...paths).trim().split("\n");
  const bad = body.filter((l, i) => l.split(" ")[0] !== hashes[i]);
  assert.deepEqual(bad, [], "manifest entries whose hash does not match the file");
});

test("an AGENTS.md the project had without Jig is kept byte for byte and warned about, even with --quiet; a fresh project gets no warning", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "AGENTS.md", "# Our own rules\n\nUse tabs.\n");
  const r = await initIn(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /warning: instructions: AGENTS\.md does not mention Jig/);
  assert.equal(read(dir, "AGENTS.md"), "# Our own rules\n\nUse tabs.\n");
  // jig claims no section in it: without a record every upgrade would be a `keep-`.
  assert.doesNotMatch(read(dir, ".ai/manifest"), /instructions\.section/);

  const quiet = plainRepo(t);
  writeFile(quiet, "AGENTS.md", "# Our own rules\n");
  const q = await initIn(quiet, ["--quiet"]);
  assert.match(q.out, /AGENTS\.md does not mention Jig/);

  const fresh = plainRepo(t);
  assert.doesNotMatch((await initIn(fresh)).out, /warning: instructions/);
});

test("a fresh AGENTS.md carries the marked section, which the manifest records by its hash; the template it came from is installed", async (t) => {
  const dir = plainRepo(t);
  const src = sharedSource();
  assert.equal((await initIn(dir)).code, 0);
  const agents = at(dir, "AGENTS.md");
  const hash = await sectionHash({ root: dir, exec }, agents);
  assert.equal(keyValue(dir, ".ai/manifest", "instructions.section"), `${hash} AGENTS.md`);
  assert.equal(sectionRead(agents), sectionRead(path.join(src, "templates", "AGENTS.md")));
  // The template is framework-owned, so the jig-init skill can read the section in a project with no framework checkout.
  assert.ok(has(dir, ".ai/templates/AGENTS.md"));
  assert.ok(manifestBody(dir).some((l) => l.endsWith(" .ai/templates/AGENTS.md")));
});

test("markers a person added around the section are adopted by the next init, which writes nothing into AGENTS.md; a re-run that finds them removed keeps the record", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, "AGENTS.md", "# Our own rules\n");
  assert.equal((await initIn(dir)).code, 0);
  assert.doesNotMatch(read(dir, ".ai/manifest"), /instructions\.section/);

  // The adoption path: the jig-init skill merged the section, markers included, with a human's yes.
  const section = sectionRead(path.join(sharedSource(), "templates", "AGENTS.md"));
  fs.appendFileSync(at(dir, "AGENTS.md"), `<!-- jig:begin -->\n${section}<!-- jig:end -->\n`);
  const written = read(dir, "AGENTS.md");
  assert.equal((await initIn(dir)).code, 0);
  assert.equal(read(dir, "AGENTS.md"), written);
  assert.equal(keyValue(dir, ".ai/manifest", "instructions.section"), `${await sectionHash({ root: dir, exec }, at(dir, "AGENTS.md"))} AGENTS.md`);
  const up = await jig(dir, ["upgrade", "--from", sharedSource()]);
  assert.doesNotMatch(both(up), /keep-unmarked/);
  assert.doesNotMatch(both(up), /keep-conflict AGENTS\.md/);

  // A re-run must not silently drop a record it is not re-deriving.
  const recorded = keyValue(dir, ".ai/manifest", "instructions.section");
  fs.writeFileSync(at(dir, "AGENTS.md"), written.split("\n").filter((l) => !/jig:begin|jig:end/.test(l)).join("\n"));
  assert.equal((await initIn(dir)).code, 0);
  assert.equal(keyValue(dir, ".ai/manifest", "instructions.section"), recorded);
});

test("the staging flow is offered only when origin has the branch, and only offered: the config is not written", async (t) => {
  const none = plainRepo(t);
  const a = await initIn(none);
  assert.equal(a.code, 0, a.err);
  assert.doesNotMatch(a.out, /git flow:/);

  const dir = plainRepo(t);
  git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
  const b = await initIn(dir);
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /origin has a branch named staging/);
  assert.match(b.out, /the direct flow/);
  assert.equal(keyValue(dir, ".ai/config.yaml", "git.flow"), "");
});
});
