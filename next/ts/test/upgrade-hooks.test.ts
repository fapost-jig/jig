// What `jig upgrade` does about the hooks of the runtimes (core/install/upgrade.ts `doHooks`, core/install/hooks.ts,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config), layer 2 on the tiny project of upgrade-kit.ts: the step is run
// as its phase, over a project whose config names both adapters. A whole run is in upgrade-hooks-whole.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { HOOK_ENTRIES, hookKey } from "../src/core/install/hook-entries.ts";
import { hookRecords } from "../src/core/install/hooks.ts";
import { writeManifest } from "../src/core/install/manifest.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";
import { git, writeFile } from "./kit.ts";
import { read, exists, tiny, upgradeRun } from "./upgrade-kit.ts";

const project = tiny("github");
const noSymlinks = { skip: process.platform === "win32" ? "symbolic links need a privilege on Windows" : false };
const CLAUDE = HOOK_ENTRIES.find((e) => e.runtime === "claude" && e.hook === "check-on-edit");
const CODEX = HOOK_ENTRIES.find((e) => e.runtime === "codex");
assert.ok(CLAUDE !== undefined && CODEX !== undefined);

const list = (out: string): string[] => out.split("\n").filter((l) => /^(install|replace|already-placed|keep-)/.test(l));

/** The tiny project's manifest with a `hook.*` line added to its header. */
function recordIn(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai/manifest");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^---$/m, `${key}: ${value}\n---`));
}

/** The Codex group of releases up to 1.8: its Windows command ran `bash` from PATH in the session's folder. */
const FORMER_CODEX = { matcher: "apply_patch", hooks: [{ type: "command", command: 'bash "$(git rev-parse --show-toplevel)/.ai/scripts/jig-check-hook"', commandWindows: "bash .ai/scripts/jig-check-hook", timeout: 60 }] };
const FORMER_HASH = "e3b310ebbcfe691f705240d45b5ad0ad77c4913b";
const WINDOWS_STEP = "- On Windows, approve the check-on-edit hook again in /hooks: its Windows command changed, and Codex skips a changed hook until you do. On macOS and Linux an approval you gave stands.";
const ANY_STEP = "- Open Codex and approve the check-on-edit hook in /hooks: Codex runs a hook only after you approve it.";

/** The tiny project with `group` in its Codex file, recorded in the manifest as Jig's. */
function withCodexGroup(dir: string, group: object): void {
  writeFile(dir, ".codex/hooks.json", `${JSON.stringify({ hooks: { PostToolUse: [group] } }, null, 2)}\n`);
  recordIn(dir, "hook.codex.check-on-edit", `${hookHash(group as never)} .codex/hooks.json`);
}

