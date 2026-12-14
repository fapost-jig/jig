// Task kept-worktree-reason: how `jig status` words the worktrees the last housekeeping run kept, from the log alone: a log of jig
// 0.51.2 that names only the reason, a flag with no keep line, a reason this jig does not know, where a worktree stands (this
// checkout, one jig made, one it did not), a group of many, and the encoding of the values a keep line carries. The reasons
// themselves, produced by a real housekeeping run and settled by the step they name, are hk-kept-reason.test.ts's.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { keptRecord, flaggedIds } from "../src/core/housekeeping/flagged.ts";
import { decodeField, encodeField, keepFields } from "../src/core/housekeeping/log.ts";
import { tmpDir } from "./helpers.ts";
import { report, status } from "./status-head-helpers.ts";
import { draw, hkLine, hkLog, installedNested, runLine, section } from "./status-page-helpers.ts";

interface Item {
  kind: string;
  subject: { type: string; id: string | null };
  tasks: string[];
  title: string;
  detail: string | null;
  todo: string;
  kept: { reason: string | null; cause: string | null; worktrees: Array<{ task: string; path: string | null; ignored: string | null; holds: string | null; said: string | null }> };
}

async function kept(dir: string): Promise<Item[]> {
  const r = await status(dir, ["--json"]);
  assert.equal(r.code, 0, r.err);
  const items = (JSON.parse(r.out) as { data: { attention: Item[] } }).data.attention;
  return items.filter((i) => i.kind === "worktree-kept" || i.kind === "worktrees-kept");
}

const flag = (id: string): string => hkLine(id, "status=consolidated remote=merged via=forge action=preserve flags=worktree-kept");
const keep = (id: string, wt: string, rest: string): string => hkLine(id, `worktree=${wt} action=keep reason=${rest}`);
const tree = (dir: string, name: string): string => {
  const p = path.join(dir, name);
  fs.mkdirSync(p, { recursive: true });
  // As housekeeping logs a path: forward slashes on Windows too.
  return p.split(path.sep).join("/");
};
/** Where jig puts the worktrees of the project in `dir` (the default of git.worktree_root). */
const worktreesOf = (dir: string): string => path.join(path.dirname(dir), `${path.basename(dir)}.worktrees`);
const AFTER_OURS = " The next housekeeping then removes the worktree, or names what else keeps it.";
const AFTER_FOREIGN = " The next housekeeping then settles the task; a worktree Jig did not make is never removed.";

test("a log of jig 0.51.2, a flag with no keep line and a reason this jig does not know each get words and no undefined", async (t) => {
  const dir = await installedNested(t);
  hkLog(dir, [
    runLine(),
    // 0.51.2 wrote the reason and nothing else.
    keep("old", tree(dir, "old-tree"), "uncommitted-changes"),
    flag("old"),
    keep("old-nested", tree(dir, "old-nested-tree"), "nested-repository"),
    flag("old-nested"),
    flag("no-keep-line"),
    keep("future", tree(dir, "future-tree"), "brand-new-reason cause=something-new holds=x"),
    flag("future"),
    // A keep line with an empty reason says nothing either.
    hkLine("empty", `worktree=${tree(dir, "empty-tree")} action=keep reason=`),
    flag("empty"),
  ]);

  const items = await kept(dir);
  const byTask = (id: string): Item => items.find((i) => i.tasks.includes(id)) as Item;
  assert.equal(byTask("old").title, "A worktree was kept: it has uncommitted changes");
  assert.equal(byTask("old").detail?.startsWith("old-tree; housekeeping at "), true, byTask("old").detail ?? "");
  assert.equal(byTask("old").kept.reason, "uncommitted-changes");
  assert.deepEqual(byTask("old").kept.worktrees[0], { task: "old", path: tree(dir, "old-tree"), ignored: null, holds: null, said: null });

  assert.equal(byTask("old-nested").title, "A worktree was kept: it has a git repository in an ignored folder");
  assert.equal(byTask("old-nested").todo, "Run jig housekeeping: it names the repository and the step.");
  assert.equal(byTask("old-nested").kept.cause, null);

  // No keep line and an empty reason say the same thing, so the two are one item.
  const none = byTask("no-keep-line");
  assert.deepEqual(none.tasks, ["no-keep-line", "empty"]);
  assert.equal(none.title, "2 worktrees were kept");
  assert.equal(none.todo, "Run jig housekeeping --verbose: it names the reason.");
  assert.equal(none.kept.reason, null);
  assert.deepEqual(none.kept.worktrees[0], { task: "no-keep-line", path: null, ignored: null, holds: null, said: null });
  assert.equal(none.kept.worktrees[1]?.path, tree(dir, "empty-tree"));
  assert.ok(none.detail?.startsWith("no-keep-line, empty (empty-tree); housekeeping at "), none.detail ?? "");

  const future = byTask("future");
  assert.equal(future.title, "A worktree was kept");
  assert.equal(future.todo, "Run jig housekeeping --verbose: it names the reason.");
  assert.equal(future.kept.reason, "brand-new-reason");

  for (const i of items) assert.ok(!/undefined|\(\)|; $|, $/.test(`${i.title}|${i.detail ?? ""}|${i.todo}`), JSON.stringify(i));
  // The page draws the same cards.
  const needs = section(await draw(dir), "needs");
  assert.ok(needs.includes("A worktree was kept: it has uncommitted changes</h3><p><code>old</code> · old-tree; housekeeping at "), needs);
  assert.ok(!needs.includes("undefined"), needs);
});

