// The reading of a spec's files (core/spec/roadmap.ts), pinned to the bash it was copied from (the baseline's
// scripts/lib/spec.sh and common.sh, helpers.ts): the counts and items of a roadmap, the handles of its items, the epic
// line, the title and the summary, byte for byte and in the C locale.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { epicLine, itemHandles, phaseCounts, releaseLevel, sharedIssue, specSummary, specTitle } from "../src/core/spec/roadmap.ts";
import type { CountRow } from "../src/core/spec/roadmap.ts";
import { bashLib, tmpDir } from "./helpers.ts";

const ROADMAP = [
  "# Roadmap",
  "",
  "Epic: epic/x — finished",
  "- [ ] preamble item",
  "",
  "## Phase 1 — Найти\r",
  "- [x] `t-1` — done one",
  "- [ ] `t-2` — merged but unchecked",
  "  continued\there",
  "- [ ] `t-3` - filed, plain dash",
  "* [ ] `t-4`— no space, not filed",
  "- [ ] fog: unclear  thing ",
  "- [ ] Кириллица и [x] внутри",
  "- [X] Кириллица и [x] внутри",
  "## Phase 2: Build",
  "## Notes",
  "- [ ] `cmd` is a command",
  "  - [ ] nested item",
  "## Phase 10 -- Ten",
  "- [ ] same text",
  "- [ ] same   text",
  "Release: minor",
].join("\n");

function rowText(rows: readonly CountRow[]): string {
  const handles = itemHandles(rows);
  let k = 0;
  return rows
    .map((r) => {
      if (r.kind === "section") return `section\t${r.head}\t${r.last}\n`;
      if (r.kind === "phase") return `${r.phase}\t${r.title}\t${r.done}\t${r.total}\t${r.filed}\t${r.fog}\n`;
      const b = (v: boolean): string => (v ? "1" : "0");
      return `item\t${b(r.checked)}\t${b(r.done)}\t=${r.task}\t${b(r.fog)}\t${handles[k++] as string}\t${r.first}\t${r.last}\t${r.text}\n`;
    })
    .join("");
}

// Git Bash's gawk takes the CR of a CRLF line away as it reads; bash on Linux and macOS keeps it, as the port does. On
// Windows the CRs are left out of both sides of a comparison.
const msys = (s: string): string => (process.platform === "win32" ? s.replaceAll("\r", "") : s);

function bash(dir: string, body: string, file: string): string {
  const r = bashLib(dir, `. "$JIG_LIB/spec.sh"\nJIG_PROJECT=$PWD JIG_AI_DIR=.ai\n_SPEC_MERGED_MEMO=1 _SPEC_MERGED_SET=" t-2 "\n${body}`, [file], { LC_ALL: "C" });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout;
}

test("a roadmap's items and counts are spec_phase_items', byte for byte", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "roadmap.md");
  for (const text of [ROADMAP, `${ROADMAP}\n`, "", "- [ ] only\n"]) {
    fs.writeFileSync(file, text);
    const want = bash(dir, 'spec_phase_items "$1"', file);
    const got = rowText(phaseCounts(Buffer.from(text, "utf8").toString("latin1"), new Set(["t-2"]), true));
    assert.equal(msys(Buffer.from(got, "latin1").toString("utf8")), msys(want));
  }
});

test("the counts alone are spec_phase_counts'", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "roadmap.md");
  fs.writeFileSync(file, ROADMAP);
  const want = bash(dir, 'spec_phase_counts "$1"', file);
  const got = rowText(phaseCounts(Buffer.from(ROADMAP, "utf8").toString("latin1"), new Set(["t-2"]), false));
  assert.equal(msys(Buffer.from(got, "latin1").toString("utf8")), msys(want));
});

test("the epic line, the release, the title and the summary are bash's", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "f.md");
  const cases = [
    ROADMAP,
    "Epic: epic/a\nEpic: epic/a — finished\n",
    "Epic: epic/a -- finished  \n",
    "Epic:  epic/b\n",
    "# \t Заголовок  \r\n\nSummary: one\n  two\n\nthree\n",
    "Summary:\n<a summary>\n",
    "Summary: <one <two>>\n## x\nSummary: no\n",
    "#nope\n# yes\n",
    "Release: patch\nRelease: major\n",
    "Release: bogus\n",
  ];
  for (const text of cases) {
    fs.writeFileSync(file, text);
    const want = bash(
      dir,
      `rc=0; v=$(jig_spec_epic "$1") || rc=$?; printf 'epic=%s rc=%s\\n' "$v" "$rc"
jig_spec_title_v v "$1"; printf 'title=%s\\n' "$v"
spec_summary_v v "$1"; printf 'summary=%s\\n' "$v"
rc=0; v=$(spec_release_check x y < "$1" 2>/dev/null) || rc=$?; printf 'release=%s rc=%s\\n' "$v" "$rc"`,
      file,
    );
    const b = Buffer.from(text, "utf8").toString("latin1");
    const epic = epicLine(b);
    const rel = releaseLevel(b);
    const got =
      `epic=${epic ?? ""} rc=${epic === undefined ? 2 : 0}\n` +
      `title=${specTitle(b)}\nsummary=${specSummary(b)}\n` +
      `release=${"level" in rel ? rel.level : ""} rc=${"level" in rel ? 0 : 1}\n`;
    assert.equal(Buffer.from(got, "latin1").toString("utf8"), want, JSON.stringify(text));
  }
});

test("the Issue: line of a roadmap: none, one, two equal, two that disagree, one that is no single word", () => {
  assert.deepEqual(sharedIssue("# Roadmap\n\nDestination: x\n\n- [ ] a\n"), { issue: "" });
  assert.deepEqual(sharedIssue("Destination: x\nIssue: PROJ-12\n"), { issue: "PROJ-12" });
  assert.deepEqual(sharedIssue("Issue: PROJ-12\nEpic: epic/x\nIssue:   PROJ-12  \r\n"), { issue: "PROJ-12" });
  assert.deepEqual(sharedIssue("Issue: PROJ-12\nIssue: PROJ-13\n"), { conflict: true });
  assert.deepEqual(sharedIssue("Issue: PROJ-12 and more\n"), { invalid: "PROJ-12 and more" });
  assert.deepEqual(sharedIssue("Issue:\n"), { invalid: "" });
  // Only a whole line: an item that mentions it is no declaration.
  assert.deepEqual(sharedIssue("- [ ] Issue: PROJ-12 is the card\n"), { issue: "" });
});
