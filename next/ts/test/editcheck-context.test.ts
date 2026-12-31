// The context branch of the edit hook (core/editcheck/context.ts): the first edit of a file in a session hands the agent the
// rows `jig context --no-task --files <file>` resolves for it, once per document per session, on stdout at status 0
// (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session). Projects here have knowledge documents and no checks, so
// that what is asserted is the context alone; the hook's other tests hold it beside the checks.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { CONTEXT_HOLD_SECONDS, CONTEXT_MAX_CHARS, CONTEXT_MAX_LINES, contextMemoryFile, itemKeyOf, projectRel, sessionKeyOf } from "../src/core/editcheck/context.ts";
import { checkOnEdit } from "../src/core/editcheck/hook.ts";
import { editedFiles } from "../src/core/editcheck/payload.ts";
import { pathRules } from "../src/core/os/paths.ts";
import type { CheckVerdict } from "../src/core/editcheck/hook.ts";
import { claudePayload, codexPayload, NOW, project } from "./editcheck-helpers.ts";
import type { Proj, Who } from "./editcheck-helpers.ts";

const HEADER =
  "jig context-on-edit: the project's knowledge for the files you just edited, not named yet in this session. Read each document before you edit these files further: it holds rules this code must follow.";

/** A convention document that matches `glob`. */
function convention(p: Proj, name: string, glob: string, extra = ""): void {
  p.put(`.ai/knowledge/conventions/${name}.md`, `---\nid: convention-${name}\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - "${glob}"\n${extra}summary: ${name}.\n---\n# ${name}\n`);
}

/** A project with the three global documents, a convention for `src/**`, one for `lib/**` and one for `docs/**`, and some files. */
function knowing(t: Parameters<typeof project>[0]): Proj {
  const p = project(t);
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) p.put(`.ai/knowledge/${g}.md`, `# ${g}\n`);
  convention(p, "ts", "src/**");
  convention(p, "lib", "lib/**");
  convention(p, "docs", "docs/**");
  for (const f of ["src/a.ts", "src/b.ts", "lib/c.ts", "docs/d.md"]) p.put(f, "x\n");
  return p;
}

/** Edit `rel` as `who` and answer the verdict. */
function edit(p: Proj, rel: string, who: Who = {}, tool = "Edit"): Promise<CheckVerdict> {
  return checkOnEdit(p.loose(), claudePayload(p.root, `${p.root}/${rel}`, tool, who));
}

