// What `jig task ship` decides on data (convention-test-layers, layer 1, and the cheap histories that need no task): the arguments
// the command refuses, what the ship appends to the commit's message and the pull request's body and the title (each appended
// once), who holds a release's merge, the guard that refuses a step that leaves the machine before the ship said what it
// sends, and — over small histories of git made in one `git fast-import` — which version file a raise is read from and what the
// release's notes are behind. Moved from task-ship-git.test.ts and task-release-ship.test.ts.
// The behaviour rests on adr-20261026-a-task-that-raises-the-version-is-a-release, adr-20261112-release-notes-name-the-commit-they-describe
// and adr-20260925-a-ship-refuses-before-it-sends.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { JigCtx } from "../src/core/context.ts";
import { Forge } from "../src/core/forge/forge.ts";
import { notesGap, notesRefusal, releaseHold, releaseRaise } from "../src/core/task/release.ts";
import type { Raise } from "../src/core/task/release.ts";
import { shipArgs, shipMessage } from "../src/core/task/ship.ts";
import type { MessageIn } from "../src/core/task/ship.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { Hist, has, lacks } from "./promote-kit.ts";
import { tmpDir } from "./helpers.ts";

const WHO = "task ship";

// --- the arguments ---------------------------------------------------------------------------------------------------

