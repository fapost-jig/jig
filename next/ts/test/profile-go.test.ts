// The go module (core/verify/profiles/go.ts) against a stub `go` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { go } from "../src/core/verify/profiles/go.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "static", field: "command", value: "go" },
  { role: "static", field: "full", value: "vet ./..." },
  { role: "static", field: "narrowed", value: "vet {selection}" },
  { role: "tests", field: "command", value: "go" },
  { role: "tests", field: "full", value: "test ./..." },
  { role: "tests", field: "narrowed", value: "test {selection}" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

/**
 * A module of three packages, `util` imported by `app`, and a `bin/` with a `go` that answers `version` and the two `go list`
 * queries (from the project's real directory) and logs every other call.
 */
function project(t: { after(fn: () => void): void }): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(bin);
  const files: Record<string, string> = {
    "go.mod": "module demo\n",
    "util/util.go": "package util\n",
    "app/app.go": "package app\n",
    "other/other.go": "package other\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const real = fs.realpathSync(root);
  const script = [
    "#!/bin/sh",
    'if [ "$1" = version ]; then echo "go version go1.22 test/amd64"; exit 0; fi',
    'if [ "$1" = list ]; then',
    '  case "$3" in',
    `    *ImportPath*) printf 'demo/util ${real}/util\\ndemo/app ${real}/app\\ndemo/other ${real}/other\\n'; exit 0 ;;`,
    `    *) printf '${real}/util \\n${real}/app demo/util\\n${real}/other \\n'; exit 0 ;;`,
    "  esac",
    "fi",
    `echo "go $*" >> "${log}"`,
    "exit 0",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(bin, "go"), script, { mode: 0o755 });
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withTool = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "go", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return go(input, { root: p.root, env: { PATH: withTool ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a changed package is vetted alone and tested with its importers", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { scope: changed("util/util.go") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "go: static (go vet): pass (go version go1.22 test/amd64, scope: 1 packages)\ngo: tests (go test): pass (go version go1.22 test/amd64, scope: 2 packages)\n");
  assert.deepEqual(calls(p), ["go vet ./util", "go test ./app ./util"]);
});

test("go.mod runs both checks in full, and says why", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { scope: changed("go.mod") });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    "go: static (go vet): pass (go version go1.22 test/amd64, scope: module-wide file changed, whole project)\ngo: tests (go test): pass (go version go1.22 test/amd64, scope: module-wide file changed, whole project)\n",
  );
  assert.deepEqual(calls(p), ["go vet ./...", "go test ./..."]);
});

test("without go both checks skip and the run ends 2", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(r.output, "go: static (go vet): skip (go not found in $PATH)\ngo: tests (go test): skip (go not found in $PATH)\n");
});

test("a plan names the changed packages and that importers need go list", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { explain: true, scope: changed("util/util.go") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "PLAN go: static (go vet): filtered (packages: ./util)\nPLAN go: tests (go test): conditional (changed packages: ./util; importers require go list; full set possible)\n");
});
