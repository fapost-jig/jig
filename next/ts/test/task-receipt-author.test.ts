// `jig task receipt` names the session that signed the receipt, and the gates refuse a receipt signed where the change was
// written (review-receipt-not-by-author; adr-20261015 asks for a fresh reader, this checks it for Claude Code). Every scenario
// runs over synthetic transcripts in a throwaway CLAUDE_CONFIG_DIR and sets CLAUDE_CODE_SESSION_ID itself: no test reads a real
// transcript, and the in-process runs get only the environment a test gives them.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpDir } from "./helpers.ts";
import { configDir, iso, T0, writeMain, writeSub } from "./metrics-helpers.ts";
import type { Transcripts } from "./metrics-helpers.ts";
import { jig, jigTask, ok, writeFile } from "./task-helpers.ts";
import { receiptKey, receiptText, reviewed } from "./task-receipt-helpers.ts";

/** 2026-11-27T14:03:00Z: the pinned clock of every run, and so the `signed_at` of a receipt. */
const SIGNED_OFFSET = 180;
const SESSION = "sess-1";

/** One assistant line carrying one tool_use block. */
function use(offset: number, id: string, name: string, input: Record<string, unknown>): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date((T0 + offset) * 1000).toISOString(),
    sessionId: SESSION,
    message: { id: `msg-${id}`, model: "<synthetic>", role: "assistant", content: [{ type: "tool_use", id, name, input }] },
  });
}
const edit = (offset: number, id: string, file: string, tool = "Edit"): string => use(offset, id, tool, { file_path: file, old_string: "a", new_string: "b" });
const bash = (offset: number, id: string, command: string): string => use(offset, id, "Bash", { command });
const agent = (offset: number, id: string): string => use(offset, id, "Agent", { prompt: "do it" });
/** One user line carrying the result of a tool call, as a string or as an array of text blocks. */
function result(offset: number, id: string, text: string, asArray = false): string {
  return JSON.stringify({
    type: "user",
    timestamp: new Date((T0 + offset) * 1000).toISOString(),
    sessionId: SESSION,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: asArray ? [{ type: "text", text }] : text }] },
  });
}
const SIGN = "cd /work && .ai/scripts/jig task receipt T-1 --stage review";

