// `jig status`, its first part: what the report says about the install, the clone's own settings, agent.git, drift, proposals,
// sources, specs and the hooks and instruction files (task bash-tests-to-ts-5, block ST1). Moved from tests/status.t.sh at v0.51.2:
// not_initialised, initialised_no_drift_no_tasks, hints_a_directory_of_repositories_worktree_share_should_name, the config.local and agent.git
// scenarios, reports_drift, the proposals, sources changed and specs counts, housekeeping_age, the session hook and instructions lines,
// names_an_unreached_profile, and `needs consolidation`. Each runs the port in-process in a copy of one installed project.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, plainRepo } from "./fixture-helpers.ts";
import { asInstalled, installed, projectVersion, report, reportLines, sharedSource, status, withNode } from "./status-head-helpers.ts";
import { git, jig, ok, readFile, writeFile } from "./task-helpers.ts";

const has = (out: string, line: string): void => assert.ok(reportLines(out).includes(line), `no line ${JSON.stringify(line)} in:\n${out}`);
const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

test("a repository Jig is not installed in says so and names jig init", async (t) => {
  const dir = plainRepo(t);
  const r = await status(dir);
  assert.equal(r.code, 0, r.err);
  hasPart(r.out, "jig ");
  has(r.out, "initialised: no");
  hasPart(r.out, "jig init");
});

test("an installed project with nothing in it reports its install, no drift, no tasks, no proposals, no specs and no housekeeping run", async (t) => {
  const dir = await installed(t);
  const out = await report(dir);
  has(out, "initialised: yes");
  assert.ok(reportLines(out).some((l) => l.startsWith("manifest: version=") && l.includes(" mode=copy")), out);
  has(out, "drift: 0 modified, 0 missing");
  has(out, "no active tasks");
  has(out, "housekeeping: never");
  has(out, "proposals: none");
  has(out, "specs: none");
  has(out, "current task: none");
  // No clone-local settings file: nothing about it.
  lacks(out, "config.local:");
  // A fresh install: both instruction files are Jig's own and unchanged, and no profile is out of reach.
  has(out, "instructions (claude): ok");
  has(out, "instructions (codex): ok");
  lacks(out, "profiles unreached");
  // Claude has a session hook to install, Codex has none: a permanent "not installed" line nobody can clear is noise.
  has(out, "session hook (claude): not installed");
  lacks(out, "session hook (codex)");
  assert.equal(projectVersion(dir), /^manifest: version=(\S+)/m.exec(out)?.[1]);
});

test("status run through the project's installed copy reports the same install", async (t) => {
  const dir = await installed(t);
  const out = await report(dir, asInstalled(dir));
  has(out, "initialised: yes");
  hasPart(out, "drift: 0 modified, 0 missing");
});

test("housekeeping says how long ago it ran: never, then days", async (t) => {
  const dir = await installed(t);
  has(await report(dir), "housekeeping: never");
  fs.writeFileSync(path.join(dir, ".ai", "runtime", "last-housekeeping"), "");
  has(await report(dir), "housekeeping: 0 days ago");
});

test("a directory of separate repositories is a hint to name in worktree.share, unless the project finishes its worktrees itself or names it", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, ".gitignore"), "packages/\nvendor/\nlinked/\n");
  const repoAt = (rel: string): void => {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    git(path.join(dir, rel), "init", "-q");
  };
  repoAt("packages/alpha");
  // Two levels down, as composer --prefer-source leaves it: not a candidate.
  repoAt("vendor/acme/lib");
  // A `.git` file is a worktree, not a package.
  writeFile(dir, "linked/tree/.git", "gitdir: /nowhere\n");
  // Not ignored: git sees it, and sharing it would strand a worktree.
  repoAt("seen/one");

  let out = await report(dir);
  has(
    out,
    "hint: packages/ holds separate repositories a task worktree cannot reach; for a task that edits them: `jig task bootstrap <id> --share packages`; for every task: add `worktree.share: [packages]` to .ai/config.yaml",
  );
  lacks(out, "hint: vendor/");
  lacks(out, "hint: linked/");
  lacks(out, "hint: seen/");

  // A project that finishes its worktrees with its own command has taken this on itself: no hint.
  const before = readFile(dir, ".ai/config.yaml");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "worktree.setup: make worktree-setup\n");
  lacks(await report(dir), "holds separate repositories");
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), before);

  // Declared with the slash the docs show it with, as the bootstrap reads it.
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "worktree.share: [packages/]\n");
  out = await report(dir);
  lacks(out, "holds separate repositories");
});

