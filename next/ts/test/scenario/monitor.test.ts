// `jig monitor` through the whole CLI (convention-test-layers, layer 3): its arguments and refusals, one print where there is no
// terminal, the screen where there is one. What it gathers is test/monitor-collect.test.ts, what it draws test/monitor-screen.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../../src/cli/run.ts";
import type { Screen, ScreenEvent } from "../../src/core/os/terminal.ts";
import { packageRoot, tmpDir } from "../helpers.ts";
import { PINNED_NOW, commitAll, execWith, git, repoOnce, writeFile } from "../kit.ts";
import { configDir, iso, touch, writeMain } from "../metrics-helpers.ts";
import { back, bash, told } from "../monitor-helpers.ts";
import { jig } from "../task-helpers.ts";

const project = repoOnce("scenario-monitor", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\nclaude-config/\n");
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: active\nbranch: main\nautopilot: on\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/autopilot", `${iso(0)}\tstart\tattended\n${iso(0)}\tstage\timplement\n`);
  return dir;
});

/** The project with a session that did twelve steps for the task. */
function watched(t: { after(fn: () => void): void }): { dir: string; env: Record<string, string> } {
  const dir = project(t);
  writeFile(dir, ".ai/runtime/taken/T-1/sess-1", `checkout: ${dir}\ncommand: task start T-1\n`);
  touch(path.join(dir, ".ai/runtime/taken/T-1/sess-1"), 100);
  const tr = configDir(dir);
  const steps = Array.from({ length: 12 }, (_, i) => [bash(i * 10 + 1, `b${i}`, i === 0 ? "jig task autopilot T-1 stage implement" : "make", `Does step ${i + 1}`), back(i * 10 + 5, `b${i}`)]).flat();
  writeMain(tr, [told(0, "Go"), ...steps]);
  return { dir, env: { CLAUDE_CONFIG_DIR: tr.config } };
}

test("with no terminal it prints once, as many steps as asked for, and leaves no record; what it cannot do it refuses", async (t) => {
  const { dir, env } = watched(t);
  const shown = async (...args: string[]): Promise<{ out: string; steps: number }> => {
    const r = await jig(dir, ["monitor", ...args], { env });
    assert.deepEqual([r.code, r.err], [0, ""], r.out);
    return { out: r.out, steps: r.out.match(/\d\d:\d\d {2}Does step/g)?.length ?? 0 };
  };
  const plain = await shown();
  assert.equal(plain.steps, 10);
  assert.match(plain.out, /^\+- NOW -.*\n\| \* agent +3m +T-1 +\|\n\| +1m +thinking after: Does step 12/);
  assert.doesNotMatch(plain.out, /\u001b|Updates every|Quit/);
  assert.equal((await shown("T-1", "--steps", "12", "--view", "track")).steps, 12);
  // The setting is the default, the option wins over it, and one that is no number of steps, or too great a one, is as if it were not set.
  writeFile(dir, ".ai/config.local.yaml", "monitor.steps: 3\n");
  assert.equal((await shown()).steps, 3);
  assert.equal((await shown("--steps", "4")).steps, 4);
  writeFile(dir, ".ai/config.local.yaml", "monitor.steps: 51\n");
  assert.equal((await shown()).steps, 10);
  assert.equal(fs.existsSync(path.join(dir, ".ai/runtime/checkout")), false, "a command that only looks is not what happens in this checkout");
  assert.match(fs.readFileSync(path.join(dir, ".ai/runtime/taken/T-1/sess-1"), "utf8"), /command: task start T-1/);

  for (const [args, why] of [
    [["T-9"], /T-9/],
    [["--steps", "0"], /monitor: --steps must be a whole number from 1 to 50, got: 0/],
    [["--steps", "51"], /monitor: --steps must be a whole number from 1 to 50, got: 51/],
    [["--steps"], /monitor: --steps requires a value/],
    [["--view", "rows"], /monitor: unknown view: rows \(expected panels\|track\|columns\)/],
    [["--fast"], /monitor: unknown option: --fast/],
    [["T-1", "T-2"], /monitor: unexpected argument: T-2/],
  ] as const) {
    const r = await jig(dir, ["monitor", ...args], { env });
    assert.deepEqual([r.code, r.out], [1, ""], args.join(" "));
    assert.match(r.err, /^jig: error: /);
    assert.match(r.err, why);
  }
});

test("on a terminal keys and clicks change the view, and however it ends the terminal is given back", async (t) => {
  const { dir, env } = watched(t);
  const watch = async (events: Array<ScreenEvent | Error | "click Track">, ...args: string[]): Promise<{ code: number; frames: string[]; closed: number; out: string; err: string }> => {
    const seen = { frames: [] as string[], closed: 0, out: "", err: "" };
    const screen: Screen = {
      size: () => ({ columns: 100, rows: 50 }),
      draw: (lines) => void seen.frames.push(lines.join("\n")),
      wait: () => {
        const e = events.shift();
        if (e === "click Track") {
          const rows = (seen.frames.at(-1) as string).split("\n");
          const line = rows.findLastIndex((r) => r.includes("Track"));
          return Promise.resolve({ kind: "click", line: line + 1, column: (rows[line] as string).indexOf("Track") + 1 });
        }
        if (e === undefined || e instanceof Error) return Promise.reject(e ?? new Error("the screen was not closed"));
        return Promise.resolve(e);
      },
      close: () => void seen.closed++,
    };
    const code = await run({
      argv: ["monitor", ...args],
      env: { HOME: dir, JIG_NOW: PINNED_NOW, TERM: "xterm", NO_COLOR: "1", LANG: "en_US.UTF-8", ...env },
      cwd: dir,
      entryDir: path.join(packageRoot, "src", "cli"),
      exec: execWith(dir, undefined),
      io: { out: (x) => (seen.out += x), err: (x) => (seen.err += x) },
      stdin: () => Promise.resolve(""),
      stdoutTerminal: true,
      screen: () => screen,
    });
    return { code, ...seen };
  };
  const key = (k: string): ScreenEvent => ({ kind: "key", key: k });
  const views = (frames: string[]): string[] => frames.map((f) => (f.includes("╭─ NOW") ? "panels" : f.includes("┬") ? "columns" : "track"));

  const r = await watch(["click Track", key("3"), key("x"), key("1"), { kind: "resize" }, { kind: "click", line: 1, column: 1 }, key("q")]);
  assert.deepEqual([r.code, r.closed > 0, r.out, r.err], [0, true, "", ""]);
  assert.deepEqual(views(r.frames), ["panels", "track", "columns", "columns", "panels", "panels", "panels"]);
  assert.match(r.frames[0] as string, /Updates every 5 s\. Closing this screen does not stop the work\./);

  const stopped = await watch([key("\u0003")], "--view", "columns");
  assert.deepEqual([stopped.code, stopped.closed > 0, views(stopped.frames)], [0, true, ["columns"]]);
  const failed = await watch([new Error("the terminal is gone")]);
  assert.deepEqual([failed.code, failed.closed > 0], [1, true]);
  assert.match(failed.err, /^jig: error: the terminal is gone/);
});
