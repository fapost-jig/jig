// A clone made the way Git for Windows makes one (core.autocrlf true) of an installed project: the files Jig pins to LF by
// `.gitattributes` are not read as changed, so a dry run stops nowhere and the status reports no drift in them.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { statusText } from "../src/core/status/status.ts";
import { has, lacks } from "./promote-kit.ts";
import { runCtx, said, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

test("a clone with CRLF conversion is clean to a dry run and shows no drift in the files jig pins to LF", async (t) => {
  const w = await wholeOnce(t);
  const clone = tmpDir(t);
  fs.rmSync(clone, { recursive: true, force: true });
  git(w.dir, "-c", "core.autocrlf=true", "clone", "-q", ".", clone);
  git(clone, "config", "core.autocrlf", "true");
  const root = paths.fromOs(clone);

  const r = await wholeRun(root, ["--from", paths.fromOs(w.src), "--dry-run"]);
  assert.equal(r.refused, undefined, said(r));
  has(said(r), "0 conflict(s)");
  lacks(said(r), "a real upgrade would stop");

  // The reader agents (`.claude/agents/*`, `.codex/agents/*`) are not in the template's LF pins, so a CRLF clone reads them
  // as drift: not what this is about.
  const status = await statusText(runCtx(root), () => {});
  has(status, "drift: ");
  const modified = status.split("\n").filter((l) => l.startsWith("  ") && l.trim() !== "").map((l) => l.trim());
  assert.deepEqual(modified.filter((p) => !p.includes("/agents/")), []);
});
