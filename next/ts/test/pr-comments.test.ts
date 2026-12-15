// `jig pr comments` (core/pr/comments*.ts): the pure parts — the kept draft read into blocks, and GitLab's line pairs
// and positions. What the forge says was proven by replaying the bash recordings until the parity replay was retired.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { glLines, glPositionJson } from "../src/core/pr/comments-gitlab.ts";
import { newCm } from "../src/core/pr/comments-state.ts";
import { newPr } from "../src/core/pr/common.ts";
import type { PrEnv } from "../src/core/pr/common.ts";
import { readDraft } from "../src/core/pr/comments.ts";
import { tmpDir } from "./helpers.ts";

test("readDraft reads the head, the summary, levels, comments, personal blocks and replies", (t) => {
  const dir = tmpDir(t, "jig-pr-comments-");
  const file = path.join(dir, "draft.md");
  fs.writeFileSync(
    file,
    [
      "jig-pr-draft: 1",
      "login: Reviewer",
      "follows: abc",
      "",
      "=== summary",
      "Looks good.",
      "",
      "",
      "=== levels",
      "P0 blocker",
      "=== comment P1 R12-14 src/a b.ts",
      "first line",
      "second",
      "=== personal P2 R1 x",
      "mine",
      "=== reply 2 fixed",
      "thanks",
      "",
    ].join("\n"),
  );
  const d = readDraft(file);
  assert.equal(d.login, "Reviewer");
  assert.equal(d.follows, "abc");
  assert.equal(d.summary, "Looks good.");
  assert.deepEqual(d.kind, ["summary", "levels", "comment", "personal", "reply"]);
  assert.equal(d.level[2], "P1");
  assert.equal(d.pos[2], "R12-14");
  assert.equal(d.path[2], "src/a b.ts");
  assert.equal(d.body[2], "first line\nsecond");
  assert.equal(d.level[3], "P2");
  assert.equal(d.pos[4], "2");
  assert.equal(d.path[4], "fixed");
});

test("glLines numbers context, added and deleted lines the way GitLab wants a position", () => {
  const c = newCm({} as PrEnv, newPr());
  c.f.hunks[0] = [[10, 3, 10, 3]];
  c.f.kinds[0] = ["cdac"];
  c.placedF = 0;
  c.placedH = 0;
  // c (old 10, new 10), d (old 11), a (new 11), c (old 12, new 12)
  assert.equal(glLines(c, "R", "10"), true);
  assert.deepEqual([c.glOld, c.glNew], ["10", "10"]);
  assert.equal(glLines(c, "L", "11"), true);
  assert.deepEqual([c.glOld, c.glNew], ["11", ""]);
  assert.equal(glLines(c, "R", "11"), true);
  assert.deepEqual([c.glOld, c.glNew], ["", "11"]);
  assert.equal(glLines(c, "R", "99"), false);
  c.mr = { base: "b", start: "s" } as NonNullable<typeof c.mr>;
  c.head = "h";
  assert.equal(glLines(c, "R", "12"), true);
  assert.equal(glPositionJson(c, "old.ts", "new.ts"), '{"position_type":"text","base_sha":"b","start_sha":"s","head_sha":"h","old_path":"old.ts","new_path":"new.ts","old_line":12,"new_line":12}');
});
