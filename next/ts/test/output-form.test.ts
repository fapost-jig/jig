// Which form a report is printed in, and the exact bytes of each block (core/output.ts: out_init, out_status, out_detail,
// out_group, out_gap, out_summary, out_heading, out_section, out_row, out_join of scripts/lib/output.sh). Moved from
// tests/output.t.sh (task bash-tests-to-ts-7). Rests on adr-20261005-output-is-decorated-only-on-a-terminal: whatever is
// not a terminal gets the plain form, the plain form of every block is the bytes a report printed before the layer
// existed, colour never carries meaning alone, and only a terminal in a UTF-8 locale gets anything but ASCII.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Out } from "../src/core/output.ts";

const ESC = "\x1b";

/** The form `out_init` chose, as the bash test names it: a status line shows it (colour is an escape in it). */
function form(env: Record<string, string>, stdoutTerminal: boolean): string {
  const o = new Out(env, stdoutTerminal);
  return `${o.terminal ? "terminal" : "plain"} color=${o.status("ok", "x").includes(ESC) ? 1 : 0}`;
}

test("a file or pipe gets the plain form, and JIG_TERMINAL decides before anything is measured", () => {
  assert.equal(form({ TERM: "xterm" }, false), "plain color=0");
  assert.equal(form({ TERM: "xterm", JIG_TERMINAL: "1" }, false), "terminal color=1");
  assert.equal(form({ TERM: "xterm", JIG_TERMINAL: "0" }, true), "plain color=0");
  // Anything else asks the stream: a real terminal gets the terminal form (what bash measured through script(1)).
  assert.equal(form({ TERM: "xterm" }, true), "terminal color=1");
  assert.equal(form({ TERM: "xterm", JIG_TERMINAL: "" }, true), "terminal color=1");
});

test("NO_COLOR takes the colour away and keeps the grouping, an empty one does not count, and a dumb terminal gets none", () => {
  assert.equal(form({ TERM: "xterm", NO_COLOR: "1", JIG_TERMINAL: "1" }, false), "terminal color=0");
  assert.equal(form({ TERM: "xterm", NO_COLOR: "", JIG_TERMINAL: "1" }, false), "terminal color=1");
  assert.equal(form({ TERM: "dumb", JIG_TERMINAL: "1" }, false), "terminal color=0");
  // Without a terminal there is no colour whatever TERM says.
  assert.equal(form({ TERM: "dumb" }, false), "plain color=0");
});

test("the plain blocks are the bytes doctor always printed", () => {
  const o = new Out({ JIG_TERMINAL: "0" }, false);
  const got =
    o.status("ok", "git: git version 2.48.1") +
    o.status("warn", "global jig: not found on PATH") +
    o.detail("fix", "jig init") +
    o.status("fail", "upgrade check: cannot determine pending state") +
    o.group("ok", "2 passed", ["git", "git identity"]) +
    o.gap() +
    o.summary("doctor: 1 ok, 1 warn, 1 fail");
  assert.equal(
    got,
    [
      "ok    git: git version 2.48.1",
      "warn  global jig: not found on PATH",
      "      fix: jig init",
      "fail  upgrade check: cannot determine pending state",
      "ok    2 passed: git, git identity",
      "",
      "doctor: 1 ok, 1 warn, 1 fail",
      "",
    ].join("\n"),
  );
});

test("a group without names prints nothing", () => {
  assert.equal(new Out({ JIG_TERMINAL: "0" }, false).group("ok", "0 passed", []), "");
});

test("colour marks the level word and keeps the alignment; without it the terminal form has no escape byte at all", () => {
  const c = new Out({ TERM: "xterm", JIG_TERMINAL: "1" }, false);
  assert.equal(
    c.status("ok", "a: b") + c.status("warn", "c: d") + c.status("fail", "e: f") + c.status("ask", "g?") + c.detail("fix", "g") + c.summary("h"),
    [
      `${ESC}[32mok${ESC}[0m    a: b`,
      `${ESC}[33mwarn${ESC}[0m  c: d`,
      `${ESC}[1;31mfail${ESC}[0m  e: f`,
      `${ESC}[36mask${ESC}[0m   g?`,
      `      ${ESC}[1mfix:${ESC}[0m g`,
      `${ESC}[1mh${ESC}[0m`,
      "",
    ].join("\n"),
  );
  const n = new Out({ TERM: "xterm", NO_COLOR: "1", JIG_TERMINAL: "1" }, false);
  const text = n.status("warn", "c: d") + n.detail("fix", "g") + n.summary("h");
  assert.ok(!text.includes(ESC));
  assert.ok(text.includes("warn  c: d"));
});

