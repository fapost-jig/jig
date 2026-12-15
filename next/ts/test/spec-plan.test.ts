// The stages of `jig spec plan` (core/spec/plan.ts) pinned to the bash they were copied from: _spec_plan_parse,
// _spec_plan_decide and _spec_plan_text of the baseline's scripts/lib/spec.sh, byte for byte and in the C locale; and
// the pieces of `done`, `link` and `close` that rewrite text.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { awkNum, lowerAscii } from "../src/core/spec/awk.ts";
import { leftovers } from "../src/core/spec/close.ts";
import { checkItems } from "../src/core/spec/done.ts";
import { insertLink, phasesNaming } from "../src/core/spec/link.ts";
import { planDecide, planParse, planText } from "../src/core/spec/plan.ts";
import { awkLines } from "../src/core/spec/roadmap.ts";
import { bashLib, tmpDir } from "./helpers.ts";

const bytes = (s: string): string => Buffer.from(s, "utf8").toString("latin1");

const ROADMAP = [
  "# Roadmap — Plan",
  "",
  "## Phase 1 — First",
  "",
  "- [x] `T-done` — Shipped thing — already merged",
  "- [ ] `T-a` — Alpha work — goal",
  "- [ ] Beta work — not filed yet (after: `T-a` — needs it)",
  "- [ ] fog: Gamma area — unclear",
  "- [ ] <placeholder>",
  "- [ ] `.dot` — dot-led id is no task id",
  "",
  "## Phase 02 -- Second",
  "- [ ] `T-c` — Charlie — goal",
  "  wrapped line of Charlie",
  "- [ ] Delta — goal",
  "- [ ] Echo — in no wave",
  "- [ ] Кириллица — goal",
  "- [ ] ПРИВЕТ and [x] inside",
  "## Waves",
  "",
  "1. Shipped thing; `T-a`; beta WORK",
  "2. Gamma area; Charlie;",
  "   Delta.",
  "3. ghost; Delta; Кириллица; привет and [x] inside; T-c",
  "4. Alpha work; <placeholder>",
  "## Notes",
  "5. not a wave here",
].join("\n");

function parseRows(text: string): string[][] {
  return planParse(awkLines(`${bytes(text).replace(/\n+$/, "")}\n`));
}

function bash(dir: string, body: string, input: string, env: Record<string, string> = {}): string {
  const r = bashLib(dir, `. "$JIG_LIB/spec.sh"\n${body}`, [], { LC_ALL: "C", ...env });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout;
}

function run(dir: string, fn: string, input: string, env: Record<string, string> = {}): string {
  const file = path.join(dir, "input");
  fs.writeFileSync(file, input);
  return bash(dir, `${fn} < "${file}"`, input, env);
}

test("the parse of a roadmap is _spec_plan_parse's", (t) => {
  const dir = tmpDir(t);
  for (const text of [ROADMAP, "## Waves\n1. a\n", "", "## Phase 3\n- [ ] x\n## Waves\n01. x; x\n", "## Phase 1 — A\t B\n- [ ] one\n- [ ] ONE\n## Waves\n1. one\n"]) {
    const want = run(dir, "_spec_plan_parse", `${text.replace(/\n+$/, "")}\n`);
    const got = `${parseRows(text)
      .map((r) => r.join("\t"))
      .join("\n")}\n`;
    assert.equal(Buffer.from(got === "\n" ? "" : got, "latin1").toString("utf8"), want, JSON.stringify(text));
  }
});

test("a non-breaking space byte inside a Cyrillic letter is no space, and only A-Z fold", () => {
  // Р is D0 A0: its second byte is 0xA0, which JavaScript's \s would take for a space.
  const rows = parseRows("## Waves\n1. Рабочий\n2. ÀÉ\n## Phase 1\n- [ ] Рабочий\n- [ ] àé — x\n");
  const item = rows.find((r) => r[0] === "item" && r[6] === bytes("Рабочий"));
  assert.equal(item?.[2], "1", JSON.stringify(rows));
  // ÀÉ and àé differ in the C locale, where tolower folds A-Z alone.
  assert.deepEqual(rows.filter((r) => r[0] === "problem").map((r) => r[2]), ["unmatched"]);
  assert.equal(lowerAscii("ÀBCÀ"), "ÀbcÀ");
  assert.equal(awkNum("01"), 1);
  assert.equal(awkNum("2x"), 2);
  assert.equal(awkNum("-"), 0);
});

const ENRICHED = [
  "item\t1\t1\tT-done\tdone\troadmap\tfalse\t-\t0\tShipped thing",
  "item\t1\t1\tT-a\tactive\tno\tfalse\ton\t1\tAlpha work",
  "item\t1\t2\t-\tnot-filed\tno\tfalse\t-\t0\tBeta work",
  "item\t1\t2\t-\tfog\tno\tfalse\t-\t0\tGamma area",
  "item\t2\t2\tT-c\tno-workspace\tno\tfalse\t-\t0\tCharlie",
  "item\t2\t3\tT-d\tnot-started\thousekeeping\ttrue\t-\t0\tDelta",
  "item\t2\t3\tT-e\tarchived\tno\tfalse\t-\t0\tEcho",
  "item\t2\t-\t-\tnot-filed\tno\tfalse\t-\t0\tUnscheduled",
  "item\t2\t4\tT-f\tabandoned\tno\tfalse\tstopped\t0\tFoxtrot",
  "wave\t1",
  "wave\t2",
  "wave\t3",
  "wave\t4",
  "problem\t3\tunmatched\tghost",
  "problem\t4\tambiguous\tx",
  "problem\t4\trepeated\ty",
];

