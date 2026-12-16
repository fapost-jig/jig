// The run's memory of git's answers to reads (core/exec.ts runExec, gitRead, gitLooks, gitThrowaway, runFact, waitSeconds;
// adr-20261212-a-run-remembers-gits-answers-to-reads), its limit on git processes at once and `inOrder`, and the in-process
// blob hash (core/git/hash.ts blobHash, which the instructions section is hashed by) and of what `git hash-object --stdin`
// hashes (stdinHash). A stale answer is silently wrong, so what counts as a read and what makes an answer stale
// are pinned here, not only by the suites that pass with the memory on.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { exec as realExec, forgeRead, gitLooks, gitRead, gitThrowaway, inOrder, runExec, runFact, waitSeconds } from "../src/core/exec.ts";
import type { ExecCmd, ExecFn, ExecResult } from "../src/core/exec.ts";
import { blobHash, stdinHash } from "../src/core/git/hash.ts";
import { generation, moved } from "../src/core/os/generation.ts";
import { tmpDir } from "./helpers.ts";

const C = ["-c", "core.fsmonitor=false", "-C", "/r"];

test("only commands that read refs, layout or configuration count as reads", () => {
  const reads = [
    ["rev-parse", "--show-toplevel"],
    ["show-ref", "--verify", "refs/heads/main"],
    ["check-ref-format", "--branch", "x"],
    ["merge-base", "a", "b"],
    ["for-each-ref", "--format=%(refname)"],
    ["symbolic-ref", "HEAD"],
    ["symbolic-ref", "--short", "HEAD"],
    ["tag", "--points-at", "HEAD"],
    ["tag", "--list", "v*"],
    ["remote", "get-url", "origin"],
    ["config", "--get", "user.name"],
    ["config", "--get-all", "remote.origin.fetch"],
    ["config", "--get-regexp", "^branch\\."],
  ];
  const writes = [
    ["symbolic-ref", "HEAD", "refs/heads/x"],
    ["symbolic-ref", "-d", "HEAD"],
    ["tag", "v1"],
    ["tag", "-d", "v1"],
    ["config", "k", "v"],
    ["config", "--unset", "k"],
    ["config", "--add", "k", "v"],
    ["remote", "add", "origin", "u"],
    ["remote", "set-url", "origin", "u"],
    ["update-ref", "refs/heads/x", "HEAD"],
    ["commit", "-m", "x"],
    ["worktree", "add", "../w"],
    ["worktree", "remove", "../w"],
    ["worktree", "prune"],
    ["worktree"],
    ["--git-dir=/x", "rev-parse", "HEAD"],
  ];
  reads.push(["worktree", "list"], ["worktree", "list", "--porcelain"]);
  for (const a of reads) assert.equal(gitRead([...C, ...a]), true, a.join(" "));
  for (const a of writes) assert.equal(gitRead([...C, ...a]), false, a.join(" "));
});

test("looks at the tree are told apart from commands that may write", () => {
  for (const a of [["status", "--porcelain"], ["diff", "--quiet"], ["diff-tree", "--stdin", "-r"], ["ls-files", "-z"], ["hash-object", "--stdin"], ["log", "-1"], ["var", "GIT_AUTHOR_IDENT"], ["patch-id", "--stable"]]) {
    assert.equal(gitLooks([...C, ...a]), true, a.join(" "));
  }
  for (const a of [["hash-object", "-w", "--stdin"], ["diff", "--output=x"], ["log", "--output", "x"], ["worktree", "remove", "w"], ["worktree", "list"], ["add", "."], ["checkout", "x"]]) {
    assert.equal(gitLooks([...C, ...a]), false, a.join(" "));
  }
});

/** A fake git that counts the calls and answers with the number of the call. */
function counting(): { exec: ExecFn; calls: () => number } {
  let n = 0;
  const exec: ExecFn = async () => {
    n++;
    return { code: 0, stdout: Buffer.from(String(n)), stderr: Buffer.alloc(0) } satisfies ExecResult;
  };
  return { exec, calls: () => n };
}

