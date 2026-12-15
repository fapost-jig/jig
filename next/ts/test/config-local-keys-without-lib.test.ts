// The local config keys come from the registry (core/config/registry.ts), not from a bash file: a framework whose
// scripts directory has no `lib/` at all, as the source is once the bash Jig is gone, still answers for a local key that
// `.ai/config.local.yaml` sets, through the command line of the port.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findScriptsLib } from "../src/core/storage/framework.ts";
import { localConfig, ok, routeTask } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

/** A framework tree with `scripts/VERSION` and `scripts/jig` and no `scripts/lib`; the entry directory inside it. */
function bareFramework(t: { after(fn: () => void): void }): string {
  const fw = tmpDir(t);
  fs.mkdirSync(path.join(fw, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(fw, "scripts", "VERSION"), "9.9.9\n");
  fs.writeFileSync(path.join(fw, "scripts", "jig"), "");
  fs.mkdirSync(path.join(fw, "entry"), { recursive: true });
  return path.join(fw, "entry");
}

test("a local key is read from config.local.yaml in a framework with no scripts/lib/config.sh", async (t) => {
  const entry = bareFramework(t);
  const lib = findScriptsLib(entry);
  assert.notEqual(lib, undefined, "the bare tree declares a version, so it is a framework");
  assert.equal(fs.existsSync(path.join(lib as string, "config.sh")), false);

  const dir = await routeTask(t);
  const full = await ok(dir, ["task", "route", "T-1"], { entryDir: entry });
  assert.doesNotMatch(full, /\blean\b/);
  localConfig(dir, "route.depth: lean");
  const lean = await ok(dir, ["task", "route", "T-1"], { entryDir: entry });
  assert.notEqual(lean, full, "the local route.depth changed the route");
  assert.match(lean, /\blean\b/);
});