test("where a worktree stands decides the closing sentence, and a path with a blank is quoted in a command", async (t) => {
  const dir = await installedNested(t);
  const mine = worktreesOf(dir);
  hkLog(dir, [
    runLine(),
    keep("ours", tree(mine, "ours"), "locked said=a%20session%20is%20running"),
    flag("ours"),
    keep("foreign", tree(dir, "foreign"), "locked said=held%20by%20claude"),
    flag("foreign"),
    keep("spaced", tree(mine, "with space"), "ignored-unknown said=fatal:%20not%20a%20git%20repository"),
    flag("spaced"),
  ]);

  const items = await kept(dir);
  assert.deepEqual(items.map((i) => i.tasks[0]), ["ours", "foreign", "spaced"]);
  const [ours, foreign, spaced] = items as [Item, Item, Item];
  assert.equal(ours.todo, `When no session works in it any more, run git worktree unlock ${tree(mine, "ours")}.${AFTER_OURS}`);
  assert.equal(ours.detail?.startsWith(`../${path.basename(mine)}/ours: a session is running; `), true, ours.detail ?? "");
  assert.equal(foreign.todo, `When no session works in it any more, run git worktree unlock ${tree(dir, "foreign")}.${AFTER_FOREIGN}`);
  assert.equal(foreign.kept.worktrees[0]?.said, "held by claude");
  assert.equal(spaced.todo, `Run git -C '${tree(mine, "with space")}' status --ignored and settle the error it prints.${AFTER_OURS}`);
  assert.equal(spaced.detail?.startsWith(`../${path.basename(mine)}/with space: git said: fatal: not a git repository; `), true, spaced.detail ?? "");
});

test("seven tasks kept for one reason are one item that names five and counts the rest", async (t) => {
  const dir = await installedNested(t);
  const mine = worktreesOf(dir);
  const ids = [1, 2, 3, 4, 5, 6, 7].map((n) => `t${n}`);
  hkLog(dir, [runLine(), ...ids.flatMap((id) => [keep(id, tree(mine, id), "uncommitted-changes holds=draft.txt"), flag(id)])]);

  const items = await kept(dir);
  assert.equal(items.length, 1);
  const item = items[0] as Item;
  assert.equal(item.kind, "worktrees-kept");
  assert.deepEqual(item.subject, { type: "project", id: null });
  assert.deepEqual(item.tasks, ids);
  assert.equal(item.title, "7 worktrees were kept: each has uncommitted changes");
  const w = `../${path.basename(mine)}`;
  assert.ok(
    item.detail?.startsWith(
      `t1 (${w}/t1: draft.txt), t2 (${w}/t2: draft.txt), t3 (${w}/t3: draft.txt), t4 (${w}/t4: draft.txt), t5 (${w}/t5: draft.txt) and 2 more (jig status --json lists them all); housekeeping at `,
    ),
    item.detail ?? "",
  );
  assert.ok(!item.detail?.includes("t6"), item.detail ?? "");
  assert.equal(item.kept.worktrees.length, 7);
  assert.deepEqual(item.kept.worktrees.map((x) => x.task), ids);
  assert.equal(item.kept.worktrees[6]?.path, tree(mine, "t7"));

  // The plain report: the old count line, then each group's title with its ids and its step.
  const text = (await report(dir)).split("\n");
  const at = text.indexOf("worktrees kept: 7 task(s) (see .ai/runtime/housekeeping.log)");
  assert.ok(at >= 0, text.join("\n"));
  assert.equal(text[at + 1], "  7 worktrees were kept: each has uncommitted changes (t1, t2, t3, t4, t5 and 2 more)");
  assert.equal(
    text[at + 2],
    `    In each: Carry what you still need to a new task or branch and discard the rest; this task is finished, so a commit on its branch lands nowhere. The next housekeeping then removes the worktrees, or names what else keeps it.`,
  );
  // The page counts them as before and draws the one card.
  const page = await draw(dir);
  assert.ok(page.includes("<dt>Worktrees kept</dt><dd>7</dd>"), page);
  assert.equal(section(page, "needs").split("\n").filter((l) => l.includes("worktrees were kept")).length, 1);
});

