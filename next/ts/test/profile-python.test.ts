// The python module (core/verify/profiles/python.ts) against stub ruff, mypy and pytest in the project's .venv.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { python } from "../src/core/verify/profiles/python.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "lint", field: "full", value: "check ." },
  { role: "lint", field: "narrowed", value: "check {selection}" },
  { role: "typecheck", field: "full", value: "." },
  { role: "typecheck", field: "narrowed", value: "{selection}" },
  { role: "tests", field: "full", value: "[]" },
  { role: "tests", field: "narrowed", value: "{selection}" },
];

interface Project {
  root: string;
  log: string;
}

/** A project with files and a .venv/bin of stubs that answer `--version` and log every other call; pytest exits `rc`. */
function project(t: { after(fn: () => void): void }, tools: string[], files: Record<string, string>, rc = 0): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(path.join(root, ".venv", "bin"), { recursive: true });
  for (const tool of tools) {
    const exit = tool === "pytest" ? rc : 0;
    fs.writeFileSync(path.join(root, ".venv", "bin", tool), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${tool} 1.0"; exit 0; fi\necho "${tool} $*" >> "${log}"\nexit ${exit}\n`, { mode: 0o755 });
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "python", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return python(input, { root: p.root, env: { PATH: "/usr/bin:/bin", HOME: p.root }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a full run takes every tool from .venv; mypy runs only when configured, with the venv excluded", skipOnWindows, async (t) => {
  const p = project(t, ["ruff", "mypy", "pytest"], { "mypy.ini": "[mypy]\n", "app.py": "" });
  const r = await run(p);
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "python: lint (ruff): pass (ruff 1.0)\npython: typecheck (mypy): pass (mypy 1.0)\npython: tests (pytest): pass (pytest 1.0)\n");
  assert.deepEqual(calls(p), ["ruff check .", "mypy . --exclude (^|/)(\\.venv|venv)/", "pytest "]);
});

test("a narrowed run lints the changed file and runs the test named after it", skipOnWindows, async (t) => {
  const p = project(t, ["ruff", "pytest"], { "pkg/calc.py": "", "tests/test_calc.py": "" });
  const r = await run(p, { scope: changed("pkg/calc.py") });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /python: lint \(ruff\): pass \(ruff 1\.0, scope: 1 files\)\n/);
  assert.match(r.output, /python: tests \(pytest\): pass \(pytest 1\.0, scope: 1 test files\)\n/);
  assert.deepEqual(calls(p), ["ruff check pkg/calc.py", "pytest tests/test_calc.py"]);
});

test("pytest collecting nothing is a skip, and no tool anywhere ends 2", skipOnWindows, async (t) => {
  const p = project(t, ["pytest"], { "a.py": "" }, 5);
  const r = await run(p);
  assert.match(r.output, /python: tests \(pytest\): skip \(no tests collected; pytest 1\.0\)/);
  assert.equal(r.code, 2);
  const none = project(t, [], { "a.py": "" });
  assert.equal((await run(none)).code, 2);
});

test("a plan says what a module with no test file and a front-end source need", skipOnWindows, async (t) => {
  const p = project(t, ["ruff", "pytest"], { "pkg/orphan.py": "", "web/app.ts": "" });
  const r = await run(p, { explain: true, scope: changed("pkg/orphan.py", "web/app.ts") });
  assert.equal(r.code, 0);
  assert.match(r.output, /PLAN python: tests \(pytest\): full \(no test is named after pkg\/orphan\.py\)/);
  assert.match(r.output, /PLAN python: typecheck \(mypy\): skip \(not found in \$VIRTUAL_ENV, \.venv, venv or the poetry environment\)/);
});
