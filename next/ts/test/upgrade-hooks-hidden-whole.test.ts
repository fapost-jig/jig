// The whole `jig upgrade` of a project whose settings files git hides, run in the clone of a person who has no hook while the
// manifest still records the first person's (core/install/upgrade.ts): the upgrade stays in Jig's tree, writes neither file,
// leaves the record as it is, says nothing of the files in its commit, and is not pending afterwards. One whole run, the one test
// of its file (convention-test-layers).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { upgradePending } from "../src/core/install/upgrade.ts";
import { has, lacks } from "./promote-kit.ts";
import { exists, mergingGh, runCtx, said, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const CLAUDE = ".claude/settings.json";
const CODEX = ".codex/hooks.json";

test("an upgrade leaves hidden settings files alone, stays in Jig's tree, and is not pending afterwards", async (t) => {
  const { dir, src } = await wholeOnce(t);
  git(dir, "rm", "-q", "-f", CLAUDE, CODEX);
  fs.appendFileSync(path.join(dir, ".gitignore"), `${CLAUDE}\n${CODEX}\n`);
  // Claude's record stays, as the first person committed it; codex has none, so a plan blind to hiding would write its file.
  const manifest = path.join(dir, ".ai/manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^hook\.codex\..*\n/m, ""));
  git(dir, "commit", "-q", "-am", "fixture: the settings files are ignored");
  git(dir, "push", "-q", "origin", "main");
  const records = git(dir, "show", "main:.ai/manifest").split("\n").filter((l) => l.startsWith("hook."));
  assert.equal(records.length, 1);
  const gh = mergingGh(dir, path.join(dir, "origin.git"));

  const r = await wholeRun(dir, ["--from", src], { gh, json: true });
  assert.equal(r.refused, undefined, said(r));
  has(said(r), `keep-ignored ${CLAUDE} (check-on-edit hook)`);
  has(said(r), `keep-ignored ${CODEX} (check-on-edit hook)`);
  has(said(r), "here once this version is merged");
  lacks(said(r), "you removed it");
  const data = JSON.parse(r.data ?? "{}") as { git: { path: string; fell_back: string | null; merged: boolean }; manual_steps: string[] };
  assert.deepEqual([data.git.path, data.git.merged], ["tree", true], said(r));
  assert.equal(data.manual_steps.filter((s) => s.includes("settings") || s.includes("/hooks")).length, 0, data.manual_steps.join("\n"));
  assert.equal(exists(dir, CLAUDE) || exists(dir, CODEX), false);
  assert.deepEqual(git(dir, "show", "main:.ai/manifest").split("\n").filter((l) => l.startsWith("hook.")), records);
  lacks(git(dir, "log", "-1", "--format=%B", "main"), "settings.json");

  // As the project's own copy asks it: the source is the one the manifest records.
  const pending = await upgradePending({ ...runCtx(dir, { gh }), lib: path.join(dir, ".ai", "scripts", "lib") });
  assert.equal(pending.code, 0);
  assert.deepEqual(pending.lines.filter((l) => l.includes("settings") || l.includes("hooks.json")), []);
});
