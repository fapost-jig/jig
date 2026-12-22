// What `jig init` says about the hooks it connects (core/install/init.ts, adr-20261221-jig-connects-its-hooks-into-the-runtime-config):
// a Codex hook runs only after the person approves it in /hooks, so init names that when it connected one, and only then. One real
// `cmdInit` of the core on a project built from this checkout's framework, no dispatcher (the prototype is built once for the file).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { commitAll, copyFramework, copyProject, coreCtx, git, prototype, releaseSource, writeBundlePlaceholder, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const NOTE = "Codex asks you to approve the check-on-edit hook in /hooks before it runs it.";

test("init names the Codex approval when it connects the Codex hook, and not on a repeat or when Codex is not an adapter", async (t) => {
  const built = await prototype("init-hooks", (bt) => {
    const src = tmpDir(bt, "jig-init-hooks-src-");
    copyFramework(src);
    writeBundlePlaceholder(src);
    releaseSource(src);
    const dir = tmpDir(bt, "jig-init-hooks-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "README.md", "# a project\n");
    commitAll(dir, "init");
    return JSON.stringify({ dir, src });
  });
  const { dir, src } = JSON.parse(built) as { dir: string; src: string };
  const run = async (project: string, args: string[]): Promise<string> => {
    let out = "";
    const rc = await cmdInit({ ctx: coreCtx(project), args: ["--from", src, ...args], cwd: project, out: { out: (s) => void (out += s), err: (s) => void (out += s) } });
    assert.equal(rc, 0, out);
    return out;
  };

  const first = copyProject(t, dir);
  const out = await run(first, []);
  assert.ok(out.includes("install .codex/hooks.json (check-on-edit hook)"), out);
  assert.equal(out.split(NOTE).length - 1, 1, "said once");
  assert.ok(fs.existsSync(path.join(first, ".codex/hooks.json")));

  // The hook is there and recorded: a second init connects nothing and says nothing of approval.
  assert.ok(!(await run(first, [])).includes(NOTE));

  const claudeOnly = copyProject(t, dir);
  assert.ok(!(await run(claudeOnly, ["--adapters", "claude"])).includes(NOTE));
});
