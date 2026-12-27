// The three views of `jig monitor` over one snapshot (src/core/monitor/screen.ts, cells.ts): what is said, what gives way in a
// narrow or a low window, and that every line is exactly as wide as it should be.

import assert from "node:assert/strict";
import { test } from "node:test";
import { charWidth, fit, lineWidth, paint, widthOf } from "../src/core/monitor/cells.ts";
import { FOOTER, VIEWS, picture, pressAt, pressOf, span } from "../src/core/monitor/screen.ts";
import type { Shape, View } from "../src/core/monitor/screen.ts";
import type { Active, LastStep, Operation, SessionView, Snapshot, TaskView } from "../src/core/monitor/snapshot.ts";
import { T0, ms } from "./monitor-helpers.ts";

const step = (at: number, text: string, more: Partial<LastStep> = {}): LastStep => ({ at: ms(at), who: "", text, test: false, seconds: 5, verdict: undefined, ...more });
const LONG = "Проверяю раскладку на 測試 и 🚀 в узкой боковой панели терминала";

const doing = (seconds: number, text: string, background = 0, more = 0): Operation => ({ text, seconds, more, background });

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
  tests: { runs: 3, whole: 0, seconds: 2280, running: undefined, last: { at: ms(100), verdict: { passed: 118, failed: 2 } } },
  waiting: "",
  steps: [...Array.from({ length: 9 }, (_, i) => step(i * 60, `step ${i + 1}`)), step(600, LONG, { test: true, seconds: 40, verdict: { passed: 118, failed: 2 } })],
  noSteps: "",
};
const snap: Snapshot = {
  at: T0 + 700,
  cores: { busy: 2.14, of: 8 },
  active: [
    { who: "jig verify", mark: "runs", task: "T-1", seconds: 95, what: "", tests: { passed: 118, failed: 2, files: 222 } },
    { who: "agent", mark: "runs", task: "T-1", seconds: 1380, what: "Staging flow", operation: doing(41, `thinking after: ${LONG}`), tests: undefined },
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
            for (const l of picture(s, shape(view, width, height, { utf8 })).lines) if (lineWidth(l) !== width) assert.fail(`${view} ${width}x${height}: ${lineWidth(l)}: ${paint(l, false)}`);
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

/** One who works, for the task `task`. */
const at = (who: Active["who"], task: string | undefined, seconds: number, what: string, operation?: Operation, more: Partial<Active> = {}): Active => ({ who, mark: "runs", task, seconds, what, operation, tests: undefined, ...more });

test("everybody at work has two lines in every view: who, for how long in all and what they are known by, and under it the last thing they do with its own time under the other", () => {
  const helper = at("helper", "T-1", 1380, "The monitor, part 1", doing(120, `in background: test: ${LONG}`, 1, 2));
  const s: Snapshot = { ...snap, active: [at("agent", "T-1", 720, "Staging flow", doing(41, "thinking after: Reads the plan"), { session: { title: "Fixes of the form", began: ms(0) } }), helper, at("reviewer", "T-1", 360, "", doing(9, "reads owner.ts")), at("command", "T-1", 2880, "left by a helper that has finished: Waits", undefined, { mark: "left" })] };
  for (const view of VIEWS)
    for (const width of [80, 118]) {
      const all = lines(s, shape(view, width));
      const from = all.findIndex((l) => l.includes("Staging flow"));
      // The columns' right side alone.
      const now = all.slice(from, from + 6).map((l) => (view === "columns" ? (l.split("│")[2] ?? "") : l.replace(/^│/, "").replace(/│$/, "")).trimEnd());
      const say = `${view} ${width}:\n${now.join("\n")}`;
      const [first, second, third, fourth, fifth, sixth] = now as [string, string, string, string, string, string];
      // Where there is no room to tell the session, it is left out whole.
      assert.match(first, view === "columns" && width === 80 ? /[●▌] agent +12m +Staging flow$/ : /[●▌] agent +12m +Staging flow   session: Fixes of the form$/, say);
      assert.match(second, /^ *▌? +41s +thinking after: Reads/, say);
      assert.equal(first.indexOf("12m"), second.indexOf("41s"), say);
      assert.match(third, /[●▌] helper +23m +The monitor, part 1$/, say);
      assert.match(fourth, /^ *▌? +2m +in background: .*… {2}\+(?:3 more|2 more, \+1 in background)$/, say);
      assert.equal(third.indexOf("The monitor"), fourth.indexOf("in background"), say);
      // One known by nothing has one line, and so has a command that was left behind.
      assert.match(fifth, /[●▌] reviewer +9s +reads owner\.ts$/, say);
      assert.match(sixth, /! command +48m +left by a helper that has/, say);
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
  const low = Array.from({ length: 48 }, (_, i) => heads(snap, 60 - i).filter((l) => l !== "runs").join());
  // Where the stages that are not current had to go too, NOW stays as long as it fits.
  const three: Snapshot = { ...snap, tasks: ["T-1", "T-2", "T-3"].map((id) => ({ ...task, id })) };
  assert.deepEqual([heads(three, 40)[0], heads(snap, 16)[0], heads(snap, 12)[0]], ["NOW", "NOW", "NOW"]);
  assert.deepEqual([...new Set(low)], [...Array.from({ length: 9 }, (_, i) => `NOW,LAST ${10 - i} STEPS`), "NOW,LAST STEP", "NOW"]);
});

test("in a low window the last steps go first, one by one; what happens now and the buttons stay, and the task is named", () => {
  for (const view of VIEWS) {
    for (let height = 60; height >= 12; height--) {
      const seen = lines(snap, shape(view, 80, height));
      assert.ok(seen.length <= height, `${view} ${height}: ${seen.length} lines`);
      const steps = seen.filter((l) => /\d\d:\d\d {2}(step|test: Пров)/.test(l)).length;
      if (height === 60) assert.equal(steps, 10);
      const all = seen.join("\n");
      for (const must of [/118 passed, 2 failed/, /thinking after/, /implement|code|and 1 more task: T-1/, /Quit/]) assert.match(all, must, `${view} ${height}`);
    }
    // The newest step is the last one to go.
    const few = Array.from({ length: 40 }, (_, i) => lines(snap, shape(view, 80, 12 + i))).find((l) => l.some((x) => /\d\d:\d\d {2}(step|test: Пров)/.test(x)));
    assert.ok(few?.some((l) => l.includes("test: Пров")), view);
  }
});

test("the current stage is measured against its usual length, and only when that is known", () => {
  // In the form the stages ahead have it; it goes first where there is no room.
  assert.match(text(snap, shape("panels", 80)), /▶ implement +11m of ~17m /);
  // The track names the stages as the panels do, and under the tests stands their whole time as under a stage.
  assert.match(text(snap, shape("track", 80)), /^analyze +implement +tests +review +verify *\n7m +11m of ~17m +38m +~15m *$/m);
  assert.match(text(snap, shape("track", 47)), /^7m +11m +38m/m);
  assert.match(text(snap, shape("columns", 80)), /▶ implement 11m of ~17m │/);
  assert.match(text({ ...snap, tasks: [{ ...task, stages: [{ name: "architecture review", state: "now", seconds: 660, usual: 1020 }] }] }, shape("columns", 80)), /▶ architecture rev… 11m │/);
  const unmeasured = { ...task, stages: [{ name: "implement", state: "now" as const, seconds: 660, usual: undefined }] };
  for (const view of VIEWS) {
    assert.doesNotMatch(text({ ...snap, tasks: [unmeasured] }, shape(view, 80)), /~/);
    assert.match(text({ ...snap, tasks: [unmeasured] }, shape(view, 80)), /11m/);
  }
});

test("a stage gone through more than once says in how many rounds, and in a narrow window the time stays", () => {
  const twice: Snapshot = { ...snap, tasks: [{ ...task, stages: [{ name: "analyze", state: "done", seconds: 420, usual: 300 }, { name: "implement", state: "done", seconds: 3120, usual: 1020, rounds: 2 }, { name: "verify", state: "now", seconds: 60, usual: undefined }] }] };
  assert.match(text(twice, shape("panels", 80)), /✓ implement +52m +in 2 rounds, 26 files changed +│/);
  assert.match(text(twice, shape("track", 80)), /implement: 52m, in 2 rounds/);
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
    for (const must of [/Agent steps are not available for Codex\. Last activity: unknown\./, /jig verify: unknown/, /agent steps: not available for Codex/, /files[a-z ]*: unknown/, /cores[a-z ]*: unknown/, /tests:? unknown/]) assert.match(all, must, view);
  }
});

test("a task that waits for the person says so at its stage, whatever the view", () => {
  for (const view of VIEWS) {
    const all = text({ ...snap, tasks: [{ ...task, waiting: "waiting for you" }] }, shape(view, 80));
    assert.match(all, /waiting for you/, view);
    assert.doesNotMatch(all, /11m of/, view);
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
    const s: Snapshot = { ...snap, active: [], tasks: [{ ...task, steps: [], tests: { runs: 3, whole: 0, seconds: 2280, running: undefined, last: { at: ms(100), verdict: { passed: 12, failed: 0 }, run: undefined, ...last } } }] };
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
  assert.deepEqual([0, 59, 60, 3599, 3600, 3900].map(span), ["0s", "59s", "1m", "59m", "1h 00m", "1h 05m"]);
});

test("a session with no task has a place of its own in every view: its name, that it has no task, its last steps", () => {
  const two: Snapshot = { ...snap, active: [at("main session", undefined, 8, beside.title, doing(3, "Reads"), { session: beside }), at("helper", undefined, 5, "Asks around", doing(4, "Looks"), { session: beside }), at("main session", undefined, 9, "", doing(2, "Writes"), { session: unnamed })], tasks: [], sessions: [beside, unnamed], moreSessions: 2 };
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
    assert.match(all, /helper +5s +Правка шапки сайта …: Asks around/);
    assert.match(all, /main +8s +Правка шапки сайта с/);
    assert.match(all, /main +2s +session \d\d:\d\d: Writes/);
    assert.doesNotMatch(text({ ...two, sessions: [beside], moreSessions: 0 }, shape(view, 110)), /…: Asks around/);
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

test("what is said beside the times starts in one column and is dropped first where the window is narrow: of the files the last one, then their number", () => {
  const s: Snapshot = { ...snap, tasks: [{ ...task, lastFile: { name: "collect.ts", seconds: 20 }, tests: { runs: 15, whole: 0, seconds: 2280, running: { seconds: 1, verdict: undefined }, last: { at: ms(100), verdict: { passed: 60, failed: 27 } } } }] };
  const rows = (width: number): string[] => lines(s, shape("panels", width)).filter((l) => /^│ \S (?:implement|tests|review)/.test(l)).map((l) => l.slice(2, -1).trimEnd());
  assert.deepEqual(rows(80), ["▶ implement    11m of ~17m   26 files, last file change: collect.ts, 20s ago", "▶ tests        38m           this run 1s, previous run: 60 passed, 27 failed", "○ review       ~15m"]);
  assert.deepEqual(rows(64).slice(0, 2), ["▶ implement    11m of ~17m   26 files changed", "▶ tests        38m           this run 1s   development 15"]);
  // Of the numbers of runs the one of the checks of the whole task stays longest.
  const row = (width: number): string => lines({ ...s, tasks: s.tasks.map((t) => ({ ...t, tests: { ...(t.tests as NonNullable<typeof t.tests>), whole: 8 } })) }, shape("panels", width)).find((l) => l.includes("▶ tests")) ?? "";
  assert.match(row(120), /27 failed {3}jig verify 8 · development 7 /);
  assert.match(row(98), /27 failed {3}jig verify 8 +│/);
  // The whole time stays in the narrowest window, and what came of the tests beside it.
  assert.equal(rows(34)[1], "▶ tests 38m  this run 1s");
  assert.deepEqual(rows(44)[0], "▶ implement    11m of ~17m");
  for (const width of [30, 34, 38]) assert.doesNotMatch(text(s, shape("panels", width)), /analyze .*…/, "no mark that something was cut after nothing");
  // They are written in the review while it mends what it found.
  const mends: Snapshot = { ...s, tasks: [{ ...(s.tasks[0] as TaskView), repairs: 1, stages: [{ name: "implement", state: "done", seconds: 60, usual: undefined }, { name: "review", state: "now", seconds: 660, usual: 1020, mending: true }] }] };
  const all = text(mends, shape("panels", 118));
  assert.match(all, /▶ review +11m +fixes what it found, repair 1, at most 2, 26 files, last file change: collect\.ts, 20s ago/);
  assert.match(all, /✓ implement +1m +│/);
});

test("in a low window a task at work and every row of NOW outlast what stands still, and what has no room is counted and named", () => {
  const still = (id: string): TaskView => ({ ...task, id, idle: { seconds: 4000, silent: false } });
  // As it was on 2026-12-25: one of four tasks at work.
  const four: Snapshot = { ...snap, active: [...snap.active, at("helper", "T-1", 300, "Asks around", doing(7, "Searches"))], tasks: [{ ...task, atWork: true }, still("fix-login"), still("price-list"), still("staging")] };
  for (const view of VIEWS)
    for (const [width, height] of [[80, 24], [118, 40]] as const) {
      const all = lines(four, shape(view, width, height));
      const say = `${view} ${width}x${height}:\n${all.join("\n")}`;
      assert.ok(all.length <= height, say);
      for (const must of ["Staging flow", "thinking after", "Asks around", "Searches", "118 passed"]) assert.ok(all.some((l) => l.includes(must)), `${must}: ${say}`);
      const drawn = ["T-1", "fix-login", "price-list", "staging"].filter((id) => all.some((l) => new RegExp(`^(?:╭─ |│ )?${id} `).test(l) && !/more/.test(l)));
      const hidden = /^and ([0-9]) more tasks?: (.*?) *$/m.exec(all.join("\n"));
      assert.deepEqual([...drawn, ...(hidden?.[2]?.split(", ") ?? [])], ["T-1", "fix-login", "price-list", "staging"], say);
      if (hidden !== null) assert.equal(Number(hidden[1]), 4 - drawn.length, say);
    }
  // A session whose steps have no room is counted, unless a row of NOW is of it.
  for (const view of VIEWS) {
    const all = text({ ...four, sessions: [beside] }, shape(view, 80, 24));
    assert.match(all, /and 1 more session /, view);
    assert.doesNotMatch(text({ ...four, active: [at("main session", undefined, 8, beside.title, doing(3, "Reads"), { session: beside })], sessions: [beside], tasks: [] }, shape(view, 80, 12)), /more session/, view);
  }
  // Ten at work in a window that holds a few: the last line counts the others.
  const many: Snapshot = { ...snap, active: Array.from({ length: 10 }, (_, i) => at("helper", "T-1", 60, `Part ${i}`, doing(5, `reads ${i}.ts`))) };
  for (const view of VIEWS)
    for (const height of [10, 14, 30]) {
      const all = lines(many, shape(view, 80, height));
      const seen = all.filter((l) => /reads [0-9]\.ts/.test(l)).length;
      const more = Number(/and ([0-9]+) more running/.exec(all.join("\n"))?.[1] ?? 0);
      assert.equal(seen + more, 10, `${view} ${height}:\n${all.join("\n")}`);
      assert.ok(seen > 0, view);
    }
});

test("a stage says why it stands, what came of its check and that its document is there, and the tests what is known of them, in every view", () => {
  const stages = (...more: ReadonlyArray<Partial<TaskView["stages"][number]> & { readonly name: string }>): TaskView["stages"] => more.map((m) => ({ state: "done", seconds: undefined, usual: 1020, ...m }));
  const now = { name: "implement", state: "now", seconds: 720 } as const;
  const said = (more: Partial<TaskView>, utf8 = true): string[] => VIEWS.map((view) => {
    // The columns read each side downwards: what has no room beside a name goes on under it.
    const cells = lines({ ...snap, active: [], tasks: [{ ...task, tests: { runs: 0, whole: 0, seconds: 2280, running: undefined, last: undefined }, ...more }] }, shape(view, 118, undefined, { utf8 })).map((l) => (view === "columns" ? (l.split(utf8 ? "│" : "|")[1] ?? "") : l));
    return cells.join(" ").replace(/[ │|]+/g, " ");
  });
  const all = (more: Partial<TaskView>, words: RegExp, utf8 = true): void => said(more, utf8).forEach((x, i) => assert.match(x, words, VIEWS[i]));
  all({ stages: stages(now), idle: { seconds: 4560, silent: false } }, /‖ implement.* nobody at work for 1h 16m/);
  all({ stages: stages(now), idle: { seconds: 4560, silent: false } }, /= implement.* nobody at work for 1h 16m/, false);
  all({ stages: stages(now), idle: { seconds: 660, silent: true } }, /‖ implement.* no agent step for 11m/);
  all({ stages: stages(now), waiting: "paused" }, /‖ implement.* paused/);
  all({ stages: stages({ ...now, name: "review" }), waiting: "stopped, waiting for you" }, /‖ review.* stopped, waiting for you/);
  all({ stages: stages({ ...now, name: "review", mending: true }), repairs: 1 }, /▶ review.* fixes what it found, repair 1, at most 2/);
  all({ stages: stages({ ...now, name: "review", rounds: 2, round: 2 }), repairs: 1 }, /12m .*round 2: 2s of ~17m, after repair 1, at most 2/);
  all({ stages: stages({ name: "review", state: "done", seconds: 720, rounds: 2 }), repairs: 1 }, /12m.* in 2 rounds, 1 repair(?! round)/);
  all({ stages: stages({ ...now, seconds: 3720, rounds: 2, round: 540 }) }, /1h 02m.* round 2: 9m of ~17m/);
  all({ stages: stages(now), idle: "unknown" }, /\? implement.* not known whether anybody works/);
  all({ stages: stages({ name: "plan", written: true }) }, /✓ plan:? written/);
  // A review is worked on by a reviewer: with none it stands, with the time of those that were there, if any.
  all({ stages: stages({ ...now, name: "review", seconds: undefined, away: { finished: false } }), atWork: true }, /‖ review:? no reviewer yet/);
  all({ stages: stages({ ...now, name: "review", away: { finished: true } }), atWork: true }, /‖ review.* 12m.* reviewers finished/);
  all({ stages: stages({ ...now, name: "review", away: { silent: 660, finished: true } }), atWork: true }, /‖ review.* no agent step for 11m/);
  const check = (result: "runs" | "waits" | "passed" | "failed"): Partial<TaskView> => ({ stages: stages({ name: "verify", state: "now", check: { result, at: ms(600), seconds: 480 } }) });
  all(check("runs"), /[▶◉] verify.* 8m.* running/);
  all(check("waits"), /[▶◉] verify:? waits its turn/);
  all(check("passed"), /✓ verify.* passed at \d\d:10/);
  all({ stages: stages({ name: "verify", state: "now", check: { result: "not finished", at: ms(600), seconds: 480 } }) }, /\? verify.* stopped before it finished, \d\d:10/);
  all(check("failed"), /✗ verify.* failed at \d\d:10/);
  const tests = (more: Partial<NonNullable<TaskView["tests"]>>): Partial<TaskView> => ({ stages: stages(now), tests: { runs: 3, whole: 0, seconds: 2280, running: undefined, last: undefined, ...more } });
  const green = { at: ms(60), verdict: { passed: 12, failed: 0 }, run: "passed" as const };
  all(tests({ running: { seconds: 180, verdict: { passed: 412, failed: 1 } } }), /▶ tests:? 38m,? this run 3m: 412 passed, 1 failed/);
  all(tests({ running: { seconds: 180, verdict: undefined }, last: green }), /▶ tests:? 38m,? this run 3m, previous run: 12 passed/);
  assert.match(lines({ ...snap, tasks: [{ ...task, ...tests({ running: { seconds: 180, verdict: undefined } }) }] }, shape("track", 118)).join("\n"), /^implement +tests .*\n.* {2}38m /m);
  // "Passed" is a tick, also with files changed since; a question mark says what is not known.
  all(tests({ last: green }), /✓ tests.*12 passed at \d\d:01.* development 3/);
  all(tests({ last: green, runs: 135, whole: 8 }), /✓ tests.*12 passed at \d\d:01.* jig verify 8(,| ·)? development 127/);
  all(tests({ last: green, whole: 3 }), /✓ tests.*12 passed at \d\d:01.* jig verify 3(?!.*development)/);
  all(tests({ last: green, runs: 1, whole: 1 }), /✓ tests(?!.*jig verify 1)/);
  all(tests({ last: green, changed: "since" }), /✓ tests.*12 passed at \d\d:01, files changed since/);
  all(tests({ last: { ...green, run: undefined } }), /\? tests.*12 passed at \d\d:01, failures not shown/);
  all(tests({ last: { ...green, run: "not finished" } }), /\? tests.*12 passed at \d\d:01, stopped before it finished/);
  // In a narrow window the result that is known outlasts the time of the run that printed none.
  const narrow = (width: number, failed: number): string => lines({ ...snap, tasks: [{ ...task, ...tests({ last: { at: ms(120), verdict: undefined }, before: { ...green, verdict: { passed: 159, failed } } }) }] }, shape("panels", width)).find((l) => l.includes("tests   ")) ?? "";
  assert.match(narrow(86, 0), /tests +38m +printed no result at \d\d:02, previous run: 159 passed /);
  assert.match(narrow(80, 27), /tests +38m +no result, previous run: 159 passed, 27 failed /);
  assert.match(narrow(64, 0), /tests +38m +printed no result at \d\d:02 /);
  all(tests({ last: { at: ms(120), verdict: undefined }, before: green }), /\? tests.*printed no result at \d\d:02, previous run: 12 passed/);
});

test("a check in the background stands in the last steps when it was sent there, when a test failed first and when it ended", () => {
  const s: Snapshot = { ...snap, active: [], tasks: [{ ...task, steps: [step(60, "Runs the checks", { test: true, seconds: undefined, event: "sent" }), step(120, "a run stops at its limit", { seconds: undefined, event: "failure" }), step(540, "Runs the checks", { test: true, seconds: 480, verdict: { passed: 739, failed: 2 }, event: "ended" })] }] };
  for (const view of VIEWS) {
    const all = text(s, shape(view, 118));
    assert.match(all, /\d\d:01 {2}test: Runs the checks in background/, view);
    assert.match(all, /\d\d:02 {2}first failed test: a run stops at its limit/, view);
    assert.match(all, /\d\d:09 {2}ended: Runs the checks .*8m {2}739 passed, 2 failed/, view);
  }
});

test("a moment is told by its time alone for a day, midnight between or not, and an older one with its date; the steps begin in one column", () => {
  const midnight = new Date(T0 * 1000).setHours(24, 0, 0, 0) / 1000;
  const [now, HOUR] = [midnight + 60 - T0, 3600];
  // A task of three days, looked at just past midnight.
  const steps = [step(now - 49 * HOUR, "Asks around"), step(now - 25 * HOUR, "Writes the plan"), step(now - 240, "Reads the plan"), step(now - 60, "Builds it")];
  const day = (ago: number): string => {
    const d = new Date((midnight + 60 - ago * HOUR) * 1000);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  };
  for (const view of VIEWS)
    for (const width of [118, 80]) {
      const drawn = (some: readonly LastStep[], ran: number): string[] =>
        lines({ ...snap, at: T0 + now, active: [], tasks: [{ ...task, steps: some, tests: { runs: 2, whole: 0, seconds: 2280, running: undefined, last: { at: ms(ran), verdict: { passed: 12, failed: 0 }, run: "passed" } } }] }, shape(view, width));
      const say = `${view} ${width}`;
      const fresh = drawn(steps.slice(2), now - 240).join("\n");
      assert.match(fresh, /(?:^|│ )23:57 {2}Reads the plan/m, say);
      assert.match(fresh, /(?:^|│ )00:00 {2}Builds it/m, say);
      if (view !== "track") assert.match(fresh, /12 passed at 23:57/, say);
      const old = drawn(steps, now - 25 * HOUR);
      const all = old.join("\n");
      // The year goes where the line is short.
      const said = (ago: number): string => (width === 118 ? day(ago) : day(ago).slice(5));
      for (const [ago, what] of [[49, "Asks around"], [25, "Writes the plan"]] as const) assert.match(all, new RegExp(`(?:^|│ )${said(ago)} 23:01 {2}${what}`, "m"), say);
      if (view === "panels") assert.match(all, new RegExp(`12 passed at ${day(25)} 23:01`), say);
      const columns = ["Asks around", "Writes the plan", "Reads the plan", "Builds it"].map((x) => old.find((l) => l.includes(x))?.indexOf(x));
      assert.equal(new Set(columns).size, 1, `${say}: ${columns}`);
    }
});