function setSubType(sub: string, type: string): void {
  const meta = sub.replace(/\.jsonl$/, ".meta.json");
  const v = JSON.parse(fs.readFileSync(meta, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(meta, JSON.stringify({ ...v, agentType: type }));
}

/** A reviewed project (receipt not yet written) and an empty configuration directory. */
async function setup(t: { after(fn: () => void): void }): Promise<{ dir: string; tr: Transcripts; work: string; env: Record<string, string> }> {
  const dir = await reviewed(t as never, { receipt: false });
  const tr = configDir(tmpDir(t));
  return { dir, tr, work: path.join(dir, "work.txt"), env: { CLAUDE_CONFIG_DIR: tr.config, CLAUDE_CODE_SESSION_ID: SESSION } };
}

const sign = (dir: string, env: Record<string, string>): ReturnType<typeof jigTask> => jigTask(dir, ["receipt", "T-1", "--stage", "review"], { env });
/** What a gate sees: the checker has no session of its own, so the answer comes from the receipt's `review_session`. */
const checkEnv = (tr: Transcripts): Record<string, string> => ({ CLAUDE_CONFIG_DIR: tr.config });
const check = (dir: string, tr: Transcripts): ReturnType<typeof jigTask> => jigTask(dir, ["receipt", "T-1", "--check"], { env: checkEnv(tr) });

test("receipt records the session and the moment it was signed, and neither makes it stale", async (t) => {
  const { dir, tr, env } = await setup(t);
  const r = await sign(dir, env);
  assert.equal(r.code, 0, r.err);
  assert.equal(receiptKey(dir, "review_session"), `claude-code ${SESSION}`);
  assert.equal(receiptKey(dir, "signed_at"), iso(SIGNED_OFFSET));
  assert.equal(r.out, receiptText(dir));
  // Edit both lines by hand: the receipt still matches what it pinned.
  writeFile(dir, ".ai/workspace/tasks/T-1/receipt", receiptText(dir).replace(/^review_session:.*$/m, "review_session: claude-code other").replace(/^signed_at:.*$/m, "signed_at: 2020-01-01T00:00:00Z"));
  const c = await check(dir, tr);
  assert.match(c.out, /^receipt: current$/m);
  assert.equal(c.code, 0);
});

test("a receipt signed in the transcript that edited the task's files is the author's: the gates and --check refuse it", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });

  const c = await check(dir, tr);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: author's review \(signed where the change was written, reviewed 2026-11-27\)$/m);

  const ready = await jigTask(dir, ["set", "T-1", "status", "ready"], { env: checkEnv(tr) });
  assert.equal(ready.code, 1);
  assert.match(ready.err, /review is the author's: .*main thread.*jig-reviewer.*jig task receipt T-1 --stage review; where no subagent can start, a person signs it from their own terminal$/m);
  const kc = await jigTask(dir, ["set", "T-1", "knowledge_consolidated", "true"], { env: checkEnv(tr) });
  assert.equal(kc.code, 1);
  assert.match(kc.err, /review is the author's:/);
});

test("any editing tool and the implement stage mark an author, and a file outside the change does not", async (t) => {
  for (const tool of ["Write", "MultiEdit"]) {
    const { dir, tr, work, env } = await setup(t);
    writeMain(tr, [edit(10, "tu-1", work, tool), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
    await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
    assert.equal((await check(dir, tr)).code, 1, tool);
  }
  const nb = await setup(t);
  writeMain(nb.tr, [use(10, "tu-1", "NotebookEdit", { notebook_path: nb.work }), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(nb.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: nb.env });
  assert.equal((await check(nb.dir, nb.tr)).code, 1, "NotebookEdit");

  const ap = await setup(t);
  writeMain(ap.tr, [bash(10, "tu-1", ".ai/scripts/jig task autopilot T-1 stage implement start"), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(ap.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: ap.env });
  assert.equal((await check(ap.dir, ap.tr)).code, 1, "autopilot stage implement");

  // An edit of a file the task did not change, and of the same name in another checkout, writes nothing of the task's change.
  const other = await setup(t);
  writeMain(other.tr, [edit(10, "tu-1", path.join(other.dir, "unrelated.txt")), edit(11, "tu-3", path.join(tmpDir(t), "work.txt")), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(other.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: other.env });
  const c = await check(other.dir, other.tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: main thread, not the author$/m);
});

test("a jig-reviewer subagent signs after the main thread edited: the review passes and --check names the reviewer", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent")]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  setSubType(sub, "jig-reviewer");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });

  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^receipt: current$/m);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
  await ok(dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(tr) });
});

test("a coordinator whose subagent implemented the task is an author too, and signing itself is refused", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [agent(5, "tu-agent"), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  const sub = writeSub(tr, "i1", "tu-agent", [edit(10, "tu-1", work)]);
  setSubType(sub, "general-purpose");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const c = await check(dir, tr);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: author's review/m);
  const ready = await jigTask(dir, ["set", "T-1", "status", "ready"], { env: checkEnv(tr) });
  assert.match(ready.err, /review is the author's: .*main thread/);

  // The implementer subagent signing its own review is the author, named as the subagent it is.
  const own = await setup(t);
  const s2 = writeSub(own.tr, "i1", "tu-agent", [edit(10, "tu-1", own.work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  setSubType(s2, "general-purpose");
  writeMain(own.tr, [agent(5, "tu-agent")]);
  await ok(own.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: own.env });
  const r = await jigTask(own.dir, ["set", "T-1", "status", "ready"], { env: checkEnv(own.tr) });
  assert.match(r.err, /review is the author's: .*subagent general-purpose/);
});

test("a signing command later than the receipt's moment is not the signer", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  // The main thread edited and signed a long time after the receipt was written: the subagent's command is the one at signed_at.
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent"), bash(SIGNED_OFFSET + 3600, "tu-3", SIGN)]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 1, "tu-2", SIGN)]);
  setSubType(sub, "jig-reviewer");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
});

test("a re-sign over a fix, with --fixes or --evidence alone, carries the session and the moment, and the review still passes", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent")]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  setSubType(sub, "jig-reviewer");
  await ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "work.txt:1", "--summary", "minor"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const session = receiptKey(dir, "review_session");
  const signedAt = receiptKey(dir, "signed_at");
  assert.equal(session, `claude-code ${SESSION}`);

  // The author fixes and signs again in a later run, from another session id and another moment.
  const later = { ...env, CLAUDE_CODE_SESSION_ID: "sess-9", JIG_NOW: String(T0 + 900) };
  writeFile(dir, "work.txt", "one, fixed\n");
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  const out = await ok(dir, ["task", "receipt", "T-1", "--fixes", "F1", "--evidence", "green"], { env: later });
  assert.match(out, /^fixes: F1$/m);
  assert.equal(receiptKey(dir, "review_session"), session);
  assert.equal(receiptKey(dir, "signed_at"), signedAt);
  let c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);

  writeFile(dir, "work.txt", "one, fixed again\n");
  await ok(dir, ["task", "receipt", "T-1", "--evidence", "green again"], { env: later });
  assert.match(receiptText(dir), /^fixes: P3 named in the review$/m);
  assert.equal(receiptKey(dir, "review_session"), session);
  assert.equal(receiptKey(dir, "signed_at"), signedAt);
  c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  await ok(dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(tr) });
});

test("what cannot be known passes: no session id, no transcripts, no signing command, a receipt from before this version", async (t) => {
  // No session id in the signer's environment (Codex, a person's terminal).
  const a = await setup(t);
  writeMain(a.tr, [edit(10, "tu-1", a.work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(a.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: { CLAUDE_CONFIG_DIR: a.tr.config } });
  assert.equal(receiptKey(a.dir, "review_session"), "-");
  let c = await check(a.dir, a.tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(.+\)$/m);
  await ok(a.dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(a.tr) });

  // A session id, and its transcripts are gone.
  const b = await setup(t);
  await ok(b.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: b.env });
  c = await check(b.dir, b.tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(.+\)$/m);
  await ok(b.dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(b.tr) });

  // The transcripts do not hold the signing command (typed by a person with `!`).
  const d = await setup(t);
  writeMain(d.tr, [edit(10, "tu-1", d.work), bash(20, "tu-2", "git status")]);
  await ok(d.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: d.env });
  c = await check(d.dir, d.tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(.+\)$/m);

  // A receipt written before this version has neither line.
  const e = await setup(t);
  writeMain(e.tr, [edit(10, "tu-1", e.work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(e.dir, ["task", "receipt", "T-1", "--stage", "review"], { env: e.env });
  writeFile(e.dir, ".ai/workspace/tasks/T-1/receipt", receiptText(e.dir).replace(/^review_session:.*\n/m, "").replace(/^signed_at:.*\n/m, ""));
  c = await check(e.dir, e.tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(.+\)$/m);
  await ok(e.dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(e.tr) });
});

test("a stale receipt is reported as stale before anything about its author, and --since-review answers on the restored tree", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  writeFile(dir, "work.txt", "changed after the review\n");
  const c = await check(dir, tr);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff, reviewed 2026-11-27\)$/m);
  const ready = await jigTask(dir, ["set", "T-1", "status", "ready"], { env: checkEnv(tr) });
  assert.match(ready.err, /review is stale:/);

  // The status page takes the cheap path: its receipt line is the same whoever signed.
  writeFile(dir, "work.txt", "one\n");
  const page = await jigTask(dir, ["receipt", "T-1", "--since-review"], { env: checkEnv(tr) });
  assert.equal(page.code, 0, page.err);
});