test("the decision and the text of a phase are _spec_plan_decide's and _spec_plan_text's", (t) => {
  const dir = tmpDir(t);
  const input = `${ENRICHED.join("\n")}\n`;
  for (const [phase, limit] of [
    ["1", 2],
    ["2", 3],
    ["02", 1],
    ["9", 16],
  ] as const) {
    const env = { JIG_SP_PHASE: phase, JIG_SP_PARALLEL: String(limit) };
    const want = run(dir, "_spec_plan_decide", input, env);
    const got = planDecide(ENRICHED, phase, limit);
    assert.equal(`${got.join("\n")}\n`, want, `phase ${phase}`);
    const titled = { ...env, JIG_SP_TITLE: "Вторая", JIG_SP_SOURCE: "epic/x as of the last fetch" };
    for (const title of ["Вторая", "-", ""]) {
      const wantText = run(dir, "_spec_plan_text", want, { ...titled, JIG_SP_TITLE: title });
      const gotText = planText(got, phase, bytes(title), bytes("epic/x as of the last fetch"));
      assert.equal(Buffer.from(gotText, "latin1").toString("utf8"), wantText, `phase ${phase} title ${title}`);
    }
  }
});

test("a decided phase of the parsed roadmap is the pipeline's, with no workspaces", (t) => {
  const dir = tmpDir(t);
  const rows = parseRows(ROADMAP);
  // No workspace and nothing merged: the enrich of this checkout answers the same for every filed task.
  const enriched = rows.map((r) => {
    if (r[0] !== "item") return r.join("\t");
    const [, ph, wave, checked, tid, kind, title] = r as string[];
    const state = kind === "fog" ? "fog" : tid === "-" ? (checked === "1" ? "done" : "not-filed") : checked === "1" ? "done" : "no-workspace";
    return ["item", ph, wave, tid, state, checked === "1" ? "roadmap" : "no", "false", "-", "0", title].join("\t");
  });
  const input = `${enriched.join("\n")}\n`;
  for (const phase of ["1", "2"]) {
    const want = run(dir, "_spec_plan_decide", input, { JIG_SP_PHASE: phase, JIG_SP_PARALLEL: "2" });
    assert.equal(`${planDecide(enriched, phase, 2).join("\n")}\n`, want, `phase ${phase}`);
  }
});

test("done checks every unchecked item that names the task, and says what it did", () => {
  const text = ["## Phase 1", "- [ ] `a.b` — one", "  - [ ] `a.b` — nested, not an item line start? it is", "- [x] `a.b` — two", "- [ ] `axb` — other", "* [ ] `a.b` -- three", "- [ ] `a.b`— not a dash", ""].join("\n");
  const r = checkItems(bytes(text), "a.b");
  assert.equal(r.status, "changed");
  assert.deepEqual(r.lines, ["- [x] `a.b` — one", "  - [x] `a.b` — nested, not an item line start? it is", "* [x] `a.b` -- three"].map(bytes));
  assert.equal(r.text.split("\n").length, text.split("\n").length);
  assert.equal(checkItems(bytes("- [x] `t` — done\n"), "t").status, "done");
  assert.equal(checkItems(bytes("- [ ] `t2` — other\n"), "t").status, "none");
  // A last line without a newline gets one, as awk's print gives it.
  assert.equal(checkItems(bytes("- [ ] `t` — x"), "t").text, bytes("- [x] `t` — x\n"));
});

test("link puts the line under the first heading, or above everything", () => {
  assert.equal(insertLink("# Title\n\nbody\n# Second\n", "Spec: x"), "# Title\n\nSpec: x\n\nbody\n# Second\n");
  assert.equal(insertLink("no heading\n#nospace\n", "Spec: x"), "Spec: x\n\nno heading\n#nospace\n");
  assert.equal(insertLink("", "Spec: x"), "Spec: x\n\n");
  assert.equal(insertLink("# T", "Spec: x"), "# T\n\nSpec: x\n");
});

test("link finds the phases whose items name the task", () => {
  const text = ["- [ ] `t` — above", "## Phase 01 — A", "- [ ] `t` — one", "- [ ] `t` — again", "## Notes", "- [x] `t`  --  noted", "## Phase 2", "- [ ] `tt` — no", ""].join("\n");
  assert.deepEqual(phasesNaming(bytes(text), "t"), ["-", "01"]);
  assert.deepEqual(phasesNaming(bytes("## Phase 3\n- [ ] `t` — x\n"), "t"), ["3"]);
  assert.deepEqual(phasesNaming("- [ ] nothing\n", "t"), []);
});

test("the leftovers of a spec are spec_leftovers'", (t) => {
  const dir = tmpDir(t);
  const roadmap = ["## Phase 1", "- [ ] open one", "- [ ] <placeholder>", "- [ ] fog: foggy", "- [x] checked", "  \t- [ ]   nested", "* [ ] star", ""].join("\n");
  const spec = ["# Spec", "## Open questions", "- why?", "- <a question>", "* star question  ", "## Set aside", "- aside one", "## Assumptions left untested", "-  ", "- assumed", "## Other", "- not mine", "## Open questions   ", "- again", ""].join("\n");
  fs.mkdirSync(path.join(dir, "s"));
  fs.writeFileSync(path.join(dir, "s", "roadmap.md"), roadmap);
  fs.writeFileSync(path.join(dir, "s", "spec.md"), spec);
  const want = bash(dir, `spec_leftovers "${dir}/s"`, "");
  assert.equal(`${leftovers(roadmap, spec).join("\n")}\n`, want);
  assert.deepEqual(leftovers(undefined, undefined), []);
});
