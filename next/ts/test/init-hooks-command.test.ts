// `jig init --hooks` (core/install/init-hooks.ts, adr-20261221-jig-connects-its-hooks-into-the-runtime-config): the hooks of the
// files git hides, connected in the one copy that asks, and nothing else of the project changed. Layer 2: a tiny installed
// project (a manifest and a config, no framework files), cloned as two people clone it, and the core's `cmdInit`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { HOOK_ENTRIES, hookEntry } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";
import { JigError } from "../src/core/errors.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const RUNNING = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
const CHECK = hookEntry("claude", "check-on-edit") as HookEntry;
const CLAUDE = CHECK.file;
const CODEX = ".codex/hooks.json";
const manifest = (version: string, mode = "copy"): string =>
  `jig.version: ${version}\njig.source: global\njig.mode: ${mode}\nadapters: claude, codex\nhook.claude.check-on-edit: ${hookHash(CHECK.group)} ${CLAUDE}\n---\n`;

/** The origin as the first person left it: the settings files ignored, the record of their hook committed for everybody. */
const origin = repoOnce("init-hooks-command", (t) => {
  const dir = tmpDir(t, "jig-hooks-cmd-");
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", `${CLAUDE}\n${CODEX}\n`);
  writeFile(dir, ".ai/manifest", manifest(RUNNING));
  writeFile(dir, ".ai/config.yaml", "adapters: [claude, codex]\n");
  commitAll(dir, "installed, without CLAUDE.md or .gitkeep");
  return dir;
});

type T = Parameters<typeof origin>[0];

function clone(t: T): string {
  const dir = tmpDir(t);
  git(dir, "clone", "-q", origin(t), ".");
  return dir;
}

async function init(dir: string, ...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const say = (s: string): void => void (out += s);
  try {
    const code = await cmdInit({ ctx: coreCtx(dir), args, cwd: dir, out: { out: say, err: say } });
    return { code, out };
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    return { code: 1, out: `${out}${e.message}\n` };
  }
}

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const there = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

test("in a second clone --hooks connects the hooks the first clone kept to itself, and leaves the working tree clean", async (t) => {
  const dir = clone(t);
  const r = await init(dir, "--hooks", "--session-hook");
  assert.equal(r.code, 0, r.out);
  for (const line of [`install ${CLAUDE} (check-on-edit hook)`, `install ${CLAUDE} (session-start hook)`, `install ${CODEX} (check-on-edit hook)`, "Codex asks you to approve"]) assert.ok(r.out.includes(line), r.out);
  assert.ok(!r.out.includes("you removed it"), r.out);
  assert.deepEqual(JSON.parse(read(dir, CLAUDE)).hooks.PostToolUse, [CHECK.group]);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(read(dir, ".ai/manifest"), manifest(RUNNING));

  const again = await init(dir, "--hooks");
  assert.equal(again.code, 0, again.out);
  assert.ok(again.out.includes(`${CLAUDE}: the check-on-edit hook is there already`), again.out);
  assert.equal((await init(dir, "--hooks", "--quiet")).out, "");
});

test("--hooks refuses another version, another flag and a directory with no Jig, and writes nothing", async (t) => {
  const dir = clone(t);
  const untouched = (r: { code: number; out: string }, message: string): void => {
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(message), r.out);
    assert.equal(there(dir, CLAUDE) || there(dir, CODEX), false, r.out);
  };
  writeFile(dir, ".ai/manifest", manifest("0.50.0"));
  untouched(await init(dir, "--hooks"), `init: this jig is ${RUNNING} and the project's is 0.50.0; nothing was changed; run \`jig upgrade\`, then \`.ai/scripts/jig init --hooks\``);
  writeFile(dir, ".ai/manifest", manifest("99.0.0"));
  untouched(await init(dir, "--hooks"), `init: this jig is ${RUNNING} and the project's is 99.0.0; nothing was changed; run \`.ai/scripts/jig init --hooks\``);
  for (const extra of [["--link"], ["--from", "."], ["--adapters", "claude"], ["--profiles", "node"], ["--unreleased"]]) {
    untouched(await init(dir, "--hooks", ...extra), "init: --hooks takes only --session-hook and --quiet");
  }
  fs.rmSync(path.join(dir, ".ai/manifest"));
  untouched(await init(dir, "--hooks"), "run `jig init`");
  // Link mode: the code and the project's files are one thing, so there is no version to compare.
  writeFile(dir, ".ai/manifest", manifest("0.50.0", "link"));
  assert.equal((await init(dir, "--hooks")).code, 0);
});