test("a read is answered once until something that may write runs, and then asked again", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const read = ["rev-parse", "HEAD"];
  const a = await run("git", read);
  assert.equal(String((await run("git", read)).stdout), String(a.stdout));
  await run("git", ["status"]);
  assert.equal(String((await run("git", read)).stdout), String(a.stdout), "a look leaves the answer good");
  await run("git", ["update-ref", "refs/heads/x", "HEAD"]);
  assert.notEqual(String((await run("git", read)).stdout), String(a.stdout), "a write makes it stale");
  const before = f.calls();
  await run("gh", ["pr", "merge", "1"]);
  await run("git", read);
  assert.equal(f.calls(), before + 2, "any other program makes it stale too");
});

test("calls with input, a terminal or a time limit are never remembered, nor are different environments confused", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const read = ["config", "--get", "user.name"];
  await run("git", read, { timeoutMs: 1000 });
  await run("git", read, { timeoutMs: 1000 });
  assert.equal(f.calls(), 2);
  await run("git", read);
  await run("git", read, { env: { HOME: undefined } });
  await run("git", read, { env: {} });
  assert.equal(f.calls(), 5, "removing HOME, inheriting it and the plain call are three questions");
});

test("a failure to start is not remembered", async () => {
  let n = 0;
  const run = runExec(async () => {
    n++;
    if (n === 1) throw new Error("ENOENT");
    return { code: 0, stdout: Buffer.from("ok"), stderr: Buffer.alloc(0) };
  });
  await assert.rejects(run("git", ["rev-parse", "HEAD"]));
  assert.equal(String((await run("git", ["rev-parse", "HEAD"])).stdout), "ok");
});

test("a run's facts are kept while nothing moved, and a fact worked out while something moved is not kept", async () => {
  const run = runExec(counting().exec);
  let n = 0;
  const v1 = await runFact(run, "k", async () => ++n);
  assert.equal(await runFact(run, "k", async () => ++n), v1);
  moved();
  assert.equal(await runFact(run, "k", async () => ++n), 2);
  const during = await runFact(run, "j", async () => {
    moved();
    return ++n;
  });
  assert.equal(await runFact(run, "j", async () => ++n), during + 1);
  // An executor not made by runExec remembers nothing.
  assert.equal(await runFact(realExec, "k", async () => 42), 42);
  assert.equal(await runFact(realExec, "k", async () => 43), 43);
});

test("a wait moves the generation: another process may have written meanwhile", async () => {
  const g = generation();
  await waitSeconds(0);
  assert.ok(generation() > g);
});

test("a real repository: a branch made between two reads is seen by the second", async (t) => {
  const dir = tmpDir(t);
  const git = (...a: string[]): string => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  const run = runExec(realExec);
  const ask = async (): Promise<number> => (await run("git", ["-C", dir, "show-ref", "--verify", "--quiet", "refs/heads/b"])).code;
  assert.notEqual(await ask(), 0);
  await run("git", ["-C", dir, "branch", "b"]);
  assert.equal(await ask(), 0);
});

test("the blob hash is git's, for SHA-1 and SHA-256 repositories", (t) => {
  const bytes = Buffer.from("## Jig\r\nsection ü\n", "utf8");
  for (const format of ["sha1", "sha256"] as const) {
    const dir = tmpDir(t);
    execFileSync("git", ["init", "-q", `--object-format=${format}`, dir]);
    const file = `${dir}/f`;
    fs.writeFileSync(file, bytes);
    const want = execFileSync("git", ["-C", dir, "hash-object", "f"], { encoding: "utf8" }).trim();
    assert.equal(blobHash(format, bytes), want, format);
  }
});

test("stdinHash answers what `git hash-object --stdin` answers, without starting it in a SHA-1 or SHA-256 repository", async (t) => {
  const bytes = Buffer.from("design.md 0123\r\nü\n", "utf8");
  for (const format of ["sha1", "sha256"] as const) {
    const dir = tmpDir(t);
    execFileSync("git", ["init", "-q", `--object-format=${format}`, dir]);
    const want = execFileSync("git", ["-C", dir, "hash-object", "--stdin"], { input: bytes, encoding: "utf8" }).trim();
    const asked: string[] = [];
    const exec: ExecFn = (cmd, args, opts) => {
      asked.push(args.join(" "));
      return realExec(cmd, args, opts);
    };
    assert.equal(await stdinHash({ root: dir, exec }, bytes), want, format);
    assert.equal(await stdinHash({ root: dir, exec }, bytes.toString("utf8")), want, `${format}, as text`);
    assert.deepEqual(asked.filter((a) => a.includes("hash-object")), [], "no git process hashes it");
  }
});

