// The editor of a runtime's hook configuration (core/install/runtime-config.ts), layer 1: text in, text and a decision out. The
// rows are those of the design of adr-20261221-jig-connects-its-hooks-into-the-runtime-config: what is inserted and where, what
// is refused, what stays byte for byte, the decision table of a hook against the file and the manifest's record.

import assert from "node:assert/strict";
import { describe, it as test } from "node:test";
import { HOOK_ENTRIES } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { createdText, hookHash, planHook } from "../src/core/install/runtime-config.ts";
import type { HookPlan } from "../src/core/install/runtime-config.ts";

const CHECK = HOOK_ENTRIES.find((e) => e.runtime === "claude" && e.hook === "check-on-edit") as HookEntry;
const CODEX = HOOK_ENTRIES.find((e) => e.runtime === "codex") as HookEntry;
const START = HOOK_ENTRIES.find((e) => e.hook === "session-start") as HookEntry;
const GROUP = CHECK.group;
const BOM = "﻿";

const plan = (text: string | undefined, o: { entry?: HookEntry; elsewhere?: boolean; record?: string } = {}): HookPlan =>
  planHook({ text, entry: o.entry ?? CHECK, elsewhere: o.elsewhere ?? false, record: o.record ?? "" });

/** The text an install makes of `text`. */
function installed(text: string, entry: HookEntry = CHECK): string {
  const p = plan(text, { entry });
  assert.equal(p.action, "install", p.reason);
  return p.text as string;
}

const parse = (s: string): any => JSON.parse(s.startsWith(BOM) ? s.slice(1) : s);

/** Every byte of `before` is in `after`, in order, around one contiguous insertion. */
function onlyInserted(before: string, after: string): void {
  let a = 0;
  while (a < before.length && a < after.length && before[a] === after[a]) a++;
  assert.ok(after.length > before.length, "something was inserted");
  assert.ok(after.endsWith(before.slice(a)), `the bytes after the insertion changed:\n${before}\n---\n${after}`);
}

/** A foreign group of PostToolUse, with the matcher of ours: it is never edited. */
const FOREIGN = '{ "matcher": "Edit|Write|MultiEdit", "hooks": [ { "type": "command", "command": "echo mine" } ] }';