test("--hooks says of a file that is not hidden how its hook comes, and edits only hidden files", async (t) => {
  const dir = clone(t);
  writeFile(dir, ".gitignore", `${CODEX}\n`);
  const fresh = await init(dir, "--hooks", "--session-hook");
  assert.equal(fresh.code, 0, fresh.out);
  // The record of the manifest says this hook was here and is gone: for a shared file that is a removal.
  assert.ok(fresh.out.includes(`${CLAUDE}: the check-on-edit hook was removed`) && fresh.out.includes('"PostToolUse"'), fresh.out);
  assert.ok(fresh.out.includes(`${CLAUDE}: this project's .gitignore does not hide it, so its hooks come with the project; \`jig init --session-hook\` connects them`), fresh.out);
  assert.equal(there(dir, CLAUDE), false);
  assert.equal(there(dir, CODEX), true);

  fs.writeFileSync(path.join(dir, ".ai/manifest"), manifest(RUNNING).replace(/^hook\..*\n/m, ""));
  assert.ok((await init(dir, "--hooks")).out.includes(`${CLAUDE}: this project's .gitignore does not hide it, so its hooks come with the project; \`jig upgrade\` connects them`));
  writeFile(dir, CLAUDE, `${JSON.stringify({ hooks: { PostToolUse: [CHECK.group] } })}\n`);
  assert.ok((await init(dir, "--hooks")).out.includes(`${CLAUDE}: the check-on-edit hook is there already`));
  // Connected in the person's own settings only: that file is the one named.
  fs.renameSync(path.join(dir, CLAUDE), path.join(dir, ".claude/settings.local.json"));
  const local = await init(dir, "--hooks");
  assert.ok(local.out.includes(".claude/settings.local.json: the check-on-edit hook is there already"), local.out);
});

test("--hooks names a hidden file it cannot edit, with the lines, and one git cannot answer for, and exits 1", { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false }, async (t) => {
  const dir = clone(t);
  writeFile(dir, CLAUDE, "// mine\n{}\n");
  const refused = await init(dir, "--hooks");
  assert.equal(refused.code, 1, refused.out);
  assert.ok(refused.out.includes(`keep-malformed ${CLAUDE}`) && refused.out.includes("not plain JSON") && refused.out.includes('"PostToolUse"'), refused.out);
  assert.equal(read(dir, CLAUDE), "// mine\n{}\n");
  assert.equal(there(dir, CODEX), true, "the other file is still connected");

  writeFile(dir, CLAUDE, `${JSON.stringify({ hooks: { PostToolUse: [CHECK.group, CHECK.group] } })}\n`);
  const twice = await init(dir, "--hooks");
  assert.equal(twice.code, 1, twice.out);
  assert.ok(twice.out.includes(`keep-conflict ${CLAUDE}`) && twice.out.includes('keep only one of the entries that call jig-check-hook; as Jig writes it: "hooks": { "PostToolUse"'), twice.out);
  assert.ok(!twice.out.includes("yourself"), twice.out);

  fs.rmSync(path.join(dir, ".claude"), { recursive: true });
  fs.symlinkSync(tmpDir(t), path.join(dir, ".claude"), "dir");
  const unknown = await init(dir, "--hooks");
  assert.equal(unknown.code, 1, unknown.out);
  assert.ok(unknown.out.includes(`${CLAUDE}: git could not tell whether this file is ignored`), unknown.out);
  assert.deepEqual(HOOK_ENTRIES.filter((e) => e.auto).map((e) => there(dir, e.file)), [false, true]);
});