test("only the forge's calls that read count as reads", () => {
  const reads: [ExecCmd, string[]][] = [
    ["gh", ["auth", "status"]],
    ["gh", ["auth", "status", "--hostname", "h"]],
    ["gh", ["auth", "token", "--hostname", "h"]],
    ["gh", ["pr", "view", "7", "--json", "state"]],
    ["gh", ["pr", "list", "--head", "b"]],
    ["gh", ["pr", "checks", "7"]],
    ["gh", ["repo", "view", "--json", "name"]],
    ["gh", ["api", "--hostname", "h", "repos/x"]],
    ["gh", ["api", "-X", "GET", "repos/x"]],
    ["gh", ["api", "-XGET", "repos/x"]],
    ["gh", ["api", "--method", "get", "repos/x"]],
    ["gh", ["api", "--method=GET", "repos/x"]],
    ["glab", ["auth", "status", "--hostname", "h"]],
    ["glab", ["mr", "view", "7", "--output", "json"]],
    ["glab", ["mr", "list"]],
    ["glab", ["repo", "view"]],
    ["glab", ["api", "projects/1"]],
  ];
  const writes: [ExecCmd, string[]][] = [
    ["gh", ["api", "-X", "POST", "repos/x"]],
    ["gh", ["api", "-XPATCH", "repos/x"]],
    ["gh", ["api", "--method=DELETE", "repos/x"]],
    ["gh", ["api", "--method", "PUT", "repos/x"]],
    ["gh", ["api", "repos/x", "-f", "k=v"]],
    ["gh", ["api", "repos/x", "-fk=v"]],
    ["gh", ["api", "repos/x", "-F", "k=v"]],
    ["gh", ["api", "repos/x", "--field", "k=v"]],
    ["gh", ["api", "repos/x", "--field=k=v"]],
    ["gh", ["api", "repos/x", "--raw-field", "k=v"]],
    ["gh", ["api", "repos/x", "--input", "body.json"]],
    ["glab", ["api", "projects/1", "--method", "POST"]],
    ["gh", ["pr", "checks", "7", "--watch"]],
    ["gh", ["pr", "view", "7", "--web"]],
    ["gh", ["pr", "merge", "1"]],
    ["gh", ["pr", "create", "--title", "t"]],
    ["gh", ["pr", "comment", "1", "--body", "b"]],
    ["gh", ["pr", "edit", "1"]],
    ["gh", ["auth", "login"]],
    ["gh", []],
    ["glab", ["mr", "merge", "1"]],
    ["glab", ["mr", "note", "1"]],
    ["glab", ["mr", "update", "1"]],
    ["glab", ["mr", "create"]],
    ["glab", ["auth", "token"]],
    ["git", ["rev-parse", "HEAD"]],
    ["curl", ["https://example.com"]],
  ];
  for (const [cmd, a] of reads) assert.equal(forgeRead(cmd, a), true, `${cmd} ${a.join(" ")}`);
  for (const [cmd, a] of writes) assert.equal(forgeRead(cmd, a), false, `${cmd} ${a.join(" ")}`);
});

