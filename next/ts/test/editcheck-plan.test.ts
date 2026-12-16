// Which checks an edited file gets (core/editcheck/plan.ts): the stack by the file and its nearest manifest, never by the
// activated profiles; the project's own tools; the arguments of the profile's check table, the stock ones without it.
// Nothing runs here: the tools only have to exist.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { planChecks } from "../src/core/editcheck/plan.ts";
import type { Check } from "../src/core/editcheck/plan.ts";
import { CAN_RUN, project } from "./editcheck-helpers.ts";

const summary = (checks: readonly Check[]): string[] => checks.map((c) => `${c.id}: ${c.args.join(" ")}`);

test("a TypeScript file takes the package, the tools and the tsconfig nearest to it, not the root's", (t) => {
  const p = project(t);
  p.put("next/ts/package.json", "{}\n");
  p.put("next/ts/tsconfig.json", "{}\n");
  p.put("next/ts/eslint.config.js", "export default [];\n");
  p.put("next/ts/.prettierrc", "{}\n");
  p.put("next/ts/node_modules/.bin/eslint");
  p.put("next/ts/node_modules/.bin/prettier");
  p.put("next/ts/node_modules/.bin/tsc");
  const file = p.put("next/ts/src/a.ts", "export const a = 1;\n");
  const checks = planChecks(p.ctx, file);
  assert.deepEqual(summary(checks), [
    "eslint: src/a.ts",
    "prettier: --check src/a.ts",
    `tsc: --noEmit -p ${p.root}/next/ts/tsconfig.json --pretty false`,
  ]);
  assert.equal(checks[0]?.dir, `${p.root}/next/ts`);
  assert.equal(checks[0]?.shown, "next/ts/node_modules/.bin/eslint src/a.ts");
  assert.equal(checks[2]?.shown, "next/ts/node_modules/.bin/tsc --noEmit -p tsconfig.json");
  assert.equal(checks[2]?.filter, "tsc");
});

test("a JavaScript file gets no tsc, and a tool the package hoisted to the root is found", (t) => {
  const p = project(t);
  p.put("packages/web/package.json", "{}\n");
  p.put("packages/web/tsconfig.json", "{}\n");
  p.put(".eslintrc.json", "{}\n");
  p.put("node_modules/.bin/eslint");
  p.put("node_modules/.bin/tsc");
  const js = p.put("packages/web/src/a.js", "x\n");
  assert.deepEqual(summary(planChecks(p.ctx, js)), ["eslint: src/a.js"]);
  const ts = p.put("packages/web/src/a.ts", "x\n");
  assert.deepEqual(summary(planChecks(p.ctx, ts)).map((s) => s.split(":")[0]), ["eslint", "tsc"]);
});

test("a tool without its configuration is not run, and a file with no manifest above it gets nothing", (t) => {
  const p = project(t);
  p.put("package.json", "{}\n");
  p.put("node_modules/.bin/eslint");
  p.put("node_modules/.bin/prettier");
  const file = p.put("src/a.ts", "x\n");
  assert.deepEqual(planChecks(p.ctx, file), []);
  p.put("package.json", '{ "eslintConfig": {}, "prettier": {} }\n');
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["eslint: src/a.ts", "prettier: --check src/a.ts"]);
  const loose = p.put("tools/b.ts", "x\n");
  assert.equal(planChecks(p.ctx, loose).length, 2, "the root's package.json is the nearest manifest of a file below it");
  const none = project(t);
  none.put("node_modules/.bin/eslint");
  assert.deepEqual(planChecks(none.ctx, none.put("src/a.ts", "x\n")), []);
});

test("the tool is found by what exists: .cmd and .exe beside the bare name", (t) => {
  const p = project(t);
  p.put("package.json", "{}\n");
  p.put("eslint.config.js", "");
  p.put("node_modules/.bin/eslint.cmd");
  const checks = planChecks(p.ctx, p.put("a.js", "x\n"));
  assert.equal(checks[0]?.exe, `${p.root}/node_modules/.bin/eslint.cmd`);
});

