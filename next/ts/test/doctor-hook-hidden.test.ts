// What `jig doctor` says of a check-on-edit hook in a file git hides (core/doctor/doctor.ts `checkCheckHooks`,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config): no upgrade brings it, so the fix is `jig init --hooks` in this copy,
// after `jig upgrade` where the project's own code is older than the running jig; a removal is never claimed. A tiny installed project.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkCheckHooks } from "../src/core/doctor/doctor.ts";
import { hookEntry } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const RUNNING = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
const CHECK = hookEntry("claude", "check-on-edit") as HookEntry;
const OLD = { matcher: "Edit", hooks: [{ type: "command", command: "bash .ai/scripts/jig-check-hook --old" }] };
const manifest = (version: string): string =>
  `jig.version: ${version}\njig.source: ${repoRoot}\njig.mode: copy\nadapters: claude\nhook.claude.check-on-edit: ${hookHash(CHECK.group)} ${CHECK.file}\n---\n`;

async function said(dir: string): Promise<string[]> {
  const out: string[] = [];
  await checkCheckHooks(coreCtx(dir), { pass: (c, w) => void out.push(`ok ${c}: ${w}`), warn: (c, w, fix) => void out.push(`warn ${c}: ${w} | ${fix}`) });
  return out;
}

test("doctor on a hidden hook: missing, older, uneditable, and an upgrade first where the project is older", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", `${CHECK.file}\n`);
  writeFile(dir, ".ai/manifest", manifest(RUNNING));
  writeFile(dir, ".ai/scripts/VERSION", `${RUNNING}\n`);
  const name = "check-on-edit hook (claude)";
  const missing = "git ignores .claude/settings.json, so no commit or upgrade brings the hook here; unless it was removed on purpose, run .ai/scripts/jig init --hooks, which connects it in this copy of the project";
  assert.deepEqual(await said(dir), [`warn ${name}: not installed | ${missing}`]);

  // The step follows what `.ai/scripts` holds, whatever the manifest says.
  const holds = (version: string, mode = "copy"): void => {
    writeFile(dir, ".ai/scripts/VERSION", `${version}\n`);
    writeFile(dir, ".ai/manifest", manifest(RUNNING).replace("jig.mode: copy", `jig.mode: ${mode}`));
  };
  const run = "run .ai/scripts/jig init --hooks,";
  holds("0.50.0");
  assert.deepEqual(await said(dir), [`warn ${name}: not installed | ${missing.replace(run, "run jig upgrade, then .ai/scripts/jig init --hooks,")}`]);
  holds("99.0.0");
  assert.deepEqual(await said(dir), [`warn ${name}: not installed | ${missing}`]);
  holds("0.50.0", "link");
  assert.deepEqual(await said(dir), [`warn ${name}: not installed | ${missing.replace(run, "run jig init --hooks,")}`]);
  holds(RUNNING);

  writeFile(dir, CHECK.file, `${JSON.stringify({ hooks: { PostToolUse: [CHECK.group] } })}\n`);
  assert.deepEqual(await said(dir), [`ok ${name}: installed`]);

  const formerly = CHECK.formerly as string[];
  formerly.push(hookHash(OLD));
  t.after(() => void formerly.pop());
  writeFile(dir, CHECK.file, `${JSON.stringify({ hooks: { PostToolUse: [OLD] } })}\n`);
  assert.deepEqual(await said(dir), [`warn ${name}: connected by an older Jig | run .ai/scripts/jig init --hooks, which brings it up to date`]);

  writeFile(dir, CHECK.file, "// mine\n{}\n");
  const [line] = await said(dir);
  assert.match(line ?? "", /^warn .*: not installed \| Jig cannot edit \.claude\/settings\.json \(not plain JSON.*\); run \.ai\/scripts\/jig init --hooks, which prints the lines to add$/);
  fs.rmSync(path.join(dir, CHECK.file));
});
