// The runtime adapters `jig init` installs through (core/install/adapters.ts: adapters/<name>/adapter.sh of the bash
// port): where each runtime reads skills from, how a skill is staged (verbatim for Claude, `/jig-` invocations rewritten
// for Codex), the instruction file, the session hook install that never touches a settings file it did not create, and
// the hints about what is not connected. Moved from tests/adapters.t.sh (task bash-tests-to-ts-7). Rests on
// adr-0024 (the session hook is installed only where nothing exists), adr-20261010-a-waiting-session-reaches-telegram
// (the notify hook snippet) and adr-20260924-jig-owns-a-marked-section-of-the-instructions (the section the docs copy).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { adapterNamed } from "../src/core/install/adapters.ts";
import type { Adapter } from "../src/core/install/adapters.ts";
import { sectionRead, sectionState } from "../src/core/install/section.ts";
import { paths } from "../src/core/os/paths.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

function adapter(name: string): Adapter {
  const a = adapterNamed(name);
  assert.ok(a !== undefined, name);
  return a;
}

/** A temporary directory in the port's internal path form (`C:/x` on Windows). */
const dirOf = (t: { after(fn: () => void): void }): string => paths.fromOs(tmpDir(t));

const write = (dir: string, rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const template = (name: string): string => path.join(repoRoot, "templates", name);

test("each adapter names the directory its runtime reads skills from, and the file it reads instructions from", () => {
  assert.equal(adapter("claude").skillsDir, ".claude/skills");
  assert.equal(adapter("codex").skillsDir, ".codex/skills");
  assert.equal(adapter("claude").instructionsFile, "CLAUDE.md");
  assert.equal(adapter("codex").instructionsFile, "AGENTS.md");
  assert.equal(adapterNamed("nobody"), undefined);
});

test("claude stages a skill as it is: every file under .claude/skills/<name>, each a copy of its source", (t) => {
  const dir = dirOf(t);
  write(dir, "demo/SKILL.md", "---\nname: demo\n---\nRun `/jig-demo` please.\n");
  write(dir, "demo/refs/notes.md", "ref content\n");
  const staged = adapter("claude").stageSkill(`${dir}/demo`);
  assert.deepEqual(staged.map((f) => f.rel).sort(), [".claude/skills/demo/SKILL.md", ".claude/skills/demo/refs/notes.md"]);
  for (const f of staged) {
    assert.equal(f.bytes, undefined, `${f.rel} is copied, not rewritten`);
    assert.equal(f.copyOf, `${dir}/demo/${f.rel.slice(".claude/skills/demo/".length)}`);
  }
});

test("codex rewrites only the invocations of SKILL.md: after a space, a backtick or at the start of a line, never in a path", (t) => {
  const dir = dirOf(t);
  write(
    dir,
    "demo/SKILL.md",
    "---\nname: demo\n---\n# demo\nRun `/jig-demo` to start.\nSee skills/jig-demo for source and skills/jig-demo/SKILL.md for details.\n/jig-startline\n",
  );
  write(dir, "demo/other.txt", "unchanged /jig-demo\n");
  const staged = adapter("codex").stageSkill(`${dir}/demo`);
  assert.deepEqual(staged.map((f) => f.rel).sort(), [".codex/skills/demo/SKILL.md", ".codex/skills/demo/other.txt"]);
  const skill = staged.find((f) => f.rel.endsWith("SKILL.md"));
  const content = (skill?.bytes ?? Buffer.alloc(0)).toString("utf8");
  assert.ok(content.includes("`$jig-demo`"));
  assert.ok(content.includes("\n$jig-startline"));
  assert.ok(content.includes("skills/jig-demo for source"));
  assert.ok(content.includes("skills/jig-demo/SKILL.md for details"));
  assert.ok(!content.includes("/jig-startline"), "the only occurrences that looked like invocations were rewritten");
  const other = staged.find((f) => f.rel.endsWith("other.txt"));
  assert.equal(other?.bytes, undefined, "every file but SKILL.md is copied as it is");
  assert.equal(other?.copyOf, `${dir}/demo/other.txt`);
});

test("claude creates CLAUDE.md once from the template and leaves a project's own; codex writes no instructions", (t) => {
  const dir = dirOf(t);
  write(dir, "templates/CLAUDE.md", "@AGENTS.md\n");
  mkProject(dir, "project");
  const claude = adapter("claude");
  assert.equal(claude.installInstructions(`${dir}/project`, `${dir}/templates`), "CLAUDE.md");
  assert.equal(read(dir, "project/CLAUDE.md"), "@AGENTS.md\n");
  write(dir, "project/CLAUDE.md", "user edit\n");
  assert.equal(claude.installInstructions(`${dir}/project`, `${dir}/templates`), "");
  assert.equal(read(dir, "project/CLAUDE.md"), "user edit\n");

  mkProject(dir, "other");
  assert.equal(adapter("codex").installInstructions(`${dir}/other`, `${dir}/templates`), "");
  assert.equal(fs.existsSync(path.join(dir, "other", "CLAUDE.md")), false);
});

function mkProject(dir: string, name: string): void {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
}

// --- the session hook (adr-0024, as amended) -----------------------------------------------------------------------------

test("claude installs the session hook when there is no settings file, and the hint then goes quiet", (t) => {
  const dir = dirOf(t);
  const claude = adapter("claude");
  const r = claude.installSessionHook(dir);
  assert.deepEqual([r.code, r.path, r.err], [0, ".claude/settings.json", ""]);
  const settings = read(dir, ".claude/settings.json");
  for (const word of ["jig-session-hook", "SessionStart", "SessionEnd", "CLAUDE_PROJECT_DIR", "jig-session-end-hook"]) assert.ok(settings.includes(word), word);
  JSON.parse(settings);
  assert.deepEqual(claude.sessionHookHint(dir), { text: "", code: 0 });
  // Written in full and linked into place: no temporary name is left behind.
  assert.deepEqual(fs.readdirSync(path.join(dir, ".claude")), ["settings.json"]);
});

test("claude declines a settings file that is there, an empty one included, and leaves it as it is", (t) => {
  const dir = dirOf(t);
  const claude = adapter("claude");
  write(dir, ".claude/settings.json", '{ "mine": true }\n');
  const r = claude.installSessionHook(dir);
  assert.deepEqual([r.code, r.path], [2, ""]);
  assert.match(r.err, /^session hook: \.claude\/settings\.json exists; not modified\n$/);
  assert.equal(read(dir, ".claude/settings.json"), '{ "mine": true }\n');

  // An empty file still counts as someone else's.
  const empty = dirOf(t);
  write(empty, ".claude/settings.json", "");
  assert.equal(claude.installSessionHook(empty).code, 2);
  assert.equal(read(empty, ".claude/settings.json"), "");
});

test("claude declines a dangling symlink and a live one, and writes nothing through either", { ...noSymlinks }, (t) => {
  const claude = adapter("claude");
  const dangling = dirOf(t);
  fs.mkdirSync(path.join(dangling, ".claude"));
  fs.mkdirSync(path.join(dangling, "outside"));
  fs.symlinkSync(path.join(dangling, "outside", "elsewhere.json"), path.join(dangling, ".claude", "settings.json"));
  assert.equal(claude.installSessionHook(dangling).code, 2);
  assert.equal(fs.existsSync(path.join(dangling, "outside", "elsewhere.json")), false, "the bytes did not land outside the project");

  const live = dirOf(t);
  fs.mkdirSync(path.join(live, ".claude"));
  write(live, "outside/real.json", '{ "mine": true }\n');
  fs.symlinkSync(path.join(live, "outside", "real.json"), path.join(live, ".claude", "settings.json"));
  assert.equal(claude.installSessionHook(live).code, 2);
  assert.equal(read(live, "outside/real.json"), '{ "mine": true }\n');
});

test("claude declines, and does not abort, when .claude is a file", (t) => {
  const dir = dirOf(t);
  write(dir, ".claude", "not a directory\n");
  const r = adapter("claude").installSessionHook(dir);
  assert.deepEqual([r.code, r.path], [2, ""]);
  assert.match(r.err, /^session hook: \.claude exists and is not a directory; not modified\n$/);
  assert.equal(read(dir, ".claude"), "not a directory\n");
});

test("codex has no session hook to install, and says so; its hint and its notify hint are not applicable", (t) => {
  const dir = dirOf(t);
  const codex = adapter("codex");
  const r = codex.installSessionHook(dir);
  assert.deepEqual([r.code, r.path], [2, ""]);
  assert.match(r.err, /Codex has no session-start hook to install/);
  assert.equal(fs.existsSync(path.join(dir, ".codex", "settings.json")), false);
  assert.equal(codex.sessionHookHint(dir).code, 2);
  const n = codex.notifyHookHint(dir);
  assert.equal(n.code, 2);
  assert.ok(n.text.includes("Codex has no event for a session that waits for you"));
});

test("the session hook hint names the end hook an older install lacks, and not the start hook it has", (t) => {
  const dir = dirOf(t);
  write(dir, ".claude/settings.json", '{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ] } }\n');
  const h = adapter("claude").sessionHookHint(dir);
  assert.equal(h.code, 0);
  assert.ok(h.text.includes("jig-session-end-hook"));
  assert.ok(!h.text.includes("run it at session start"));
  // Neither hook: both are named.
  const none = adapter("claude").sessionHookHint(dirOf(t));
  assert.ok(none.text.includes("run it at session start") && none.text.includes("jig-session-end-hook"));
});

// --- the instructions hint (does the runtime's instruction file carry Jig?) -----------------------------------------------

test("codex says nothing when AGENTS.md carries Jig, and names a foreign or a missing one", (t) => {
  const codex = adapter("codex");
  const dir = dirOf(t);
  fs.copyFileSync(template("AGENTS.md"), path.join(dir, "AGENTS.md"));
  assert.equal(codex.instructionsHint(dir), "");

  const foreign = dirOf(t);
  write(foreign, "AGENTS.md", "# Our own rules\n\nUse tabs.\n");
  const f = codex.instructionsHint(foreign);
  assert.ok(f.includes("AGENTS.md does not mention Jig"));
  assert.ok(f.includes(".ai/templates/AGENTS.md"));
  assert.equal(read(foreign, "AGENTS.md"), "# Our own rules\n\nUse tabs.\n", "a hint writes nothing");

  assert.ok(codex.instructionsHint(dirOf(t)).includes("AGENTS.md is missing"));
});

test("claude says nothing when CLAUDE.md imports a Jig AGENTS.md or carries Jig itself; an import of a foreign one is not enough", (t) => {
  const claude = adapter("claude");
  const imports = dirOf(t);
  fs.copyFileSync(template("AGENTS.md"), path.join(imports, "AGENTS.md"));
  fs.copyFileSync(template("CLAUDE.md"), path.join(imports, "CLAUDE.md"));
  assert.equal(claude.instructionsHint(imports), "");

  const carries = dirOf(t);
  fs.copyFileSync(template("AGENTS.md"), path.join(carries, "CLAUDE.md"));
  assert.equal(claude.instructionsHint(carries), "");

  const foreignImport = dirOf(t);
  write(foreignImport, "AGENTS.md", "# Our own rules\n");
  write(foreignImport, "CLAUDE.md", "@AGENTS.md\n");
  assert.ok(claude.instructionsHint(foreignImport).includes("CLAUDE.md does not mention Jig"));

  const foreignClaude = dirOf(t);
  fs.copyFileSync(template("AGENTS.md"), path.join(foreignClaude, "AGENTS.md"));
  write(foreignClaude, "CLAUDE.md", "# Project notes for Claude\n");
  const h = claude.instructionsHint(foreignClaude);
  assert.ok(h.includes("CLAUDE.md does not mention Jig"));
  assert.ok(h.includes("/jig-init"));

  assert.ok(claude.instructionsHint(dirOf(t)).includes("CLAUDE.md is missing"));
});

// --- the notify hook (adr-20261010-a-waiting-session-reaches-telegram) ----------------------------------------------------

test("the claude notify hint prints the snippet for the person's own settings file, and goes quiet once either file names the script", (t) => {
  const dir = dirOf(t);
  const claude = adapter("claude");
  const h = claude.notifyHookHint(dir);
  assert.equal(h.code, 0);
  for (const word of [
    ".claude/settings.local.json",
    '"matcher": "permission_prompt"',
    '"matcher": "idle_prompt|elicitation_dialog|elicitation_url_dialog"',
    'bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook permission',
    'bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-notify-hook input',
    '"async": true',
    "after about 6 s even while you are there",
  ]) {
    assert.ok(h.text.includes(word), word);
  }
  assert.equal(fs.existsSync(path.join(dir, ".claude", "settings.local.json")), false, "the hint wrote a file");

  write(dir, ".claude/settings.local.json", '{ "hooks": { "Notification": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-notify-hook input" } ] } ] } }\n');
  assert.deepEqual(claude.notifyHookHint(dir), { text: "", code: 0 });
  fs.renameSync(path.join(dir, ".claude", "settings.local.json"), path.join(dir, ".claude", "settings.json"));
  assert.deepEqual(claude.notifyHookHint(dir), { text: "", code: 0 });
});

test("the settings file claude creates carries the check hook, and the hints name it until either settings file does", (t) => {
  const dir = dirOf(t);
  const claude = adapter("claude");
  const before = claude.checkHookHint(dir);
  assert.equal(before.code, 0);
  for (const word of ['"PostToolUse"', '"matcher": "Edit|Write|MultiEdit"', 'bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-check-hook', '"timeout": 60']) {
    assert.ok(before.text.includes(word), word);
  }
  assert.equal(claude.installSessionHook(dir).code, 0);
  const settings = JSON.parse(read(dir, ".claude/settings.json")) as { hooks: { PostToolUse: Array<{ matcher: string; hooks: Array<{ command: string; timeout: number }> }> } };
  assert.equal(settings.hooks.PostToolUse[0]?.matcher, "Edit|Write|MultiEdit");
  assert.equal(settings.hooks.PostToolUse[0]?.hooks[0]?.command, 'bash "$CLAUDE_PROJECT_DIR"/.ai/scripts/jig-check-hook');
  assert.equal(settings.hooks.PostToolUse[0]?.hooks[0]?.timeout, 60);
  assert.deepEqual(claude.checkHookHint(dir), { text: "", code: 0 });

  const local = dirOf(t);
  write(local, ".claude/settings.local.json", '{ "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "bash x/.ai/scripts/jig-check-hook" } ] } ] } }\n');
  assert.deepEqual(claude.checkHookHint(local), { text: "", code: 0 });
  // A settings file Jig did not write, with the other hooks only, is offered the lines and never edited.
  const own = dirOf(t);
  write(own, ".claude/settings.json", '{ "hooks": { "SessionStart": [] } }\n');
  assert.equal(claude.checkHookHint(own).text.includes("jig-check-hook"), true);
  assert.equal(read(own, ".claude/settings.json"), '{ "hooks": { "SessionStart": [] } }\n');
});

test("the codex check hook hint prints the hooks.json snippet with the approval note, and goes quiet once the file names the script", (t) => {
  const dir = dirOf(t);
  const codex = adapter("codex");
  const h = codex.checkHookHint(dir);
  assert.equal(h.code, 0);
  for (const word of [".codex/hooks.json", '"PostToolUse"', '"matcher": "apply_patch"', "git rev-parse --show-toplevel", '"commandWindows": "bash .ai/scripts/jig-check-hook"', '"timeout": 60', "/hooks"]) {
    assert.ok(h.text.includes(word), word);
  }
  assert.equal(fs.existsSync(path.join(dir, ".codex")), false, "the hint wrote a file");
  write(dir, ".codex/hooks.json", '{ "hooks": { "PostToolUse": [ { "matcher": "apply_patch", "hooks": [ { "type": "command", "command": "bash .ai/scripts/jig-check-hook" } ] } ] } }\n');
  assert.deepEqual(codex.checkHookHint(dir), { text: "", code: 0 });
});

// --- the instructions section the docs copy ------------------------------------------------------------------------------

/** The lines of the documentation page between its two `agents-section` comment lines. */
function docsBlock(doc: string, begin: string, end: string): string {
  const lines = doc.split("\n");
  const from = lines.indexOf(begin);
  const to = lines.indexOf(end);
  assert.ok(from >= 0 && to > from, `${begin} ... ${end} in the page`);
  return lines.slice(from + 1, to).join("\n");
}

test("the docs carry the template's section word for word, markers included (so that pasting it by hand stays updatable)", () => {
  const body = sectionRead(template("AGENTS.md"));
  const expected = `<!-- jig:begin -->\n${body}<!-- jig:end -->`;
  const doc = fs.readFileSync(path.join(repoRoot, "docs", "install.mdx"), "utf8");
  const shown = docsBlock(doc, "{/* jig:agents-section */}", "{/* /jig:agents-section */}");
  // The page wraps the copy in a code fence: its first and last lines.
  const fenced = shown.split("\n");
  assert.equal(fenced.slice(1, -1).join("\n"), expected);
});

test("the docs table of priorities is the skill's reference table", () => {
  const table = (file: string): string => {
    const out: string[] = [];
    let inside = false;
    for (const l of fs.readFileSync(file, "utf8").split("\n")) {
      if (l === "| Priority | When |") inside = true;
      if (inside && !l.startsWith("|")) inside = false;
      if (inside) out.push(l);
    }
    return out.join("\n");
  };
  const expected = table(path.join(repoRoot, "skills", "jig-task", "references", "priority.md"));
  assert.ok(expected.includes("Some day"));
  assert.equal(table(path.join(repoRoot, "docs", "manual-control.mdx")), expected);
});

test("the template's AGENTS.md carries a well-formed section that names the task skill", () => {
  assert.equal(sectionState(template("AGENTS.md")), "ok");
  assert.ok(sectionRead(template("AGENTS.md")).includes("jig-task"));
});
