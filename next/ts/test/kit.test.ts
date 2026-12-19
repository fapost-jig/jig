// What test/kit.ts promises: a core context remembers git's answers like one run of the CLI does and forgets them at a
// write, a repository built once is a separate copy for each test, and the names it took from task-helpers.ts and
// fixture-helpers.ts are still exported by them, so the files of the old kind that import them from there go on working.
// That last one is read from the text of the two modules, not by importing them: they reach the dispatcher, and a file of
// the new kind must not (convention-test-layers).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { coreCtx, repoOnce } from "./kit.ts";
import * as kit from "./kit.ts";
import { packageRoot, tmpDir } from "./helpers.ts";

describe("kit: a core context", () => {
  const repo = (t: { after(fn: () => void): void }): string => {
    const dir = tmpDir(t);
    kit.git(dir, "init", "-q", "-b", "main", ".");
    kit.writeFile(dir, "a.txt", "one\n");
    kit.commitAll(dir, "first");
    return dir;
  };
  const head = async (ctx: ReturnType<typeof coreCtx>): Promise<string> => (await ctx.exec("git", ["rev-parse", "HEAD"], { cwd: ctx.root })).stdout.toString().trim();

  test("reads the same git answer twice with one process", async (t) => {
    const ctx = coreCtx(repo(t));
    const a = await head(ctx);
    const b = await head(ctx);
    assert.equal(a, b);
    assert.deepEqual(ctx.gitCalls, ["rev-parse HEAD"]);
  });

  test("a git write moves the generation: the next read is fresh and starts a process", async (t) => {
    const ctx = coreCtx(repo(t));
    const before = await head(ctx);
    await ctx.exec("git", ["commit", "-q", "--allow-empty", "-m", "second"], { cwd: ctx.root });
    const after = await head(ctx);
    assert.notEqual(after, before, "a stale answer: the read after the commit still names the old HEAD");
    assert.deepEqual(ctx.gitCalls, ["rev-parse HEAD", "commit -q --allow-empty -m second", "rev-parse HEAD"]);
  });

  test("a wrapper sees a git call and may answer it itself; the record lists the call either way, and no wrapper changes nothing", async (t) => {
    const dir = repo(t);
    const seen: string[] = [];
    const ctx = coreCtx(dir, {
      wrapExec: (inner) => (cmd, args, o) => {
        seen.push(`${cmd} ${args.join(" ")}`);
        if (args.includes("fetch")) return Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: wrapper says no\n") });
        return inner(cmd, args, o);
      },
    });
    const refused = await ctx.exec("git", ["fetch", "--quiet", "origin"], { cwd: dir });
    assert.equal(refused.code, 128);
    assert.equal(refused.stderr.toString(), "fatal: wrapper says no\n");
    assert.equal((await ctx.exec("git", ["rev-parse", "HEAD"], { cwd: dir })).code, 0, "a call the wrapper passes on reaches real git");
    assert.deepEqual(seen, ["git fetch --quiet origin", "git rev-parse HEAD"]);
    assert.deepEqual(ctx.gitCalls, ["fetch --quiet origin", "rev-parse HEAD"], "the record is above the wrapper: the call it answered is listed too");
    const plain = coreCtx(dir);
    assert.equal((await plain.exec("git", ["fetch", "--quiet", "origin"], { cwd: dir })).code, 128, "no wrapper: real git, which has no origin here");
    assert.notEqual((await plain.exec("git", ["fetch", "--quiet", "origin"], { cwd: dir })).stderr.toString(), "fatal: wrapper says no\n");
  });

  test("has a pinned clock, the key lists and the framework's lib", (t) => {
    const ctx = coreCtx(repo(t));
    assert.equal(ctx.clock.epoch(), Number(kit.PINNED_NOW));
    assert.equal(ctx.env.JIG_NOW, kit.PINNED_NOW);
    assert.equal(ctx.keys, KEY_LISTS);
    assert.ok(ctx.lib !== undefined && fs.existsSync(path.join(ctx.lib, "version.sh")), String(ctx.lib));
  });
});

describe("kit: repoOnce", () => {
  let builds = 0;
  const copy = repoOnce("kit-test", (t) => {
    builds++;
    const dir = tmpDir(t);
    kit.git(dir, "init", "-q", "-b", "main", ".");
    kit.writeFile(dir, "seed.txt", "seed\n");
    kit.commitAll(dir, "seed");
    return dir;
  });

  test("hands each test its own copy, built once", (t) => {
    const a = copy(t);
    const b = copy(t);
    assert.notEqual(a, b);
    kit.writeFile(a, "only-in-a.txt", "x\n");
    assert.equal(fs.existsSync(path.join(b, "only-in-a.txt")), false, "a write in one copy shows in the other");
    assert.equal(kit.readFile(b, "seed.txt"), "seed\n");
    assert.equal(kit.git(b, "log", "--format=%s").trim(), "seed");
    assert.equal(builds, 1);
  });
});

describe("kit: the names it took from the old helper modules", () => {
  /**
   * The names `file` re-exports from kit.ts as values: the `export { a, b } from "./kit.ts"` statements only, not the
   * `import` of the same names the module may also have (that one would keep a name found after its export was gone).
   */
  const reexported = (file: string): string[] =>
    [...fs.readFileSync(path.join(packageRoot, "test", file), "utf8").matchAll(/^export\s*\{([^}]*)\}\s*from\s*["']\.\/kit\.ts["']/gm)]
      .flatMap((m) => (m[1] as string).split(",").map((n) => n.trim()).filter((n) => n !== ""));

  test("task-helpers.ts still exports each of them, from kit.ts", () => {
    const names = reexported("task-helpers.ts");
    for (const name of ["forge", "execWith", "gitEnv", "git", "writeFile", "readFile", "PINNED_NOW"] as const) {
      assert.ok(names.includes(name), `task-helpers.ts no longer re-exports ${name} from kit.ts: ${names.join(", ")}`);
      assert.notEqual(kit[name], undefined, `kit.ts lacks ${name}`);
    }
  });

  test("fixture-helpers.ts still exports each of them, from kit.ts", () => {
    const names = reexported("fixture-helpers.ts");
    for (const name of ["prototype", "copyProject", "commitAll", "FRAMEWORK_DIRS", "copyFramework", "writeBundlePlaceholder"] as const) {
      assert.ok(names.includes(name), `fixture-helpers.ts no longer re-exports ${name} from kit.ts: ${names.join(", ")}`);
      assert.notEqual(kit[name], undefined, `kit.ts lacks ${name}`);
    }
  });

  test("status-head-helpers.ts still exports releaseSource, from kit.ts", () => {
    const names = reexported("status-head-helpers.ts");
    assert.ok(names.includes("releaseSource"), `status-head-helpers.ts no longer re-exports releaseSource from kit.ts: ${names.join(", ")}`);
    assert.notEqual(kit.releaseSource, undefined, "kit.ts lacks releaseSource");
  });
});
