// What `jig doctor` tells a person whose check-on-edit hook is not connected (core/doctor/doctor.ts `checkHookFix`): the fix follows
// what `jig upgrade` would do about the file (adr-20261221-jig-connects-its-hooks-into-the-runtime-config).

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_HOOK_FIX, CHECK_HOOK_REMOVED_FIX, checkHookFix } from "../src/core/doctor/doctor.ts";
import { hookKey, hookEntry } from "../src/core/install/hook-entries.ts";
import type { HookEntry } from "../src/core/install/hook-entries.ts";
import { planHooks } from "../src/core/install/hooks.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";
import { writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const entry = hookEntry("claude", "check-on-edit") as HookEntry;
const fixOf = (dir: string, records: ReadonlyMap<string, string> = new Map()): string => {
  const o = planHooks(dir, ["claude"], { sessionHook: false, records }).find((x) => x.entry.hook === "check-on-edit");
  return checkHookFix(o?.action, o?.reason);
};

test("a hook an upgrade would connect says to run jig upgrade; one the person removed says it is not added back; a file Jig cannot edit says so", (t) => {
  const none = tmpDir(t);
  assert.equal(fixOf(none), CHECK_HOOK_FIX);
  assert.match(CHECK_HOOK_FIX, /^run jig upgrade, which connects it/);

  const removed = tmpDir(t);
  writeFile(removed, ".claude/settings.json", "{}\n");
  assert.equal(fixOf(removed, new Map([[hookKey(entry), `${hookHash(entry.group)} .claude/settings.json`]])), CHECK_HOOK_REMOVED_FIX);
  assert.match(CHECK_HOOK_REMOVED_FIX, /jig upgrade does not add it back/);

  const comments = tmpDir(t);
  writeFile(comments, ".claude/settings.json", '{\n  // mine\n  "a": 1\n}\n');
  assert.match(fixOf(comments), /^jig upgrade cannot edit the runtime's file \(not plain JSON \(comments/);

  // The fix names the file's own reason, not always "not plain JSON".
  const dirInTheWay = tmpDir(t);
  writeFile(dirInTheWay, ".claude", "a file where the directory goes\n");
  assert.match(fixOf(dirInTheWay), /\(\.claude is not a directory\)/);
});