test("a forge read is answered once, with an empty input or any time limit, until something that may write runs", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const read = ["pr", "view", "7"];
  const a = await run("gh", read);
  assert.equal(String((await run("gh", read)).stdout), String(a.stdout));
  assert.equal(String((await run("gh", read, { input: "", timeoutMs: 1000 })).stdout), String(a.stdout), "stdin closed and a budget are no part of the question");
  assert.equal(String((await run("gh", read, { timeoutMs: 5 })).stdout), String(a.stdout));
  assert.equal(f.calls(), 1);
  await run("gh", read, { input: "x" });
  await run("gh", read, { inherit: true });
  assert.equal(f.calls(), 3, "any other input and a terminal are asked every time");
  await run("gh", read, { env: { GH_TOKEN: "t" } });
  assert.equal(f.calls(), 4, "another environment is another question");
  await run("glab", ["mr", "view", "7"]);
  await run("glab", ["mr", "view", "7"]);
  assert.equal(f.calls(), 5, "a glab call does not share an answer with a gh one");
  for (const stale of [
    () => run("gh", ["pr", "merge", "7"]),
    () => run("glab", ["mr", "merge", "7"]),
    () => run("gh", ["api", "-X", "POST", "x"]),
    () => run("git", ["update-ref", "refs/heads/x", "HEAD"]),
    () => waitSeconds(0),
  ]) {
    await run("gh", read);
    await stale();
    const stalled = f.calls();
    await run("gh", read);
    assert.equal(f.calls() - stalled, 1, "a write, another program or a wait makes the answer stale");
  }
});

test("a forge answer that failed or timed out is not kept, and a rejection is not either", async () => {
  const answers: ExecResult[] = [
    { code: 1, stdout: Buffer.from("no"), stderr: Buffer.alloc(0) },
    { code: 0, stdout: Buffer.from("cut"), stderr: Buffer.alloc(0), timedOut: true },
  ];
  let n = 0;
  const run = runExec(async () => {
    const a = answers[n++];
    if (a === undefined) {
      if (n === 3) throw new Error("ENOENT");
      return { code: 0, stdout: Buffer.from("ok"), stderr: Buffer.alloc(0) };
    }
    return a;
  });
  const read = ["auth", "status"];
  assert.equal((await run("gh", read)).code, 1);
  assert.equal((await run("gh", read)).timedOut, true);
  await assert.rejects(run("gh", read));
  assert.equal(String((await run("gh", read)).stdout), "ok");
  assert.equal(String((await run("gh", read)).stdout), "ok");
  assert.equal(n, 4, "the success is kept");
});

test("a forge read does not make a remembered git answer stale", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const a = await run("git", ["rev-parse", "HEAD"]);
  await run("gh", ["pr", "view", "7"]);
  await run("gh", ["pr", "view", "7"]);
  assert.equal(String((await run("git", ["rev-parse", "HEAD"])).stdout), String(a.stdout));
  assert.equal(f.calls(), 2);
});

test("exec itself moves the generation for a forge write and not for a forge read", async (t) => {
  // An empty directory as PATH: neither program can be found, and the call rejects once it has moved, or not, the generation.
  const env = { PATH: tmpDir(t) };
  const around = async (cmd: "gh" | "glab", args: string[]): Promise<number> => {
    const before = generation();
    await realExec(cmd, args, { env }).catch(() => undefined);
    return generation() - before;
  };
  assert.equal(await around("gh", ["pr", "view", "7"]), 0);
  assert.equal(await around("glab", ["api", "projects/1"]), 0);
  assert.ok((await around("gh", ["pr", "merge", "7"])) > 0);
  assert.ok((await around("gh", ["api", "-X", "POST", "x"])) > 0);
});

// --- a throwaway index, the list of worktrees, the bound on git processes, inOrder (task status-git-speed) ---------------------------

const INDEX = { throwawayIndex: true, env: { GIT_INDEX_FILE: "/tmp/jig-task-review-tree.x" } } as const;

test("a command over a throwaway index is told from one that writes the checkout's own index, the tree or a ref", () => {
  const over = [
    ["read-tree", "--reset", "HEAD"],
    ["read-tree", "HEAD"],
    ["add", "-A"],
    ["update-index", "-z", "--index-info"],
    ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".ai/knowledge", ".ai/specs"],
    ["write-tree"],
  ];
  for (const a of over) {
    assert.equal(gitThrowaway([...C, ...a], INDEX), true, a.join(" "));
    assert.equal(gitThrowaway(["-c", "core.x=y", ...a], INDEX), true, `${a.join(" ")} after -c`);
    assert.equal(gitThrowaway(a, {}), false, `${a.join(" ")} without the flag`);
    assert.equal(gitThrowaway(a, { throwawayIndex: true }), false, `${a.join(" ")} with the flag and no GIT_INDEX_FILE`);
    assert.equal(gitThrowaway(a, { env: INDEX.env }), false, `${a.join(" ")} with GIT_INDEX_FILE and no flag`);
    assert.equal(gitThrowaway(a, { throwawayIndex: true, env: { GIT_INDEX_FILE: undefined } }), false, `${a.join(" ")} with GIT_INDEX_FILE removed`);
  }
  for (const a of [
    ["rm", "-r", "-q", "x"],
    ["rm", "x"],
    ["read-tree", "-u", "HEAD"],
    ["read-tree", "-m", "HEAD"],
    ["read-tree", "--reset", "-u", "HEAD"],
    ["checkout", "x"],
    ["commit", "-m", "x"],
    ["update-ref", "refs/heads/x", "HEAD"],
    ["reset", "--hard"],
    ["stash"],
  ]) {
    assert.equal(gitThrowaway([...C, ...a], INDEX), false, a.join(" "));
  }
});

