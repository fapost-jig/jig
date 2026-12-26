// The three views of `jig monitor` over one snapshot (src/core/monitor/screen.ts, cells.ts): what is said, what gives way in a
// narrow or a low window, and that every line is exactly as wide as it should be.

import assert from "node:assert/strict";
import { test } from "node:test";
import { charWidth, fit, lineWidth, paint, widthOf } from "../src/core/monitor/cells.ts";
import { FOOTER, VIEWS, picture, pressAt, pressOf, span } from "../src/core/monitor/screen.ts";
import type { Shape, View } from "../src/core/monitor/screen.ts";
import type { LastStep, SessionView, Snapshot, TaskView } from "../src/core/monitor/snapshot.ts";
import { T0, ms } from "./monitor-helpers.ts";

const step = (at: number, text: string, more: Partial<LastStep> = {}): LastStep => ({ at: ms(at), who: "", text, test: false, seconds: 5, verdict: undefined, ...more });
const LONG = "Проверяю раскладку на 測試 и 🚀 в узкой боковой панели терминала";

const task: TaskView = {
  id: "T-1",
  cls: "T2",
  depth: "",
  autopilot: true,
  started: true,
  files: 26,
  stages: [
    { name: "analyze", state: "done", seconds: 420, usual: 300 },
    { name: "implement", state: "now", seconds: 660, usual: 1020 },
    { name: "review", state: "next", seconds: undefined, usual: 900 },
    { name: "verify", state: "next", seconds: undefined, usual: undefined },
  ],
  repairs: 0,
  limited: true,
  tests: { runs: 3, running: undefined, last: { at: ms(100), verdict: { passed: 118, failed: 2 } } },
  waiting: "",
  steps: [...Array.from({ length: 9 }, (_, i) => step(i * 60, `step ${i + 1}`)), step(600, LONG, { test: true, seconds: 40, verdict: { passed: 118, failed: 2 } })],
  noSteps: "",
};
const snap: Snapshot = {
  at: T0 + 700,
  cores: { busy: 2.14, of: 8 },
  active: [
    { who: "jig verify", task: "T-1", seconds: 95, text: "", background: false, test: true, tests: { passed: 118, failed: 2, files: 222 }, more: 0 },
    { who: "agent", task: "T-1", seconds: 41, text: `thinking after: ${LONG}`, background: false, test: false, tests: undefined, more: 0 },
  ],
  unknown: [],
  last: undefined,
  tasks: [task],
  sessions: [],
  moreSessions: 0,
  quiet: [],
};

const beside: SessionView = { title: "Правка шапки сайта с очень длинным названием, которое не помещается ни в какую рамку", began: ms(0), waiting: false, steps: [step(60, "reads"), step(120, LONG, { test: true, seconds: 14, verdict: { passed: 12, failed: 0 } })] };
const unnamed: SessionView = { title: "", began: ms(0), waiting: true, steps: [] };

const shape = (view: View, width: number, height?: number, more: Partial<Shape> = {}): Shape => ({ view, width, height, colour: false, utf8: true, ...more });
const lines = (s: Snapshot, sh: Shape): string[] => picture(s, sh).lines.map((l) => paint(l, false));
const text = (s: Snapshot, sh: Shape): string => lines(s, sh).join("\n");

test("every line of every view is exactly as wide as asked, from 40 columns up, wide characters counted by columns", () => {
  assert.equal(widthOf("測試🚀é"), 7);
  assert.equal(charWidth("\u0301"), 0);
  assert.equal(fit("測試", 3, "…"), "測…");
  const two: Snapshot = { ...snap, tasks: [task, { ...task, id: "a-task-with-a-very-long-name-測試-that-no-edge-holds", repairs: 1, files: undefined, steps: undefined, noSteps: "not available for Codex" }], unknown: ["jig verify: unknown, a run leaves no record here (verify.busy_ttl is 0)"], quiet: ["T-9"] };
  for (const s of [snap, two, { ...snap, active: [], tasks: [] }, { ...two, sessions: [beside, unnamed], moreSessions: 2 }, { ...snap, tasks: [], sessions: [beside] }])
    for (const view of VIEWS)
      for (const width of [40, 41, 47, 60, 63, 64, 80, 90, 110])
        for (const height of [undefined, 12, 24, 60])
          for (const utf8 of [true, false])
            for (const l of picture(s, shape(view, width, height, { utf8 })).lines) assert.equal(lineWidth(l), width, `${view} ${width}x${height}: ${paint(l, false)}`);
});