describe("runtime-config: where the group goes", () => {
  test("a pretty file with another key gets a new hooks key at the end, in the file's own indentation", () => {
    const before = '{\n  "mine": true\n}\n';
    const after = installed(before);
    assert.equal(
      after,
      `{\n  "mine": true,\n  "hooks": {\n    "PostToolUse": [\n      ${JSON.stringify(GROUP, null, 2).split("\n").join("\n      ")}\n    ]\n  }\n}\n`,
    );
    onlyInserted(before, after);
    assert.deepEqual(parse(after), { mine: true, hooks: { PostToolUse: [GROUP] } });
  });

  test("a hooks object without the event gets the event key; a foreign event stays as it is", () => {
    const before = '{\n  "hooks": {\n    "Stop": [\n      { "hooks": [ { "type": "command", "command": "x" } ] }\n    ]\n  }\n}\n';
    const after = installed(before);
    assert.ok(after.startsWith(before.slice(0, before.indexOf("\n    ]\n") + 6)), after);
    assert.deepEqual(parse(after), { hooks: { Stop: parse(before).hooks.Stop, PostToolUse: [GROUP] } });
    onlyInserted(before, after);
  });

  test("an empty event list and an empty file object get the group", () => {
    assert.deepEqual(parse(installed('{\n  "hooks": {\n    "PostToolUse": []\n  }\n}\n')), { hooks: { PostToolUse: [GROUP] } });
    assert.deepEqual(parse(installed("{}\n")), { hooks: { PostToolUse: [GROUP] } });
    assert.deepEqual(parse(installed('{ "hooks": {} }')), { hooks: { PostToolUse: [GROUP] } });
    const before = '{\n  "hooks": {\n    "PostToolUse": []\n  }\n}\n';
    assert.equal(installed(before).split("\n")[2], '    "PostToolUse": [');
  });

  test("a foreign group with the same matcher is not edited: ours is a new element after it", () => {
    const before = `{\n  "hooks": {\n    "PostToolUse": [\n      ${FOREIGN}\n    ]\n  }\n}\n`;
    const after = installed(before);
    assert.ok(after.includes(`\n      ${FOREIGN},\n`), after);
    onlyInserted(before, after);
    const list = parse(after).hooks.PostToolUse;
    assert.deepEqual(list, [parse(before).hooks.PostToolUse[0], GROUP]);
  });

  test("foreign keys, nested objects and their order stay; the inserted bytes are the only change", () => {
    const before = '{\n  "env": { "A": "1", "B": { "deep": [1, 2, { "x": null }] } },\n  "permissions": { "allow": ["Bash(ls)"] },\n  "hooks": { "PreToolUse": [] }\n}\n';
    const after = installed(before);
    onlyInserted(before, after);
    const o = parse(after);
    assert.deepEqual(Object.keys(o), ["env", "permissions", "hooks"]);
    assert.deepEqual(Object.keys(o.hooks), ["PreToolUse", "PostToolUse"]);
    assert.deepEqual(o.env, parse(before).env);
  });

  test("the codex group and the session group go into their own events", () => {
    const codex = parse(installed("{}\n", CODEX));
    assert.equal(codex.hooks.PostToolUse[0].matcher, "apply_patch");
    assert.equal(codex.hooks.PostToolUse[0].hooks[0].commandWindows, 'git -c "alias.jig-check-hook=!/bin/bash .ai/scripts/jig-check-hook" jig-check-hook ; exit $LASTEXITCODE');
    const both = parse(installed(installed('{ "mine": 1 }\n'), START));
    assert.deepEqual(Object.keys(both.hooks), ["PostToolUse", "SessionStart"]);
  });
});

describe("runtime-config: an empty container keeps what stands between its brackets", () => {
  test("spaces, blank lines and a lone bracket pair stay where they were", () => {
    for (const before of [
      '{ "hooks": { } }',
      '{ "hooks": {   } }\n',
      '{\n  "hooks": {\n    "PostToolUse": [\n\n    ]\n  }\n}\n',
      '{\n  "hooks": {\n    "PostToolUse": [ ]\n  }\n}\n',
      '{\n  "hooks": {\n  }\n}\n',
      '{ "hooks": { "PostToolUse": [ ] } }',
    ]) {
      const after = installed(before);
      onlyInserted(before, after);
      assert.deepEqual(parse(after), { hooks: { PostToolUse: [GROUP] } }, before);
    }
  });
});

describe("runtime-config: the file's own shape", () => {
  test("CRLF stays CRLF in everything inserted", () => {
    const before = '{\r\n  "mine": true\r\n}\r\n';
    const after = installed(before);
    assert.ok(!/[^\r]\n/.test(after), "a bare LF came into a CRLF file");
    onlyInserted(before, after);
    assert.deepEqual(parse(after).hooks.PostToolUse, [GROUP]);
  });

  test("tabs stay tabs", () => {
    const before = '{\n\t"mine": true\n}\n';
    const after = installed(before);
    assert.ok(after.includes('\n\t"hooks": {\n\t\t"PostToolUse": [\n\t\t\t{'), after);
    assert.ok(!/\n {2}/.test(after), "spaces came into a file indented with tabs");
    onlyInserted(before, after);
  });

  test("a one-line file gets a one-line insertion", () => {
    const before = '{ "mine": true, "hooks": { "Stop": [] } }';
    const after = installed(before);
    assert.ok(!after.includes("\n"), after);
    onlyInserted(before, after);
    assert.deepEqual(parse(after).hooks.PostToolUse, [GROUP]);
    const line = '{"hooks":{"PostToolUse":[{"hooks":[{"type":"command","command":"x"}]}]}}\n';
    assert.equal(installed(line).split("\n").length, 2, "one line and its newline");
  });

  test("a BOM and the lack of a final newline are kept", () => {
    const before = `${BOM}{\n  "mine": true\n}`;
    const after = installed(before);
    assert.ok(after.startsWith(`${BOM}{\n  "mine": true,`), after);
    assert.ok(after.endsWith("\n}"), "no newline was added");
    assert.ok(!after.slice(1).includes(BOM));
    assert.deepEqual(parse(after).hooks.PostToolUse, [GROUP]);
  });

  test("a file that is not there is created whole, 2 spaces and a final LF", () => {
    const p = plan(undefined);
    assert.equal(p.action, "install");
    assert.equal(p.text, createdText("PostToolUse", GROUP));
    assert.equal(p.text, `${JSON.stringify({ hooks: { PostToolUse: [GROUP] } }, null, 2)}\n`);
  });
});