test("a command over a throwaway index leaves a remembered read good; the same command on the real index makes it stale", async () => {
  const over = [
    ["read-tree", "--reset", "HEAD"],
    ["add", "-A"],
    ["update-index", "-z", "--index-info"],
    ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "x"],
    ["write-tree"],
  ];
  for (const a of over) {
    const f = counting();
    const run = runExec(f.exec);
    const read = ["rev-parse", "HEAD"];
    const first = await run("git", read);
    await run("git", [...C, ...a], INDEX);
    assert.equal(String((await run("git", read)).stdout), String(first.stdout), `${a.join(" ")} over a throwaway index`);
    await run("git", [...C, ...a]);
    assert.notEqual(String((await run("git", read)).stdout), String(first.stdout), `${a.join(" ")} on the real index`);
  }
  const f = counting();
  const run = runExec(f.exec);
  await run("git", ["rev-parse", "HEAD"]);
  await run("git", [...C, "rm", "-r", "x"], INDEX);
  await run("git", ["rev-parse", "HEAD"]);
  assert.equal(f.calls(), 3, "`rm` without --cached writes the tree, whatever index it names");
});

test("exec leaves the generation where it was for a command over a throwaway index, and moves it for the real one", async (t) => {
  const dir = tmpDir(t);
  const git = (...a: string[]): string => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(`${dir}/f`, "x\n");
  const env = { GIT_INDEX_FILE: `${tmpDir(t)}/index` };
  const around = async (opts: Parameters<typeof realExec>[2]): Promise<number> => {
    const before = generation();
    const r = await realExec("git", ["-C", dir, "add", "-A"], opts);
    assert.equal(r.code, 0, String(r.stderr));
    return generation() - before;
  };
  assert.equal(await around({ env, throwawayIndex: true }), 0);
  assert.ok((await around({ env })) > 0);
  assert.ok((await around({ throwawayIndex: true })) > 0);
});

test("the list of worktrees is remembered until a git command that may write runs", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const list = ["worktree", "list", "--porcelain"];
  const a = await run("git", [...C, ...list]);
  assert.equal(String((await run("git", [...C, ...list])).stdout), String(a.stdout));
  assert.equal(f.calls(), 1);
  for (const change of [["worktree", "add", "../w"], ["worktree", "remove", "../w"], ["worktree", "prune"]]) {
    const before = String((await run("git", [...C, ...list])).stdout);
    await run("git", [...C, ...change]);
    assert.notEqual(String((await run("git", [...C, ...list])).stdout), before, `after ${change.join(" ")}`);
  }
});

