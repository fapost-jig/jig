// What the edit hook reads out of the runtime's payload (core/editcheck/payload.ts): Claude Code's `file_path`, Codex's
// `apply_patch` patch, relative paths against the payload's cwd, and a Windows path spelled with backslashes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { pathRules } from "../src/core/os/paths.ts";
import { editedFiles, patchPaths } from "../src/core/editcheck/payload.ts";
import { claudePayload, codexPayload } from "./editcheck-helpers.ts";

const posix = pathRules("posix");
const win = pathRules("win32");

test("a patch names the files it adds and updates, and not those it deletes", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: src/new.ts",
    "+export const a = 1;",
    "*** Update File: src/old.ts",
    "@@",
    "-a",
    "+b",
    "*** Delete File: src/gone.ts",
    "*** End Patch",
    "",
  ].join("\n");
  assert.deepEqual(patchPaths(patch), ["src/new.ts", "src/old.ts"]);
});

test("a moved file counts as the path it moved to", () => {
  const patch = "*** Begin Patch\n*** Update File: a/old.ts\n*** Move to: a/renamed.ts\n@@\n-x\n+y\n*** Update File: b.ts\n@@\n-1\n+2\n*** End Patch\n";
  assert.deepEqual(patchPaths(patch), ["a/renamed.ts", "b.ts"]);
});

test("a patch with carriage returns and a file named twice", () => {
  assert.deepEqual(patchPaths("*** Update File: a.ts\r\n@@\r\n*** Update File: a.ts\r\n"), ["a.ts"]);
});

test("Claude Code: the file_path of the tool input, absolute", () => {
  assert.deepEqual(editedFiles(claudePayload("/work/shop", "/work/shop/src/a.ts", "MultiEdit"), "/elsewhere", posix), ["/work/shop/src/a.ts"]);
});

test("a relative path is the payload's cwd's, else the hook's working directory's", () => {
  assert.deepEqual(editedFiles(claudePayload("/work/shop", "src/a.ts"), "/elsewhere", posix), ["/work/shop/src/a.ts"]);
  assert.deepEqual(editedFiles('{"tool_input":{"file_path":"src/a.ts"}}', "/elsewhere", posix), ["/elsewhere/src/a.ts"]);
});

test("Codex: the paths of an apply_patch patch, relative to the cwd", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-1\n+2\n*** Add File: src/b.py\n+x = 1\n*** End Patch\n";
  assert.deepEqual(editedFiles(codexPayload("/work/shop", patch), "/elsewhere", posix), ["/work/shop/src/a.ts", "/work/shop/src/b.py"]);
});

test("another tool of Codex names no file", () => {
  const payload = JSON.stringify({ cwd: "/w", tool_name: "shell", tool_input: { command: "*** Update File: a.ts\n" } });
  assert.deepEqual(editedFiles(payload, "/elsewhere", posix), []);
});

test("a payload that names no file, or is not JSON, names nothing", () => {
  assert.deepEqual(editedFiles("", "/w", posix), []);
  assert.deepEqual(editedFiles("not json", "/w", posix), []);
  assert.deepEqual(editedFiles('{"tool_input":{"file_path":', "/w", posix), []);
  assert.deepEqual(editedFiles('{"tool_input":{}}', "/w", posix), []);
});

test("Windows: backslashes decoded from the JSON read as the host reads them", () => {
  // `JSON.stringify` writes the backslashes of `C:\proj\src\a.ts` as `\\`, which is how the runtime sends them.
  const payload = claudePayload("C:\\proj", "C:\\proj\\src\\a.ts");
  assert.ok(payload.includes("C:\\\\proj\\\\src\\\\a.ts"));
  assert.deepEqual(editedFiles(payload, "C:/other", win), ["C:/proj/src/a.ts"]);
  assert.deepEqual(editedFiles(claudePayload("C:\\proj", "src\\a.ts"), "C:/other", win), ["C:/proj/src/a.ts"]);
});

test("Windows: a Codex patch with forward slashes and a Git Bash cwd", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-1\n+2\n*** End Patch\n";
  assert.deepEqual(editedFiles(codexPayload("/c/proj", patch), "C:/other", win), ["C:/proj/src/a.ts"]);
});