/** What the verdict hands the agent on stdout: the `additionalContext` text, or undefined when it prints nothing. */
function handed(v: CheckVerdict): string | undefined {
  if (v.stdout === undefined) return undefined;
  const parsed = JSON.parse(v.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.equal(v.stdout, JSON.stringify(parsed));
  return parsed.hookSpecificOutput.additionalContext;
}

const SILENT = { code: 0, message: "" };

test("the first edit of a file in a session: status 0 and the rows of its context as additionalContext on stdout", (t) => {
  const p = knowing(t);
  return edit(p, "src/a.ts").then((v) => {
    assert.equal(v.code, 0);
    assert.equal(v.message, "");
    assert.equal(
      handed(v),
      `${HEADER}\nsrc/a.ts:\nglobal:    .ai/knowledge/GLOSSARY.md\nglobal:    .ai/knowledge/ARCHITECTURE.md\nglobal:    .ai/knowledge/RULES.md\nmatched:   .ai/knowledge/conventions/ts.md  (paths: src/**)\n`,
    );
  });
});

test("a second edit of the file, and of another file whose documents were handed, is silent", async (t) => {
  const p = knowing(t);
  assert.notEqual(handed(await edit(p, "src/a.ts")), undefined);
  assert.deepEqual(await edit(p, "src/a.ts"), SILENT);
  assert.deepEqual(await edit(p, "src/b.ts"), SILENT);
});

test("a file whose documents are new in the session is handed only those", async (t) => {
  const p = knowing(t);
  await edit(p, "src/a.ts");
  assert.equal(handed(await edit(p, "lib/c.ts")), `${HEADER}\nlib/c.ts:\nmatched:   .ai/knowledge/conventions/lib.md  (paths: lib/**)\n`);
  assert.deepEqual(await edit(p, "lib/c.ts"), SILENT);
});

test("documentation is handed its own rules: a .md file under docs/", async (t) => {
  const p = knowing(t);
  const text = handed(await edit(p, "docs/d.md"));
  assert.ok(text?.includes("docs/d.md:\n"), text);
  assert.ok(text?.includes("matched:   .ai/knowledge/conventions/docs.md  (paths: docs/**)\n"), text);
});

test("a Codex patch of two files is handed once each, a document the first file brought not twice", async (t) => {
  const p = knowing(t);
  const v = await checkOnEdit(p.loose(), codexPayload(p.root, "*** Begin Patch\n*** Update File: src/a.ts\n*** Update File: src/b.ts\n*** Update File: lib/c.ts\n*** End Patch\n"));
  const text = handed(v) ?? "";
  assert.equal(text.split("conventions/ts.md").length, 2, "ts.md named once");
  assert.equal(text.split("RULES.md").length, 2, "RULES.md named once");
  assert.ok(text.includes("src/a.ts:\n") && !text.includes("src/b.ts:\n") && text.includes("lib/c.ts:\n"), text);
});

test("an exemplar two files' documents share is handed once in the session, whatever ids name it", async (t) => {
  const p = knowing(t);
  convention(p, "both", "src/**", "exemplars:\n  - src/b.ts\n");
  convention(p, "libx", "lib/**", "exemplars:\n  - src/b.ts\n");
  const first = handed(await edit(p, "src/a.ts")) ?? "";
  assert.ok(first.includes("\nexemplar:  src/b.ts  (example to follow for convention-both)\n"), first);
  const second = handed(await edit(p, "lib/c.ts")) ?? "";
  assert.ok(second.includes("conventions/libx.md") && !second.includes("exemplar:"), second);
});

test("no session id, or one that cannot be kept in the memory, is no context and no memory", async (t) => {
  const p = knowing(t);
  for (const session of [null, "has\ttab", "new\nline", "a b", "x".repeat(201), "a/b", ""]) {
    assert.deepEqual(await edit(p, "src/a.ts", { session }), SILENT, JSON.stringify(session));
  }
  assert.deepEqual(await edit(p, "src/a.ts", { agent: "bad agent" }), SILENT);
  assert.equal(fs.existsSync(contextMemoryFile(p.ctx)), false);
  // The same file with a good session is handed after all those silences: none of them was recorded.
  assert.notEqual(handed(await edit(p, "src/a.ts", { session: "ok.1:2-3_x" })), undefined);
});

test("the session key: the session id, and a subagent's id after a slash; each part of the allowed characters and at most 200", () => {
  assert.equal(sessionKeyOf(JSON.stringify({ session_id: "abc-1" })), "abc-1");
  assert.equal(sessionKeyOf(JSON.stringify({ session_id: "abc-1", agent_id: "ag_2" })), "abc-1/ag_2");
  assert.equal(sessionKeyOf(JSON.stringify({ agent_id: "ag" })), undefined);
  assert.equal(sessionKeyOf(JSON.stringify({ session_id: "a", agent_id: "b c" })), undefined);
  assert.equal(sessionKeyOf(JSON.stringify({ session_id: "x".repeat(200) })), "x".repeat(200));
  assert.equal(sessionKeyOf(JSON.stringify({ session_id: "x".repeat(201) })), undefined);
  assert.equal(sessionKeyOf("not json"), undefined);
});

test("the item key: the document for global and matched rows, the whole line for a finding, nothing for other rows", () => {
  assert.equal(itemKeyOf("global:    .ai/knowledge/RULES.md"), ".ai/knowledge/RULES.md");
  assert.equal(itemKeyOf("matched:   .ai/knowledge/conventions/ts.md  (paths: src/**)"), ".ai/knowledge/conventions/ts.md");
  assert.equal(itemKeyOf("matched:   .ai/knowledge/conventions/ts.md  (domains: a; linked by x)"), ".ai/knowledge/conventions/ts.md");
  const finding = "finding:   P2 src/a.ts:3  Something  [t F1, 2026-12-16]";
  assert.equal(itemKeyOf(finding), finding);
  // An exemplar is remembered by its path alone: which documents name it depends on the edited file.
  assert.equal(itemKeyOf("exemplar:  app/(a)  (b)/x.ts  (example to follow for convention-ts, convention-lib)"), "exemplar:app/(a)  (b)/x.ts");
  assert.equal(itemKeyOf("exemplar:  src/a.ts  (missing; named by convention-ts)"), "exemplar:src/a.ts");
  for (const other of ["workspace: .ai/workspace/tasks/x/task.md", "queue:     2 of 5", "required:  .ai/knowledge/x.md", "", "finding:   a\tb"]) assert.equal(itemKeyOf(other), undefined, other);
});

test("a path spelled the Windows way is the project's own form in the header and in the key", () => {
  const win = pathRules("win32");
  const payload = JSON.stringify({ session_id: "s", cwd: "C:\\p", tool_name: "Edit", tool_input: { file_path: "C:\\p\\src\\a.ts" } });
  const [file] = editedFiles(payload, "C:/p", win);
  assert.equal(file, "C:/p/src/a.ts");
  assert.equal(projectRel("C:/p", file as string, win), "src/a.ts");
  assert.equal(projectRel("C:/p", "c:/P/SRC/a.ts", win), "SRC/a.ts");
  assert.equal(projectRel("C:/p", "C:/p/.ai/x.md", win), undefined);
  assert.equal(projectRel("C:/p", "D:/p/src/a.ts", win), undefined);
  assert.equal(projectRel("C:/p", "C:/p", win), undefined);
  // The key is the document's path as `jig context` prints it, with `/` on every host.
  assert.equal(itemKeyOf("matched:   .ai/knowledge/conventions/ts.md  (paths: src\\**)"), ".ai/knowledge/conventions/ts.md");
});

test(".ai/, an ignored file, a missing file, a directory and a file outside the project are silent", async (t) => {
  const p = knowing(t);
  p.put(".ai/own.ts", "x\n");
  p.put("src/ignored.ts", "x\n");
  p.put(".gitignore", "src/ignored.ts\n");
  fs.mkdirSync(`${p.root}/src/dir`);
  const outside = project(t).put("src/o.ts", "x\n");
  assert.deepEqual(await edit(p, ".ai/own.ts"), SILENT);
  assert.deepEqual(await edit(p, "src/ignored.ts"), SILENT);
  assert.deepEqual(await edit(p, "src/gone.ts"), SILENT);
  assert.deepEqual(await edit(p, "src/dir"), SILENT);
  assert.deepEqual(await checkOnEdit(p.loose(), claudePayload(p.root, outside)), SILENT);
});

test("another session, and a subagent of the same session, are handed the documents again", async (t) => {
  const p = knowing(t);
  assert.notEqual(handed(await edit(p, "src/a.ts", { session: "one" })), undefined);
  assert.deepEqual(await edit(p, "src/a.ts", { session: "one" }), SILENT);
  assert.notEqual(handed(await edit(p, "src/a.ts", { session: "two" })), undefined);
  assert.notEqual(handed(await edit(p, "src/a.ts", { session: "one", agent: "sub" })), undefined);
  assert.deepEqual(await edit(p, "src/b.ts", { session: "one", agent: "sub" }), SILENT);
  assert.deepEqual(await edit(p, "src/b.ts", { session: "one" }), SILENT);
});

test("the memory holds a day: a row handed 24 hours ago is handed again, one handed a second less ago is not", async (t) => {
  const p = knowing(t);
  fs.mkdirSync(`${p.root}/.ai/runtime`, { recursive: true });
  const file = contextMemoryFile(p.ctx);
  const line = (at: number, item: string): string => `${at}\ts\t${item}\n`;
  const docs = [".ai/knowledge/GLOSSARY.md", ".ai/knowledge/ARCHITECTURE.md", ".ai/knowledge/RULES.md"];
  fs.writeFileSync(file, docs.map((d) => line(NOW - CONTEXT_HOLD_SECONDS + 1, d)).join("") + line(NOW - CONTEXT_HOLD_SECONDS, ".ai/knowledge/conventions/ts.md"));
  const text = handed(await edit(p, "src/a.ts")) ?? "";
  assert.ok(text.includes("conventions/ts.md") && !text.includes("RULES.md"), text);
  // Written back: the day-old line is gone, the fresh ones stay, the new one is added with this run's time.
  const after = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
  assert.equal(after.length, 4);
  assert.ok(after.includes(`${NOW}\ts\t.ai/knowledge/conventions/ts.md`), after.join("|"));
  // Later, once the first three are a day old, they are handed again.
  const later = { ...p.loose(), base: { ...p.loose().base, clock: fixedClock(NOW + 2) } };
  const v = await checkOnEdit(later, claudePayload(p.root, `${p.root}/src/b.ts`));
  assert.ok((handed(v) ?? "").includes("RULES.md"));
});

test("a damaged memory is read for what is whole, and the file keeps the newest 5000 lines", async (t) => {
  const p = knowing(t);
  fs.mkdirSync(`${p.root}/.ai/runtime`, { recursive: true });
  const file = contextMemoryFile(p.ctx);
  const many: string[] = ["garbage", "x\ty", "abc\ts\titem", `${NOW}\ts`];
  for (let i = 0; i < CONTEXT_MAX_LINES + 20; i++) many.push(`${NOW - 5}\tother\tdoc-${i}`);
  fs.writeFileSync(file, `${many.join("\n")}\n`);
  assert.notEqual(handed(await edit(p, "src/a.ts")), undefined);
  const after = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
  assert.equal(after.length, CONTEXT_MAX_LINES);
  assert.ok(after[after.length - 1]?.startsWith(`${NOW}\ts\t`), "the newest last");
  assert.ok(!after.includes(`${NOW - 5}\tother\tdoc-0`), "the oldest dropped");
  assert.ok(after.includes(`${NOW - 5}\tother\tdoc-${CONTEXT_MAX_LINES + 19}`));
  // Written through a temporary: none is left beside it.
  assert.deepEqual(fs.readdirSync(`${p.root}/.ai/runtime`).filter((n) => n.startsWith("context-on-edit")), ["context-on-edit"]);
});

test("a text longer than 6000 characters is cut at a row, and the rows cut are not recorded as handed", async (t) => {
  const p = knowing(t);
  for (let i = 0; i < 90; i++) convention(p, `long-${String(i).padStart(2, "0")}-${"n".repeat(60)}`, "src/**");
  const first = handed(await edit(p, "src/a.ts")) ?? "";
  assert.ok(first.length <= CONTEXT_MAX_CHARS, String(first.length));
  assert.ok(first.startsWith(HEADER) && first.endsWith("\n"));
  assert.ok(first.split("\n").slice(2, -1).every((l) => /^(global|matched):   /.test(l)), "whole rows only");
  const named = (s: string): string[] => s.split("\n").filter((l) => l.startsWith("matched:"));
  // Another file of the same documents is handed what the first cut: nothing of it twice, and everything in the end.
  const seen = new Set(named(first));
  assert.ok(seen.size > 0 && seen.size < 91, `cut: ${seen.size} of 91 rows in the first text`);
  for (let round = 0; round < 10 && seen.size < 91; round++) {
    const next = handed(await edit(p, `src/${round === 0 ? "b" : "a"}.ts`, { session: "s" })) ?? "";
    for (const l of named(next)) {
      assert.ok(!seen.has(l), `twice: ${l}`);
      seen.add(l);
    }
    if (next === "") break;
  }
  assert.equal(seen.size, 91);
  assert.deepEqual(await edit(p, "src/a.ts"), SILENT, "everything handed: silent");
});

test("a memory that cannot be written hands nothing: it could not be kept once", async (t) => {
  const p = knowing(t);
  // A file where the runtime directory should be.
  fs.writeFileSync(`${p.root}/.ai/runtime`, "not a directory\n");
  assert.deepEqual(await edit(p, "src/a.ts"), SILENT);
});