describe("runtime-config: what is refused", () => {
  const refused = (text: string, reason: RegExp): void => {
    const p = plan(text);
    assert.equal(p.action, "keep-malformed", text);
    assert.match(p.reason ?? "", reason);
    assert.equal(p.text, undefined);
  };

  test("comments, a trailing comma, and text that is not JSON", () => {
    refused('{\n  // mine\n  "a": 1\n}\n', /not plain JSON/);
    refused('{ "a": 1, }', /not plain JSON/);
    refused("", /not plain JSON/);
    refused("hello", /not plain JSON/);
    refused('{ "a": 1 } trailing', /not plain JSON/);
  });

  test("a root that is not an object, hooks that is not an object, an event that is not a list", () => {
    refused("[]", /top level/);
    refused('"x"', /top level/);
    refused('{ "hooks": [] }', /"hooks" is not an object/);
    refused('{ "hooks": null }', /"hooks" is not an object/);
    refused('{ "hooks": { "PostToolUse": {} } }', /"hooks.PostToolUse" is not a list/);
  });

  test("a key twice on the path: JSON.parse and a scanner could read different ones", () => {
    refused('{ "hooks": {}, "hooks": {} }', /"hooks" appears twice/);
    refused('{ "hooks": { "PostToolUse": [], "PostToolUse": [] } }', /"hooks.PostToolUse" appears twice/);
    // A repeated key elsewhere is not on the path.
    assert.equal(plan('{ "a": 1, "a": 2 }').action, "install");
  });

  test("a file Jig cannot edit is not reported when the hook is connected in another settings file", () => {
    assert.equal(plan('{\n  // mine\n  "a": 1\n}\n', { elsewhere: true }).action, "nothing");
    assert.equal(plan("[]", { elsewhere: true }).action, "nothing");
  });

  test("a hook the file names anyway is not reported malformed: it is the person's", () => {
    assert.equal(plan('{ // a note\n "hooks": { "PostToolUse": [ { "hooks": [ { "command": "x/.ai/scripts/jig-check-hook" } ] } ] } }').action, "nothing");
  });
});

