// What `jig pr` gives glab in its environment (convention-test-layers, layer 2): a variable glab calls deprecated makes it
// print a warning before its error, and that warning became the error Jig reported.

import assert from "node:assert/strict";
import { test } from "node:test";
import { glab } from "../src/core/pr/gitlab.ts";
import type { Pr, PrEnv } from "../src/core/pr/common.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { coreCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const WARNING = "DEPRECATION WARNING: The environment variable NO_PROMPT has been deprecated. Use GLAB_NO_PROMPT instead.\n";

test("glab is told not to prompt by the name it does not warn about", async (t) => {
  const seen: Array<Readonly<Record<string, string | undefined>>> = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, o) => {
    if (cmd !== "glab") return inner(cmd, args, o);
    seen.push(o?.env ?? {});
    return Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(`${(o?.env?.["NO_PROMPT"] ?? "") !== "" ? WARNING : ""}glab: 404 Not Found\n`) });
  };
  const ctx = coreCtx(tmpDir(t), { wrapExec });
  const r = await glab({ base: ctx, deadline: { at: undefined } } as unknown as PrEnv, { host: "gitlab.example", glEnv: false } as Pr, ["projects/1"]);
  assert.equal(r.stderr.split("\n")[0], "glab: 404 Not Found");
  assert.equal(seen[0]?.["GLAB_NO_PROMPT"], "1");
});
