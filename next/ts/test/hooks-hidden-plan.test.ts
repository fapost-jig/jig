// What a run decides for a hook in a file git hides (core/install/hooks.ts `planHooks` with `hidden`, the table of the design,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config): no record is read or written, and a missing or former group is
// written only when asked for. Layer 2: the files are on disk, git is asked only by `hiddenHooks`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hookEntry, hookKey } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { hiddenHooks, hookNote, planHooks } from "../src/core/install/hooks.ts";
import type { Hidden, HookOutcome } from "../src/core/install/hooks.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const CHECK = hookEntry("claude", "check-on-edit") as HookEntry;
const FILE = CHECK.file;
const OLD = { matcher: "Edit", hooks: [{ type: "command", command: "bash .ai/scripts/jig-check-hook --old" }] };
const THEIRS = { hooks: [{ type: "command", command: "bash .ai/scripts/jig-check-hook --mine" }] };
const file = (...groups: unknown[]): string => `${JSON.stringify({ hooks: { PostToolUse: groups } }, null, 2)}\n`;

/** The former group listed as this version's entry would list it, for the length of the test. */
function former(t: Parameters<typeof tmpDir>[0]): void {
  const list = CHECK.formerly as string[];
  list.push(hookHash(OLD));
  t.after(() => void list.pop());
}

const hidden = (root: string, connect: boolean): Hidden => ({ files: new Set([FILE, ".codex/hooks.json"]), failed: new Set(), connect, root });
const one = (root: string, h: Hidden, records = new Map<string, string>()): HookOutcome => planHooks(root, ["claude"], { sessionHook: false, records, hidden: h })[0] as HookOutcome;

test("a hidden file's missing or former group is written only when asked for, never recorded; the person's own group is left", (t) => {
  former(t);
  const dir = tmpDir(t);
  const record = new Map([[hookKey(CHECK), `${hookHash(CHECK.group)} ${FILE}`]]);

  // No file, with an old shared record: never "removed".
  assert.deepEqual([one(dir, hidden(dir, false), record).action, one(dir, hidden(dir, false), record).update], ["keep-ignored", false]);
  const first = one(dir, hidden(dir, true), record);
  assert.deepEqual([first.action, first.record, first.hidden], ["install", "", true]);

  writeFile(dir, FILE, file(CHECK.group));
  assert.deepEqual([one(dir, hidden(dir, false)).action, one(dir, hidden(dir, true)).action], ["nothing", "nothing"]);

  writeFile(dir, FILE, file(OLD));
  assert.deepEqual([one(dir, hidden(dir, false)).action, one(dir, hidden(dir, false)).update, one(dir, hidden(dir, false)).text], ["keep-ignored", true, undefined]);
  const replaced = one(dir, hidden(dir, true));
  assert.deepEqual([replaced.action, replaced.record], ["replace", ""]);
  assert.deepEqual(JSON.parse(replaced.text ?? "").hooks.PostToolUse, [CHECK.group]);

  writeFile(dir, FILE, file(THEIRS));
  assert.equal(one(dir, hidden(dir, true), record).action, "nothing");
  writeFile(dir, FILE, file(CHECK.group, CHECK.group));
  assert.equal(one(dir, hidden(dir, true)).action, "keep-conflict");
  writeFile(dir, FILE, "// mine\n{}\n");
  assert.equal(one(dir, hidden(dir, true)).action, "keep-malformed");
});

test("a hidden file is read in the copy the run judges by, and the session hooks asked for by flag are written without `connect`", (t) => {
  const run = tmpDir(t);
  const copy = tmpDir(t);
  writeFile(copy, FILE, file(CHECK.group));
  assert.equal(one(run, hidden(copy, false)).action, "nothing");
  assert.equal(one(run, hidden(run, false)).action, "keep-ignored");
  const asked = planHooks(run, ["claude"], { sessionHook: true, records: new Map(), hidden: hidden(run, false) });
  assert.deepEqual(asked.map((o) => [o.entry.hook, o.action]), [["session-start", "install"], ["session-end", "install"], ["check-on-edit", "keep-ignored"]]);
});

test("git is asked about a file that holds a former group, and not about one that holds this version's", async (t) => {
  former(t);
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".claude/\n");
  writeFile(dir, FILE, file(CHECK.group));
  const ctx = coreCtx(dir);
  const records = new Map([[hookKey(CHECK), `${hookHash(CHECK.group)} ${FILE}`]]);
  assert.deepEqual([...(await hiddenHooks(ctx, ["claude"], { sessionHook: false, records, connect: false })).files], []);
  assert.deepEqual(ctx.gitCalls, []);
  fs.writeFileSync(path.join(dir, FILE), file(OLD));
  assert.deepEqual([...(await hiddenHooks(ctx, ["claude"], { sessionHook: false, records: new Map(), connect: false })).files], [FILE]);
});

test("what a run says under a hidden hook: the command of this copy, once the upgrade is merged only when it changes something", (t) => {
  const dir = tmpDir(t);
  const missing = one(dir, hidden(dir, false));
  const said = "git ignores this file, so an upgrade does not write it; to connect the hook in this copy of the project, run `.ai/scripts/jig init --hooks` here";
  assert.equal(hookNote(missing), said);
  assert.equal(hookNote(missing, { merged: true }), `${said} once this version is merged`);
  assert.equal(hookNote({ ...missing, update: true }), said.replace("to connect the hook", "to bring the hook up to date"));
  writeFile(dir, FILE, "// mine\n{}\n");
  const refused = one(dir, hidden(dir, false));
  assert.match(hookNote(refused, { step: true }) ?? "", /^not plain JSON.*; run `\.ai\/scripts\/jig init --hooks`, which prints the lines to add$/);
});
