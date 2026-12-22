// An upgrade commit that connected a hook is still Jig's (core/housekeeping/branches.ts `notJigs`,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config): it touches the runtime file the manifest's `hook.*` header line names,
// besides the manifest's own paths; a file no line names is a person's change.

import assert from "node:assert/strict";
import { test } from "node:test";
import { notJigs } from "../src/core/housekeeping/branches.ts";
import { git } from "./kit.ts";
import { branchOn, manifestText, runCtx, tiny } from "./upgrade-kit.ts";

const project = tiny("github");
const withHook = (version: string): string => manifestText(version).replace(/^---$/m, "hook.claude.check-on-edit: 0123456789012345678901234567890123456789 .claude/settings.json\n---");

test("a commit that touched the file a hook line names is Jig's; one that touched another file is not", async (t) => {
  const dir = project(t);
  branchOn(dir, "jig/upgrade-9.9.9", { files: { ".ai/manifest": withHook("9.9.9"), ".claude/settings.json": "{}\n" } });
  branchOn(dir, "jig/upgrade-9.9.8", { files: { ".ai/manifest": withHook("9.9.8"), ".claude/other.json": "{}\n" } });
  branchOn(dir, "jig/upgrade-9.9.7", { files: { ".ai/manifest": manifestText("9.9.7"), ".claude/settings.json": "{}\n" } });
  const ctx = runCtx(dir);
  const sha = (b: string): string => git(dir, "rev-parse", b).trim();
  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/jig/upgrade-9.9.9", "9.9.9"), { ok: true, first: "" });
  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/jig/upgrade-9.9.8", "9.9.8"), { ok: false, first: sha("jig/upgrade-9.9.8") });
  assert.deepEqual(await notJigs(ctx, "refs/heads/main", "refs/heads/jig/upgrade-9.9.7", "9.9.7"), { ok: false, first: sha("jig/upgrade-9.9.7") });
});
