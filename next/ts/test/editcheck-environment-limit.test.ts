// The limit of a check in a container (core/editcheck/hook.ts): what the hook ends there, and only its own. Apart from the
// other scenes of the environment because it waits out a limit.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkOnEdit } from "../src/core/editcheck/hook.ts";
import { memoryFile } from "../src/core/editcheck/memory.ts";
import type { onStop } from "../src/core/exec.ts";
import { CAN_RUN, claudePayload, NOW } from "./editcheck-helpers.ts";
import { inContainer } from "./editcheck-fake-docker.ts";

test("a check stopped at its limit in the container is remembered apart, and what carries its token is ended", { skip: !CAN_RUN }, async (t) => {
  const f = inContainer(t);
  f.p.put("pkg/package.json", "{}\n");
  f.p.put("pkg/eslint.config.js", "");
  f.p.tool("pkg/node_modules/.bin/eslint", "sleep 30");
  const file = f.p.put("pkg/src/a.ts", "x\n");
  let stopping: (() => void) | undefined;
  let undone = false;
  const stops: typeof onStop = (_cleanup, first) => {
    stopping = () => first?.(15);
    return () => {
      undone = true;
    };
  };
  const v = await checkOnEdit(f.p.loose(), claudePayload(f.p.root, file), undefined, 1, undefined, stops);
  assert.deepEqual(v, { code: 0, message: "" });
  assert.equal(fs.readFileSync(memoryFile(f.p.ctx), "utf8"), `${NOW}\teslint@environment\t${f.p.root}/pkg\n`);
  const token = /^check (.+)$/m.exec(f.log().join("\n"))?.[1] ?? "";
  assert.match(token, /^[A-Za-z0-9.]+-[0-9]+-[0-9]+$/, "a later `jig verify` lists it");
  assert.deepEqual(f.log().filter((l) => l.startsWith("sweep ")), [`sweep end ${token}`]);
  // Told to stop while a check runs, the hook asks the same of the container; the registration ends with the checks.
  assert.equal(undone, true);
  stopping?.();
  const deadline = Date.now() + 10_000;
  await new Promise<void>((resolve) => {
    const poll = (): void => void (f.log().filter((l) => l.startsWith("sweep ")).length === 2 || Date.now() > deadline ? resolve() : setTimeout(poll, 10));
    poll();
  });
  assert.deepEqual(f.log().filter((l) => l.startsWith("sweep ")), [`sweep end ${token}`, `sweep end ${token}`]);
});
