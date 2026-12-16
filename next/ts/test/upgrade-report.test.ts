// What `jig upgrade` tells a person and a program (core/install/upgrade.ts): the manual steps a commit names, the report as a pipe
// gets it and as a terminal reads it (grouped replacements, level words, colour), what an install check still finds missing at a
// terminal, and the `--json` envelope of a committed, a staged, a planned, a refused and an unnecessary run.
// Moved from tests/upgrade.t.sh (task bash-tests-to-ts-7); adr-20260930-an-upgrade-is-a-unit-of-work,
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself. A "newer source" declares the running version, so the
// running code does the work itself.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { BRANCH, esc, projectFrom, reportScenario } from "./upgrade-scenario-helpers.ts";
import { RUNNING, both, branchOf, exists, git, installedProject, localConfig, read, sharedSource, sourceV2, unitProject, upgrade, writeFile } from "./upgrade-project-helpers.ts";

const message = (dir: string): string => git(dir, "log", "-1", "--format=%B");
const envelope = (r: { out: string }): { data: Record<string, unknown>; error?: { code: string; message: string } } =>
  JSON.parse(r.out) as { data: Record<string, unknown>; error?: { code: string; message: string } };

// Side by side (side-by-side.ts): every test builds its own repositories.
describe("upgrade-report", SIDE_BY_SIDE, () => {
test("the commit of an upgrade names the manual steps: the marker one only while the section is not current, a custom profile by name, nothing for a project of 0.16.0 or later", async (t) => {
  // A project older than 0.16.0 whose AGENTS.md section is intact and current: no jig-init step, but the tools step.
  const old = await projectFrom(t, "0.15.1");
  localConfig(old, "agent.git: commit");
  const r = await upgrade(old, ["--from", sourceV2()]);
  assert.equal(r.code, 0, both(r));
  assert.doesNotMatch(message(old), /Run the jig-init skill/);
  assert.match(message(old), /Install the tools your project's checks need/);

  // A profile of the project's own, not shipped with Jig, is named with the line that says what to add to it.
  const custom = await projectFrom(t, "0.15.1");
  writeFile(custom, ".ai/profiles/homegrown/profile.yaml", "name: homegrown\ndetect: always\n");
  const config = path.join(custom, ".ai/config.yaml");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace(/^profiles:.*$/m, "profiles: [generic, homegrown]"));
  git(custom, "add", "-A");
  git(custom, "commit", "-q", "-m", "a profile of our own");
  const dry = await upgrade(custom, ["--from", sourceV2(), "--dry-run", "--json"]);
  assert.equal(dry.code, 0, both(dry));
  const steps = envelope(dry).data["manual_steps"] as string[];
  assert.ok(steps.includes("If homegrown checks nothing by design, add `verifies: nothing` to its profile.yaml. Absence means the profile claims it verifies something, and it will refuse once its checks all skip."), steps.join("\n"));

  // A project at 0.16.0 or later is told nothing, even with the markers gone.
  const recent = await unitProject(t);
  const agents = path.join(recent, "AGENTS.md");
  fs.writeFileSync(agents, fs.readFileSync(agents, "utf8").split("\n").filter((l) => !/jig:begin|jig:end/.test(l)).join("\n"));
  git(recent, "commit", "-q", "-am", "unmark AGENTS.md");
  const none = await upgrade(recent, ["--from", sourceV2(), "--dry-run", "--json"]);
  assert.equal(none.code, 0, both(none));
  assert.deepEqual(envelope(none).data["manual_steps"], []);
});

// Issue #903: the bundle `.ai/scripts/jig.mjs` reached a project's whole-tree lint as project code, and nothing said so first.
test("an upgrade that places the bundle into a project with a linter or formatter names that tool's ignore as a manual step", async (t) => {
  const lintStep = (steps: readonly string[], tool: string): string | undefined => steps.find((s) => s.startsWith(`Add \`.ai/scripts/**\` to ${tool}'s ignores`));
  /** A project of 0.16.0 or later that has no bundle yet (a project before 1.0.0), with `files` committed. */
  const withoutBundle = async (files: Record<string, string>): Promise<string> => {
    const dir = await unitProject(t);
    git(dir, "rm", "-q", ".ai/scripts/jig.mjs");
    for (const [rel, body] of Object.entries(files)) writeFile(dir, rel, body);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "a project before the bundle");
    return dir;
  };

  // Config files: each tool is named, ESLint, Prettier and Biome.
  const files = await withoutBundle({ "eslint.config.mjs": "export default [];\n", ".prettierrc": "{}\n", "biome.json": "{}\n" });
  const dry = await upgrade(files, ["--from", sourceV2(), "--dry-run", "--json"]);
  assert.equal(dry.code, 0, both(dry));
  const steps = envelope(dry).data["manual_steps"] as string[];
  for (const tool of ["ESLint", "Prettier", "Biome"]) assert.ok(lintStep(steps, tool) !== undefined, `${tool}:\n${steps.join("\n")}`);

  // The keys of package.json count as a configuration too; a tool without one is not named.
  const keys = await withoutBundle({ "package.json": `${JSON.stringify({ name: "p", eslintConfig: {}, prettier: {} })}\n` });
  const byKeys = envelope(await upgrade(keys, ["--from", sourceV2(), "--dry-run", "--json"])).data["manual_steps"] as string[];
  assert.ok(lintStep(byKeys, "ESLint") !== undefined && lintStep(byKeys, "Prettier") !== undefined, byKeys.join("\n"));
  assert.equal(lintStep(byKeys, "Biome"), undefined, byKeys.join("\n"));

  // The real run's commit says it too.
  localConfig(files, "agent.git: commit");
  const run = await upgrade(files, ["--from", sourceV2()]);
  assert.equal(run.code, 0, both(run));
  assert.match(message(files), /Add `\.ai\/scripts\/\*\*` to ESLint's ignores/);

  // No linter configuration: nothing to say.
  const bare = await withoutBundle({});
  assert.deepEqual(envelope(await upgrade(bare, ["--from", sourceV2(), "--dry-run", "--json"])).data["manual_steps"], []);

  // The bundle is already there: the person was told when it came, so a later upgrade says nothing.
  const placed = await unitProject(t);
  writeFile(placed, "eslint.config.mjs", "export default [];\n");
  git(placed, "add", "-A");
  git(placed, "commit", "-q", "-m", "a linter");
  assert.deepEqual(envelope(await upgrade(placed, ["--from", sourceV2(), "--dry-run", "--json"])).data["manual_steps"], []);
});

const report = (branch: string, kept = "N"): string =>
  [
    `upgrade: working on branch ${branch}, cut from main`,
    "delete .ai/profiles/generic/profile.yaml",
    "keep-modified .ai/scripts/jig-notify-hook",
    "replace .ai/templates/spec/spec.md",
    "keep-conflict .claude/skills/jig-newthing/SKILL.md",
    "replace .claude/skills/jig-review/SKILL.md",
    "replace .claude/skills/jig-verify/SKILL.md",
    "install .codex/skills/jig-newthing/SKILL.md",
    "replace .codex/skills/jig-review/SKILL.md",
    "replace .codex/skills/jig-verify/SKILL.md",
    "keep-malformed AGENTS.md (Jig section)",
    "  expected one <!-- jig:begin --> and one <!-- jig:end -->, in that order",
    `jig upgrade: 6 placed, ${kept} kept, 1 removed, 1 conflict(s); manifest updated`,
    "upgrade: the change is staged; commit it with `git commit -F .ai/runtime/upgrade/message`",
    `next: this upgrade is on branch ${branch}; once it is merged into main, merge that into the branches still in progress`,
    "next: to go back to what you were doing: `git checkout main`",
    "",
  ].join("\n");

test("a pipe gets the report line by line, one per path, with the kept count the only thing not pinned", async (t) => {
  const { dir, src } = await reportScenario(t);
  const r = await upgrade(dir, ["--from", src]);
  assert.equal(r.code, 0, both(r));
  assert.equal(both(r).replace(/^(jig upgrade: 6 placed, )[0-9]+( kept)/m, "$1N$2"), report(BRANCH));
});

test("a terminal groups the replacements and keeps the rest, in the words of its level, with the summary after every expanded line", async (t) => {
  const { dir, src } = await reportScenario(t);
  const r = await upgrade(dir, ["--from", src], { env: { JIG_TERMINAL: "1", NO_COLOR: "1" } });
  assert.equal(r.code, 0, both(r));
  const out = both(r);
  assert.match(out, /^ok {4}replace 5 file\(s\): \.ai\/templates, \.claude\/skills \(2\), \.codex\/skills \(2\)$/m);
  assert.doesNotMatch(out, /replace \.ai\/templates\/spec\/spec\.md/);
  assert.match(out, /^ok {4}install \.codex\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.match(out, /^ok {4}delete \.ai\/profiles\/generic\/profile\.yaml$/m);
  assert.match(out, /^warn {2}keep-modified \.ai\/scripts\/jig-notify-hook$/m);
  assert.match(out, /^warn {2}keep-conflict \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.match(out, /^warn {2}keep-malformed AGENTS\.md \(Jig section\)$/m);
  assert.match(out, /^ {6}note: expected one <!-- jig:begin --> and one <!-- jig:end -->, in that order$/m);
  assert.match(out, new RegExp(`^upgrade: working on branch ${esc(BRANCH)}, cut from main$`, "m"));
  // The grouped line comes right before the summary, after every expanded one.
  const lines = out.split("\n");
  const summary = lines.findIndex((l) => l.startsWith("jig upgrade: 6 placed, "));
  assert.match(lines[summary - 1] as string, /^ok {4}replace 5 file\(s\): /);
  // The commit message carries the summary in plain words.
  assert.match(read(dir, ".ai/runtime/upgrade/message"), /jig upgrade: 6 placed, /);
});

test("a terminal colours the level words, and the commit message has no colour in it", async (t) => {
  const { dir, src } = await reportScenario(t);
  const r = await upgrade(dir, ["--from", src], { env: { JIG_TERMINAL: "1", TERM: "xterm" } });
  assert.equal(r.code, 0, both(r));
  const esc0 = String.fromCharCode(27);
  assert.ok(r.out.includes(`${esc0}[32mok${esc0}[0m    replace 5 file(s): `), r.out);
  assert.ok(r.out.includes(`${esc0}[33mwarn${esc0}[0m  keep-modified .ai/scripts/jig-notify-hook`), r.out);
  assert.equal(read(dir, ".ai/runtime/upgrade/message").includes(esc0), false);
});

test("a terminal reader still hears what is not installed, under the fail line", async (t) => {
  const dir = await installedProject(t);
  // The install check asks the source the project's own jig finds (pinned here), which holds a skill this run's source lacks.
  const r = await upgrade(dir, ["--from", sharedSource()], { env: { JIG_SOURCE: sourceV2(), JIG_TERMINAL: "1", NO_COLOR: "1" } });
  assert.equal(r.code, 0, both(r));
  assert.match(r.out, /^fail {2}[0-9]+ item\(s\) still not installed; run `jig upgrade` again$/m);
  assert.match(r.out, /^ {6}install \.claude\/skills\/jig-newthing\/SKILL\.md$/m);
  assert.equal(exists(dir, ".claude/skills/jig-newthing/SKILL.md"), false);
});

test("--json reports a committed upgrade on one line, with its commit, and its text on stderr", async (t) => {
  const dir = await unitProject(t);
  localConfig(dir, "agent.git: commit");
  const from = /^jig\.version: (.*)$/m.exec(read(dir, ".ai/manifest"))?.[1] ?? "";
  const r = await upgrade(dir, ["--from", sourceV2(), "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n").filter((l) => l !== "").length, 1, `stdout held more than one line: ${r.out}`);
  const sha = git(dir, "rev-parse", "HEAD").trim();
  assert.ok(r.out.includes(`"data":{"mode":"copy","dry_run":false,"from":"${from}","to":"${RUNNING}","outcome":"upgraded","files":{"placed":`), r.out);
  assert.ok(
    r.out.includes(
      `"git":{"level":"commit","branch":"${BRANCH}","commit":"${sha}","pushed":false,"pull_request":null,"merged":false,"level_key":"agent.git","path":"checkout","ignored":[],"fell_back":null,"merge_by":"agent","not_merged":null,"base":null,"superseded":[]}`,
    ),
    r.out,
  );
  assert.ok(r.out.includes('"would_stop":[]'), r.out);
  assert.match(r.err, /committed /);
});

test("--json reports a planned run, a staged upgrade, and an upgrade with nothing to do", async (t) => {
  const dir = await unitProject(t);
  const dry = await upgrade(dir, ["--from", sourceV2(), "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(envelope(dry).data["dry_run"], true);
  assert.equal(envelope(dry).data["outcome"], "planned");
  assert.equal(envelope(dry).data["git"], null);

  const staged = await upgrade(dir, ["--from", sourceV2(), "--json"]);
  assert.equal(staged.code, 0, staged.err);
  assert.equal(envelope(staged).data["outcome"], "staged");
  assert.ok(staged.out.includes(`"git":{"level":"none","branch":"${BRANCH}","commit":null,"pushed":false`), staged.out);

  // The same source of a project that already has all of it: nothing to do, and no git to report.
  const same = await unitProject(t);
  const nothing = await upgrade(same, ["--from", sharedSource(), "--json"]);
  assert.equal(nothing.code, 0, nothing.err);
  assert.equal(envelope(nothing).data["outcome"], "nothing-to-do");
  assert.equal(envelope(nothing).data["git"], null);
});

test("--json refuses a blocked run with its code and changes nothing; a bad argument is a usage error", async (t) => {
  const dir = await unitProject(t);
  const head = git(dir, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(dir, "README.md"), "work\n");
  git(dir, "add", "README.md");

  const r = await upgrade(dir, ["--from", sourceV2(), "--json"]);
  assert.equal(r.code, 1);
  const error = envelope(r).error;
  assert.equal(error?.code, "upgrade-blocked");
  assert.ok(error?.message.startsWith("upgrade: nothing was changed:\n  - the working tree has uncommitted changes"), error?.message);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(branchOf(dir), "main");

  const bogus = await upgrade(dir, ["--bogus", "--json"]);
  assert.equal(bogus.code, 1);
  assert.deepEqual(envelope(bogus).error, { code: "usage", message: "upgrade: unknown argument: --bogus" });
  const missing = await upgrade(dir, ["--json", "--from"]);
  assert.equal(missing.code, 1);
  assert.deepEqual(envelope(missing).error, { code: "usage", message: "upgrade: --from requires a value" });
});
});