test("on a narrow screen the text of a step is shortened and the result of its tests stays whole", () => {
  for (const view of VIEWS)
    for (const width of [40, 60, 80]) {
      const row = lines(snap, shape(view, width)).filter((l) => l.includes("118 passed, 2 failed"));
      // The run that goes on, the last one that ended, and the step it was.
      assert.ok(row.length >= 3, `${view} ${width}:\n${text(snap, shape(view, width))}`);
    }
  const step = lines(snap, shape("track", 60)).at(-1) as string;
  assert.match(step, /^\d\d:\d\d {2}test: Пров.*… {2}40s {2}118 passed, 2 failed$/);
});

test("a step in the background says so in every view, before the mark of tests, and keeps both marks where its words are cut", () => {
  const bg = (who: "reviewer" | "main session", test: boolean, words: string): Snapshot["active"][number] => ({ who, task: who === "reviewer" ? "a-task-with-a-long-name" : undefined, seconds: 9, text: words, background: true, test, tests: undefined, more: 0 });
  const s: Snapshot = { ...snap, tasks: [task, { ...task, id: "a-task-with-a-long-name" }], active: [bg("reviewer", false, LONG), bg("reviewer", true, LONG), bg("main session", false, "Builds it")] };
  for (const view of VIEWS)
    for (const width of [40, 60, 110]) {
      const now = lines(s, shape(view, width)).filter((l) => l.includes("in background: "));
      assert.equal(now.length, 3, `${view} ${width}:\n${text(s, shape(view, width))}`);
      assert.match(now[0] as string, /in background: П/);
      assert.match(now[1] as string, /in background: test: /);
      assert.match(now[2] as string, /in background: Builds it/);
    }
});

test("the heading of the last steps names how many are shown, for each task its own, in every view", () => {
  const steps = (n: number): Snapshot["tasks"][number]["steps"] => Array.from({ length: n }, (_, i) => step(i, `step ${i + 1}`));
  const shown = (view: View, height: number | undefined, ...counts: readonly number[]): { said: string[]; drawn: number; lines: number } => {
    const all = lines({ ...snap, active: [], tasks: counts.map((n, i) => ({ ...task, id: `T-${i}`, steps: steps(n) })) }, shape(view, 100, height));
    return { said: all.flatMap((l) => /LAST (?:\d+ )?STEPS?/.exec(l) ?? []), drawn: all.filter((l) => /\d\d:\d\d {2}step/.test(l)).length, lines: all.length };
  };
  for (const view of VIEWS) {
    assert.deepEqual(shown(view, undefined, 50, 3, 1, 0).said, ["LAST 50 STEPS", "LAST 3 STEPS", "LAST STEP", "LAST STEPS"], view);
    // In a window with room for fewer: as many as fit, down to the last line, and the heading counts those.
    const low = shown(view, 40, 50);
    assert.ok(low.drawn > 1 && low.drawn < 50, `${view}: ${low.drawn}`);
    assert.deepEqual([low.said, low.lines], [[`LAST ${low.drawn} STEPS`], 40], view);
  }
});

test("the track has what runs under NOW, and each task's steps under a heading of their own that goes when they do", () => {
  const heads = (s: Snapshot, height?: number): string[] =>
    lines(s, shape("track", 80, height)).flatMap((l) => /^(NOW|LAST (?:\d+ )?STEPS?|Nothing is running)/.exec(l)?.[1] ?? (/^▌ (jig verify|agent) /.test(l) ? ["runs"] : []));
  const ran = snap.active.map(() => "runs");
  assert.deepEqual(heads(snap), ["NOW", ...ran, "LAST 10 STEPS"]);
  const two: Snapshot = { ...snap, tasks: [task, { ...task, id: "another", steps: [step(1, "step 1")] }] };
  assert.deepEqual(heads(two), ["NOW", ...ran, "LAST 10 STEPS", "LAST STEP"]);
  assert.deepEqual(heads({ ...snap, active: [] }), ["NOW", "Nothing is running", "LAST 10 STEPS"]);
  // Lower and lower: the steps go one by one, their heading with the last of them, and what runs keeps its own.
  const low = Array.from({ length: 40 }, (_, i) => heads(snap, 60 - i).filter((l) => l !== "runs").join());
  // Where the stages that are not current had to go too, NOW stays as long as it fits.
  const three: Snapshot = { ...snap, tasks: ["T-1", "T-2", "T-3"].map((id) => ({ ...task, id })) };
  assert.deepEqual([heads(three, 40)[0], heads(snap, 16)[0], heads(snap, 12)[0]], ["NOW", "NOW", "runs"]);
  assert.deepEqual([...new Set(low)], [...Array.from({ length: 9 }, (_, i) => `NOW,LAST ${10 - i} STEPS`), "NOW,LAST STEP", "NOW"]);
});

