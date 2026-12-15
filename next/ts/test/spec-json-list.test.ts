// `jig spec list --json`: the envelope a program reads, pinned whole, in-process (moved from v0.51.2 tests/spec.t.sh,
// task bash-tests-to-ts-4; the contract is schemas/json.md). Every fact a spec has, null for every fact it lacks, an open
// epic read from its ref, a refusal as an envelope, a read that never reaches the network, and the handle of each item.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { commitAll, plainRepo } from "./fixture-helpers.ts";
import { envelope, handleOf, jigRecording } from "./spec-json-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

/** `_sl_spec`: a spec directory with spec.md titled `title` and the given roadmap. */
function slSpec(dir: string, id: string, title: string, roadmap: string): void {
  writeFile(dir, `.ai/specs/${id}/spec.md`, `# ${title}\n\nBody.\n`);
  writeFile(dir, `.ai/specs/${id}/roadmap.md`, roadmap);
}

test("a spec with every fact is pinned whole, and its text form is what it always was", async (t) => {
  const dir = plainRepo(t);
  slSpec(
    dir,
    "idea-x",
    'Idea "X"',
    [
      "# Roadmap — Idea X",
      "",
      "Epic: epic/idea-x",
      "Release: minor",
      "",
      "- [ ] loose item before any phase",
      "",
      "## Phase 1 — First steps",
      "",
      "- [x] `t-1` — shipped",
      "- [ ] `t-2` — filed, and wrapped",
      "  onto a second line",
      "- [ ] fog: not yet clear",
      "- [ ] plain item",
      "",
      "## Phase 2 — Later",
      "",
      "## Waves",
      "",
      "1. `t-1`; `t-2`.",
      "",
    ].join("\n"),
  );
  commitAll(dir, "spec");
  git(dir, "checkout", "-q", "-b", "epic/idea-x");

  const e = await envelope(dir, ["spec", "list", "--json"]);
  assert.equal(e.r.code, 0, e.r.err);
  assert.equal(
    e.out,
    '{"schema":1,"revision":"R","generated_at":"T","data":{"specs":[{"id":"idea-x","title":"Idea \\"X\\"","summary":null,"missing_files":[],"release":"minor","epic":{"branch":"epic/idea-x","state":"open","checked_out":true,"missing":false,"ref":null},"progress":{"done":1,"total":5,"filed":1,"fog":1},"phases":[{"phase":null,"title":null,"done":0,"total":1,"filed":0,"fog":0,"items":[{"id":"i-b1d6453b4a84","text":"loose item before any phase","checked":false,"done":false,"task":null,"fog":false}]},{"phase":1,"title":"First steps","done":1,"total":4,"filed":1,"fog":1,"items":[{"id":"i-ae0619dbb855","text":"`t-1` — shipped","checked":true,"done":true,"task":"t-1","fog":false},{"id":"i-d1a034c1045f","text":"`t-2` — filed, and wrapped onto a second line","checked":false,"done":false,"task":"t-2","fog":false},{"id":"i-429cb41304c3","text":"fog: not yet clear","checked":false,"done":false,"task":null,"fog":true},{"id":"i-bdd285625581","text":"plain item","checked":false,"done":false,"task":null,"fog":false}]},{"phase":2,"title":"Later","done":0,"total":0,"filed":0,"fog":0,"items":[]}],"waiting":null}]}}\n',
  );
  // The text form of the same spec is what it always was.
  const text = await jig(dir, ["spec", "list"]);
  assert.equal(text.out, 'idea-x   Idea "X"   roadmap 1/5 done, 1 filed, fog 1 (on epic/idea-x)\n');
});

test("a spec says null for every fact it does not have, and an empty project lists nothing", async (t) => {
  const dir = plainRepo(t);
  const none = await envelope(dir, ["spec", "list", "--json"]);
  assert.equal(none.r.code, 0, none.r.err);
  assert.equal(none.out, '{"schema":1,"revision":"R","generated_at":"T","data":{"specs":[]}}\n');

  slSpec(dir, "a-plain", "Plain", "## Notes\n\n- [ ] one\n");
  fs.mkdirSync(`${dir}/.ai/specs/b-bare`, { recursive: true });
  writeFile(dir, ".ai/specs/c-half/spec.md", "no heading\n");
  const e = await envelope(dir, ["spec", "list", "--json"]);
  assert.equal(e.r.code, 0, e.r.err);
  assert.equal(
    e.out,
    '{"schema":1,"revision":"R","generated_at":"T","data":{"specs":[{"id":"a-plain","title":"Plain","summary":null,"missing_files":[],"release":null,"epic":null,"progress":{"done":0,"total":1,"filed":0,"fog":0},"phases":[{"phase":null,"title":"Notes","done":0,"total":1,"filed":0,"fog":0,"items":[{"id":"i-71504576a7df","text":"one","checked":false,"done":false,"task":null,"fog":false}]}],"waiting":null},{"id":"b-bare","title":null,"summary":null,"missing_files":["spec.md","roadmap.md"],"release":null,"epic":null,"progress":null,"phases":[],"waiting":null},{"id":"c-half","title":null,"summary":null,"missing_files":["roadmap.md"],"release":null,"epic":null,"progress":null,"phases":[],"waiting":null}]}}\n',
  );
});