/** A fake base whose answers the test releases by hand: what is in flight, the highest it got, and who has started. */
function held(): { exec: ExecFn; started: string[]; inFlight: () => number; peak: () => number; release: (n?: number) => void } {
  const started: string[] = [];
  const waiting: Array<() => void> = [];
  let flying = 0;
  let peak = 0;
  const exec: ExecFn = (cmd, args) =>
    new Promise<ExecResult>((resolve) => {
      started.push(`${cmd} ${args.join(" ")}`);
      flying++;
      peak = Math.max(peak, flying);
      waiting.push(() => {
        flying--;
        resolve({ code: 0, stdout: Buffer.from(args.join(" ")), stderr: Buffer.alloc(0) });
      });
    });
  return {
    exec,
    started,
    inFlight: () => flying,
    peak: () => peak,
    release: (n = 1) => {
      for (let i = 0; i < n; i++) waiting.shift()?.();
    },
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("a run starts no more git processes at once than the limit, in the order they were asked, and finishes them all", { timeout: 10_000 }, async () => {
  const h = held();
  const run = runExec(h.exec, 2);
  const all = Array.from({ length: 6 }, (_, i) => run("git", ["status", `n${i}`]));
  await settle();
  assert.equal(h.inFlight(), 2);
  assert.deepEqual(h.started, ["git status n0", "git status n1"]);
  h.release();
  await settle();
  assert.deepEqual(h.started.slice(2), ["git status n2"], "a finished call hands its place to the next in line");
  assert.equal(h.inFlight(), 2);
  for (let i = 0; i < 20; i++) {
    h.release();
    await settle();
  }
  const done = await Promise.all(all);
  assert.deepEqual(done.map((r) => String(r.stdout)), [0, 1, 2, 3, 4, 5].map((i) => `status n${i}`));
  assert.equal(h.peak(), 2);
});

test("a failed git call gives its place back", async () => {
  let n = 0;
  const run = runExec(async () => {
    n++;
    if (n === 1) throw new Error("ENOENT");
    return { code: 0, stdout: Buffer.from("ok"), stderr: Buffer.alloc(0) };
  }, 1);
  await assert.rejects(run("git", ["status"]));
  assert.equal(String((await run("git", ["status"])).stdout), "ok");
});

test("a call with a time limit or the terminal, and a program that is not git, are not held by the limit", { timeout: 10_000 }, async () => {
  const h = held();
  const run = runExec(h.exec, 2);
  const slow = [run("git", ["status", "a"]), run("git", ["status", "b"])];
  const queued = run("git", ["status", "c"]);
  await settle();
  assert.equal(h.inFlight(), 2);
  const free = [
    run("git", ["ls-remote", "origin"], { timeoutMs: 1000 }),
    run("git", ["push"], { inherit: true }),
    run("gh", ["pr", "view", "7"]),
    run("curl", ["-s", "u"]),
  ];
  await settle();
  assert.equal(h.inFlight(), 6, "the four others started while both places were taken");
  assert.ok(!h.started.includes("git status c"), "while the held call waits");
  for (let i = 0; i < 20; i++) {
    h.release();
    await settle();
  }
  await Promise.all([...slow, queued, ...free]);
});

test("two identical reads asked at once take one place and one process", { timeout: 10_000 }, async () => {
  const h = held();
  const run = runExec(h.exec, 1);
  const a = run("git", ["rev-parse", "HEAD"]);
  const b = run("git", ["rev-parse", "HEAD"]);
  const c = run("git", ["rev-parse", "HEAD", "--"]);
  await settle();
  assert.deepEqual(h.started, ["git rev-parse HEAD"]);
  h.release();
  await settle();
  assert.deepEqual(h.started, ["git rev-parse HEAD", "git rev-parse HEAD --"], "the different read waits for the one place, the twin does not ask again");
  for (let i = 0; i < 5; i++) {
    h.release();
    await settle();
  }
  assert.equal(String((await a).stdout), String((await b).stdout));
  await c;
});

test("inOrder answers in the order of its items, whichever finishes first", async () => {
  const delays = [30, 0, 15];
  const got = await inOrder(delays, async (ms, i) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return `${i}:${ms}`;
  });
  assert.deepEqual(got, ["0:30", "1:0", "2:15"]);
  assert.deepEqual(await inOrder([], async () => 1), []);
});

test("inOrder fails with the error the first item by order gives, and only after every item has finished", { timeout: 10_000 }, async () => {
  const finished: number[] = [];
  const delays = [40, 0, 20];
  await assert.rejects(
    inOrder(delays, async (ms, i) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      finished.push(i);
      if (i !== 2) throw new Error(`item ${i}`);
      return i;
    }),
    (e: Error) => {
      assert.equal(e.message, "item 0", "the one a loop in order would have met first, not the one that failed first");
      assert.deepEqual([...finished].sort(), [0, 1, 2], "its caller sees no failure before the last item's cleanup has run");
      return true;
    },
  );
});