test("in a low window the last steps go first, one by one; what happens now, the current stage and the buttons stay", () => {
  for (const view of VIEWS) {
    for (let height = 60; height >= 12; height--) {
      const seen = lines(snap, shape(view, 80, height));
      assert.ok(seen.length <= height, `${view} ${height}: ${seen.length} lines`);
      const steps = seen.filter((l) => /\d\d:\d\d {2}(step|test: Пров)/.test(l)).length;
      if (height === 60) assert.equal(steps, 10);
      const all = seen.join("\n");
      for (const must of ["118 passed, 2 failed", "thinking after", "implement", "Quit"]) assert.ok(all.includes(must), `${view} ${height}: no ${must}\n${all}`);
    }
    // The newest step is the last one to go.
    const few = Array.from({ length: 40 }, (_, i) => lines(snap, shape(view, 80, 12 + i))).find((l) => l.some((x) => /\d\d:\d\d {2}(step|test: Пров)/.test(x)));
    assert.ok(few?.some((l) => l.includes("test: Пров")), view);
  }
});

test("the current stage is measured against its usual length, and only when that is known", () => {
  for (const view of ["panels", "track"] as const) assert.match(text(snap, shape(view, 80)), /█+░+.*11m of usual 17m/);
  assert.match(text(snap, shape("columns", 80)), /▶ implement +11m │.*\n│ {3}█+░+/);
  const over = { ...task, stages: [{ name: "implement", state: "now" as const, seconds: 4000, usual: 1020 }] };
  const unmeasured = { ...task, stages: [{ name: "implement", state: "now" as const, seconds: 660, usual: undefined }] };
  for (const view of VIEWS) {
    assert.doesNotMatch(text({ ...snap, tasks: [over] }, shape(view, 80)), /░/, "a full bar is a stage that takes longer than usual");
    assert.doesNotMatch(text({ ...snap, tasks: [unmeasured] }, shape(view, 80)), /[█░]|usual/);
    assert.match(text({ ...snap, tasks: [unmeasured] }, shape(view, 80)), /11m/);
  }
});

test("a stage gone through more than once says in how many rounds, and in a narrow window the time stays", () => {
  const twice: Snapshot = { ...snap, tasks: [{ ...task, stages: [{ name: "analyze", state: "done", seconds: 420, usual: 300 }, { name: "implement", state: "done", seconds: 3120, usual: 1020, rounds: 2 }, { name: "verify", state: "now", seconds: 60, usual: undefined }] }] };
  assert.match(text(twice, shape("panels", 80)), /✓ implement +52m in 2 rounds +│/);
  assert.match(text(twice, shape("track", 80)), /implement: 52m in 2 rounds/);
  assert.match(text(twice, shape("columns", 80)), /✓ implement +52m │.*\n│ {3}in 2 rounds/);
  for (const view of VIEWS) assert.equal(text(twice, shape(view, 80)).split("rounds").length, 2, `${view}: analyze was entered once`);
  // The narrowest window, and a name that leaves no room for the words.
  const long = { ...twice, tasks: [{ ...(twice.tasks[0] as TaskView), stages: [{ name: "architecture review", state: "done" as const, seconds: 3120, usual: undefined, rounds: 2 }, { name: "verify", state: "now" as const, seconds: 60, usual: undefined }] }] };
  const row = lines(long, shape("panels", 40)).find((l) => l.includes("architecture review")) as string;
  assert.match(row, /52m/);
  assert.doesNotMatch(row, /round/);
});