/** The task's frozen `executor_review_runtime` (`jig task set` refuses it once the task has started). */
function reviewRuntime(dir: string, value: string): void {
  const file = path.join(dir, ".ai/workspace/tasks/T-1/state");
  const kept = fs.readFileSync(file, "utf8").split("\n").filter((l) => !l.startsWith("executor_review_runtime:") && l !== "");
  fs.writeFileSync(file, `${kept.join("\n")}\nexecutor_review_runtime: ${value}\n`);
}

const later = (env: Record<string, string>, offset: number): Record<string, string> => ({ ...env, JIG_NOW: String(T0 + offset) });

test("a newer signature is never read as an older one: a quoted id, an author signing again after a reviewer, is the author's", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  // The reviewer subagent signs first; the main thread, which edited, signs again later with the id quoted.
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env: later(env, 900) });
  assert.equal(receiptKey(dir, "signed_at"), iso(900));
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent"), bash(898, "tu-3", 'cd /work && .ai/scripts/jig task receipt "T-1" --stage review')]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  setSubType(sub, "jig-reviewer");
  const c = await check(dir, tr);
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /^receipt: author's review/m);
  const ready = await jigTask(dir, ["set", "T-1", "status", "ready"], { env: checkEnv(tr) });
  assert.match(ready.err, /review is the author's: .*main thread/);
});

