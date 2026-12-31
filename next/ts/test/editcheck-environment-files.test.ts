// The edited files against the container's (core/editcheck/container.ts, the guard script): a check says nothing where the
// container holds other bytes of any of them. Beside editcheck-environment.test.ts, with the same fake docker.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { guardArgs, outcomeOf } from "../src/core/editcheck/container.ts";
import { checkOnEdit } from "../src/core/editcheck/hook.ts";
import { calls, CAN_RUN, claudePayload, codexPayload } from "./editcheck-helpers.ts";
import { copyOf, eslint, inContainer } from "./editcheck-fake-docker.ts";
import { proc, tmpDir } from "./helpers.ts";

const opts = { skip: !CAN_RUN };
const SILENT = { code: 0, message: "" };

test("a container that holds other bytes of the edited file is silence, whatever the file is called", opts, async (t) => {
  const { f, file } = eslint(t);
  const other = copyOf(t, f);
  f.mount(other);
  fs.writeFileSync(`${other}/pkg/src/a.ts`, "export const a = 2;\n");
  assert.deepEqual(await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file)), SILENT);
  assert.deepEqual(calls(f.p), [], "the tool is not run on other code");
  fs.writeFileSync(`${other}/pkg/src/a.ts`, "export const a = 1;\n");
  assert.equal((await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file))).code, 2);
  // Quotes, a blank and a leading dash in the name (a payload names no file with a control character).
  f.mount(f.p.root);
  const odd = f.p.put("pkg/-o 'd\"d.js", "x\n");
  assert.equal((await checkOnEdit(f.p.loose(), claudePayload(f.p.root, odd))).code, 2);
});

test("every file of a patch is compared, and a project-wide check of them runs once", opts, async (t) => {
  const f = inContainer(t);
  f.p.put("pkg/package.json", "{}\n");
  f.p.put("pkg/tsconfig.json", "{}\n");
  f.p.tool("pkg/node_modules/.bin/tsc", `echo "$PWD/src/a.ts(1,1): error TS1: mine"\necho "src/b.ts(2,2): error TS2: theirs"\nexit 2`);
  f.p.put("pkg/src/a.ts", "a\n");
  f.p.put("pkg/src/b.ts", "b\n");
  const patch = "*** Begin Patch\n*** Update File: pkg/src/a.ts\n*** Update File: pkg/src/b.ts\n*** End Patch\n";
  const other = copyOf(t, f);
  fs.writeFileSync(`${other}/pkg/src/b.ts`, "stale\n");
  f.mount(other);
  assert.deepEqual(await checkOnEdit(f.p.loose(), codexPayload(f.p.root, patch)), SILENT);
  assert.equal(f.log().filter((l) => l.startsWith("check ")).length, 1);
  assert.deepEqual(calls(f.p), []);
  f.mount(f.p.root);
  const v = await checkOnEdit(f.p.loose(), codexPayload(f.p.root, patch));
  assert.equal(v.code, 2);
  assert.ok(v.message.includes("error TS1: mine") && v.message.includes("error TS2: theirs"), v.message);
  assert.deepEqual(calls(f.p), ["tsc --noEmit -p tsconfig.json --pretty false"]);
});

test("of several tools the first that answers --version runs, with the arguments as they are", opts, (t) => {
  const dir = tmpDir(t);
  // The first is a virtualenv made on another machine: it is there and cannot run.
  for (const [rel, script] of [[".venv/bin", "exit 126"], ["venv/bin", '[ "$1" = --version ] && exit 0\nprintf "[%s]" "$@"\nexit 1']] as const) {
    fs.mkdirSync(`${dir}/${rel}`, { recursive: true });
    fs.writeFileSync(`${dir}/${rel}/ruff`, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  const [program, ...words] = guardArgs({ token: "t-1-2", dir: ".", files: [], tools: [".venv/bin/ruff", "venv/bin/ruff"], args: ["check", "a b.py"] });
  const r = proc(program as string, words, { cwd: dir });
  assert.deepEqual(outcomeOf(r.code, r.stdout, "t-1-2"), { kind: "answered", cwd: fs.realpathSync(dir), code: 1, text: "[check][a b.py]" });
});