test("what is not known is said to be, and does not read as nothing", () => {
  const dark: Snapshot = { ...snap, cores: undefined, active: [], unknown: ["jig verify: unknown"], tasks: [{ ...task, files: undefined, tests: undefined, steps: undefined, noSteps: "not available for Codex" }] };
  for (const view of VIEWS) {
    // The cells of a row apart, then each side of the columns read downwards.
    const cells = lines(dark, shape(view, 100)).map((l) => l.split("│").map((c) => c.trim()));
    const all = [0, 1, 2].map((i) => cells.map((c) => c[i] ?? "").join(" ").replace(/ +/g, " ")).join("\n");
    for (const must of [/Nothing is running\. Last activity: unknown\./, /jig verify: unknown/, /agent steps: not available for Codex/, /files[a-z ]*: unknown/, /cores[a-z ]*: unknown/, /tests:? unknown/]) assert.match(all, must, view);
  }
});

test("a task that waits for the person says so at its stage, whatever the view", () => {
  for (const view of VIEWS) {
    const all = text({ ...snap, tasks: [{ ...task, waiting: "waiting for you" }] }, shape(view, 80));
    assert.match(all, /waiting for you/, view);
    assert.doesNotMatch(all, /of usual/, view);
  }
});

test("the screen has the footer and the buttons; one print of it has neither", () => {
  for (const view of VIEWS) {
    const screen = text(snap, shape(view, 110, 60));
    assert.ok(screen.includes(FOOTER) && /Updates every 5 s\. Closing this screen does not stop the work\./.test(FOOTER));
    assert.doesNotMatch(text(snap, shape(view, 110)), /Updates every|Quit/);
  }
});

test("a button is hit on its own place only, Quit stands at the right edge, and the view that is open is told apart with and without colour", () => {
  for (const colour of [true, false])
    for (const width of [40, 80]) {
      const looks = VIEWS.map((view) => {
        const p = picture(snap, shape(view, width, 40, { colour }));
        const rows = p.lines.map((l) => paint(l, false));
        assert.deepEqual(p.hits.map((h) => h.press), ["panels", "track", "columns", "quit"]);
        assert.equal(p.hits.at(-1)?.to, width);
        p.hits.forEach((h, i) => {
          const face = rows.slice(h.top - 1, h.bottom).map((r) => r.slice(h.from - 1, h.to)).join(" ");
          // A box of three lines where there is room for all four, else one line of words.
          assert.equal(h.bottom - h.top, width === 80 ? 2 : 0);
          assert.match(face, new RegExp(`\\b${["1 Panels", "2 Track", "3 Columns", "q Quit"][i]}\\b`));
          for (const [line, column] of [[h.top, h.from], [h.bottom, h.to]] as const) assert.equal(pressAt(p.hits, line, column), h.press);
          for (const [line, column] of [[h.top - 1, h.from], [h.bottom + 1, h.from], [h.top, h.from - 1]] as const) assert.equal(pressAt(p.hits, line, column), undefined, "beside a button is none");
        });
        return p.lines.slice((p.hits[0]?.top ?? 1) - 1).map((l) => paint(l, colour)).join("\n");
      });
      assert.equal(new Set(looks).size, VIEWS.length, "each view marks its own button");
    }
  // A low window has no room for the boxes either.
  assert.match(lines(snap, shape("track", 80, 14)).at(-1) as string, /^1 Panels {2}\[2 Track\] {2}3 Columns .* q Quit$/);
  assert.deepEqual(["1", "2", "3", "q", "Q", "x"].map(pressOf), ["panels", "track", "columns", "quit", "quit", undefined]);
});