test("config.local names the keys the clone's own file sets and the ones it ignores, and says nothing while the file is gitignored", async (t) => {
  const dir = await installed(t);
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "housekeeping.cadence: 3d\ngit.base_branch: other\n");
  let out = await report(dir);
  hasPart(out, "config.local: housekeeping.cadence=3d");
  hasPart(out, "config.local: ignored git.base_branch (not a local key)");
  lacks(out, "not ignored by git");

  // verify.full_run is not a local key: a contributor cannot flip the CI-backed narrowing mode for themselves alone.
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "verify.full_run: ci\n");
  out = await report(dir);
  hasPart(out, "config.local: ignored verify.full_run (not a local key)");
});

test("config.local warns when the clone's settings file is not ignored by git", async (t) => {
  const dir = await installed(t);
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "housekeeping.cadence: 3d\n");
  const kept = readFile(dir, ".gitignore")
    .split("\n")
    .filter((l) => !l.includes("config.local.yaml"))
    .join("\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), kept);
  hasPart(await report(dir), "config.local: .ai/config.local.yaml is not ignored by git and can be committed (fix: jig init)");
});

test("agent.git is named with the review queue it feeds, none by default, and an invalid value is said to be one", async (t) => {
  const dir = await installed(t);
  has(await report(dir), "agent.git: none (review queue: uncommitted files)");
  const queues: Record<string, string> = {
    commit: "unpushed commits",
    push: "pushed branches without a pull request",
    pr: "open pull requests",
    merge: "pull requests left open: red or silent CI, a draft, branch protection",
  };
  for (const [level, queue] of Object.entries(queues)) {
    fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), `agent.git: ${level}\n`);
    hasPart(await report(dir), `agent.git: ${level} (review queue: ${queue})`);
  }
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "agent.git: yolo\n");
  hasPart(await report(dir), "agent.git: invalid value yolo (expected none|commit|push|pr|merge)");
});

test("autopilot.git is always named with the key it comes from", async (t) => {
  const dir = await installed(t);
  has(await report(dir), "autopilot.git: none (from agent.git)");
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "agent.git: pr\nautopilot.git: merge\n");
  hasPart(await report(dir), "autopilot.git: merge (from autopilot.git)");
  fs.writeFileSync(path.join(dir, ".ai", "config.local.yaml"), "autopilot.git: yolo\n");
  hasPart(await report(dir), "autopilot.git: invalid value yolo (expected none|commit|push|pr|merge)");
});

test("a setting that decides what one person's agent does is ignored in the project's config, and said so", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "autopilot.unattended: true\nagent.ci_timeout: 5\n");
  let out = await report(dir);
  hasPart(out, "config.local: autopilot.unattended in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)");
  hasPart(out, "config.local: agent.ci_timeout in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)");

  // agent.git: a value committed there would hand every contributor's agent the same git rights.
  const dir2 = await installed(t);
  fs.appendFileSync(path.join(dir2, ".ai", "config.yaml"), "agent.git: pr\n");
  out = await report(dir2);
  hasPart(out, "config.local: agent.git in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)");
  // The effective level still comes from the default, not the ignored value.
  hasPart(out, "agent.git: none (review queue: uncommitted files)");

  // With no local file at all the warning is the same.
  const dir3 = await installed(t);
  assert.ok(!fs.existsSync(path.join(dir3, ".ai", "config.local.yaml")));
  fs.appendFileSync(path.join(dir3, ".ai", "config.yaml"), "agent.git: commit\n");
  hasPart(await report(dir3), "config.local: agent.git in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)");
});

test("drift names a modified and a missing framework file", async (t) => {
  const dir = await installed(t);
  fs.appendFileSync(path.join(dir, ".ai", "scripts", "jig-notify-hook"), "\n# drift\n");
  fs.rmSync(path.join(dir, ".ai", "profiles", "generic", "profile.yaml"));
  const out = await report(dir);
  hasPart(out, "drift: 1 modified, 1 missing");
  hasPart(out, "modified:");
  hasPart(out, ".ai/scripts/jig-notify-hook");
  hasPart(out, "missing:");
  hasPart(out, ".ai/profiles/generic/profile.yaml");
});

test("proposals are counted by status, the way knowledge proposed lists them", async (t) => {
  const dir = await installed(t);
  await ok(dir, ["knowledge", "new", "feature", "one"]);
  await ok(dir, ["knowledge", "new", "feature", "two"]);
  await ok(dir, ["knowledge", "new", "feature", "three"]);
  for (const name of ["one", "two"]) {
    const rel = `.ai/knowledge/features/${name}.md`;
    fs.writeFileSync(path.join(dir, rel), readFile(dir, rel).replace(/^status: active/m, "status: proposed"));
  }
  // "three" stays active on purpose, so the count has to filter by status rather than count every document.
  const out = await report(dir);
  has(out, "proposals: 2 awaiting decision (jig knowledge proposed)");
  lacks(out, "proposals: none");
  const listing = await jig(dir, ["knowledge", "proposed"]);
  assert.equal(listing.code, 0, listing.err);
  assert.equal(listing.out.split("\n").filter((l) => l.startsWith("proposed:  ")).length, 2, listing.out);
});