test("the arguments are those of the installed profile's check table, with the project's layers over it", (t) => {
  const p = project(t, "profiles: [generic, node, strict]\n");
  p.put(".ai/profiles/node/profile.yaml", "name: node\nchecks: [tests, lint, typecheck]\nchecks.lint.narrowed: --quiet {selection}\n");
  p.put("package.json", "{}\n");
  p.put("eslint.config.js", "");
  p.put("node_modules/.bin/eslint");
  const file = p.put("a.js", "x\n");
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["eslint: --quiet a.js"]);
  // A layer over node that changes the role.
  p.put(".ai/profiles/strict/profile.yaml", "name: strict\nextends: node\nchecks.lint.narrowed: --max-warnings 0 {selection}\n");
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["eslint: --max-warnings 0 a.js"]);
  // A layer that drops it: the project does not want it.
  p.put(".ai/profiles/strict/profile.yaml", "name: strict\nextends: node\nchecks.lint.drop: true\n");
  assert.deepEqual(planChecks(p.ctx, file), []);
});

test("PHP: pint always, phpstan only with its configuration; the stock arguments", (t) => {
  const p = project(t);
  p.put("composer.json", "{}\n");
  p.put("vendor/bin/pint");
  p.put("vendor/bin/phpstan.bat");
  const file = p.put("app/Models/User.php", "<?php\n");
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["pint: --test app/Models/User.php"]);
  p.put("phpstan.neon.dist", "");
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["phpstan: analyse --no-progress app/Models/User.php", "pint: --test app/Models/User.php"]);
});

test("Python: ruff and its format check from the environment; mypy only when configured", (t) => {
  const p = project(t);
  p.put("svc/pyproject.toml", "[project]\nname = 'svc'\n");
  p.put("svc/.venv/bin/ruff");
  p.put("svc/.venv/bin/mypy");
  const file = p.put("svc/pkg/a.py", "x = 1\n");
  assert.deepEqual(summary(planChecks(p.ctx, file)), ["ruff: check pkg/a.py", "ruff format: format --check pkg/a.py"]);
  p.put("svc/pyproject.toml", "[project]\nname = 'svc'\n[tool.mypy]\nstrict = true\n");
  const checks = planChecks(p.ctx, file);
  assert.deepEqual(summary(checks).slice(2), ["mypy: pkg/a.py"]);
  assert.equal(checks[2]?.filter, "mypy");
});

test("Python: a Scripts directory and an absolute VIRTUAL_ENV are read too", (t) => {
  const p = project(t);
  p.put("pyproject.toml", "");
  p.put("venv/Scripts/ruff.exe");
  assert.equal(planChecks(p.ctx, p.put("a.py", "x\n"))[0]?.exe, `${p.root}/venv/Scripts/ruff.exe`);
  const q = project(t, "git.base_branch: main\n", { VIRTUAL_ENV: "" });
  q.put("requirements.txt", "");
  assert.deepEqual(planChecks(q.ctx, q.put("a.py", "x\n")), []);
});

test("shell: shellcheck from PATH, by the extension or by a shebang, with the profile's arguments", { skip: !CAN_RUN }, (t) => {
  const bins = project(t);
  bins.tool("bin/shellcheck");
  const p = project(t, "git.base_branch: main\n", { PATH: path.join(bins.root, "bin") });
  const sh = p.put("scripts/x.sh", "echo\n");
  assert.deepEqual(summary(planChecks(p.ctx, sh)), ["shellcheck: -s bash -e SC1091 scripts/x.sh"]);
  assert.equal(planChecks(p.ctx, sh)[0]?.shown, "shellcheck -s bash -e SC1091 scripts/x.sh");
  assert.equal(planChecks(p.ctx, p.put("bin/run", "#!/usr/bin/env bash\necho\n")).length, 1);
  assert.equal(planChecks(p.ctx, p.put("bin/other", "#!/usr/bin/env python3\n")).length, 0);
  assert.equal(planChecks(p.ctx, p.put("bin/tool.txt", "#!/bin/sh\n")).length, 0);
  const without = project(t, "git.base_branch: main\n", { PATH: "/nonexistent" });
  assert.deepEqual(planChecks(without.ctx, without.put("x.sh", "echo\n")), []);
});

test("other stacks are silent", (t) => {
  const p = project(t);
  p.put("go.mod", "module x\n");
  assert.deepEqual(planChecks(p.ctx, p.put("main.go", "package main\n")), []);
  assert.deepEqual(planChecks(p.ctx, p.put("Cargo.toml", "")), []);
});