describe("runtime-config: the decision table", () => {
  const OURS = `{\n  "hooks": {\n    "PostToolUse": [\n      ${JSON.stringify(GROUP)}\n    ]\n  }\n}\n`;
  const OLD = { matcher: "Edit|Write", hooks: [{ type: "command", command: 'bash x/.ai/scripts/jig-check-hook' }] };
  const WITH_OLD = `{ "hooks": { "PostToolUse": [ ${JSON.stringify(OLD)} ] } }\n`;

  test("no group, no record: inserted (not connected anywhere)", () => {
    for (const text of [undefined, "{}\n", '{ "hooks": { "PostToolUse": [ { "hooks": [ { "command": "echo" } ] } ] } }']) {
      const p = plan(text);
      assert.equal(p.action, "install", String(text));
      assert.equal(p.record, hookHash(GROUP));
    }
  });

  test("no group but a record: the person removed it, nothing is written", () => {
    const stale = hookHash(OLD);
    for (const text of [undefined, "{}\n", '{ "hooks": { "PostToolUse": [] } }']) {
      const p = plan(text, { record: stale });
      assert.deepEqual([p.action, p.text], ["keep-removed", undefined], String(text));
    }
  });

  test("connected in another settings file by substring: nothing, with or without a record", () => {
    assert.equal(plan("{}\n", { elsewhere: true }).action, "nothing");
    assert.equal(plan(undefined, { elsewhere: true }).action, "nothing");
    assert.equal(plan("{}\n", { elsewhere: true, record: "abc" }).action, "nothing");
  });

  test("our group, no record: adopted as it is, nothing written", () => {
    const p = plan(OURS);
    assert.deepEqual([p.action, p.text, p.record], ["already-placed", undefined, hookHash(GROUP)]);
  });

  test("our group and its record: nothing", () => {
    assert.equal(plan(OURS, { record: hookHash(GROUP) }).action, "nothing");
  });

  test("a group in another form and no record: the person's hook, nothing", () => {
    assert.equal(plan(WITH_OLD).action, "nothing");
  });

  test("a group Jig wrote earlier (its record) that this version writes differently: replaced, only its own span", () => {
    const p = plan(WITH_OLD, { record: hookHash(OLD) });
    assert.equal(p.action, "replace");
    assert.equal(p.record, hookHash(GROUP));
    assert.deepEqual(parse(p.text as string), { hooks: { PostToolUse: [GROUP] } });
    assert.ok((p.text as string).startsWith('{ "hooks": { "PostToolUse": [ {'));
    assert.ok((p.text as string).endsWith(" ] } }\n"));
  });

  test("a replacement leaves the foreign groups beside it as they are", () => {
    const before = `{\n  "hooks": {\n    "PostToolUse": [\n      ${FOREIGN},\n      ${JSON.stringify(OLD)}\n    ]\n  }\n}\n`;
    const p = plan(before, { record: hookHash(OLD) });
    assert.equal(p.action, "replace", p.reason);
    assert.ok((p.text as string).startsWith(before.slice(0, before.indexOf(JSON.stringify(OLD)))));
    assert.deepEqual(parse(p.text as string).hooks.PostToolUse, [parse(before).hooks.PostToolUse[0], GROUP]);
  });

  test("a group that is not what the record says: the person changed it, kept", () => {
    const p = plan(WITH_OLD, { record: hookHash(GROUP) });
    assert.deepEqual([p.action, p.text], ["keep-modified", undefined]);
  });

  test("more than one group naming the script: ambiguous, kept", () => {
    const two = `{ "hooks": { "PostToolUse": [ ${JSON.stringify(GROUP)}, ${JSON.stringify(OLD)} ] } }`;
    for (const record of ["", hookHash(GROUP)]) assert.equal(plan(two, { record }).action, "keep-conflict");
  });

  test("a hook the text names in another shape, no group of the event: nothing, however old the record", () => {
    const text = '{ "hooks": { "Stop": [ { "hooks": [ { "command": "bash .ai/scripts/jig-check-hook" } ] } ] } }';
    assert.equal(plan(text).action, "nothing");
    assert.equal(plan(text, { record: "abc" }).action, "nothing");
  });

  test("the hash is of the canonical JSON: the file's formatting does not change it", () => {
    const pretty = `{\n  "hooks": {\n    "PostToolUse": [\n      ${JSON.stringify(GROUP, null, 4).split("\n").join("\n      ")}\n    ]\n  }\n}\n`;
    assert.equal(plan(pretty).action, "already-placed");
    assert.match(hookHash(GROUP), /^[0-9a-f]{40}$/);
  });

  test("the codex entry decides on its own group", () => {
    const text = `{ "hooks": { "PostToolUse": [ ${JSON.stringify(CODEX.group)} ] } }\n`;
    assert.equal(plan(text, { entry: CODEX }).action, "already-placed");
    assert.equal(plan(text, { entry: CHECK }).action, "nothing", "a claude entry reads a codex group as the person's: another matcher and form");
  });
});