test("at a terminal the reason and the step stand under the count they explain", async (t) => {
  const dir = await installedNested(t);
  hkLog(dir, [runLine(), keep("a", tree(dir, "w"), "locked said=busy"), flag("a"), hkLine("wb", "status=ready remote=unknown via=forge action=preserve flags=wrong-base")]);
  const r = await status(dir, [], { env: { LC_ALL: "C", JIG_TERMINAL: "1", NO_COLOR: "1" } });
  const lines = r.out.split("\n");
  const from = lines.findIndex((l) => l.includes("worktrees kept: 1 task(s)"));
  const to = lines.findIndex((l) => l.includes("wrong base: 1 task(s)"));
  assert.ok(from >= 0 && to > from, r.out);
  const under = lines.slice(from + 1, to).join(" ").replace(/\s+/g, " ");
  assert.ok(under.includes("why: A worktree was kept: it is locked (a)"), r.out);
  assert.ok(under.includes("do: When no session works in it any more, run git worktree unlock"), r.out);
  assert.equal(r.out.split("it is locked").length, 2, "the reason is printed once");
});

test("the group's item is this shape whole, and no other kind carries kept", async (t) => {
  const dir = await installedNested(t);
  const [a, b] = [tree(dir, "a-tree"), tree(dir, "b-tree")];
  hkLog(dir, [runLine(), keep("a", a, "locked said=busy"), flag("a"), keep("b", b, "locked"), flag("b"), hkLine("wb", "status=ready remote=unknown via=forge action=preserve flags=wrong-base")]);
  const r = await status(dir, ["--json"]);
  const items = (JSON.parse(r.out) as { data: { attention: Array<Record<string, unknown>> } }).data.attention;
  const { detail, ...group } = items.find((i) => i["kind"] === "worktrees-kept") as Record<string, unknown>;
  assert.match(String(detail), /^a \(a-tree: busy\), b \(b-tree\); housekeeping at /);
  assert.deepEqual(group, {
    kind: "worktrees-kept",
    subject: { type: "project", id: null },
    tasks: ["a", "b"],
    title: "2 worktrees were kept: each is locked",
    todo: `In each: When no session works in it any more, run git worktree unlock <worktree>.${AFTER_FOREIGN}`,
    url: null,
    kept: {
      reason: "locked",
      cause: null,
      worktrees: [
        { task: "a", path: a, ignored: null, holds: null, said: "busy" },
        { task: "b", path: b, ignored: null, holds: null, said: null },
      ],
    },
  });
  assert.deepEqual(items.filter((i) => "kept" in i).map((i) => i["kind"]), ["worktrees-kept"]);
});

test("one shared ignored folder is named in the group's step, and different ones are not", async (t) => {
  const dir = await installedNested(t);
  const mine = worktreesOf(dir);
  hkLog(dir, [
    runLine(),
    keep("a", tree(mine, "a"), "nested-repository cause=no-remote in=vendor holds=vendor/x"),
    flag("a"),
    keep("b", tree(mine, "b"), "nested-repository cause=no-remote in=vendor holds=vendor/y"),
    flag("b"),
    keep("c", tree(mine, "c"), "nested-repository cause=unreadable in=one holds=one/x"),
    flag("c"),
    keep("d", tree(mine, "d"), "nested-repository cause=unreadable in=two holds=two/x"),
    flag("d"),
  ]);

  const items = await kept(dir);
  assert.equal(items.length, 2);
  const [shared, apart] = items as [Item, Item];
  assert.equal(shared.title, "2 worktrees were kept: each has work that is nowhere else in an ignored folder");
  assert.equal(shared.todo, `In each: Give the repository named beside it a remote and push every branch to it, or delete vendor/ if you need nothing from it.${AFTER_OURS.replace("worktree", "worktrees")}`);
  assert.equal(apart.title, "2 worktrees were kept: each has a repository git cannot read in an ignored folder");
  assert.equal(apart.todo, `In each: Take out what you need from the ignored folder named beside it, then delete that folder.${AFTER_OURS.replace("worktree", "worktrees")}`);
  assert.deepEqual(shared.kept.worktrees.map((x) => x.ignored), ["vendor", "vendor"]);
  assert.equal(shared.kept.cause, "no-remote");
});

