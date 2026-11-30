// Absolute paths of linked documents as Node spells them on Windows (`C:\...`, `C:/...`): bash under Git Bash
// sees `/c/...` and tests a leading `/`; the port must take a drive letter for absolute too, or a task whose
// `Linked:` line reaches a document hashes it from the project root and guard/pending die.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { hashPaths, isAbsolutePath } from "../src/core/git/hash.ts";
import { ledgerLineFromGitBash } from "../src/core/context/linked.ts";
import { fromGitBash, slashed } from "../src/core/storage/files.ts";

test("a path is absolute with a leading slash or a drive letter and a separator", () => {
  assert.equal(isAbsolutePath("/c/Users/x/task.md"), true);
  assert.equal(isAbsolutePath("C:\\Users\\x\\task.md"), true);
  assert.equal(isAbsolutePath("C:/Users/x/task.md"), true);
  assert.equal(isAbsolutePath(".ai/knowledge/a.md"), false);
  assert.equal(isAbsolutePath("C:relative"), false);
});

test("linked documents with a Windows drive letter are hashed in their own directory, by bare name", async () => {
  const calls: { dir: string; input: string }[] = [];
  const exec: ExecFn = async (_cmd, args, opts) => {
    const dir = args[args.indexOf("-C") + 1] ?? "";
    if (args.includes("--absolute-git-dir")) return { code: 0, stdout: Buffer.from("/repo/.git\n"), stderr: Buffer.alloc(0) };
    const input = String(opts?.input ?? "");
    calls.push({ dir, input });
    const n = input.split("\n").filter((l) => l !== "").length;
    return { code: 0, stdout: Buffer.from(`${Array.from({ length: n }, (_, i) => `h${dir.length}${i}`).join("\n")}\n`), stderr: Buffer.alloc(0) };
  };
  const out = await hashPaths({ root: "/repo", exec }, [
    ".ai/knowledge/a.md",
    "C:\\Users\\o\\other\\.ai\\workspace\\tasks\\t2/task.md",
    "C:\\Users\\o\\other\\.ai\\workspace\\tasks\\t2/plan.md",
    "D:\\spec\\roadmap.md",
  ]);
  assert.deepEqual(
    calls.map((c) => [c.dir, c.input]),
    [
      ["/repo", ".ai/knowledge/a.md\n"],
      ["C:\\Users\\o\\other\\.ai\\workspace\\tasks\\t2", "task.md\nplan.md\n"],
      ["D:\\spec", "roadmap.md\n"],
    ],
  );
  assert.deepEqual(
    out.map((h) => h.path),
    [".ai/knowledge/a.md", "C:\\Users\\o\\other\\.ai\\workspace\\tasks\\t2/task.md", "C:\\Users\\o\\other\\.ai\\workspace\\tasks\\t2/plan.md", "D:\\spec\\roadmap.md"],
  );
});

test("on Windows a physical path is compared and printed with / between its parts; elsewhere a backslash is kept", (t) => {
  assert.equal(slashed("a\\b/c"), process.platform === "win32" ? "a/b/c" : "a\\b/c");
  const saved = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  t.after(() => Object.defineProperty(process, "platform", saved));
  Object.defineProperty(process, "platform", { value: "win32" });
  assert.equal(slashed("C:\\Users\\o\\proj\\.ai\\knowledge"), "C:/Users/o/proj/.ai/knowledge");
});

// A path inside a list reaches the port as Git Bash spells it (`--files ./a.md,/tmp/x/b.md`): bash reads
// `/c/...` as a drive and `/tmp` as the user's temporary directory, so the port does too, on Windows only.
test("a Git Bash drive path becomes a Windows one on Windows", () => {
  assert.equal(fromGitBash("/c/Users/o/repo/.ai/x.md", "win32", "C:\\T"), "C:/Users/o/repo/.ai/x.md");
  assert.equal(fromGitBash("/d", "win32", "C:\\T"), "D:/");
});

test("a Git Bash /tmp path lands in the temporary directory on Windows", () => {
  assert.equal(fromGitBash("/tmp/jig.1/repo/a.md", "win32", "C:\\Users\\o\\AppData\\Local\\Temp\\"), "C:/Users/o/AppData/Local/Temp/jig.1/repo/a.md");
  assert.equal(fromGitBash("/tmpx/a.md", "win32", "C:\\T"), "/tmpx/a.md");
});

test("other paths, and every path off Windows, stay as they are", () => {
  assert.equal(fromGitBash("/etc/passwd", "win32", "C:\\T"), "/etc/passwd");
  assert.equal(fromGitBash("//server/share/a.md", "win32", "C:\\T"), "//server/share/a.md");
  assert.equal(fromGitBash("C:/x/a.md", "win32", "C:\\T"), "C:/x/a.md");
  assert.equal(fromGitBash("/c/Users/o/a.md", "darwin", "/tmp"), "/c/Users/o/a.md");
  assert.equal(fromGitBash("/tmp/a.md", "linux", "/tmp"), "/tmp/a.md");
});

// bash under Git Bash writes a linked document's ledger row in its own spelling; on Windows the port reads it
// in its own, or an acknowledgement bash recorded never counts for the port.
test("a ledger row in Git Bash spelling is read in Windows spelling on Windows only", () => {
  assert.equal(ledgerLineFromGitBash("h1\t/c/nowhere/x/task.md\t-", "win32", "C:\\T"), "h1\tC:/nowhere/x/task.md\t-");
  assert.equal(ledgerLineFromGitBash("h1\t/tmp/nowhere/task.md\t-", "win32", "C:\\T"), "h1\tC:/T/nowhere/task.md\t-");
  assert.equal(ledgerLineFromGitBash("h1\t.ai/knowledge/a.md\t-", "win32", "C:\\T"), "h1\t.ai/knowledge/a.md\t-");
  assert.equal(ledgerLineFromGitBash("h1\t/c/nowhere/x/task.md\t-", "darwin", "/tmp"), "h1\t/c/nowhere/x/task.md\t-");
});
