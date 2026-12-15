// The string layer of the --json output (core/json.ts: json_quote, json_str_or_null, json_int_or_null, json_utf8_clean of
// scripts/lib/json.sh). Moved from tests/json.t.sh (task bash-tests-to-ts-7). Rests on adr-20261015-a-read-is-one-json-
// envelope: every value an envelope carries goes through these, and what is not valid UTF-8 is dropped, not guessed at.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanText, jsonIntOrNull, jsonQuote, jsonStrOrNull, utf8Clean } from "../src/core/json.ts";

test("jsonQuote escapes quotes, backslashes and control bytes, and writes everything else as it is", () => {
  assert.equal(jsonQuote("plain"), '"plain"');
  assert.equal(jsonQuote('say "hi"'), '"say \\"hi\\""');
  assert.equal(jsonQuote("C:\\temp\\new"), '"C:\\\\temp\\\\new"');
  assert.equal(jsonQuote("a\nb\tc\rd"), '"a\\nb\\tc\\rd"');
  assert.equal(jsonQuote("x\x01y\x1bz\x1f"), '"x\\u0001y\\u001bz\\u001f"');
  assert.equal(jsonQuote("ü & é"), '"ü & é"');
  // Not JSON.stringify: backspace and form feed are written by number, DEL and "/" as they are.
  assert.equal(jsonQuote("\b\f\x7f/"), '"\\u0008\\u000c\x7f/"');
  assert.equal(jsonQuote(""), '""');
});

test("a text of every control byte, a quote, a backslash and wide characters is quoted whole, and parses back to itself", () => {
  let ctl = "a";
  for (let c = 1; c < 0x20; c++) ctl += String.fromCharCode(c);
  ctl += ' \x7f " \\ \u041f \u{1F600} z';
  for (const s of [ctl, `${ctl}\n`, "a\r\nb\r\n", 'say "hi"\n\\ back\\slash\n', "a\n\n\n", "a\nb", "", "\n", "\na", "a\rb"]) {
    const quoted = jsonQuote(s);
    assert.equal(JSON.parse(quoted), s);
    assert.ok(!/[\x00-\x1f]/.test(quoted), "no raw control byte is left in the quoted text");
  }
  const q = jsonQuote(`${ctl}\n`);
  assert.ok(q.includes("\\u0001\\u0002"));
  assert.ok(q.includes("\\u001f"));
  assert.ok(q.includes("\\u0008\\t\\n\\u000b\\u000c\\r"));
});

test("a long text is quoted whole, line by line, at once", () => {
  let big = "";
  for (let i = 0; i < 3000; i++) big += `line ${i} with "quotes" and \\ backslashes\ttab\n`;
  const quoted = jsonQuote(big);
  assert.ok(quoted.startsWith('"line 0 with \\"quotes\\"'));
  assert.ok(quoted.endsWith('line 2999 with \\"quotes\\" and \\\\ backslashes\\ttab\\n"'));
  assert.equal(JSON.parse(quoted), big);
});

test("scalars say null for what is not known: an empty string, and a number that is not digits only", () => {
  assert.equal(jsonStrOrNull(""), "null");
  assert.equal(jsonStrOrNull("x"), '"x"');
  assert.equal(jsonIntOrNull(""), "null");
  assert.equal(jsonIntOrNull("2"), "2");
  assert.equal(jsonIntOrNull("08"), "8");
  assert.equal(jsonIntOrNull("-1"), "null");
  assert.equal(jsonIntOrNull("1.5"), "null");
});

test("utf8Clean keeps valid text, drops what is not UTF-8 and says that it did", () => {
  assert.deepEqual(utf8Clean(Buffer.from("plain\ntwo")), { text: "plain\ntwo", lossy: false });
  assert.deepEqual(utf8Clean(Buffer.from("a\tb \xc3\xa9 \xff z", "latin1")), { text: "a\tb \u00e9  z", lossy: true });
  assert.deepEqual(cleanText("a\0b"), { text: "ab", lossy: false });
});

test("a character of the top plane is valid and stays; only what is above it goes, as one character", () => {
  // U+10FFFD, then a lead byte above U+10FFFF (F4 90 80 80), a CR kept, and a lead cut short at the end.
  const keep = utf8Clean(Buffer.from("\xd0\x9f\xd1\x80\xd0\xb8 \xf4\x8f\xbf\xbd ok", "latin1"));
  assert.deepEqual(keep, { text: "\u041f\u0440\u0438 \u{10FFFD} ok", lossy: false });
  const above = utf8Clean(Buffer.from("\xd0\x9f \xf4\x90\x80\x80 z\r\nend", "latin1"));
  assert.deepEqual(above, { text: "\u041f  z\r\nend", lossy: true });
  assert.deepEqual(utf8Clean(Buffer.from("line\xf4\n", "latin1")), { text: "line\n", lossy: true });
});

test("a long text with many invalid pairs is cleaned in one pass, carriage returns before, between and after them kept", () => {
  const unit = "lorem ipsum *dolor\r\n sit amet, consectetur adipiscing elit \xf4\x90";
  const head = "\xf4\x90a\xf4\x8f\xbf\xbd \r\xf4\xa0\r\xf4\xf4\xa0\r\n";
  const big = Buffer.from(`${head}${unit.repeat(4096)}\r`, "latin1");
  const r = utf8Clean(big);
  assert.equal(r.lossy, true);
  assert.ok(!r.text.includes("\uFFFD"));
  assert.ok(r.text.endsWith("elit \r"));
  // Every F4 90 pair of the unit went, and nothing of the text around it: the head keeps `a`, the top-plane character, a space and its CRs.
  assert.equal(r.text.length - "\r".length, "a\u{10FFFD} ".length + 4 + 4096 * (unit.length - 2));
  const small = utf8Clean(Buffer.from("\r\xf4\x90\r a\xf4\xf4\xa0\r\n\xf4\x8f\r\xf4\r", "latin1"));
  assert.deepEqual(small, { text: "\r\r a\r\n\r\r", lossy: true });
});
