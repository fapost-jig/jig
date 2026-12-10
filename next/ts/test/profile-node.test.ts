// The node module (core/verify/profiles/node.ts) against a stub `npm`, `vitest` and `eslint` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { node } from "../src/core/verify/profiles/node.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "tests", field: "narrowed", value: "{selection}" },
  { role: "lint", field: "narrowed", value: "{selection}" },
  { role: "typecheck", field: "full", value: "[]" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

const PACKAGE = JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", typecheck: "tsc --noEmit" }, devDependencies: { vitest: "^1.0.0" } }, null, 2);

/** A project with files, a `bin/` holding an `npm`, and a vitest and an eslint in its own node_modules/.bin; each answers `--version` and logs every other call. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
  fs.mkdirSync(bin);
  const stub = (dir: string, name: string, version: string, logged: string): void =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\ncase "$*" in *--version) echo "${version}"; exit 0 ;; esac\necho "${logged} $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  stub(bin, "npm", "10.2.0", "npm");
  stub(path.join(root, "node_modules/.bin"), "vitest", "vitest/1.0.0", "vitest");
  stub(path.join(root, "node_modules/.bin"), "eslint", "v9.0.0", "eslint");
  for (const [rel, text] of Object.entries({ "package.json": PACKAGE, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withTool = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "node", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return node(input, { root: p.root, env: { PATH: withTool ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a changed test file runs through vitest, is linted by eslint, and the typecheck runs in full", skipOnWindows, async (t) => {
  const p = project(t, { "src/a.test.ts": "" });
  const r = await run(p, { scope: changed("src/a.test.ts") });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    "node: tests (npm test): pass (vitest/1.0.0, scope: vitest related, 1 files)\n" +
      "node: lint (npm run lint): pass (v9.0.0, scope: eslint, 1 files)\n" +
      "node: typecheck (npm run typecheck): pass (10.2.0, scope: not narrowable, ran full set)\n",
  );
  assert.deepEqual(calls(p), ["vitest run src/a.test.ts", "eslint src/a.test.ts", "npm run typecheck"]);
});

test("a source file with no test of its own runs the full test script, and says why", skipOnWindows, async (t) => {
  const p = project(t, { "src/a.ts": "" });
  const r = await run(p, { scope: changed("src/a.ts") });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /^node: tests \(npm test\): pass \(10\.2\.0, scope: no related tests found for src\/a\.ts, ran full set\)\n/);
  assert.deepEqual(calls(p), ["npm test", "eslint src/a.ts", "npm run typecheck"]);
});

test("without npm every check skips by name and the run ends 2", skipOnWindows, async (t) => {
  const p = project(t, {});
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(
    r.output,
    "node: tests (npm test): skip (no test script or npm not found)\nnode: lint (npm run lint): skip (no lint script or npm not found)\nnode: typecheck (npm run typecheck): skip (no typecheck script or npm not found)\n",
  );
});

test("a plan lists the test files, the eslint files and the full typecheck", skipOnWindows, async (t) => {
  const p = project(t, { "src/a.test.ts": "" });
  const r = await run(p, { explain: true, scope: changed("src/a.test.ts") });
  assert.equal(r.code, 0, r.output);
  assert.equal(
    r.output,
    "PLAN node: tests (npm test): filtered (test files: src/a.test.ts)\nPLAN node: lint (npm run lint): filtered (eslint files: src/a.test.ts)\nPLAN node: typecheck (npm run typecheck): full (typecheck cannot narrow by file)\n",
  );
});
