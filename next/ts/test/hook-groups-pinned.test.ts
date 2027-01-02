// Every group a release of Jig wrote, by its hash (core/install/hook-entries.ts). A file git hides holds no record of what Jig
// wrote, so a changed group is recognised there only by the entry's `formerly` list: this test fails until the former hash is in it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { HOOK_ENTRIES, hookKey } from "../src/core/install/hook-entries.ts";
import { hookHash } from "../src/core/install/runtime-config.ts";

/** Per entry every released hash, oldest first; the last is the group of this version. Append, never replace. */
const RELEASED: Record<string, readonly string[]> = {
  "hook.claude.session-start": ["a4a943b719691338cdc4db3eac37cb76bf42a166"],
  "hook.claude.session-end": ["6250c7cc136c856316fcd86a9829e2436aac27bd"],
  "hook.claude.check-on-edit": ["59a646b84c2dd44eff127619f4f5f242c436f933"],
  "hook.codex.check-on-edit": ["e3b310ebbcfe691f705240d45b5ad0ad77c4913b", "44f0ecef7f4397201201446548e824757d7decde"],
};

test("every released hook group is this version's or is listed in `formerly`", () => {
  assert.deepEqual(HOOK_ENTRIES.map(hookKey).sort(), Object.keys(RELEASED).sort(), "a new hook: pin its group's hash in RELEASED");
  for (const e of HOOK_ENTRIES) {
    const key = hookKey(e);
    const released = RELEASED[key] ?? [];
    const last = released.at(-1) ?? "";
    const now = hookHash(e.group);
    assert.equal(now, last, `the group of ${key} changed: append "${last}" to its \`formerly\` in core/install/hook-entries.ts, and "${now}" to RELEASED["${key}"] here (append, never replace)`);
    for (const h of released.slice(0, -1)) assert.ok(e.formerly.includes(h), `${key}: append "${h}" to its \`formerly\` in core/install/hook-entries.ts (append, never replace)`);
  }
});
