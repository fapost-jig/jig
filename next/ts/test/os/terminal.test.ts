// A screen of its own on a terminal (src/core/os/terminal.ts): what it writes, what it hears, and that it gives the terminal back.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { openScreen, readKeys } from "../../src/core/os/terminal.ts";
import type { Screen } from "../../src/core/os/terminal.ts";

class FakeOutput extends EventEmitter {
  columns = 80;
  rows = 24;
  written = "";
  write(text: string): void {
    this.written += text;
  }
}
class FakeInput extends EventEmitter {
  raw: boolean[] = [];
  reading = false;
  setRawMode(on: boolean): void {
    this.raw.push(on);
  }
  resume(): void {
    this.reading = true;
  }
  pause(): void {
    this.reading = false;
  }
}

function opened(input: FakeInput | undefined = new FakeInput()): { screen: Screen; output: FakeOutput; input: FakeInput | undefined } {
  const output = new FakeOutput();
  return { screen: openScreen({ output, input }), output, input };
}

/** The private modes of a terminal that are on after `text`, by their numbers. */
function modes(text: string): string[] {
  const on = new Set<string>(["25"]);
  for (const m of text.matchAll(/\u001b\[\?(\d+)([hl])/g)) {
    if (m[2] === "h") on.add(m[1] as string);
    else on.delete(m[1] as string);
  }
  return [...on].sort();
}

test("the screen takes the other buffer and the mouse, and closing gives back both, the cursor and the keys, once", () => {
  const { screen, output, input } = opened();
  assert.deepEqual(modes(output.written), ["1000", "1006", "1049"]);
  assert.deepEqual(input?.raw, [true]);
  screen.close();
  assert.deepEqual(modes(output.written), ["25"]);
  assert.deepEqual([input?.raw, input?.reading, input?.listenerCount("data"), output.listenerCount("resize")], [[true, false], false, 0, 0]);
  const all = output.written;
  screen.close();
  screen.draw(["late"]);
  assert.equal(output.written, all, "nothing is written to a terminal that was given back");
});

test("without a terminal to read from there are no keys and no mouse", () => {
  const output = new FakeOutput();
  const screen = openScreen({ output, input: undefined });
  assert.deepEqual(modes(output.written), ["1049"]);
  screen.close();
  assert.deepEqual(modes(output.written), ["25"]);
});

test("a frame is one write over the last one, and the window is emptied only after a new size", async () => {
  const { screen, output } = opened();
  output.written = "";
  screen.draw(["a", "b"]);
  assert.equal(output.written, "\u001b[Ha\u001b[K\r\nb\u001b[K\u001b[J");
  output.columns = 40;
  output.emit("resize");
  assert.deepEqual(await screen.wait(60), { kind: "resize" });
  assert.equal(screen.size().columns, 40);
  output.written = "";
  screen.draw(["a"]);
  assert.ok(output.written.startsWith("\u001b[2J"));
  screen.close();
});

test("a wait ends with its time, or at once with a key; keys pressed meanwhile are kept in order", async () => {
  const { screen, input } = opened();
  assert.deepEqual(await screen.wait(0), { kind: "time" });
  const waiting = screen.wait(60);
  input?.emit("data", Buffer.from("2q"));
  assert.deepEqual(await waiting, { kind: "key", key: "2" });
  assert.deepEqual(await screen.wait(60), { kind: "key", key: "q" });
  screen.close();
});

test("a click is the release of the left button; its press, the wheel, arrows and function keys are nothing", () => {
  assert.deepEqual(readKeys("\u001b[<0;1;1M\u001b[<0;12;30m\u001b[<64;1;1M\u001b[<2;1;1M\u001b[A\u001bOP\u001b[15~q").events, [
    { kind: "click", line: 30, column: 12 },
    { kind: "key", key: "q" },
  ]);
  // The old form of a report ends in three bytes that would read as keys.
  assert.deepEqual(readKeys("\u001b[M q3").events, []);
});

test("a screen that closes on a click has read all the mouse sent of it: a press alone does nothing", async () => {
  const { screen, input } = opened();
  input?.emit("data", "\u001b[<0;86;35M");
  assert.deepEqual(await screen.wait(0), { kind: "time" });
  input?.emit("data", "\u001b[<0;86;35m");
  assert.deepEqual(await screen.wait(60), { kind: "click", line: 35, column: 86 });
  screen.close();
});

test("a sequence that came in two pieces is read as one", () => {
  const first = readKeys("1\u001b[<0;1");
  assert.deepEqual(first, { events: [{ kind: "key", key: "1" }], rest: "\u001b[<0;1" });
  assert.deepEqual(readKeys(`${first.rest}2;3m`), { events: [{ kind: "click", line: 3, column: 12 }], rest: "" });
});