test("an open epic is read from its ref off the epic, said missing when its branch is gone, and a finished one is read here", async (t) => {
  // Off an open epic the copy here is stale by design (ADR-0040): the data is read from the epic's ref, with that ref named.
  const dir = plainRepo(t);
  slSpec(dir, "idea-x", "Idea X", "Epic: epic/idea-x\n\n## Phase 1 — One\n\n- [ ] `t-1` — first\n");
  commitAll(dir, "spec");
  git(dir, "checkout", "-q", "-b", "epic/idea-x");
  const file = `${dir}/.ai/specs/idea-x/roadmap.md`;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("- [ ] `t-1`", "- [x] `t-1`"));
  git(dir, "commit", "-q", "-am", "check t-1");
  git(dir, "checkout", "-q", "main");

  const e = await envelope(dir, ["spec", "list", "--json"]);
  assert.equal(e.r.code, 0, e.r.err);
  assert.ok(
    e.out.includes('"epic":{"branch":"epic/idea-x","state":"open","checked_out":false,"missing":false,"ref":"refs/heads/epic/idea-x"},"progress":{"done":1,"total":1,"filed":0,"fog":0}'),
    e.out,
  );
  assert.ok(e.out.includes('"items":[{"id":"i-20714bede6c0","text":"`t-1` — first","checked":true,"done":true,"task":"t-1","fog":false}]'), e.out);
  assert.match((await jig(dir, ["spec", "list"])).out, /epic\/idea-x — progress is on the epic/);

  // The epic's branch is not here: said so, and no progress is claimed.
  const gone = plainRepo(t);
  slSpec(gone, "idea-x", "Idea X", "Epic: epic/idea-x\nRelease: patch\n\n- [ ] `t-1` — first\n");
  const m = await envelope(gone, ["spec", "list", "--json"]);
  assert.equal(m.r.code, 0, m.r.err);
  assert.ok(
    m.out.includes('"release":"patch","epic":{"branch":"epic/idea-x","state":"open","checked_out":false,"missing":true,"ref":null},"progress":null,"phases":[],"waiting":null}'),
    m.out,
  );
  assert.match((await jig(gone, ["spec", "list"])).out, /epic\/idea-x — branch missing/);

  // A finished epic's roadmap is current wherever it is read; a Release: line the commands that ship would refuse is no
  // fact, and is null rather than a refusal of the whole read.
  const done = plainRepo(t);
  slSpec(done, "idea-x", "Idea X", "Epic: epic/idea-x — finished\nRelease: soon\n\n- [x] `t-1` — first\n");
  const f = await envelope(done, ["spec", "list", "--json"]);
  assert.equal(f.r.code, 0, f.r.err);
  assert.ok(
    f.out.includes('"release":null,"epic":{"branch":"epic/idea-x","state":"finished","checked_out":false,"missing":false,"ref":null},"progress":{"done":1,"total":1,"filed":0,"fog":0}'),
    f.out,
  );
});

test("a refusal is an envelope with its code, in any place of --json, and outside git too", async (t) => {
  const dir = plainRepo(t);
  const e = await envelope(dir, ["spec", "list", "--json", "extra"]);
  assert.equal(e.r.code, 1);
  assert.equal(e.out, '{"schema":1,"revision":"R","generated_at":"T","error":{"code":"usage","message":"spec list: unexpected argument: extra"}}\n');
  assert.match(e.r.err, /jig: error: spec list: unexpected argument: extra/);
  // --json may come anywhere among the arguments.
  const any = await jig(dir, ["spec", "list", "extra", "--json"]);
  assert.ok(any.out.includes('"error":{"code":"usage","message":"spec list: unexpected argument: extra"}}'), any.out);

  // Outside a repository there is no revision to read: the envelope still says what is wrong.
  const outside = fs.mkdtempSync(`${dir}-outside-`);
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const o = await jig(outside, ["spec", "list", "--json"]);
  assert.equal(o.code, 1);
  assert.ok(o.out.includes('"error":{"code":"not-a-repository","message":"not inside a git repository"}}'), o.out);
  assert.ok(!o.out.includes('"data"'), o.out);
});

