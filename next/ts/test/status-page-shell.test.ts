// `jig status --html` and its page as a file (task bash-tests-to-ts-5, block ST2): the arguments it refuses, the one file it writes, a page
// that is self-contained and reloads itself, `--refresh` and its counts, the zone the page names, `--open`, and the main checkout's page
// from a worktree. Moved from tests/status.t.sh at v0.51.2: rejects_an_unknown_argument, html_refuses_an_uninitialised_project,
// html_writes_one_file_*, html_is_self_contained_*, html_empty_project_*, page_reloads_itself_*, page_keeps_the_readers_place_*, the
// three refresh tests, the zero-offset UTC test, plain_status_refreshes_the_counts_*, the three `--open` tests and from_a_worktree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { commitAll, plainRepo, suiteCtx } from "./fixture-helpers.ts";
import { PATH_NO_JIG, installed, report, status } from "./status-head-helpers.ts";
import { PAGE, draw, installedNested } from "./status-page-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git, jigTask, ok, readFile, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { whenLocal } from "../src/core/status/zone.ts";

const hasPart = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);
const both = (r: Result): string => r.out + r.err;
const exists = (dir: string, rel: string): boolean => fs.existsSync(path.join(dir, rel));

test("status refuses an unknown argument and names it", async (t) => {
  const dir = await installed(t);
  const r = await status(dir, ["--bogus"]);
  assert.equal(r.code, 1);
  hasPart(both(r), "status: unknown argument: --bogus");
});

test("status --html refuses a project that is not initialised, and writes nothing", async (t) => {
  const dir = plainRepo(t);
  const r = await status(dir, ["--html"]);
  assert.equal(r.code, 1);
  hasPart(both(r), "status --html: project is not initialised; run: jig init");
  assert.equal(exists(dir, ".ai"), false);
});

/** `--html` prints the page's path, which the port spells its own way on Windows (task ci-ts-suite owns the path spelling). */
const windowsPathSpelling = { skip: process.platform === "win32" ? "the printed path is in the port's Windows spelling (task ci-ts-suite)" : false };