describe("upgrade: hooks", () => {
  test("the former Codex group is replaced in place, and only Windows is told to approve it again", async (t) => {
    const dir = project(t);
    assert.equal(hookHash(FORMER_CODEX), FORMER_HASH);
    withCodexGroup(dir, FORMER_CODEX);
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.ok(list(r.out()).includes("replace .codex/hooks.json (check-on-edit hook)"), r.out());
    assert.deepEqual(JSON.parse(read(dir, ".codex/hooks.json")).hooks.PostToolUse, [CODEX?.group]);
    assert.notEqual(hookHash(CODEX!.group), FORMER_HASH);
    assert.equal(r.u.hooks.records.get("hook.codex.check-on-edit"), `${hookHash(CODEX!.group)} .codex/hooks.json`);
    const steps = await r.u.manualSteps("1.8.0");
    assert.ok(steps.includes(WINDOWS_STEP) && !steps.includes(ANY_STEP), steps.join("\n"));
  });

  test("a replacement of any other former group asks for approval on every system", async (t) => {
    const dir = project(t);
    withCodexGroup(dir, { matcher: "apply_patch", hooks: [{ type: "command", command: "bash .ai/scripts/jig-check-hook", timeout: 30 }] });
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.ok(list(r.out()).includes("replace .codex/hooks.json (check-on-edit hook)"), r.out());
    const steps = await r.u.manualSteps("1.8.0");
    assert.ok(steps.includes(ANY_STEP) && !steps.includes(WINDOWS_STEP), steps.join("\n"));
  });

  test("the former group in a file git hides is kept by an upgrade, which asks for no approval", async (t) => {
    const dir = project(t);
    writeFile(dir, ".gitignore", ".codex/hooks.json\n");
    const text = `${JSON.stringify({ hooks: { PostToolUse: [FORMER_CODEX] } })}\n`;
    writeFile(dir, ".codex/hooks.json", text);
    const r = upgradeRun(dir);
    r.u.doHooks(false, await r.u.hiddenHooks());
    assert.ok(list(r.out()).includes("keep-ignored .codex/hooks.json (check-on-edit hook)"), r.out());
    assert.match(r.out(), /to bring the hook up to date in this copy/);
    assert.equal(read(dir, ".codex/hooks.json"), text);
    const steps = await r.u.manualSteps("1.8.0");
    assert.ok(!steps.includes(ANY_STEP) && !steps.includes(WINDOWS_STEP), steps.join("\n"));
  });

  test("a dry run says what it would connect, in the verbs of every file, and writes nothing", (t) => {
    const dir = project(t);
    const r = upgradeRun(dir);
    r.u.doHooks(true);
    assert.deepEqual(list(r.out()), ["install .claude/settings.json (check-on-edit hook)", "install .codex/hooks.json (check-on-edit hook)"]);
    assert.equal(exists(dir, ".claude/settings.json") || exists(dir, ".codex/hooks.json"), false, "a dry run wrote a settings file");
    assert.deepEqual(r.u.d.hooks.map((h) => [h.runtime, h.hook, h.file, h.action]), [
      ["claude", "check-on-edit", ".claude/settings.json", "install"],
      ["codex", "check-on-edit", ".codex/hooks.json", "install"],
    ]);
  });

  test("a real run connects both runtimes, keeps a file's own keys, and records what it wrote", (t) => {
    const dir = project(t);
    const mine = '{\n  "permissions": { "allow": ["Bash(ls)"] }\n}\n';
    writeFile(dir, ".claude/settings.json", mine);
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    const claude = JSON.parse(read(dir, ".claude/settings.json"));
    assert.deepEqual(claude.permissions, { allow: ["Bash(ls)"] });
    assert.deepEqual(claude.hooks.PostToolUse, [CLAUDE?.group]);
    assert.ok(read(dir, ".claude/settings.json").startsWith(mine.slice(0, -3)), "the bytes before the insertion changed");
    assert.deepEqual(JSON.parse(read(dir, ".codex/hooks.json")).hooks.PostToolUse, [CODEX?.group]);
    assert.equal(r.u.hooks.records.get("hook.claude.check-on-edit"), `${hookHash(CLAUDE!.group)} .claude/settings.json`);
    assert.equal(r.u.hooks.records.get("hook.codex.check-on-edit"), `${hookHash(CODEX!.group)} .codex/hooks.json`);
    assert.deepEqual(r.u.hooks.files, [".claude/settings.json", ".codex/hooks.json"]);
  });

  test("a hook the person removed stays removed: keep-removed, nothing written, the record kept", (t) => {
    const dir = project(t);
    recordIn(dir, "hook.claude.check-on-edit", `${hookHash(CLAUDE!.group)} .claude/settings.json`);
    writeFile(dir, ".claude/settings.json", "{}\n");
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.match(r.out(), /^keep-removed \.claude\/settings\.json \(check-on-edit hook\)\n {2}you removed it; jig upgrade does not add it back$/m);
    assert.equal(read(dir, ".claude/settings.json"), "{}\n");
    assert.equal(r.u.hooks.records.get("hook.claude.check-on-edit"), `${hookHash(CLAUDE!.group)} .claude/settings.json`);
    // The file's deletion as a whole is the same removal.
    fs.rmSync(path.join(dir, ".claude/settings.json"));
    const again = upgradeRun(dir);
    again.u.doHooks(false);
    assert.match(again.out(), /^keep-removed \.claude\/settings\.json /m);
    assert.equal(exists(dir, ".claude/settings.json"), false);
  });

  test("a hook connected in settings.local.json is not added to settings.json as well", (t) => {
    const dir = project(t);
    writeFile(dir, ".claude/settings.local.json", '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-check-hook" } ] } ] } }\n');
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.deepEqual(list(r.out()), ["install .codex/hooks.json (check-on-edit hook)"]);
    assert.equal(exists(dir, ".claude/settings.json"), false);
  });

  test("a settings file that is not plain JSON is refused by name, with its reason, and left as it is", (t) => {
    const dir = project(t);
    const text = '{\n  // my settings\n  "a": 1\n}\n';
    writeFile(dir, ".claude/settings.json", text);
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.match(r.out(), /^keep-malformed \.claude\/settings\.json\n {2}not plain JSON/m);
    assert.equal(read(dir, ".claude/settings.json"), text);
    assert.ok(r.u.hooks.malformed.length === 1, "the lines to paste are for the manual steps");
    assert.equal(r.u.hooks.records.has("hook.claude.check-on-edit"), false);
  });

  test("a settings file that cannot be written is a refusal, not a crash", (t) => {
    const dir = project(t);
    writeFile(dir, ".claude", "a file where the directory goes\n");
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.match(r.out(), /^keep-malformed \.claude\/settings\.json\n {2}.*not a directory/m);
    assert.equal(read(dir, ".claude"), "a file where the directory goes\n");
  });

  test("a settings file that is a symbolic link is not written through", { ...noSymlinks }, (t) => {
    const dir = project(t);
    writeFile(dir, "outside/real.json", '{ "mine": true }\n');
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.symlinkSync(path.join(dir, "outside", "real.json"), path.join(dir, ".claude", "settings.json"));
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    assert.match(r.out(), /^keep-malformed \.claude\/settings\.json\n {2}it is a symbolic link/m);
    assert.equal(read(dir, "outside/real.json"), '{ "mine": true }\n');
  });

  test("a settings file keeps its permission bits when the hook is inserted", { skip: process.platform === "win32" ? "modes do not apply on Windows" : false }, (t) => {
    const dir = project(t);
    writeFile(dir, ".claude/settings.json", "{}\n");
    fs.chmodSync(path.join(dir, ".claude/settings.json"), 0o600);
    upgradeRun(dir).u.doHooks(false);
    assert.match(read(dir, ".claude/settings.json"), /jig-check-hook/);
    assert.equal(fs.statSync(path.join(dir, ".claude/settings.json")).mode & 0o777, 0o600);
  });

  test("a file the run created is staged for the commit, and a file it only changed is too", async (t) => {
    const dir = project(t);
    writeFile(dir, ".claude/settings.json", "{}\n");
    git(dir, "add", ".claude/settings.json");
    git(dir, "commit", "-q", "-m", "a project with its own settings");
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    await r.u.stageChange();
    const staged = git(dir, "diff", "--cached", "--name-only").trim().split("\n").sort();
    assert.deepEqual(staged, [".claude/settings.json", ".codex/hooks.json"]);
  });

  test("the records are written with the manifest and read back; a record of a hook this version does not know is carried", (t) => {
    const dir = project(t);
    recordIn(dir, "hook.future.thing", "abc .future.json");
    const r = upgradeRun(dir);
    r.u.doHooks(false);
    writeManifest(r.ctx, { version: "9.9.9", source: dir, adapters: "claude, codex", mode: "copy", section: "", hooks: [...r.u.hooks.records] }, []);
    const text = read(dir, ".ai/manifest");
    assert.match(text, new RegExp(`^${hookKey(CLAUDE!)}: ${hookHash(CLAUDE!.group)} \\.claude/settings\\.json$`, "m"));
    assert.match(text, /^hook\.future\.thing: abc \.future\.json$/m);
    assert.ok(text.indexOf("hook.codex") < text.indexOf("\n---\n"), "the records are in the header");
    assert.deepEqual([...hookRecords(r.ctx)].map(([k]) => k), ["hook.claude.check-on-edit", "hook.codex.check-on-edit", "hook.future.thing"]);
  });
});