test("the mark of the tests says what is known of them, the same in every view: passed, failed, or not known for certain", () => {
  const mark = (view: View, utf8: boolean, last: Partial<LastStep>): string => {
    const s: Snapshot = { ...snap, active: [], tasks: [{ ...task, steps: [], tests: { runs: 3, running: undefined, last: { at: ms(100), verdict: { passed: 12, failed: 0 }, run: undefined, ...last } } }] };
    const { lines: drawn } = picture(s, shape(view, 100, undefined, { utf8 }));
    // Of the tests not even the mark on the track has the accent when they are in doubt.
    if (last.run === undefined) for (const l of drawn) for (const r of l) if (r.text === "?") assert.equal(r.look, "plain", view);
    return /(\S) tests/.exec(drawn.map((l) => paint(l, false)).join("\n"))?.[1] ?? "";
  };
  for (const view of VIEWS) {
    assert.deepEqual([true, false].map((utf8) => mark(view, utf8, {})), ["?", "?"], view);
    assert.deepEqual([true, false].map((utf8) => mark(view, utf8, { run: "not finished" })), ["?", "?"], view);
    assert.deepEqual([true, false].map((utf8) => mark(view, utf8, { run: "passed" })), ["✓", "+"], view);
    assert.deepEqual([true, false].map((utf8) => mark(view, utf8, { run: "failed" })), ["✗", "!"], view);
  }
});

test("tests take no colour of their own: `test:` marks them, and only what is current has the accent", () => {
  for (const view of VIEWS)
    for (const l of picture(snap, shape(view, 100, 60, { colour: true })).lines)
      for (const r of l) if (/test: |passed/.test(r.text)) assert.equal(r.look === "now", false, r.text);
  // Every shade is the terminal theme's own: none from the table of 256 colours, none by its red, green and blue.
  assert.doesNotMatch(VIEWS.map((view) => picture(snap, shape(view, 100, 60, { colour: true })).lines.map((l) => paint(l, true)).join("")).join(""), /\u001b\[[0-9;]*[34]8;[25];/);
  assert.match(paint([{ text: "a", look: "now" }], true), /^\u001b\[1;36ma\u001b\[0m$/);
});

test("without line-drawing characters the views are plain ASCII around the words of others", () => {
  const plain: Snapshot = { ...snap, active: [], last: { seconds: 5, text: "jig status" }, tasks: [{ ...task, steps: [step(1, "a")] }] };
  for (const view of VIEWS) assert.match(text(plain, shape(view, 80, 60, { utf8: false })), /^[\n -~]*$/, view);
});

test("a length of time is short", () => {
  assert.deepEqual([0, 59, 60, 3599, 3600, 3900].map(span), ["0s", "59s", "1m", "59m", "1h00m", "1h05m"]);
});

test("a session with no task has a place of its own in every view: its name, that it has no task, its last steps", () => {
  const two: Snapshot = { ...snap, active: [{ who: "main session", task: undefined, session: beside, seconds: 8, text: "Reads", background: false, test: false, tests: undefined, more: 0 }], tasks: [], sessions: [beside, unnamed], moreSessions: 2 };
  for (const view of VIEWS) {
    const all = text(two, shape(view, 110));
    assert.match(all, /Правка шапки сайта/);
    assert.match(all, /no task/);
    assert.match(all, /reads/);
    assert.match(all, /12 passed/);
    // One the runtime has not named yet is told by when it began.
    assert.match(all, /session \d\d:\d\d/);
    assert.match(all, /waiting for you/);
    assert.equal(all.match(/and 2 more sessions/g)?.length, 1, view);
    assert.doesNotMatch(all, /No task is in progress/);
    // Of several, each row of NOW says whose it is, in no more columns than tell it from another.
    assert.match(all, /Правка шапки сайта …: Reads/);
    assert.doesNotMatch(text({ ...two, sessions: [beside], moreSessions: 0 }, shape(view, 110)), /…: Reads/);
  }
});

test("in a low window the steps of sessions give way with those of the tasks; NOW and the buttons stay", () => {
  const s: Snapshot = { ...snap, sessions: [{ ...beside, steps: task.steps ?? [] }] };
  for (const view of VIEWS)
    for (const height of [14, 20, 30, 45]) {
      const l = lines(s, shape(view, 80, height));
      assert.ok(l.length <= height, `${view} ${height}: ${l.length}`);
      assert.match(l.join("\n"), /118 passed, 2 failed/);
      assert.match(l.at(-1) as string + (l.at(-2) ?? ""), /Quit/);
    }
});

test("a task nobody started yet says so in the place of its files, in every view", () => {
  for (const view of VIEWS) {
    const all = text({ ...snap, tasks: [{ ...task, started: false, files: undefined }] }, shape(view, 110));
    assert.match(all, /not started/);
    assert.doesNotMatch(all, /files( changed)?: unknown/);
  }
});