test("a signature no transcript holds (a person's `!` command) is not known, whoever signed the one before", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  // The author signed at first; a person signs later from the session's terminal: not a tool call, so in no transcript.
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env: later(env, 900) });
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(no transcript of the session holds the signing command\)$/m);
  await ok(dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(tr) });
});

test("a signing command too long before the receipt's moment is not its signer", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 200, "tu-2", SIGN)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(no transcript of the session holds the signing command\)$/m);
});

test("the transcript holding the printed receipt is the signer, even when another ran a matching command in the window", async (t) => {
  for (const asArray of [false, true]) {
    const { dir, tr, work, env } = await setup(t);
    await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
    // The author's own command a moment later (a re-run piped away); the reviewer's output holds the receipt it printed.
    writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent"), bash(SIGNED_OFFSET + 3, "tu-3", `${SIGN} | tail -1`)]);
    const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 10, "tu-2", SIGN), result(SIGNED_OFFSET + 1, "tu-2", receiptText(dir), asArray)]);
    setSubType(sub, "jig-reviewer");
    const c = await check(dir, tr);
    assert.equal(c.code, 0, c.out);
    assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
  }
});

test("a writing subagent whose parent cannot be found makes the answer not known, not 'not the author'", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [agent(100, "tu-agent")]);
  const rev = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  setSubType(rev, "jig-reviewer");
  // The implementer was started by a tool call that is in no transcript.
  writeSub(tr, "i1", "tu-nowhere", [edit(10, "tu-1", work)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(a writing subagent's parent cannot be found\)$/m);
});

test("the status page's cheap path reads no transcript: one receipt line, whoever signed", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  // A receipt from before the diff line: the status page's cheap path has nothing to compare and says the receipt is current.
  writeFile(dir, ".ai/workspace/tasks/T-1/receipt", receiptText(dir).replace(/^diff:.*\n/m, ""));
  const s = await jig(dir, ["status", "--html"], { env: checkEnv(tr) });
  assert.equal(s.code, 0, s.err);
  const page = fs.readFileSync(path.join(dir, ".ai", "runtime", "status.html"), "utf8");
  assert.ok(page.includes('<span class="badge ok">current</span>'), "the receipt cell is the single cheap line");
  assert.ok(!page.includes("reviewer:") && !page.includes("author's review"), "the page names no reviewer");
});