test("sources changed counts an accepted stub whose linked source was edited since, and is silent when none was", async (t) => {
  const dir = await installed(t);
  writeFile(dir, "docs/x.md", "line one\n");
  commitAll(dir, "add docs/x.md");
  await ok(dir, ["knowledge", "new", "convention", "stub", "--source", "docs/x.md", "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "accept", "convention-stub"]);
  lacks(await report(dir), "sources changed:");
  fs.appendFileSync(path.join(dir, "docs", "x.md"), "line two\n");
  has(await report(dir), "sources changed: 1 (jig knowledge sources)");
});

test("specs are counted, an incomplete one too, and a directory that is no spec id is not", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
  writeFile(dir, ".ai/specs/idea-a/roadmap.md", "- [ ] item\n");
  fs.mkdirSync(path.join(dir, ".ai", "specs", ".hidden"), { recursive: true });
  let out = await report(dir);
  has(out, "specs: 1 (jig spec list)");
  // idea-b has no roadmap.md: an incomplete spec still counts.
  writeFile(dir, ".ai/specs/idea-b/spec.md", "# Idea B\n");
  out = await report(dir);
  has(out, "specs: 2 (jig spec list)");
  lacks(out, "specs: none");
});

test("a task housekeeping flagged for consolidation is counted, and nothing is said when none is", async (t) => {
  const dir = await installed(t);
  writeFile(dir, ".ai/runtime/housekeeping.log", "2026-09-10T00:00:00Z task=t1 status=consolidated remote=merged via=ancestry action=purge\n");
  lacks(await report(dir), "needs consolidation");
  writeFile(dir, ".ai/runtime/housekeeping.log", "2026-09-10T00:00:00Z task=t1 status=active remote=merged via=ancestry action=preserve flags=needs-consolidation\n");
  hasPart(await report(dir), "needs consolidation: 1 task(s)");
});

test("the session hook line follows settings.json, and is named only for a runtime that has such a hook", async (t) => {
  const dir = await installed(t);
  has(await report(dir), "session hook (claude): not installed");
  writeFile(
    dir,
    ".claude/settings.json",
    '{ "hooks": {\n' +
      '  "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],\n' +
      '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-session-end-hook" } ] } ]\n' +
      "} }\n",
  );
  // The installed copy has no bundle beside its launcher: both hooks would reach bash, which the port does not run (status-report-lines.test.ts
  // holds that word). With the bundle beside it, the hooks reach the port and the line says installed.
  fs.writeFileSync(path.join(dir, ".ai", "scripts", "jig.mjs"), "");
  const out = await report(dir, withNode);
  has(out, "session hook (claude): installed");
  lacks(out, "session hook (codex)");
});

test("the instruction files are checked: ok after an init, a foreign file kept, a missing, an unmarked and a changed Jig section are each named", async (t) => {
  // A repository that has its own AGENTS.md: the init keeps it and adds no Jig section to it.
  const foreign = plainRepo(t);
  writeFile(foreign, "AGENTS.md", "# Our own rules\n");
  await ok(foreign, ["init", "--from", sharedSource()]);
  let out = await report(foreign);
  hasPart(out, "instructions (codex): no Jig section in AGENTS.md");
  hasPart(out, "instructions (claude): no Jig section in CLAUDE.md");

  const missing = await installed(t);
  fs.rmSync(path.join(missing, "AGENTS.md"));
  out = await report(missing);
  hasPart(out, "instructions (codex): no Jig section in AGENTS.md");
  hasPart(out, "instructions (claude): no Jig section in CLAUDE.md");

  // Connected is not the same as reachable: a section nothing updates goes stale where nobody looks.
  const unmarked = await installed(t);
  const agents = readFile(unmarked, "AGENTS.md")
    .split("\n")
    .filter((l) => !/jig:begin|jig:end/.test(l))
    .join("\n");
  fs.writeFileSync(path.join(unmarked, "AGENTS.md"), agents);
  out = await report(unmarked);
  hasPart(out, "instructions (codex): Jig section in AGENTS.md is not marked");
  hasPart(out, "upgrades cannot reach it");

  const changed = await installed(t);
  fs.writeFileSync(path.join(changed, "AGENTS.md"), readFile(changed, "AGENTS.md").replace(/^## Read first$/m, "## Read first (our version)"));
  hasPart(await report(changed), "instructions (codex): Jig section in AGENTS.md was changed here");
});

test("a profile directory no adapter reaches is named", async (t) => {
  const dir = await installed(t);
  lacks(await report(dir), "profiles unreached");
  writeFile(dir, ".ai/profiles/warehouse/profile.yaml", "name: warehouse\n");
  hasPart(await report(dir), "profiles unreached: warehouse");
});
