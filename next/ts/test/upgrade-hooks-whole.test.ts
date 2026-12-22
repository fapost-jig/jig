// The whole `jig upgrade` of a project that has no hook connected (a project from before the upgrade connected them): the
// acceptance of task hooks-on-upgrade. The upgrade connects check-on-edit for both runtimes, ships the two settings files in its
// commit with the record in the manifest, and says how to turn a hook off and what Codex asks of the person. One whole run, the
// one test of its file (convention-test-layers).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { adapterNamed } from "../src/core/install/adapters.ts";
import { HOOK_ENTRIES } from "../src/core/install/hook-entries.ts";
import { has } from "./promote-kit.ts";
import { mergingGh, read, said, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("an upgrade of a project with no hook connects check-on-edit for both runtimes and ships the files with their record", async (t) => {
  const { dir, src } = await wholeOnce(t);
  // The project as an older Jig left it: no hook in the runtimes' files, no record.
  git(dir, "rm", "-q", "-f", ".claude/settings.json", ".codex/hooks.json");
  const manifest = path.join(dir, ".ai/manifest");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^hook\..*\n/gm, ""));
  git(dir, "commit", "-q", "-am", "fixture: a project before hooks were connected");
  git(dir, "push", "-q", "origin", "main");
  const gh = mergingGh(dir, path.join(dir, "origin.git"));

  const r = await wholeRun(dir, ["--from", src], { gh, json: true });
  assert.equal(r.refused, undefined, said(r));
  has(said(r), "install .claude/settings.json (check-on-edit hook)");
  has(said(r), "install .codex/hooks.json (check-on-edit hook)");

  // What the commit of the upgrade holds (merged into main by the fake `gh`): both files and the record that a removal is read against.
  const files = git(dir, "show", "--name-only", "--format=", "main").split("\n");
  assert.ok(files.includes(".claude/settings.json") && files.includes(".codex/hooks.json"), files.join("\n"));
  const committed = git(dir, "show", "main:.ai/manifest");
  for (const e of HOOK_ENTRIES.filter((x) => x.auto)) assert.match(committed, new RegExp(`^hook\\.${e.runtime}\\.${e.hook}: [0-9a-f]{40} ${e.file.replace(".", "\\.")}$`, "m"));

  // `jig doctor` and `jig status` read the hint: nothing is left to paste.
  for (const a of ["claude", "codex"]) assert.equal(adapterNamed(a)?.checkHookHint(dir).text, "", a);
  assert.equal(JSON.parse(read(dir, ".codex/hooks.json")).hooks.PostToolUse.length, 1);

  const message = git(dir, "log", "-1", "--format=%B", "main");
  assert.match(message, /^Hooks connected:\n- check-on-edit hook in \.claude\/settings\.json\n- check-on-edit hook in \.codex\/hooks\.json\n/m);
  assert.match(message, /To turn one off, remove its entry from that file; jig upgrade does not add it back\./);
  assert.match(message, /approve the check-on-edit hook in \/hooks/);

  const data = JSON.parse(r.data ?? "{}") as { hooks: Array<Record<string, string>>; manual_steps: string[] };
  assert.deepEqual(data.hooks, [
    { runtime: "claude", hook: "check-on-edit", file: ".claude/settings.json", action: "install" },
    { runtime: "codex", hook: "check-on-edit", file: ".codex/hooks.json", action: "install" },
  ]);
  assert.ok(data.manual_steps.some((s) => s.includes("/hooks")), data.manual_steps.join("\n"));
});
