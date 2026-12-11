// `jig task artifact write|append|read` and `jig task artifacts --json` (core/task/artifact.ts, artifacts.ts): a task's documents
// written and read through Jig. A write replaces atomically, an append joins at a newline boundary, an empty input and a closed
// vocabulary of kinds are refused, `updated_at` is refreshed, and the JSON forms list every kind with its state and read a
// document byte for byte, with the code of a refusal. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests
// on adr-0029 (a task's documents are written through Jig, never through a path) and schemas/json.md (the envelope and its codes).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jig, jigTask, ok, readFile, state, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";

const KINDS = ["task", "discovery", "spec", "alternatives", "design", "plan", "review", "verification", "handoff", "knowledge-map", "commit-message", "pr-body"];

/** A project with the task `scoped` filed (the bash `sdd_task_setup`, classless as `task new` leaves it). */
async function scoped(t: Parameters<typeof taskProject>[0]): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "scoped"]);
  return dir;
}

const doc = (dir: string, name: string): string => path.join(taskDir(dir, "scoped"), `${name}.md`);
const write = (dir: string, args: readonly string[], stdin = ""): Promise<Result> => jigTask(dir, ["artifact", ...args], { stdin });

test("write replaces the whole document and prints its path; append creates it, joins at a newline boundary and never doubles one", async (t) => {
  const dir = await scoped(t);
  const rel = ".ai/workspace/tasks/scoped/plan.md";
  writeFile(dir, "src.md", "first draft\n");

  let r = await write(dir, ["write", "scoped", "plan", "--from", "src.md"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${rel}\n`);
  assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "first draft\n");

  r = await write(dir, ["write", "scoped", "plan"], "second draft\n");
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "second draft\n");

  // `--from -` is the same stdin source as no `--from`.
  r = await write(dir, ["write", "scoped", "plan", "--from", "-"], "third draft, explicit stdin\n");
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "third draft, explicit stdin\n");

  assert.ok(!fs.existsSync(doc(dir, "handoff")));
  r = await write(dir, ["append", "scoped", "handoff"], "note one\n");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, ".ai/workspace/tasks/scoped/handoff.md\n");
  assert.equal(fs.readFileSync(doc(dir, "handoff"), "utf8"), "note one\n");

  // A document that does not end in a newline gets one before what is appended, so the two never run into one line.
  fs.writeFileSync(doc(dir, "handoff"), "no trailing newline");
  assert.equal((await write(dir, ["append", "scoped", "handoff"], "note two\n")).code, 0);
  assert.equal(fs.readFileSync(doc(dir, "handoff"), "utf8"), "no trailing newline\nnote two\n");

  // One that already ends in a newline is not given a second.
  fs.writeFileSync(doc(dir, "handoff"), "line one\n");
  assert.equal((await write(dir, ["append", "scoped", "handoff"], "line two\n")).code, 0);
  assert.equal(fs.readFileSync(doc(dir, "handoff"), "utf8"), "line one\nline two\n");
});

test("an unknown kind is refused and each of the twelve writable kinds is accepted", async (t) => {
  const dir = await scoped(t);
  const r = await write(dir, ["write", "scoped", "bogus"], "x\n");
  assert.equal(r.code, 1);
  assert.ok((r.err + r.out).includes("unknown kind: bogus"), r.err);

  for (const kind of KINDS) {
    const w = await write(dir, ["write", "scoped", kind], `content for ${kind}\n`);
    assert.equal(w.code, 0, `kind ${kind} should be writable: ${w.err}`);
    assert.equal(fs.readFileSync(doc(dir, kind), "utf8"), `content for ${kind}\n`);
  }
});

test("an empty input is refused for write and append: an existing document is kept and a kind never written is not created", async (t) => {
  const dir = await scoped(t);
  fs.writeFileSync(doc(dir, "plan"), "do not lose me\n");

  for (const mode of ["write", "append"]) {
    const r = await write(dir, [mode, "scoped", "plan"], "");
    assert.equal(r.code, 1, mode);
    assert.ok(r.err.includes("refusing to write an empty plan"), r.err);
    assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "do not lose me\n");
  }

  const h = await write(dir, ["write", "scoped", "handoff"], "");
  assert.equal(h.code, 1);
  assert.ok(h.err.includes("refusing to write an empty handoff"), h.err);
  assert.ok(!fs.existsSync(doc(dir, "handoff")));

  // An empty --from file is refused the same way as empty stdin.
  writeFile(dir, "empty.md", "");
  const e = await write(dir, ["write", "scoped", "plan", "--from", "empty.md"]);
  assert.equal(e.code, 1);
  assert.ok(e.err.includes("refusing to write an empty plan"), e.err);
  assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "do not lose me\n");
});

test("--from is validated before the workspace is touched: a missing file, a directory, a repeated or valueless flag, an unknown argument", async (t) => {
  const dir = await scoped(t);
  fs.mkdirSync(path.join(dir, "adir"));
  const cases: Array<[string[], string]> = [
    [["--from", "no-such-file.md"], "no such file: no-such-file.md"],
    [["--from", "adir"], "not a regular file: adir"],
    [["--from", "a", "--from", "b"], "duplicate --from"],
    [["--from"], "--from requires a value"],
    [["--bogus"], "unknown argument: --bogus"],
  ];
  for (const [flags, message] of cases) {
    const r = await write(dir, ["write", "scoped", "plan", ...flags]);
    assert.equal(r.code, 1, flags.join(" "));
    assert.ok(r.err.includes(message), `${flags.join(" ")}: ${r.err}`);
    assert.ok(!fs.existsSync(doc(dir, "plan")), "a refused write left a document");
  }
});

// A file chmod 000 is still readable by root and on NTFS, so the refusal this checks cannot be made there.
const unreadable = { skip: process.platform === "win32" || process.getuid?.() === 0 ? "chmod 000 does not block reads here (Windows, or root)" : false };

test("a --from file that cannot be read dies before writing", unreadable, async (t) => {
  const dir = await scoped(t);
  fs.writeFileSync(doc(dir, "plan"), "do not lose me\n");
  writeFile(dir, "secret.md", "unreadable\n");
  fs.chmodSync(path.join(dir, "secret.md"), 0o000);
  try {
    const r = await write(dir, ["write", "scoped", "plan", "--from", "secret.md"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("file not readable: secret.md"), r.err);
    assert.equal(fs.readFileSync(doc(dir, "plan"), "utf8"), "do not lose me\n");
  } finally {
    fs.chmodSync(path.join(dir, "secret.md"), 0o644);
  }
});

test("task artifact --help prints the usage, and a missing or invalid mode or argument dies with it", async (t) => {
  const dir = await scoped(t);
  let r = await write(dir, ["--help"]);
  assert.equal(r.code, 0, r.err);
  const text = r.out + r.err;
  assert.ok(text.includes("usage: jig task artifact write <id> <kind> [--from <file>|-]"), text);
  assert.ok(text.includes("jig task artifact append <id> <kind> [--from <file>|-]"), text);

  for (const args of [[], ["bogus-mode", "scoped", "plan"], ["write"], ["write", "scoped"]]) {
    r = await write(dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok((r.err + r.out).includes("usage: jig task artifact write"), `${args.join(" ")}: ${r.err}`);
  }
});

test("an unknown task is refused by name", async (t) => {
  const dir = taskProject(t);
  const r = await write(dir, ["write", "no-such-task", "plan"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("unknown task: no-such-task"), r.err);
});

test("a write refreshes updated_at, and the document is then present in task artifacts", async (t) => {
  const dir = await scoped(t);
  const file = path.join(taskDir(dir, "scoped"), "state");
  fs.writeFileSync(file, state(dir, "scoped").replace(/^updated_at:.*$/m, "updated_at: 2020-01-01"));
  assert.match(state(dir, "scoped"), /^updated_at: 2020-01-01$/m);

  const r = await write(dir, ["write", "scoped", "plan"], "the plan\n");
  assert.equal(r.code, 0, r.err);
  // The pinned clock (JIG_NOW) is the day it writes.
  const now = new Date(1795788180 * 1000);
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  assert.match(state(dir, "scoped"), new RegExp(`^updated_at: ${day}$`, "m"));
  assert.ok(!state(dir, "scoped").includes("updated_at: 2020-01-01"));

  await ok(dir, ["task", "set", "scoped", "class", "T2"]);
  const a = await jigTask(dir, ["artifacts", "scoped"]);
  assert.equal(a.code, 0, a.err);
  assert.ok(a.out.includes("plan           present"), a.out);
});

// --- --json: the envelope, the kinds with their state, the document as it is ---------------------------------------------------

interface Envelope {
  schema: number;
  revision: number;
  generated_at: string;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/** The `--json` answer of a command, parsed; the revision and the time are checked for their shape and left to the caller. */
function envelope(r: Result): Envelope {
  const e = JSON.parse(r.out) as Envelope;
  assert.equal(e.schema, 1);
  assert.ok(Number.isInteger(e.revision), r.out);
  assert.match(e.generated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  return e;
}

const stamp = (file: string, iso: string): void => fs.utimesSync(file, new Date(iso), new Date(iso));

test("artifacts --json lists every kind in order with its state, reason, time and size; a read changes nothing; the class is not asked", async (t) => {
  const dir = await scoped(t);
  const ws = taskDir(dir, "scoped");
  fs.writeFileSync(path.join(ws, "plan.md"), "the plan\n");
  fs.writeFileSync(path.join(ws, "review.md"), "");
  fs.mkdirSync(path.join(ws, "design.md"));
  const at = "2020-01-02T03:04:05Z";
  for (const k of ["task", "plan", "review"]) stamp(path.join(ws, `${k}.md`), at);
  const tbytes = fs.statSync(path.join(ws, "task.md")).size;
  const before = state(dir, "scoped");

  const r = await jigTask(dir, ["artifacts", "scoped", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const gap = (kind: string): unknown => ({ kind, state: "missing", reason: null, updated_at: null, bytes: null });
  assert.deepEqual(envelope(r).data, {
    task: "scoped",
    artifacts: [
      { kind: "task", state: "present", reason: null, updated_at: at, bytes: tbytes },
      gap("discovery"),
      gap("spec"),
      gap("alternatives"),
      { kind: "design", state: "unavailable", reason: "missing or not a regular file", updated_at: null, bytes: null },
      { kind: "plan", state: "present", reason: null, updated_at: at, bytes: 9 },
      { kind: "review", state: "empty", reason: null, updated_at: at, bytes: 0 },
      gap("verification"),
      gap("handoff"),
      gap("knowledge-map"),
      gap("commit-message"),
      gap("pr-body"),
    ],
  });
  // A read: nothing written, the revision where it was, and --json may stand before the id.
  assert.equal(state(dir, "scoped"), before);
  const again = await jigTask(dir, ["artifacts", "--json", "scoped"]);
  assert.equal(envelope(again).revision, envelope(r).revision);

  // The text form keeps its bytes: a design that is a directory and a review that is empty are unavailable, with the reason.
  await ok(dir, ["task", "set", "scoped", "class", "T2"]);
  const text = (await jigTask(dir, ["artifacts", "scoped"])).out;
  assert.ok(text.includes("design         unavailable (missing or not a regular file)"), text);
  assert.ok(text.includes("review         unavailable (empty)"), text);
  assert.ok(text.includes("plan           present"), text);
});

test("artifacts --json and artifact read name why they refused, with the code a reader acts on", async (t) => {
  const dir = await scoped(t);
  const refused = async (args: readonly string[], stdin = ""): Promise<Result & { e: NonNullable<Envelope["error"]> }> => {
    const r = await jigTask(dir, args, { stdin });
    assert.equal(r.code, 1, args.join(" "));
    return { ...r, e: envelope(r).error as NonNullable<Envelope["error"]> };
  };

  let r = await refused(["artifacts", "nope", "--json"]);
  assert.deepEqual(r.e, { code: "not-found", message: "task artifacts: unknown task: nope" });
  assert.equal(r.err, "jig: error: task artifacts: unknown task: nope\n");
  assert.deepEqual((await refused(["artifacts", "scoped", "--provided", "design", "--json"])).e, {
    code: "usage",
    message: "task artifacts: --provided cannot be combined with --json",
  });
  assert.deepEqual((await refused(["artifacts", "scoped", "--bogus", "--json"])).e, { code: "usage", message: "task artifacts: unknown argument: --bogus" });
  r = await refused(["artifacts", "--json"]);
  assert.equal(r.e.code, "usage");
  assert.ok(r.e.message.startsWith("usage: jig task artifacts <id>"), r.e.message);
  assert.deepEqual((await refused(["artifacts", "bad id!", "--json"])).e, { code: "usage", message: "task artifacts: invalid task id: bad id!" });

  assert.deepEqual((await refused(["artifact", "read", "scoped", "design", "--json"])).e, { code: "not-found", message: "task artifact: scoped has no design" });
  assert.deepEqual((await refused(["artifact", "read", "nope", "plan", "--json"])).e, { code: "not-found", message: "task artifact: unknown task: nope" });
  assert.deepEqual((await refused(["artifact", "read", "scoped", "bogus", "--json"])).e, {
    code: "usage",
    message: `task artifact: unknown kind: bogus (one of: ${KINDS.join(" ")})`,
  });
  for (const args of [["artifact", "read", "scoped", "--json"], ["artifact", "read", "scoped", "plan", "extra", "--json"]]) {
    const u = await refused(args);
    assert.equal(u.e.code, "usage", args.join(" "));
    assert.ok(u.e.message.startsWith("usage: jig task artifact write"), u.e.message);
  }
  assert.deepEqual((await refused(["artifact", "write", "scoped", "plan", "--json"])).e, { code: "usage", message: "task artifact: --json goes with read only" });
  assert.ok(!fs.existsSync(doc(dir, "plan")), "a refused --json write wrote");
  assert.deepEqual((await refused(["artifact", "read", "bad id!", "plan", "--json"])).e, { code: "usage", message: "task artifact: invalid task id: bad id!" });

  // The text form refuses in the same words, on stderr.
  let t1 = await jigTask(dir, ["artifact", "read", "scoped", "design"]);
  assert.equal(t1.code, 1);
  assert.ok(t1.err.includes("task artifact: scoped has no design"), t1.err);
  t1 = await jigTask(dir, ["artifact", "read", "scoped"]);
  assert.equal(t1.code, 1);
  assert.ok(t1.err.includes("usage: jig task artifact write"), t1.err);
});

test("artifact read prints the document as it is, and --json carries it escaped with its time and size, wherever --json stands", async (t) => {
  const dir = await scoped(t);
  const text = '# Plan\n\nSay "hi"\tthen\\go.\n\n';
  fs.writeFileSync(doc(dir, "plan"), text);
  stamp(doc(dir, "plan"), "2020-01-02T03:04:05Z");

  let r = await jigTask(dir, ["artifact", "read", "scoped", "plan"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, text);

  r = await jigTask(dir, ["artifact", "read", "scoped", "plan", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(envelope(r).data, { task: "scoped", kind: "plan", updated_at: "2020-01-02T03:04:05Z", bytes: Buffer.byteLength(text), content: text });
  r = await jigTask(dir, ["artifact", "--json", "read", "scoped", "plan"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(envelope(r).data?.["kind"], "plan");

  // A control byte is escaped; a long body (the bash json_quote was once quadratic in it) comes back whole.
  const long = `esc \x1b[1m bold\x01\n${"a".repeat(60000)}\n`;
  fs.writeFileSync(doc(dir, "handoff"), long);
  r = await jigTask(dir, ["artifact", "read", "scoped", "handoff", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"content":"esc \\u001b[1m bold\\u0001\\naaaa'), r.out.slice(0, 200));
  assert.equal(envelope(r).data?.["content"], long);

  // A carriage return is kept, a document without a final newline gains none, and an empty one reads as empty.
  fs.writeFileSync(doc(dir, "design"), "one\r\ntwo\r\n\n  last");
  r = await jigTask(dir, ["artifact", "read", "scoped", "design", "--json"]);
  assert.ok(r.out.includes('"content":"one\\r\\ntwo\\r\\n\\n  last"}}'), r.out);
  fs.writeFileSync(doc(dir, "review"), "");
  r = await jigTask(dir, ["artifact", "read", "scoped", "review", "--json"]);
  assert.ok(r.out.includes('"bytes":0,"content":""}}'), r.out);
});

test("artifact read refuses a document whose link leaves the workspace, and artifacts --json marks it unavailable", { skip: process.platform === "win32" ? "makes symbolic links" : false }, async (t) => {
  const dir = await scoped(t);
  writeFile(dir, "external.md", "external\n");
  fs.symlinkSync(path.join(dir, "external.md"), doc(dir, "design"));

  const l = await jigTask(dir, ["artifacts", "scoped", "--json"]);
  assert.equal(l.code, 0, l.err);
  assert.ok(l.out.includes('{"kind":"design","state":"unavailable","reason":"outside workspace","updated_at":null,"bytes":null}'), l.out);

  const j = await jigTask(dir, ["artifact", "read", "scoped", "design", "--json"]);
  assert.equal(j.code, 1);
  assert.deepEqual(envelope(j).error, { code: "failed", message: "task artifact: design of scoped is unavailable (outside workspace)" });
  const x = await jigTask(dir, ["artifact", "read", "scoped", "design"]);
  assert.equal(x.code, 1);
  assert.ok(!(x.out + x.err).includes("external\n"), "the document outside was printed");
  assert.equal(readFile(dir, "external.md"), "external\n");
});
