// A task's files are changed by one command at a time (core/storage/taskchange.ts): what a command that has done nothing yet
// answers while another holds the lock, what one that already has does, and two processes that write at once.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { JigError } from "../src/core/errors.ts";
import { changeTask } from "../src/core/storage/taskchange.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskSet } from "../src/core/task/set.ts";
import { taskStart } from "../src/core/task/start.ts";
import { commitAll, git, writeFile } from "./kit.ts";
import { makeProject, packageRoot, tmpDir } from "./helpers.ts";
import { FINDINGS, STATE, busy, hold, impatient, project, quiet, text, unlocked } from "./task-write-kit.ts";

const refused = (e: unknown, message: string): boolean => e instanceof JigError && e.code === "write-busy" && e.message === message;

test("a busy lock: refused where asked to, written with the warning elsewhere, silent once it is free, never entered twice", (t) => {
  const dir = project(t);
  const ctx = impatient(dir);
  const release = hold(t, dir);
  const said: string[] = [];
  const write = (refuse: string | undefined): void =>
    changeTask(ctx, "T-1", { refuse, warn: (w) => said.push(w) }, (e) => e.put("findings", `${e.read("findings") ?? ""}x\n`));
  assert.throws(() => write("task set"), (e) => refused(e, busy(dir, "task set")));
  assert.equal(fs.existsSync(path.join(dir, FINDINGS)), false);
  write(undefined);
  assert.equal(text(dir, FINDINGS), "x\n");
  assert.deepEqual(said, [unlocked(dir)]);
  release();
  write("task set");
  assert.equal(text(dir, FINDINGS), "x\nx\n");
  assert.equal(said.length, 1);
  assert.throws(() => changeTask(ctx, "T-1", { warn: quiet }, () => write(undefined)), /nested/);
});

test("finding add and task set answer write-busy while another writes the task, and the files stay", async (t) => {
  const dir = project(t);
  const state = text(dir, STATE);
  const release = hold(t, dir);
  await assert.rejects(
    taskFinding(impatient(dir), ["add", "T-1", "--severity", "P0", "--where", "-", "--summary", "s"], quiet, quiet),
    (e) => refused(e, busy(dir, "task finding add")),
  );
  await assert.rejects(taskSet(impatient(dir), ["T-1", "domains", "x"], quiet), (e) => refused(e, busy(dir, "task set")));
  assert.equal(fs.existsSync(path.join(dir, FINDINGS)), false);
  assert.equal(text(dir, STATE), state);
  release();
});

test("task start, its branch made, writes the state all the same and says it did so without the lock", async (t) => {
  const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "config");
  await taskNew(impatient(dir), ["T-1", "--class", "T1"], async () => "", quiet);
  const release = hold(t, dir);
  let err = "";
  await taskStart(impatient(dir), ["T-1"], (s) => (err += s));
  assert.match(text(dir, STATE), /^branch: task\/T-1$/m);
  assert.match(text(dir, STATE), /^base_branch: main$/m);
  assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), "task/T-1");
  assert.ok(err.includes(`jig: warning: ${unlocked(dir)}\n`), err);
  release();
});

test("two processes that add twenty findings each leave forty, every number its own", async (t) => {
  const dir = project(t);
  const url = (rel: string): string => JSON.stringify(pathToFileURL(path.join(packageRoot, rel)).href);
  const child = (name: string): Promise<string> => {
    const script = `
      import fs from "node:fs";
      import { coreCtx } from ${url("test/kit.ts")};
      import { taskFinding } from ${url("src/core/task/ledger.ts")};
      fs.writeFileSync(${JSON.stringify(path.join(dir, ".ai"))} + "/ready-${name}", "");
      while (!fs.existsSync(${JSON.stringify(path.join(dir, ".ai", "go"))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      for (let i = 0; i < 20; i++) {
        await taskFinding(coreCtx(${JSON.stringify(dir)}), ["add", "T-1", "--severity", "P2", "--where", "-", "--summary", "${name}" + i], () => {}, () => {});
      }`;
    const p = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    t.after(() => p.kill("SIGKILL"));
    let err = "";
    p.stderr.on("data", (d) => (err += String(d)));
    return new Promise((resolve, reject) => p.once("exit", (code) => (code === 0 ? resolve(err) : reject(new Error(err)))));
  };
  const both = [child("a"), child("b")];
  while (!["a", "b"].every((n) => fs.existsSync(path.join(dir, ".ai", `ready-${n}`)))) await new Promise((r) => setTimeout(r, 5));
  fs.writeFileSync(path.join(dir, ".ai", "go"), "");
  await Promise.all(both);
  const ids = text(dir, FINDINGS).split("\n").filter((l) => l !== "").map((l) => l.split("\t")[0]);
  assert.equal(new Set(ids).size, 40, ids.join(" "));
  assert.equal(ids.length, 40);
});