test("the section blocks are ASCII without a UTF-8 locale: heading, titled rule, rows, and the marks", () => {
  const o = new Out({ LC_ALL: "C", NO_COLOR: "1", JIG_TERMINAL: "1" }, false);
  const got =
    o.heading("jig 1.0 | demo", "ok", "nothing needs you") +
    o.section("Tasks", o.join("2 active", "1 finished")) +
    o.row(["dim", 4, "T1"], ["bold", 8, "t-a"], ["warn", 0, o.join("worktree", "3 uncommitted")]) +
    o.row(["dim", 4, "T2"], ["bold", 8, "a-long-id"], ["plain", 0, ""]) +
    o.row(["dim", 4, o.mark], ["plain", 0, "current task: none"]) +
    `${o.more}\n${o.tree} ${o.treeLast}\n`;
  assert.equal(
    got,
    [
      `jig 1.0 | demo${" ".repeat(66 - "nothing needs you".length)}nothing needs you`,
      "",
      `-- Tasks  (2 active | 1 finished) ${"-".repeat(46)}`,
      "  T1  t-a     worktree | 3 uncommitted",
      "  T2  a-long-id",
      "  .   current task: none",
      "...",
      "|- `-",
      "",
    ].join("\n"),
  );
});

test("the marks are UTF-8 only on a terminal in a UTF-8 locale, taken from LC_ALL, LC_CTYPE or LANG in that order", () => {
  const rule = "─";
  const dot = "·";
  const utf8 = new Out({ LANG: "en_US.UTF-8", NO_COLOR: "1", JIG_TERMINAL: "1" }, false);
  assert.equal(utf8.section("Install"), `\n${rule}${rule} Install ${rule.repeat(80 - "── Install ".length)}\n`);
  assert.equal([utf8.join("a", "b"), utf8.mark, utf8.more, utf8.tree, utf8.treeLast].join("|"), `a ${dot} b|${dot}|…|├─|└─`);
  // The plain form never draws anything but ASCII, whatever the locale says.
  const plain = new Out({ LANG: "en_US.UTF-8", NO_COLOR: "1", JIG_TERMINAL: "0" }, true);
  assert.equal(plain.section("Install"), `\n-- Install ${"-".repeat(80 - "-- Install ".length)}\n`);
  assert.equal([plain.join("a", "b"), plain.mark, plain.more, plain.tree, plain.treeLast].join("|"), "a | b|.|...||-|`-");
  assert.equal(new Out({ LC_CTYPE: "en_US.UTF-8", JIG_TERMINAL: "1" }, false).mark, dot);
  assert.equal(new Out({ LC_ALL: "C", LANG: "en_US.UTF-8", JIG_TERMINAL: "1" }, false).mark, ".");
});

test("a section's title is coloured and its rule dimmed, the verdict takes the level's colour, and a row styles each cell", () => {
  const o = new Out({ LC_ALL: "C", TERM: "xterm", JIG_TERMINAL: "1" }, false);
  const got = o.heading("jig", "warn", "2 items need you") + o.section("Tasks", "2 active") + o.row(["ok", 6, "ok"], ["warn", 0, "x"]);
  assert.ok(got.includes(`${ESC}[33m2 items need you${ESC}[0m`));
  assert.ok(got.includes(`${ESC}[2m--${ESC}[0m ${ESC}[1;36mTasks${ESC}[0m  (2 active) ${ESC}[2m---`));
  assert.ok(got.includes(`  ${ESC}[32mok${ESC}[0m    ${ESC}[33mx${ESC}[0m`));
});