test("a leftover group has no closing sentence, since housekeeping does not come back to it", async (t) => {
  const dir = await installedNested(t);
  const mine = worktreesOf(dir);
  hkLog(dir, [runLine(), keep("a", tree(mine, "a"), "leftover holds=sub/a.txt"), flag("a"), keep("b", tree(mine, "b"), "leftover holds=b.txt"), flag("b")]);

  const [item] = await kept(dir);
  assert.equal(item?.title, "2 worktrees are gone from git, but files remain in their folders");
  assert.equal(item?.todo, "In each: Take out what you need, then delete the folder <worktree> yourself: housekeeping does not come back to it.");
});

// --- the log's encoding ------------------------------------------------------------------------------------------------------

const AWKWARD = [
  "plain",
  "with blank",
  "a=b",
  "100%",
  "%41 is not A",
  "tab\there",
  "line\nbreak and \r return",
  "flags=wrong-base",
  "x flags=needs-consolidation,wrong-base task=other action=keep",
  "ünïcödé и 中文 😀",
  "no break em line",
  "ctl\u0001\u007f\u0085",
  "trailing ",
  " leading",
  "",
];

test("every value round-trips through the log's encoding and has no blank and no `=` in it", () => {
  for (const v of AWKWARD) {
    const e = encodeField(v);
    assert.ok(!/[\s=]/u.test(e), JSON.stringify(e));
    // ASCII except for the characters that were left as they are.
    assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(e), JSON.stringify(e));
    assert.equal(decodeField(e), v, JSON.stringify(v));
  }
  assert.equal(encodeField("a b=c%"), "a%20b%3Dc%25");
  assert.equal(encodeField("ü"), "ü");
  assert.equal(encodeField(" "), "%C2%A0");
});

test("a value that is not a valid encoding reads back without throwing", () => {
  for (const bad of ["%", "%%", "%4", "%zz", "%E0%A4", "%FF%FE", "50% off", "%C3", "\ud800"]) {
    assert.doesNotThrow(() => decodeField(bad), bad);
  }
  assert.equal(decodeField("50% off"), "50% off");
  assert.equal(decodeField("%41"), "A");
});

test("names with a blank, `=`, `%`, a tab and flags=wrong-base are read back whole and raise no other flag", (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai", "runtime"), { recursive: true });
  const place = path.join(root, "tree with = and %");
  fs.mkdirSync(place);
  const facts = { cause: "unreadable", ignored: "dir with blank/x flags=wrong-base", holds: "dir with blank/tab\there/ünï=%20", said: "fatal: x flags=abandoned? task=other" };
  const logText = [
    "--- run 2026-12-14T00:00:00Z forge=github",
    `2026-12-14T00:00:01Z task=T-1 worktree=${place} action=keep reason=nested-repository${keepFields(facts)}`,
    "2026-12-14T00:00:01Z task=T-1 status=consolidated remote=merged via=ancestry action=preserve flags=worktree-kept",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(root, ".ai", "runtime", "housekeeping.log"), logText);

  const rec = keptRecord(logText, "T-1");
  assert.deepEqual(rec, { path: place, reason: "nested-repository", cause: "unreadable", ignored: facts.ignored, holds: facts.holds, said: facts.said });
  assert.equal(keptRecord(logText, "other"), undefined);
  assert.deepEqual(flaggedIds({ root }, "worktree-kept"), ["T-1"]);
  for (const other of ["wrong-base", "abandoned?", "needs-consolidation"]) assert.deepEqual(flaggedIds({ root }, other), [], other);
});

test("a keep line carries only the fields that have something to say, in a fixed order", () => {
  assert.equal(keepFields({ cause: "", ignored: "", holds: "", said: "" }), "");
  assert.equal(keepFields({ cause: "", ignored: "", holds: "a b", said: "" }), " holds=a%20b");
  assert.equal(keepFields({ cause: "no-remote", ignored: "v", holds: "v/x", said: "s" }), " cause=no-remote in=v holds=v/x said=s");
});