test("the command refuses no task, a missing or absent message file, an unknown argument, an option without a value and an absent body file", (t) => {
  const dir = tmpDir(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  const refused = (...args: string[]): string => {
    try {
      shipArgs(args, dir);
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error(`not refused: ${args.join(" ")}`);
  };
  has(refused(), "usage: jig task ship");
  has(refused("T-1"), "task ship: --message-file is required");
  has(refused("T-1", "--message-file", "nope.txt"), "task ship: --message-file: no such file: nope.txt");
  has(refused("T-1", "--message-file", "msg.txt", "--body-file", "nope.txt"), "task ship: --body-file: no such file: nope.txt");
  has(refused("T-1", "--message-file", "msg.txt", "--bogus"), "task ship: unknown argument: --bogus");
  has(refused("T-1", "--message-file"), "task ship: --message-file requires a value");
  has(refused("T-1", "--message-file", "msg.txt", "--title"), "task ship: --title requires a value");
});

test("the command reads its options: files by where the command runs, the reviewers in order, a draft and a partial ship", (t) => {
  const dir = tmpDir(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  writeFile(dir, "notes/body.txt", "Body\n");
  const a = shipArgs(["T-1", "--message-file", "msg.txt", "--body-file", "notes/body.txt", "--title", "A title", "--reviewer", "bob", "--reviewer", "@carol", "--draft", "--partial"], dir);
  assert.deepEqual(a, { id: "T-1", messageFile: "msg.txt", title: "A title", bodyFile: "notes/body.txt", reviewers: ["bob", "@carol"], draft: true, partial: true });
  assert.deepEqual(shipArgs(["T-1", "--message-file", "msg.txt"], dir), { id: "T-1", messageFile: "msg.txt", title: "", bodyFile: "", reviewers: [], draft: false, partial: false });
});

// --- the message -----------------------------------------------------------------------------------------------------

const MSG = "Ship T-1\n\nBody line one.\n";
const TRAILER = "1111111111111111111111111111111111111111";

/** What `shipMessage` takes when a test names only what it is about. */
function msg(over: Partial<MessageIn> = {}): MessageIn {
  return { message: Buffer.from(MSG), body: undefined, title: "", issue: "", absorbed: [], waivers: [], deferred: [], differing: [], through: "", ...over };
}

/** The `MessageIn` that follows from what `shipMessage` made: the second pass over the same facts. */
const again = (i: MessageIn, o: ReturnType<typeof shipMessage>): MessageIn => ({ ...i, message: o.message, body: o.body, title: o.title });

test("a message nothing is named in is left as it is, in its bytes", () => {
  const raw = Buffer.from([0x53, 0x68, 0x69, 0x70, 0x0a, 0x0a, 0xe9, 0x0a]);
  const o = shipMessage(msg({ message: raw, body: Buffer.from("body\n") }));
  assert.ok(o.message.equals(raw));
  assert.equal(o.body?.toString(), "body\n");
  assert.deepEqual([o.says, o.notes], [[], false]);
});

test("the tracker issue goes into the message's first line and the title, as a number or as a key, and once", () => {
  let o = shipMessage(msg({ issue: "123", title: "A title" }));
  assert.equal(o.message.toString(), "Ship T-1 (#123)\n\nBody line one.\n");
  assert.equal(o.title, "A title (#123)");
  assert.deepEqual(o.says, ["task ship: issue 123 added to the message's first line\n"]);
  o = shipMessage(msg({ issue: "SRD-2455" }));
  assert.equal(o.message.toString(), "SRD-2455 Ship T-1\n\nBody line one.\n");
  assert.equal(o.title, "", "a title nobody gave stays empty: it defaults to the message's first line later");
  // Already named in the first line: untouched and not said.
  const named = msg({ message: Buffer.from("Ship T-1 (#123)\n\nBody.\n"), issue: "123" });
  o = shipMessage(named);
  assert.ok(o.message.equals(named.message));
  assert.deepEqual(o.says, []);
  // The title of a message already named is named too.
  assert.equal(shipMessage({ ...named, title: "Other" }).title, "Other (#123)");
});

test("the issues of the absorbed tasks are named once, at the end of the message and of the body", () => {
  const i = msg({ absorbed: ["#4", "SRD-9"], body: Buffer.from("The body.\n") });
  const o = shipMessage(i);
  assert.equal(o.message.toString(), `${MSG}\nAbsorbs: #4, SRD-9\n`);
  assert.equal(o.body?.toString(), "The body.\n\nAbsorbs: #4, SRD-9\n");
  assert.deepEqual(o.says, ["task ship: absorbed issues named: #4, SRD-9\n"]);
  // A second pass adds nothing; a message a person wrote the line in is not given a second, body and all.
  const second = shipMessage(again(i, o));
  assert.ok(second.message.equals(o.message) && second.body?.equals(o.body as Buffer));
  assert.deepEqual(second.says, []);
  const own = shipMessage(msg({ message: Buffer.from(`${MSG}\nAbsorbs: #4\n`), absorbed: ["#4"], body: Buffer.from("The body.\n") }));
  assert.equal(own.body?.toString(), "The body.\n");
  assert.deepEqual(own.says, []);
});

test("the hooks a person waived are named once in the message and in the body", () => {
  const waivers = [
    { gate: "ship", path: "scripts/hooks/ship.sh", reason: "the fixture has no hook" },
    { gate: "verify", path: "scripts/hooks/verify.sh", reason: "slow" },
  ];
  const i = msg({ waivers, body: Buffer.from("The body.\n") });
  const o = shipMessage(i);
  const tail = "\nHook waivers:\n- hooks.ship scripts/hooks/ship.sh: the fixture has no hook\n- hooks.verify scripts/hooks/verify.sh: slow\n";
  assert.equal(o.message.toString(), MSG + tail);
  assert.equal(o.body?.toString(), `The body.\n${tail}`);
  assert.deepEqual(o.says, ["task ship: hook waivers named: 2\n"]);
  assert.ok(shipMessage(again(i, o)).message.equals(o.message), "a second pass adds nothing");
});

test("the findings left for later are named once in the message and in the body", () => {
  const deferred = ["- F1 P2 src/a.sh:12 — a summary", "- F3 P3 - — another"];
  const i = msg({ deferred, body: Buffer.from("The body.\n") });
  const o = shipMessage(i);
  const tail = `\nDeferred findings:\n${deferred.join("\n")}\n`;
  assert.equal(o.message.toString(), MSG + tail);
  assert.equal(o.body?.toString(), `The body.\n${tail}`);
  assert.deepEqual(o.says, ["task ship: deferred findings named: 2\n"]);
  assert.ok(shipMessage(again(i, o)).message.equals(o.message), "a second pass adds nothing");
});

test("a message with no final line end keeps its first line apart from the findings", () => {
  const o = shipMessage(msg({ message: Buffer.from("T-1 Title"), deferred: ["- F1 P2 w — s"] }));
  assert.equal(o.message.toString(), "T-1 Title\n\nDeferred findings:\n- F1 P2 w — s\n");
});

test("the decisions that differ from the request are named after the deferred findings, each line once", () => {
  const block = "\nDecisions that differ from the request:\n- one — a\n- two — б\n";
  const i = msg({ differing: ["one — a", "two — б"], deferred: ["- F1 P2 w — s"], through: TRAILER, body: Buffer.from("The body.\n") });
  const o = shipMessage(i);
  assert.equal(o.message.toString(), `${MSG}\nDeferred findings:\n- F1 P2 w — s\n${block}\nRelease-Notes-Through: ${TRAILER}\n`);
  assert.equal(o.body?.toString(), `The body.\n\nDeferred findings:\n- F1 P2 w — s\n${block}`);
  assert.ok(o.says.includes("task ship: decisions that differ from the request named: 2\n"));
  const second = shipMessage(again(i, o));
  assert.ok(second.message.equals(o.message) && second.body?.equals(o.body as Buffer));
  // A person wrote the heading and one line: the other is not lost, and theirs is not repeated.
  const own = shipMessage(msg({ differing: ["one — a", "two — б"], body: Buffer.from("Decisions that differ from the request:\n- one — a\n") }));
  assert.equal(own.body?.toString(), "Decisions that differ from the request:\n- one — a\n\nDecisions that differ from the request:\n- two — б\n");
});

test("the commit a release's notes describe is a trailer of the message, once", () => {
  const i = msg({ through: TRAILER });
  const o = shipMessage(i);
  assert.equal(o.message.toString(), `${MSG}\nRelease-Notes-Through: ${TRAILER}\n`);
  assert.equal(o.notes, true);
  // A message that already carries it is not given a second; another commit's trailer is not it.
  const second = shipMessage(again(i, o));
  assert.ok(second.message.equals(o.message));
  assert.equal(second.notes, false);
  assert.equal(
    shipMessage(msg({ message: Buffer.from(`${MSG}\nRelease-Notes-Through: ${"2".repeat(40)}\n`), through: TRAILER })).message.toString().split("\n").filter((l) => l.startsWith("Release-Notes-Through: ")).length,
    2,
  );
  assert.equal(shipMessage(msg({ through: "" })).notes, false);
});

test("all of it together, in the order the ship has always named it, and a second pass changes nothing", () => {
  const i = msg({
    issue: "123",
    absorbed: ["#4"],
    waivers: [{ gate: "ship", path: "p", reason: "r" }],
    deferred: ["- F1 P2 w — s"],
    through: TRAILER,
    body: Buffer.from("Body.\n"),
    title: "T",
  });
  const o = shipMessage(i);
  assert.equal(
    o.message.toString(),
    `Ship T-1 (#123)\n\nBody line one.\n\nAbsorbs: #4\n\nHook waivers:\n- hooks.ship p: r\n\nDeferred findings:\n- F1 P2 w — s\n\nRelease-Notes-Through: ${TRAILER}\n`,
  );
  assert.deepEqual(
    o.says.map((s) => s.split(":")[1]?.trim().split(" ")[0]),
    ["issue", "absorbed", "hook", "deferred"],
  );
  const second = shipMessage(again(i, o));
  assert.ok(second.message.equals(o.message) && second.body?.equals(o.body as Buffer));
  assert.equal(second.title, "T (#123)");
});

// --- the release's hold ----------------------------------------------------------------------------------------------

const raise = (level: Raise["level"]): Raise => ({ file: "scripts/VERSION", old: "0.33.0", now: level === "major" ? "1.0.0" : "0.34.0", level });

/** `releaseHold` of a ship at merge, not a draft, in an unattended run under release.merge agent, the facts overridden. */
const hold = (over: Partial<Parameters<typeof releaseHold>[0]> = {}): ReturnType<typeof releaseHold> =>
  releaseHold({ raise: raise("minor-or-patch"), level: "merge", draft: false, nobodyAnswers: true, releaseMerge: "agent", ...over });

test("a release is merged by the agent only in a run nobody answers, under release.merge agent, and not when it is major", () => {
  assert.deepEqual(hold(), { hold: "", reason: "", prDraft: false, humanBody: "" });
  assert.equal(hold({ nobodyAnswers: false }).hold, "this change raises the version; outside an unattended run a release's merge is the human's");
  assert.equal(hold({ releaseMerge: "human" }).hold, "release.merge is human in this clone; the release's merge is the person's");
  assert.deepEqual(hold({ raise: raise("major") }), {
    hold: "a major release needs a human; the pull request is a draft",
    reason: "a major release needs a human",
    prDraft: true,
    humanBody: "Needs a human: major release?\n\n",
  });
});

test("the holds come in order: nobody answering first, then release.merge, then a major release", () => {
  assert.equal(hold({ nobodyAnswers: false, releaseMerge: "human", raise: raise("major") }).hold, "this change raises the version; outside an unattended run a release's merge is the human's");
  const second = hold({ releaseMerge: "human", raise: raise("major") });
  assert.equal(second.hold, "release.merge is human in this clone; the release's merge is the person's");
  assert.equal(second.prDraft, false, "only a major release's hold makes the pull request a draft");
  assert.equal(second.humanBody, "");
});

test("nothing is held when nothing is merged: no raise, a level under merge, a draft", () => {
  assert.deepEqual(hold({ raise: undefined, nobodyAnswers: false }), { hold: "", reason: "", prDraft: false, humanBody: "" });
  for (const level of ["push", "pr"]) assert.equal(hold({ level, nobodyAnswers: false }).hold, "", level);
  assert.deepEqual(hold({ draft: true, nobodyAnswers: false, raise: raise("major") }), { hold: "", reason: "", prDraft: true, humanBody: "" });
});

test("every step that leaves the machine refuses until the ship has said what it sends", async () => {
  // The guard fires before the forge reads anything of the project, so no project is needed to reach it.
  const forge = new Forge({} as JigCtx, { at: undefined }, () => undefined);
  const expected = "a step that leaves this machine was reached before the ship checked what it has to send";
  await assert.rejects(forge.shipPush(WHO, "task/T-1", () => undefined), { message: new RegExp(expected) });
  await assert.rejects(forge.shipPr(WHO, "task/T-1", "main", "title", "msg.txt", () => undefined), { message: new RegExp(expected) });
  await assert.rejects(forge.shipMerge(WHO, "https://example.invalid/pull/1", "deadbeef", "any", () => undefined), { message: new RegExp(expected) });
});

// --- the raise of the version, over histories of git -----------------------------------------------------------------

const json = (version: string): string => `{\n  "name": "example",\n  "version": "${version}",\n  "dependencies": {}\n}\n`;

/** A branch `base-<name>` of the files before and `head-<name>` of the files after: what a task that raises the version is. */
const CASES: Record<string, [Record<string, string>, Record<string, string>]> = {
  scripts: [{ "scripts/VERSION": "0.33.0\n" }, { "scripts/VERSION": "0.34.0\n" }],
  composer: [{ "composer.json": json("2.0.0") }, { "composer.json": json("2.0.1") }],
  package: [{ "package.json": json("1.4.0") }, { "package.json": json("1.5.0") }],
  pyproject: [{ "pyproject.toml": '[project]\nversion = "1.0.0"\n' }, { "pyproject.toml": '[project]\nversion = "1.1.0"\n' }],
  cargo: [{ "Cargo.toml": '[package]\nversion = "0.4.0"\n' }, { "Cargo.toml": '[package]\nversion = "0.5.0"\n' }],
  later: [{ VERSION: "1.0.0\n", "package.json": json("1.4.0") }, { "package.json": json("1.5.0") }],
  same: [{ "scripts/VERSION": "0.33.0\n" }, { "scripts/VERSION": "0.33.0\n", "other.txt": "x\n" }],
  first: [{ "other.txt": "x\n" }, { "composer.json": json("0.1.0") }],
  major: [{ VERSION: "1.2.3\n" }, { VERSION: "2.0.0\n" }],
  patch: [{ VERSION: "0.33.0\n" }, { VERSION: "0.33.1\n" }],
  lowered: [{ VERSION: "1.5.0\n" }, { VERSION: "1.4.0\n" }],
  loose: [{ VERSION: "1.0\n" }, { VERSION: "1.1\n" }],
  withv: [{ VERSION: "1.0.0\n" }, { VERSION: "v1.0.0\n" }],
};

const raises = repoOnce("ship-raises", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  const h = new Hist("none");
  for (const [name, [before, after]] of Object.entries(CASES)) {
    h.commit(`base-${name}`, `base ${name}`, before, { root: true });
    h.commit(`head-${name}`, `raise ${name}`, after, { from: `base-${name}` });
  }
  h.write(dir);
  return dir;
});

test("a raise is read from the first file that declares one: scripts/VERSION, package.json, composer.json, pyproject.toml, Cargo.toml, and a later file when an earlier one is unchanged", async (t) => {
  const dir = raises(t);
  const c = coreCtx(dir);
  const of = (name: string): Promise<Raise | undefined> => releaseRaise(c, `base-${name}`, `head-${name}`);
  assert.deepEqual(await of("scripts"), { file: "scripts/VERSION", old: "0.33.0", now: "0.34.0", level: "minor-or-patch" });
  assert.deepEqual(await of("composer"), { file: "composer.json", old: "2.0.0", now: "2.0.1", level: "minor-or-patch" });
  assert.deepEqual(await of("package"), { file: "package.json", old: "1.4.0", now: "1.5.0", level: "minor-or-patch" });
  assert.deepEqual(await of("pyproject"), { file: "pyproject.toml", old: "1.0.0", now: "1.1.0", level: "minor-or-patch" });
  assert.deepEqual(await of("cargo"), { file: "Cargo.toml", old: "0.4.0", now: "0.5.0", level: "minor-or-patch" });
  // VERSION comes before package.json in the order the files are asked, and it did not change: the raise is still found.
  assert.deepEqual(await of("later"), { file: "package.json", old: "1.4.0", now: "1.5.0", level: "minor-or-patch" });
});

test("a raise is major when the first number rises or the version cannot be read as numbers; the same version, a first declaration, a lowered one and the same with a v are no raise", async (t) => {
  const c = coreCtx(raises(t));
  const of = (name: string): Promise<Raise | undefined> => releaseRaise(c, `base-${name}`, `head-${name}`);
  assert.equal((await of("major"))?.level, "major");
  assert.equal((await of("patch"))?.level, "minor-or-patch");
  assert.deepEqual(await of("loose"), { file: "VERSION", old: "1.0", now: "1.1", level: "major" });
  for (const name of ["same", "first", "lowered", "withv"]) assert.equal(await of(name), undefined, name);
});

// --- the notes of a release, over histories of git -------------------------------------------------------------------

/** `main` with three commits, and a branch of the task for each way the notes name a commit of it (or none). */
function notesRepo(dir: string): { first: string; tip: string } {
  git(dir, "init", "-q", "-b", "main", ".");
  new Hist("none")
    .commit("main", "first", { "a.txt": "1\n" }, { root: true })
    .commit("main", "second", { "a.txt": "2\n" })
    .commit("main", "third", { "a.txt": "3\n" })
    .write(dir);
  const first = git(dir, "rev-parse", "main~2").trim();
  const tip = git(dir, "rev-parse", "main").trim();
  const trailer = (sha: string): string => `release\n\nRelease-Notes-Through: ${sha}\n`;
  new Hist("none")
    .exists("main")
    .commit("none", "no notes named", { "r.txt": "x\n" }, { from: "main" })
    .commit("behind", trailer(first), { "r.txt": "x\n" }, { from: "main" })
    .commit("caught", trailer(tip), { "r.txt": "x\n" }, { from: "main" })
    .commit("absent", trailer("deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"), { "r.txt": "x\n" }, { from: "main" })
    .commit("side", "a commit main does not have", { "s.txt": "x\n" }, { from: "main~2" })
    .write(dir);
  return { first, tip };
}

const notes = repoOnce("ship-notes", (t) => {
  const dir = tmpDir(t);
  notesRepo(dir);
  return dir;
});

test("the notes of a release are behind the base when no commit names the commit they describe, or the base has moved past it", async (t) => {
  const dir = notes(t);
  const c = coreCtx(dir);
  const short = (ref: string): string => git(dir, "rev-parse", "--short", ref).trim();
  const log = git(dir, "log", "--first-parent", "--format=  %h %s", "main~2..main").trimEnd();

  // None names a commit.
  let gap = await notesGap(c, "main", "none");
  has(gap, "none of its commits names the commit its release notes describe");
  has(gap, `once the notes cover ${short("main")}`);
  has(gap, "Release-Notes-Through: trailer");

  // The base has two commits the notes do not describe: counted, and named by their subjects.
  gap = await notesGap(c, "main", "behind");
  assert.equal(gap, `2 commit(s) reached the base after the commit the release notes describe (${short("main~2")}):\n${log}\ndescribe them in the notes, record the new tip of the base as Release-Notes-Through, and run again\n`);
  has(gap, "third");
  has(gap, "second");

  // The notes reach the tip: nothing to say.
  assert.equal(await notesGap(c, "main", "caught"), "");
});

test("a commit the notes name that is not a commit here, or not on the base, is said so", async (t) => {
  const dir = notes(t);
  const c = coreCtx(dir);
  const gap = await notesGap(c, "main", "absent");
  has(gap, "Release-Notes-Through names deadbeefdeadbeefdeadbeefdeadbeefdeadbeef, which is not a commit here");
  const side = git(dir, "rev-parse", "side").trim();
  new Hist("none").exists("main").commit("offbase", `release\n\nRelease-Notes-Through: ${side}\n`, { "r.txt": "x\n" }, { from: "main" }).write(dir);
  has(await notesGap(c, "main", "offbase"), "which is not on the base (main)");
});

test("the freshest base is the local branch where the clone has no origin, and a release whose notes are behind is refused with the way on", async (t) => {
  const dir = notes(t);
  const c = coreCtx(dir);
  const forge = new Forge(c, { at: undefined }, () => undefined);
  git(dir, "symbolic-ref", "HEAD", "refs/heads/behind");
  const said = await notesRefusal(c, forge, WHO, "main");
  has(said, "2 commit(s) reached the base after the commit the release notes describe");
  assert.ok(said.endsWith("run again\n"), said);
  git(dir, "symbolic-ref", "HEAD", "refs/heads/caught");
  assert.equal(await notesRefusal(c, forge, WHO, "main"), "");
  lacks(said, "caught");
});