test("status --html writes one file, prints its path, and changes nothing else; a second run replaces it", windowsPathSpelling, async (t) => {
  const dir = await installed(t);
  commitAll(dir, "jig init snapshot");
  const before = git(dir, "status", "--porcelain", "--ignored");
  const runtime = (): string[] => fs.readdirSync(path.join(dir, ".ai", "runtime")).sort();

  const r = await status(dir, ["--html"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${fs.realpathSync(dir)}/.ai/runtime/status.html\n`);
  assert.ok(exists(dir, PAGE));
  // The page, the counts its redraws reuse, the record every jig run leaves saying a session is working in this checkout
  // (adr-20260924-a-checkout-records-what-is-happening-in-it), and the clone's revision, which the first saved counts raise because
  // `status --json` reports them (adr-20261016-the-clone-revision-is-a-claimed-name): nothing else.
  assert.deepEqual(runtime(), ["checkout", "revision", "status-counts", "status.html"]);
  const after = git(dir, "status", "--porcelain", "--ignored")
    .split("\n")
    .filter((l) => !l.startsWith("!! .ai/runtime/"))
    .join("\n");
  assert.equal(after, before.split("\n").filter((l) => !l.startsWith("!! .ai/runtime/")).join("\n"));

  assert.equal((await status(dir, ["--html"])).code, 0);
  assert.deepEqual(runtime(), ["checkout", "revision", "status-counts", "status.html"]);
});

describe("the page of an installed project with nothing in it", () => {
  let page = "";
  before(async () => {
    const dir = await installed(suiteCtx());
    // No global jig: one newer than this checkout would be something to do.
    page = await draw(dir);
  });

  test("the page is self-contained and follows the colour scheme", () => {
    hasPart(page, "<!DOCTYPE html>");
    hasPart(page, '<meta charset="utf-8">');
    hasPart(page, "<style>");
    hasPart(page, "@media (prefers-color-scheme: dark)");
    for (const part of ["http://", "https://", "src=", "href=", "fetch(", "XMLHttpRequest", "innerHTML", "<link", "<img", "@import", "url("]) lacks(page, part);
    // One inline script, with no attributes, and nothing it could load from.
    assert.equal(page.split("\n").filter((l) => l.includes("<script")).length, 1);
    hasPart(page, "<script>\n(function () {");
  });

  test("an empty project shows every section and its empty state", () => {
    for (const id of ["needs", "summary", "tasks", "specs", "report"]) hasPart(page, `<section id="${id}">`);
    hasPart(page, '<p class="nothing">Nothing needs you right now.</p>');
    hasPart(page, "Nothing is running.");
    hasPart(page, "No specifications.");
    hasPart(page, "<dt>Housekeeping last ran</dt><dd>never</dd>");
    hasPart(page, "<dt>Current task</dt><dd>none</dd>");
    // The whole text report is on the page too.
    hasPart(page, "initialised: yes");
    hasPart(page, "no active tasks");
  });

  test("the page reloads itself and orders what needs you first", () => {
    hasPart(page, '<noscript><meta http-equiv="refresh" content="10"></noscript>');
    assert.equal(page.split("\n").filter((l) => l.includes('http-equiv="refresh"')).length, 1);
    hasPart(page, "This page refreshes itself every 10 seconds while it is open");
    hasPart(page, "var every = 10 * 1000, quiet = 3000;");
    lacks(page, "A snapshot");
    const order = page
      .split("\n")
      .map((l) => /^<section id="([a-z]*)">$/.exec(l)?.[1])
      .filter((s) => s !== undefined);
    assert.deepEqual(order, ["needs", "tasks", "specs", "summary", "report"]);
  });

  test("the page keeps the reader's place, with a pause that is hidden without script", () => {
    hasPart(page, '<div id="autorefresh" class="autorefresh" hidden>');
    hasPart(page, '<button type="button" id="autorefresh-toggle"></button>');
    hasPart(page, '<details id="full-report"><summary>What <code>jig status</code> prints</summary>');
    // The script finds what it restores by id, so no id may be used twice.
    const ids = [...page.matchAll(/ id="[^"]*"/g)].map((m) => m[0]);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
    // The script comes after the page it restores, and states only what it keeps: the pause, the open <details> and the scroll offset, per tab.
    const lines = page.split("\n");
    assert.ok(lines.indexOf("</main>") >= 0 && lines.indexOf("</main>") < lines.indexOf("<script>"));
    const script = lines.slice(lines.indexOf("<script>"), lines.indexOf("</script>") + 1).join("\n");
    hasPart(script, "sessionStorage");
    lacks(script, "localStorage");
    hasPart(script, "location.reload()");
    hasPart(script, "document.hidden");
  });
});

describe("status --refresh", () => {
  test("a redraw is silent and creates no page nor counts where there is none", async (t) => {
    const dir = await installed(t);
    const r = await status(dir, ["--refresh"]);
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(exists(dir, PAGE), false);
    assert.equal(exists(dir, ".ai/runtime/status-counts"), false);
  });

  test("on an uninitialised project it does nothing", async (t) => {
    const dir = plainRepo(t);
    const r = await status(dir, ["--refresh"]);
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(exists(dir, ".ai"), false);
  });

  test("it reuses the cached counts and says how old they are, and counts once when there is no cache", async (t) => {
    const dir = await installed(t);
    await draw(dir);
    writeFile(dir, ".ai/runtime/status-counts", "at: 2026-01-02T03:04:05Z\nproposals: 7\nsources_changed: 2\npending: 3\n");
    const r = await status(dir, ["--refresh"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "");
    const page = readFile(dir, PAGE);
    // The page shows times in the reader's zone: the one this run is in.
    hasPart(page, `counts from the last full <code>jig status</code> at ${whenLocal("2026-01-02T03:04:05Z")}`);
    hasPart(page, "Knowledge is waiting for your decision");
    hasPart(page, "7 document(s) proposed");
    hasPart(page, "2 file(s)");
    hasPart(page, "proposals: 7 awaiting decision");
    hasPart(page, "drift: 0 modified, 0 missing, 3 pending");

    fs.rmSync(path.join(dir, ".ai", "runtime", "status-counts"));
    assert.equal((await status(dir, ["--refresh"])).code, 0);
    assert.ok(readFile(dir, ".ai/runtime/status-counts").includes("proposals: 0"));
  });

  test("plain status refreshes the counts only once the page exists", async (t) => {
    const dir = await installed(t);
    await report(dir);
    assert.equal(exists(dir, ".ai/runtime/status-counts"), false, "plain status writes nothing without a page");
    await draw(dir);
    writeFile(dir, ".ai/runtime/status-counts", "at: 2000-01-01T00:00:00Z\nproposals: 9\nsources_changed: 0\npending: 0\n");
    await report(dir);
    const counts = readFile(dir, ".ai/runtime/status-counts");
    hasPart(counts, "proposals: 0");
    lacks(counts, "2000-01-01");
  });
});

describe("the zone the page names", () => {
  const withZone = (zone: string, fn: () => void): void => {
    const was = process.env["TZ"];
    process.env["TZ"] = zone;
    try {
      fn();
    } finally {
      if (was === undefined) delete process.env["TZ"];
      else process.env["TZ"] = was;
    }
  };

  test("a zero-offset zone is named UTC whatever date calls it, and every other zone keeps its own name", () => {
    // Git Bash's `date` prints %Z as GMT under TZ=UTC; the page says UTC for any +0000 offset.
    withZone("UTC", () => assert.equal(whenLocal("2026-01-02T03:04:05Z"), "2026-01-02 03:04 UTC"));
    withZone("Etc/GMT", () => assert.equal(whenLocal("2026-01-02T03:04:05Z"), "2026-01-02 03:04 UTC"));
    withZone("Europe/Helsinki", () => assert.equal(whenLocal("2026-01-02T03:04:05Z"), "2026-01-02 05:04 EET"));
  });
});

describe("status --open", () => {
  // A stand-in program is a shell script on the PATH of the run, which a Windows run cannot start.
  const posixOnly = { skip: process.platform === "win32" ? "the stand-in programs are shell scripts, which a Windows run cannot start" : false };

  function stubDir(t: { after(fn: () => void): void }, programs: Record<string, string>): string {
    const bin = tmpDir(t);
    for (const [name, body] of Object.entries(programs)) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
      fs.chmodSync(path.join(bin, name), 0o755);
    }
    return bin;
  }

  test("it opens the page with the system's opener", posixOnly, async (t) => {
    const dir = await installed(t);
    const log = path.join(tmpDir(t), "opened");
    const bin = stubDir(t, { uname: "echo Darwin", open: `printf "%s\\n" "$*" > "${log}"` });
    const r = await status(dir, ["--open"], { env: { PATH: `${bin}${path.delimiter}${PATH_NO_JIG}` } });
    assert.equal(r.code, 0, r.err);
    const page = `${fs.realpathSync(dir)}/.ai/runtime/status.html`;
    assert.equal(r.out, `${page}\n`);
    assert.equal(fs.readFileSync(log, "utf8"), `${page}\n`);
  });

  test("from Git Bash it goes through cmd start with the path converted", posixOnly, async (t) => {
    const dir = await installed(t);
    const log = path.join(tmpDir(t), "opened");
    const bin = stubDir(t, {
      uname: "echo MINGW64_NT-10.0",
      cygpath: 'echo "C:\\\\win\\\\status.html"',
      cmd: `printf "%s|" "$@" > "${log}"; printf "%s" "$MSYS2_ARG_CONV_EXCL" >> "${log}"`,
    });
    const r = await status(dir, ["--open"], { env: { PATH: `${bin}${path.delimiter}${PATH_NO_JIG}` } });
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(log, "utf8"), "/c|start||C:\\win\\status.html|*");
  });

  test("without a browser it still writes the page and says where it is", posixOnly, async (t) => {
    const dir = await installed(t);
    const bin = stubDir(t, { uname: "echo Linux", "xdg-open": "exit 3" });
    const r = await status(dir, ["--open"], { env: { PATH: `${bin}${path.delimiter}${PATH_NO_JIG}` } });
    assert.equal(r.code, 0, r.err);
    assert.ok(exists(dir, PAGE));
    const page = `${fs.realpathSync(dir)}/.ai/runtime/status.html`;
    hasPart(r.out, page);
    hasPart(r.err, `open this file in your browser: ${page}`);
  });
});

test("the page drawn from a task's worktree is the main checkout's page", windowsPathSpelling, async (t) => {
  const dir = await installedNested(t);
  commitAll(dir, "jig init snapshot");
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "new", "T-2"]);
  const started = await jigTask(dir, ["start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
  const r = await status(wt, ["--html"]);
  assert.equal(r.code, 0, r.err);
  const main = fs.realpathSync(dir);
  assert.equal(r.out, `${main}/.ai/runtime/status.html\n`);
  assert.equal(exists(wt, PAGE), false);
  // The main checkout sees every task, not only the worktree's own.
  hasPart(readFile(dir, PAGE), "<code>T-2</code>");
});
