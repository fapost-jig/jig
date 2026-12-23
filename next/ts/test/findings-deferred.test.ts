// The deferred status of a P2 or P3 and what rides on it (adr-20261217-only-p0-and-p1-block-a-ship): `finding set ... deferred`
// is refused for a P0 or P1, a ship defers each open P2/P3 itself and lists them, a deferral keeps a current receipt
// current, and `jig task findings --deferred` lists them across tasks. Driven through the command line.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, makeProject, proc, repoRoot, tmpDir } from "./helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import { SHIP } from "./task-staging-helpers.ts";

const launcher = path.join(repoRoot, "scripts", "jig");

function port(dir: string, args: readonly string[]): { code: number; out: string } {
  const r = proc(process.execPath, [launcher, ...args], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  return { code: r.code, out: r.stdout + r.stderr };
}

function ok(dir: string, args: readonly string[]): string {
  const r = port(dir, args);
  assert.equal(r.code, 0, `${args.join(" ")}: ${r.out}`);
  return r.out;
}

const ledgerOf = (dir: string, id = "T-1"): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "findings"), "utf8");

test("a ship defers an open P2 and P3, names them, and lists every deferred finding in the commit and the body; a draft defers nothing", async (t) => {
  let s = await shipSetup(t, "commit");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/a.sh:12", "--summary", "the scrub path has no test");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "a nit");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/b.sh", "--summary", "already fixed");
  await s.ok("task", "finding", "set", "T-1", "F3", "fixed");
  const draft = await s.run(...SHIP, "--draft");
  assert.equal(draft.code, 0, draft.all);
  assert.ok(!draft.all.includes("deferred"), draft.all);
  assert.match(fs.readFileSync(path.join(s.dir, ".ai/workspace/tasks/T-1/findings"), "utf8"), /^F1\tP2\topen\t/m);

  s = await shipSetup(t, "pr");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/a.sh:12", "--summary", "the scrub path has no test");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "a nit");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/b.sh", "--summary", "already fixed");
  await s.ok("task", "finding", "set", "T-1", "F3", "fixed");
  await s.ok("task", "finding", "add", "T-1", "--severity", "P3", "--where", "src/c.sh", "--summary", "set aside by the author");
  await s.ok("task", "finding", "set", "T-1", "F4", "deferred");
  fs.writeFileSync(path.join(s.dir, "body.txt"), "Body of the pull request.\n");
  // A refused ship defers nothing: the ledger stays as it was.
  const back = s.git("rev-parse", "--abbrev-ref", "HEAD").trim();
  s.git("checkout", "-q", "-b", "elsewhere");
  const refused = await s.run(...SHIP, "--body-file", "body.txt");
  assert.notEqual(refused.code, 0, refused.all);
  assert.match(fs.readFileSync(path.join(s.dir, ".ai/workspace/tasks/T-1/findings"), "utf8"), /^F1\tP2\topen\t/m);
  s.git("checkout", "-q", back);
  const r = await s.run(...SHIP, "--body-file", "body.txt");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: deferred F1 F2\n"), r.out);
  assert.ok(r.out.includes("task ship: deferred findings named: 3"), r.out);
  const ledger = fs.readFileSync(path.join(s.dir, ".ai/workspace/tasks/T-1/findings"), "utf8");
  assert.match(ledger, /^F1\tP2\tdeferred\t/m);
  assert.match(ledger, /^F2\tP3\tdeferred\t/m);
  assert.match(ledger, /^F3\tP2\tfixed\t/m);
  const block = "Deferred findings:\n- F1 P2 src/a.sh:12 — the scrub path has no test\n- F2 P3 - — a nit\n- F4 P3 src/c.sh — set aside by the author\n";
  assert.ok(s.git("log", "-1", "--format=%B").includes(block), s.git("log", "-1", "--format=%B"));
  assert.ok((s.stub.createBody ?? "").includes(block), s.stub.createBody);
});

