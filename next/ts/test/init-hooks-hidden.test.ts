// `jig init` in a project whose settings files git hides (core/install/init.ts, adr-20261221-jig-connects-its-hooks-into-the-runtime-config):
// the first install connects the hooks and records nothing; a repeat connects nothing, so a hook a person removed stays gone, and
// says how to connect it in this copy. One project built from this checkout's framework, the core's `cmdInit`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { commitAll, copyFramework, copyProject, coreCtx, git, prototype, releaseSource, writeBundlePlaceholder, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const CLAUDE = ".claude/settings.json";
const CODEX = ".codex/hooks.json";

/** A project whose settings files git hides, built once, and a copy of it for the test with its `jig init`. */
async function hiddenProject(t: Parameters<typeof tmpDir>[0]): Promise<{ project: string; src: string; run: (...args: string[]) => Promise<string> }> {
  const built = await prototype("init-hooks-hidden", (bt) => {
    const src = tmpDir(bt, "jig-init-hidden-src-");
    copyFramework(src);
    writeBundlePlaceholder(src);
    releaseSource(src);
    const dir = tmpDir(bt, "jig-init-hidden-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, ".gitignore", `${CLAUDE}\n${CODEX}\n`);
    commitAll(dir, "init");
    return JSON.stringify({ dir, src });
  });
  const { dir, src } = JSON.parse(built) as { dir: string; src: string };
  const project = copyProject(t, dir);
  const run = async (...args: string[]): Promise<string> => {
    let out = "";
    const say = (s: string): void => void (out += s);
    assert.equal(await cmdInit({ ctx: coreCtx(project), args: ["--from", src, ...args], cwd: project, out: { out: say, err: say } }), 0, out);
    return out;
  };
  return { project, src, run };
}

test("the first init connects a hidden hook; a repeat does not bring a removed one back, and keeps an old record", async (t) => {
  const { project, src, run } = await hiddenProject(t);
  const text = (rel: string): string => fs.readFileSync(path.join(project, rel), "utf8");

  const first = await run();
  assert.ok(first.includes(`install ${CLAUDE} (check-on-edit hook)`) && first.includes(`install ${CODEX} (check-on-edit hook)`), first);
  assert.match(text(CLAUDE), /jig-check-hook/);
  assert.doesNotMatch(text(".ai/manifest"), /^hook\./m);

  fs.rmSync(path.join(project, CLAUDE));
  const old = "hook.claude.check-on-edit: 0000000000000000000000000000000000000000 .claude/settings.json";
  fs.writeFileSync(path.join(project, ".ai/manifest"), text(".ai/manifest").replace(/^---$/m, `${old}\n---`));
  const again = await run();
  assert.ok(again.includes(`keep-ignored ${CLAUDE} (check-on-edit hook)\n  git ignores this file, so an upgrade does not write it; to connect the hook in this copy of the project, run \`.ai/scripts/jig init --hooks\` here\n`), again);
  assert.ok(!again.includes("once this version is merged") && !again.includes("you removed it"), again);
  assert.ok(!again.includes("check hook: not connected"), "no lines to paste beside keep-ignored");
  assert.equal(fs.existsSync(path.join(project, CLAUDE)), false);
  assert.ok(text(".ai/manifest").includes(`${old}\n`), "the old record stays");
  assert.match(await run("--session-hook"), new RegExp(`install ${CLAUDE} \\(session-start hook\\)`));
  assert.doesNotMatch(text(CLAUDE), /jig-check-hook/);

  // A newer jig in an older project whose files it keeps: the project's own jig does not take the command until it is upgraded.
  fs.writeFileSync(path.join(project, ".ai/manifest"), text(".ai/manifest").replace(/^jig\.version: .*$/m, "jig.version: 0.50.0"));
  fs.writeFileSync(path.join(project, ".ai/scripts/VERSION"), "0.50.0\n");
  fs.appendFileSync(path.join(project, ".ai/templates/AGENTS.md"), "mine\n");
  fs.writeFileSync(path.join(project, CODEX), "// mine\n{}\n");
  const newer = await run();
  assert.match(text(".ai/manifest"), /^jig\.version: 0\.50\.0$/m);
  assert.ok(newer.includes(`keep-ignored ${CLAUDE} (check-on-edit hook)\n  git ignores this file, so an upgrade does not write it; to connect the hook in this copy of the project, run \`jig upgrade\`, then \`.ai/scripts/jig init --hooks\` here\n`), newer);
  const renewed = newer;
  assert.ok(renewed.includes("keep-malformed .codex/hooks.json\n  not plain JSON (comments, a trailing comma or other text); Jig edits only plain JSON; run `jig upgrade`, then `.ai/scripts/jig init --hooks`, which prints the lines to add\n"), newer);

  // The same project linked to an older checkout (or a directory kept where the link belongs): no upgrade moves `.ai/scripts`,
  // so the step is the running jig's own command, and that command works here.
  fs.writeFileSync(path.join(project, ".ai/manifest"), text(".ai/manifest").replace(/^jig\.mode: copy$/m, "jig.mode: link"));
  let said = "";
  const say = (s: string): void => void (said += s);
  const io = { cwd: project, out: { out: say, err: say } };
  const linked = await cmdInit({ ctx: coreCtx(project), args: ["--link", "--from", src], ...io });
  assert.equal(linked, 0, said);
  assert.match(said, /^version: the manifest still says 0\.50\.0/m);
  assert.ok(said.includes(`to connect the hook in this copy of the project, run \`jig init --hooks\` here\n`), said);
  assert.ok(said.includes("keep-malformed .codex/hooks.json\n  not plain JSON (comments, a trailing comma or other text); Jig edits only plain JSON; run `jig init --hooks`, which prints the lines to add\n"), said);
  assert.equal(await cmdInit({ ctx: coreCtx(project), args: ["--hooks"], ...io }), 1, said);
  assert.match(text(CLAUDE), /jig-check-hook/);
});

test("init --hooks replaces the former Codex group of a hidden file, and only Windows is told to approve it again", async (t) => {
  const { project, run } = await hiddenProject(t);
  await run();
  const former = { matcher: "apply_patch", hooks: [{ type: "command", command: 'bash "$(git rev-parse --show-toplevel)/.ai/scripts/jig-check-hook"', commandWindows: "bash .ai/scripts/jig-check-hook", timeout: 60 }] };
  fs.writeFileSync(path.join(project, CODEX), `${JSON.stringify({ hooks: { PostToolUse: [former] } })}\n`);
  let out = "";
  const say = (s: string): void => void (out += s);
  assert.equal(await cmdInit({ ctx: coreCtx(project), args: ["--hooks"], cwd: project, out: { out: say, err: say } }), 0, out);
  assert.ok(out.includes(`replace ${CODEX} (check-on-edit hook)\n`), out);
  const groups = JSON.parse(fs.readFileSync(path.join(project, CODEX), "utf8")).hooks.PostToolUse;
  assert.equal(groups.length, 1);
  assert.notEqual(groups[0].hooks[0].commandWindows, former.hooks[0]?.commandWindows);
  assert.ok(out.includes("On Windows, approve the check-on-edit hook again in /hooks: its Windows command changed, and Codex skips a changed hook until you do. On macOS and Linux an approval you gave stands.\n"), out);
  assert.ok(!out.includes("Codex asks you to approve the check-on-edit hook"), out);
});