test("a read never reaches the network, even for an epic whose ref is the remote's", async (t) => {
  const dir = plainRepo(t);
  slSpec(dir, "idea-x", "Idea X", "Epic: epic/idea-x\n\n- [ ] `t-1` — first\n");
  commitAll(dir, "spec");
  git(dir, "update-ref", "refs/remotes/origin/epic/idea-x", "HEAD");
  git(dir, "remote", "add", "origin", "https://example.invalid/repo.git");
  const r = await jigRecording(dir, ["spec", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"ref":"refs/remotes/origin/epic/idea-x"'), r.out);
  assert.ok(r.calls.length > 0, "git was asked");
  for (const c of r.calls) {
    assert.ok(!/^(gh|glab) /.test(c), `a forge call: ${c}`);
    assert.ok(!/\b(fetch|ls-remote|push|remote-https)\b/.test(c), `a call to the network: ${c}`);
  }
});

test("an item agrees with the counts on edge lines: a dash id, CRLF titles, and an exported variable that changes nothing", async (t) => {
  const dir = plainRepo(t);
  slSpec(dir, "idea-x", "Idea X", "## Phase 1 — One\r\n\r\n- [ ] `-` — dash id\r\n- [ ] `t-1` — real\r\n");
  const e = await envelope(dir, ["spec", "list", "--json"]);
  assert.equal(e.r.code, 0, e.r.err);
  assert.ok(
    e.out.includes(
      '"phases":[{"phase":1,"title":"One","done":0,"total":2,"filed":2,"fog":0,"items":[{"id":"i-340a3608a1a9","text":"`-` — dash id","checked":false,"done":false,"task":"-","fog":false},{"id":"i-c18a041dbfd3","text":"`t-1` — real","checked":false,"done":false,"task":"t-1","fog":false}]}]',
    ),
    e.out,
  );
  const text = await jig(dir, ["spec", "list"], { env: { JIG_SP_ITEMS: "1" } });
  assert.equal(text.out, "idea-x   Idea X   roadmap 0/2 done, 2 filed, fog 0\n");
});

test("each item has a handle, kept through a move or a check and told apart for a repeated text", async (t) => {
  const dir = plainRepo(t);
  slSpec(dir, "idea-x", "Idea X", "## Phase 1 — One\n\n- [ ] Alpha item\n  continued here\n- [x] Beta item\n");
  const e = await envelope(dir, ["spec", "list", "--json"]);
  assert.ok(e.out.includes('"text":"Alpha item continued here"'), e.out);
  assert.ok(e.out.includes('"waiting":null'), e.out);
  assert.match(await handleOf(dir, "Alpha item continued here"), /^i-[0-9a-f]{12}$/);

  // What happens to an item but its rewording leaves its handle: a move to another phase, its box, its marker, a task
  // id in front, its `fog:`, and the blanks inside it.
  const handleOfRoadmap = async (roadmap: string): Promise<string> => {
    writeFile(dir, ".ai/specs/h/spec.md", "# H\n");
    writeFile(dir, ".ai/specs/h/roadmap.md", roadmap);
    const r = await jig(dir, ["spec", "list", "--json"]);
    const specs = (JSON.parse(r.out) as { data: { specs: Array<{ id: string; phases: Array<{ items: Array<{ id: string }> }> }> } }).data.specs;
    return (specs.find((s) => s.id === "h")?.phases.flatMap((p) => p.items) ?? [])[0]?.id ?? "";
  };
  const one = await handleOfRoadmap("- [ ] Некий пункт\n");
  assert.match(one, /^i-[0-9a-f]{12}$/);
  assert.equal(await handleOfRoadmap("## Phase 3 — Moved\n\n* [x]   Некий   пункт\n"), one);
  assert.equal(await handleOfRoadmap("- [ ] `some-task` — Некий пункт\n"), one);
  assert.equal(await handleOfRoadmap("- [ ] fog: Некий пункт\n"), one);
  assert.notEqual(await handleOfRoadmap("- [ ] Некий пункт!\n"), one, "a reworded item kept its handle");

  // A repeated text is numbered.
  writeFile(dir, ".ai/specs/h/roadmap.md", "- [ ] Same\n- [ ] Other\n- [ ] Same\n");
  const r = await jig(dir, ["spec", "list", "--json"]);
  const items = (JSON.parse(r.out) as { data: { specs: Array<{ id: string; phases: Array<{ items: Array<{ id: string }> }> }> } }).data.specs
    .find((s) => s.id === "h")
    ?.phases.flatMap((p) => p.items) ?? [];
  assert.equal(items[2]?.id, `${items[0]?.id}-2`);
});