test("finding set deferred is refused for a P0 and a P1, accepted for a P2 and a P3, and a deferred finding can be fixed", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  for (const sev of ["P0", "P1", "P2", "P3"]) ok(dir, ["task", "finding", "add", "T-1", "--severity", sev, "--where", "-", "--summary", `s ${sev}`]);
  for (const f of ["F1", "F2"]) {
    const r = port(dir, ["task", "finding", "set", "T-1", f, "deferred"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`${f} is a P[01]; only a P2 or P3 is deferred`));
  }
  assert.match(ledgerOf(dir), /^F1\tP0\topen\t/m);
  ok(dir, ["task", "finding", "set", "T-1", "F3", "deferred", "--reason", "later, with the sweep"]);
  ok(dir, ["task", "finding", "set", "T-1", "F4", "deferred"]);
  assert.match(ledgerOf(dir), /^F3\tP2\tdeferred\t-\ts P2\t[0-9-]+\tlater, with the sweep\t\t$/m);
  assert.match(ledgerOf(dir), /^F4\tP3\tdeferred\t/m);
  // Not resolved: any status may follow, a reopening needs no reason.
  ok(dir, ["task", "finding", "set", "T-1", "F3", "fixed"]);
  ok(dir, ["task", "finding", "set", "T-1", "F4", "open"]);
  assert.match(ledgerOf(dir), /^F3\tP2\tfixed\t/m);
  assert.match(ledgerOf(dir), /^F4\tP3\topen\t/m);
  const bad = port(dir, ["task", "finding", "set", "T-1", "F4", "later"]);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /expected open\|fixed\|closed\|dismissed\|deferred/);
});

test("deferring a P2 or P3 while the receipt is current leaves it current; a P1 refusal and a stale receipt do not change that", (t) => {
  const dir = makeProject(tmpDir(t));
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n");
  const env = cleanEnv({ HOME: dir });
  proc("git", ["add", "-A"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "config"], { cwd: dir, env });
  ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  ok(dir, ["task", "start", "T-1"]);
  fs.writeFileSync(path.join(dir, "work.txt"), "one\n");
  proc("git", ["add", "work.txt"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "work"], { cwd: dir, env });
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "nit"]);
  ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  ok(dir, ["task", "finding", "set", "T-1", "F1", "deferred"]);
  assert.match(ok(dir, ["task", "receipt", "T-1", "--check"]), /receipt: current/);
  // Stale first: a deferral does not make it current.
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "serious"]);
  let r = port(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(r.code, 1, r.out);
  ok(dir, ["task", "finding", "set", "T-1", "F2", "deferred"]);
  r = port(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /receipt: stale \(findings/);
});

test("task findings --deferred lists the deferred findings of live tasks and of the journal, the live ledger winning", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  ok(dir, ["task", "new", "T-2"]);
  ok(dir, ["task", "finding", "add", "T-2", "--severity", "P2", "--where", "src/x.ts:9", "--summary", "live deferred"]);
  ok(dir, ["task", "finding", "add", "T-2", "--severity", "P3", "--where", "-", "--summary", "live open"]);
  ok(dir, ["task", "finding", "set", "T-2", "F1", "deferred"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "src/y.ts", "--summary", "now fixed live"]);
  ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  const line = (task: string, id: string, status: string, where: string, summary: string): string =>
    JSON.stringify({ v: 1, kind: "finding", at: "2026-11-21T10:00:00Z", task, finding: id, severity: "P2", status, where, summary, date: "2026-11-20", reason: null, finder: null, finder_source: "not recorded" });
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".ai", "runtime", "extract.jsonl"),
    [
      line("old", "F2", "deferred", "src/z.ts:3", "closed task, deferred"),
      line("old", "F1", "fixed", "src/z.ts", "closed task, fixed"),
      // The live ledger of T-1 says fixed: the journal's stale `deferred` loses.
      line("T-1", "F1", "deferred", "src/y.ts", "now fixed live"),
    ].map((l) => `${l}\n`).join(""),
  );
  const out = ok(dir, ["task", "findings", "--deferred"]);
  assert.equal(
    out,
    "T-2 F1 P2 src/x.ts:9 live deferred\nold F2 P2 src/z.ts:3 closed task, deferred\ndeferred: 2\n",
    out,
  );
  assert.equal(port(dir, ["task", "findings", "--deferred", "x"]).code, 1);
});
