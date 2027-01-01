// Which runtime files git hides (core/install/hooks.ts `hiddenFiles`, adr-20261221-jig-connects-its-hooks-into-the-runtime-config,
// amendment for ignored files): only the repository's own `.gitignore` files, only a file git does not track, and a failing git is
// "not hidden". Layer 2, one repository for the file.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hiddenFiles } from "../src/core/install/hooks.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const CLAUDE = ".claude/settings.json";
const CODEX = ".codex/hooks.json";

const project = repoOnce("hooks-hidden-git", (t) => {
  const dir = tmpDir(t, "jig-hidden-git-");
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, "README.md", "# a project\n");
  commitAll(dir, "init");
  return dir;
});

const ask = async (dir: string): Promise<{ hidden: string[]; failed: string[] }> => {
  const a = await hiddenFiles(coreCtx(dir), dir, [CLAUDE, CODEX]);
  return { hidden: [...a.hidden].sort(), failed: [...a.failed].sort() };
};

test("a file the repository's .gitignore hides is hidden, in the root or a nested one, whether or not it is there", async (t) => {
  const dir = project(t);
  assert.deepEqual(await ask(dir), { hidden: [], failed: [] });
  writeFile(dir, ".gitignore", ".claude/\n");
  writeFile(dir, ".codex/.gitignore", "hooks.json\n");
  assert.deepEqual(await ask(dir), { hidden: [CLAUDE, CODEX], failed: [] });
});

test("a negated pattern, a tracked file and a person's own excludes do not hide a file", async (t) => {
  const dir = project(t);
  writeFile(dir, ".gitignore", "*.json\n!settings.json\n");
  writeFile(dir, CODEX, "{}\n");
  git(dir, "add", "-f", CODEX);
  assert.deepEqual(await ask(dir), { hidden: [], failed: [] });

  const own = project(t);
  fs.appendFileSync(path.join(own, ".git/info/exclude"), `${CLAUDE}\n`);
  const personal = path.join(tmpDir(t), ".gitignore");
  fs.writeFileSync(personal, `${CODEX}\n`);
  git(own, "config", "core.excludesFile", personal);
  assert.deepEqual(await ask(own), { hidden: [], failed: [] });
});

test("a file git cannot answer for is not hidden and does not spoil the other's answer", { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false }, async (t) => {
  const dir = project(t);
  writeFile(dir, ".gitignore", "*.json\n");
  fs.mkdirSync(path.join(dir, "elsewhere"));
  fs.symlinkSync(path.join(dir, "elsewhere"), path.join(dir, ".claude"), "dir");
  assert.deepEqual(await ask(dir), { hidden: [CODEX], failed: [CLAUDE] });
  const none = tmpDir(t);
  assert.deepEqual(await ask(none), { hidden: [], failed: [CLAUDE, CODEX] });
});
