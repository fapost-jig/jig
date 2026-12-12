// Fixtures of verify-stock-modules.test.ts: a framework source whose profiles ship no `verify.sh`, and a project installed
// from it. Nothing here reads a profile's `verify.sh` of this checkout.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prototype } from "./fixture-helpers.ts";
import { frameworkSource, releaseSource } from "./status-head-helpers.ts";
import { jigIn } from "./verify-gate-helpers.ts";
import { git } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

export { jigIn };

/** A released copy of this checkout's framework with no `verify.sh` in any profile, built once per process and never changed. */
export function strippedSource(_t: TestCtx): string {
  return prototype("verify-stock-stripped-source", (p) => {
    const dir = frameworkSource(p);
    for (const name of fs.readdirSync(path.join(dir, "profiles"))) fs.rmSync(path.join(dir, "profiles", name, "verify.sh"), { force: true });
    releaseSource(dir);
    return dir;
  });
}

/** A project on `main` with `profiles: [generic]` installed from `src` (copy mode, or link mode with `--link`), the install committed. */
export async function installProjectFrom(t: TestCtx, src: string, extra: readonly string[]): Promise<string> {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  git(root, "init", "-q", "-b", "main", ".");
  fs.writeFileSync(path.join(root, "README.md"), "# fixture\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const r = await jigIn(root, ["init", "--from", src, "--profiles", "generic", "--unreleased", ...extra], { entryDir: path.dirname(src) });
  assert.equal(r.code, 0, r.out);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "jig init");
  return root;
}