test("a review by another runtime's process is not known, so it passes even from the coordinator's own transcript", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  reviewRuntime(dir, "codex");
  // The coordinator edited and signs with the plain --stage: nothing asserts a signer kind, the person's setting names the runtime.
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  const out = await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  assert.doesNotMatch(out, /external/);
  assert.equal(receiptKey(dir, "review_session"), `claude-code ${SESSION}`);
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(the review runs in codex's own process, entered by the coordinator\)$/m);
  await ok(dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(tr) });

  // The same transcripts with the review runtime Claude: the coordinator's own signature is the author's.
  reviewRuntime(dir, "claude");
  const same = await check(dir, tr);
  assert.equal(same.code, 1, same.out);
  assert.match(same.out, /^receipt: author's review/m);
});

test("--external is gone: the flag is an unknown argument and the usage does not name it", async (t) => {
  const { dir, env } = await setup(t);
  reviewRuntime(dir, "codex");
  const r = await jigTask(dir, ["receipt", "T-1", "--stage", "review", "--external"], { env });
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown argument: --external/);
  assert.equal(fs.existsSync(path.join(dir, ".ai/workspace/tasks/T-1/receipt")), false);
  const usage = await jigTask(dir, ["receipt"], { env });
  assert.doesNotMatch(usage.err + usage.out, /external/);
});

test("a reviewer whose output was piped away is still named after the author's re-sign printed the carried signed_at", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  const main = writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent")]);
  // The reviewer's signing output is cut by tail: no tool_result of it holds the signed_at line.
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", `${SIGN} | tail -3`), result(SIGNED_OFFSET - 1, "tu-2", "context_doc: x\ncontext_doc: y")]);
  setSubType(sub, "jig-reviewer");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  // The author closes a P2 later: its command has no --stage, its output prints the whole receipt, the carried signed_at line included.
  fs.appendFileSync(main, `${bash(900, "tu-4", ".ai/scripts/jig task receipt T-1 --fixes F1 --evidence green")}\n${result(901, "tu-4", receiptText(dir))}\n`);
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
  await ok(dir, ["task", "set", "T-1", "status", "ready"], { env: checkEnv(tr) });
});

test("a tool_result that holds the signed_at line but belongs to another tool call is ignored", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  // The author read the receipt back with cat: its result holds the line, its tool_use is no signing command.
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent"), bash(SIGNED_OFFSET + 50, "tu-cat", "cat .ai/workspace/tasks/T-1/receipt"), result(SIGNED_OFFSET + 51, "tu-cat", receiptText(dir))]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", `${SIGN} | tail -1`)]);
  setSubType(sub, "jig-reviewer");
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
});

test("a result whose tool_use signed with --stage counts only in its own transcript, the latest signing call not after signed_at", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  // Two transcripts print the line for signing calls; the later call (not after signed_at + 5 s) is the signer: the reviewer's.
  writeMain(tr, [edit(10, "tu-1", work), agent(100, "tu-agent"), bash(SIGNED_OFFSET - 30, "tu-m", SIGN), result(SIGNED_OFFSET - 29, "tu-m", receiptText(dir))]);
  const sub = writeSub(tr, "r1", "tu-agent", [bash(SIGNED_OFFSET - 2, "tu-2", SIGN), result(SIGNED_OFFSET - 1, "tu-2", receiptText(dir))]);
  setSubType(sub, "jig-reviewer");
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: subagent jig-reviewer \(agent-r1\), not the author$/m);
});

test("a task with no review runtime of its own reads the clone's executor.review_runtime, as jig task route does", async (t) => {
  const { dir, tr, work, env } = await setup(t);
  // A task that froze no executor (never started, or filed before the freeze): its state has no review runtime line at all.
  const state = path.join(dir, ".ai/workspace/tasks/T-1/state");
  fs.writeFileSync(state, `${fs.readFileSync(state, "utf8").split("\n").filter((l) => !l.startsWith("executor_")).join("\n")}\n`);
  await ok(dir, ["config", "set", "--local", "executor.review_runtime", "codex"], { env });
  writeMain(tr, [edit(10, "tu-1", work), bash(SIGNED_OFFSET - 2, "tu-2", SIGN)]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], { env });
  const c = await check(dir, tr);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^reviewer: not known \(the review runs in codex's own process, entered by the coordinator\)$/m);
});
