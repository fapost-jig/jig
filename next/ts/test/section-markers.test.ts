// The marked instructions section of core/install/section.ts (bash's scripts/lib/section.sh): the state of the markers,
// the region between them, its hash, the report state `jig status` and `jig doctor` print, and the write that replaces
// only the region. The text hashed, compared and written is one text, CRLF included.
// Moved from tests/section.t.sh (task bash-tests-to-ts-7); adr-20260924-jig-owns-a-marked-section-of-the-instructions.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sectionHash, sectionRead, sectionReportState, sectionState, sectionWrite } from "../src/core/install/section.ts";
import { ctxFor, tmpDir } from "./helpers.ts";

const FIXTURE = "# Our own title\n\nIntro line.\n<!-- jig:begin -->\nframework line one\nframework line two\n<!-- jig:end -->\n\n## Our own rules\n\nUse tabs.\n";

function file(t: { after(fn: () => void): void }, name: string, text: string): { dir: string; f: string } {
  const dir = tmpDir(t);
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return { dir, f };
}

test("the state: ok for one begin then one end, absent without markers or a file, malformed for anything else", (t) => {
  const dir = tmpDir(t);
  const put = (text: string): string => {
    const f = path.join(dir, "AGENTS.md");
    fs.writeFileSync(f, text);
    return f;
  };
  assert.equal(sectionState(path.join(dir, "AGENTS.md")), "absent", "a missing file");
  assert.equal(sectionState(put(FIXTURE)), "ok");
  assert.equal(sectionState(put("# Our own rules\n\nUse tabs.\n")), "absent");
  assert.equal(sectionState(put("<!-- jig:begin -->\na\n<!-- jig:begin -->\nb\n<!-- jig:end -->\n")), "malformed", "two begins");
  assert.equal(sectionState(put("<!-- jig:begin -->\na\n")), "malformed", "no end");
  assert.equal(sectionState(put("<!-- jig:end -->\na\n<!-- jig:begin -->\n")), "malformed", "end before begin");
  assert.equal(sectionState(put("<!-- jig:begin -->\r\na\r\n<!-- jig:end -->\r\n")), "ok", "a CRLF file");
});

test("read returns only the region, a file without a trailing newline included", (t) => {
  const { f } = file(t, "AGENTS.md", FIXTURE);
  assert.equal(sectionRead(f), "framework line one\nframework line two\n");
  const bare = file(t, "AGENTS.md", "<!-- jig:begin -->\nold\n<!-- jig:end -->\ntail with no newline");
  assert.equal(sectionState(bare.f), "ok");
  assert.equal(sectionRead(bare.f), "old\n");
});

test("the hash is the same for CRLF and LF, changes with the text, and ignores text outside the region", async (t) => {
  const dir = tmpDir(t);
  const ctx = ctxFor(dir);
  const put = (name: string, text: string): string => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, text);
    return f;
  };
  const lf = await sectionHash(ctx, put("lf.md", "<!-- jig:begin -->\na\nb\n<!-- jig:end -->\n"));
  const crlf = await sectionHash(ctx, put("crlf.md", "<!-- jig:begin -->\r\na\r\nb\r\n<!-- jig:end -->\r\n"));
  assert.equal(lf, crlf);
  assert.match(lf, /^[0-9a-f]{40}$/);
  const one = await sectionHash(ctx, put("one.md", "<!-- jig:begin -->\na\n<!-- jig:end -->\n"));
  const two = await sectionHash(ctx, put("two.md", "<!-- jig:begin -->\nb\n<!-- jig:end -->\n"));
  assert.notEqual(one, two);
  const head = await sectionHash(ctx, put("head.md", "head\n<!-- jig:begin -->\na\n<!-- jig:end -->\ntail\n"));
  const other = await sectionHash(ctx, put("other.md", "different head\n<!-- jig:begin -->\na\n<!-- jig:end -->\nother tail\n"));
  assert.equal(head, other);
  assert.equal(head, one);
});

test("the report state: unmarked without a record or without markers, current for the recorded hash, modified for another", async (t) => {
  const { dir, f } = file(t, "AGENTS.md", FIXTURE);
  const ctx = ctxFor(dir);
  assert.equal(await sectionReportState(ctx, f, "", ""), "unmarked");
  const bare = file(t, "AGENTS.md", "# Our own rules\n");
  assert.equal(await sectionReportState(ctx, bare.f, "deadbeef AGENTS.md", ""), "unmarked");
  assert.equal(await sectionReportState(ctx, f, `${await sectionHash(ctx, f)} AGENTS.md`, ""), "current");
  assert.equal(await sectionReportState(ctx, f, "deadbeef AGENTS.md", ""), "modified");
});

test("write replaces only the region, keeps the markers, hands an LF file no CR and leaves no temporary file", (t) => {
  const { dir, f } = file(t, "AGENTS.md", FIXTURE);
  assert.equal(sectionWrite(f, "brand new line\n"), true);
  assert.equal(sectionRead(f), "brand new line\n");
  const text = fs.readFileSync(f, "utf8");
  assert.ok(text.includes("# Our own title") && text.includes("Use tabs."));
  assert.ok(!text.includes("framework line one"));
  assert.equal(sectionState(f), "ok");
  assert.ok(!text.includes("\r"));
  assert.deepEqual(fs.readdirSync(dir), ["AGENTS.md"]);
});

test("write keeps the file's own line endings: every line of a CRLF file still ends CRLF", (t) => {
  const { f } = file(t, "AGENTS.md", "own\r\n<!-- jig:begin -->\r\nold\r\n<!-- jig:end -->\r\ntail\r\n");
  assert.equal(sectionWrite(f, "new one\nnew two\n"), true);
  assert.equal(fs.readFileSync(f, "utf8"), "own\r\n<!-- jig:begin -->\r\nnew one\r\nnew two\r\n<!-- jig:end -->\r\ntail\r\n");
  assert.equal(sectionRead(f), "new one\nnew two\n");
});

test("write refuses a malformed or an unmarked file and leaves it as it was", (t) => {
  const bad = "<!-- jig:begin -->\na\n<!-- jig:begin -->\nb\n<!-- jig:end -->\n";
  const malformed = file(t, "AGENTS.md", bad);
  assert.equal(sectionWrite(malformed.f, "new\n"), false);
  assert.equal(fs.readFileSync(malformed.f, "utf8"), bad);
  const unmarked = file(t, "AGENTS.md", "# Our own rules\n");
  assert.equal(sectionWrite(unmarked.f, "new\n"), false);
  assert.equal(fs.readFileSync(unmarked.f, "utf8"), "# Our own rules\n");
});

test("write on a file without a trailing newline keeps the project's last line", (t) => {
  const { f } = file(t, "AGENTS.md", "<!-- jig:begin -->\nold\n<!-- jig:end -->\ntail with no newline");
  assert.equal(sectionWrite(f, "new\n"), true);
  assert.equal(sectionRead(f), "new\n");
  assert.ok(fs.readFileSync(f, "utf8").includes("tail with no newline"));
});
