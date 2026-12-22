// The hook groups of core/install/hook-entries.ts and the hints built from them: the lines a person is told to paste are
// the groups Jig inserts itself (adr-20261221-jig-connects-its-hooks-into-the-runtime-config), so they cannot drift apart.

import assert from "node:assert/strict";
import { test } from "node:test";
import { adapterNamed } from "../src/core/install/adapters.ts";
import { HOOK_ENTRIES, hookEntry, hookKey, inlineJson, ownedHooks, pasteLine } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { tmpDir } from "./helpers.ts";

/** The first line of a hint that holds a `"hooks": …` object, as the whole file's JSON. */
function pasted(hint: string, event: string): unknown {
  const line = hint.split("\n").find((l) => l.includes('"hooks": {') && l.includes(`"${event}"`));
  assert.ok(line !== undefined, `no line for ${event} in:\n${hint}`);
  const body = line.trim();
  return JSON.parse(body.startsWith("{") ? body : `{ ${body} }`);
}

const whole = (e: HookEntry): unknown => ({ hooks: { [e.event]: [e.group] } });

test("the check hint of each runtime pastes the group Jig inserts", (t) => {
  const dir = tmpDir(t);
  for (const e of HOOK_ENTRIES.filter((x) => x.hook === "check-on-edit")) {
    const hint = (adapterNamed(e.runtime) as NonNullable<ReturnType<typeof adapterNamed>>).checkHookHint(dir).text;
    assert.deepEqual(pasted(hint, e.event), whole(e), e.runtime);
  }
});

test("the session hints paste the groups of the session hooks, valid JSON each", (t) => {
  const dir = tmpDir(t);
  const hint = (adapterNamed("claude") as NonNullable<ReturnType<typeof adapterNamed>>).sessionHookHint(dir).text;
  for (const e of HOOK_ENTRIES.filter((x) => x.hook !== "check-on-edit")) assert.deepEqual(pasted(hint, e.event), whole(e), e.hook);
});

test("a paste line is the group on one line, as a whole file or as the file's own hooks", () => {
  const e = hookEntry("claude", "check-on-edit") as HookEntry;
  assert.equal(
    pasteLine(e, false),
    '"hooks": { "PostToolUse": [ { "matcher": "Edit|Write|MultiEdit", "hooks": [ { "type": "command", "command": "bash \\"$CLAUDE_PROJECT_DIR\\"/.ai/scripts/jig-check-hook", "timeout": 60 } ] } ] }',
  );
  assert.equal(pasteLine(e, true), `{ ${pasteLine(e, false)} }`);
  assert.equal(inlineJson({ a: [], b: {}, c: [1, "x"] }), '{ "a": [], "b": {}, "c": [ 1, "x" ] }');
});

test("what a run connects: the hooks that need no flag, the session hooks on request, codex's check only", () => {
  assert.deepEqual(ownedHooks("claude", false).map(hookKey), ["hook.claude.check-on-edit"]);
  assert.deepEqual(ownedHooks("claude", true).map(hookKey), ["hook.claude.session-start", "hook.claude.session-end", "hook.claude.check-on-edit"]);
  assert.deepEqual(ownedHooks("codex", true).map(hookKey), ["hook.codex.check-on-edit"]);
  assert.deepEqual(ownedHooks("somebody", true), []);
});

test("an entry's marker names its own script and no other entry's", () => {
  for (const e of HOOK_ENTRIES) {
    const text = JSON.stringify(e.group);
    assert.ok(text.includes(e.marker), e.hook);
    for (const o of HOOK_ENTRIES) if (o.marker !== e.marker && o.runtime === e.runtime) assert.ok(!text.includes(o.marker), `${e.hook} reads as ${o.hook}`);
  }
});
