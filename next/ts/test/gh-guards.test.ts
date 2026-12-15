// What keeps every call of gh and every network call of git about the project's repository going through the account of the
// clone, held over the port's source: no file runs gh outside core/gh, core/forge and the pull-request commands (which choose
// their account per pull request); no git call that reaches origin (fetch, push, ls-remote, pull) is made outside
// `Forge.gitOrigin` but the ones that reach another repository; no `--jq` filter holds a slash; and a spec's fetch runs under
// the clone's account and a batch-mode ssh.
//
// Moved from tests/gh.t.sh (task bash-tests-to-ts-7): test_gh_no_script_calls_gh_about_the_repository_without_jig_gh,
// test_gh_no_jq_filter_holds_a_slash, test_git_origin_no_script_reaches_origin_with_git_without_jig_git_origin.
// Rests on adr-20261110-a-clone-names-its-github-account, adr-20261111-git-over-https-asks-gh-for-the-clones-account and
// adr-20261109-a-review-is-posted-as-it-was-shown (a slash in an argument).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { addOrigin } from "./fixture-helpers.ts";
import { packageRoot } from "./helpers.ts";
import { mergedProject, spec } from "./spec-cmd-helpers.ts";
import { git } from "./task-helpers.ts";

const SRC = path.join(packageRoot, "src");

/** Every .ts file under src, as a path relative to src with forward slashes, and its text. */
function sources(): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) out.push({ rel: path.relative(SRC, p).split(path.sep).join("/"), text: fs.readFileSync(p, "utf8") });
    }
  };
  walk(SRC);
  return out;
}

/** The text of the array literal that starts at `open` (a `[`), brackets and strings balanced. */
function arrayAt(text: string, open: number): string {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const c = text[i] as string;
    if (quote !== "") {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** The words of an argument list, split at top-level commas. */
function words(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (let i = 0; i < list.length; i++) {
    const c = list[i] as string;
    if (quote !== "") {
      cur += c;
      if (c === "\\") cur += list[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
      cur += c;
    } else if (c === "[" || c === "(" || c === "{") {
      depth++;
      cur += c;
    } else if (c === "]" || c === ")" || c === "}") {
      depth--;
      cur += c;
    } else if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}

/** The verb of a git call's argument list: its first word that is no `-C <dir>` or `-c <setting>`. */
function verbOf(list: string): string {
  const w = words(list);
  let i = 0;
  while ((w[i] === '"-C"' || w[i] === '"-c"') && i + 1 < w.length) i += 2;
  return (w[i] ?? "").replace(/^"|"$/g, "");
}

// What reaches another repository than the project's: Jig's own source and its release tags, the pull request being read
// (its own account per pull request), and Forge.gitOrigin itself.
const OTHER_REPOSITORY = ["core/install/self-update.ts", "core/release.ts", "core/forge/forge.ts"];
const NETWORK = new Set(["fetch", "push", "ls-remote", "pull"]);

test("no source runs gh about the repository outside core/gh, core/forge and the pull-request commands", () => {
  const allowed = ["cli/gh.ts", "core/gh/", "core/forge/", "core/pr/"];
  const found = sources()
    .filter((s) => /"gh"/.test(s.text.replace(/programOnPath\("gh"[^)]*\)/g, "").replace(/ExecCmd\s*=[^;]*;/g, "").replace(/ALLOWED[^;]*;/g, "")))
    .map((s) => s.rel)
    .filter((rel) => !allowed.some((a) => rel === a || (a.endsWith("/") && rel.startsWith(a))) && rel !== "core/exec.ts" && rel !== "cli/run.ts");
  assert.deepEqual(found, [], "a source calls gh about the repository without the account of the clone");
});

test("no source reaches origin with git outside Forge.gitOrigin, but the calls that reach another repository", () => {
  const found: string[] = [];
  for (const s of sources()) {
    if (OTHER_REPOSITORY.includes(s.rel) || s.rel.startsWith("core/pr/")) continue;
    // `git(ctx, dir, [...])` and `exec("git", [...])`, and `net(ctx, deadline, "git", [...])`: the array that follows.
    for (const m of s.text.matchAll(/(?:\bgit\(|\bexec\(\s*"git",|\bnet\([^)]*?"git",)/g)) {
      const open = s.text.indexOf("[", m.index + m[0].length);
      if (open < 0 || open - (m.index + m[0].length) > 80) continue;
      const verb = verbOf(arrayAt(s.text, open));
      if (!NETWORK.has(verb)) continue;
      const list = arrayAt(s.text, open);
      // A fetch from "." reads this repository itself, never origin; `fetch -h` prints the usage.
      if (verb === "fetch" && (/,\s*"\."\s*,/.test(list) || list.includes('"-h"'))) continue;
      found.push(`${s.rel}: git ${verb}`);
    }
  }
  assert.deepEqual(found, [], "a source reaches origin with git without Forge.gitOrigin (the account of the clone, no prompt)");
});

test("no --jq filter of a gh call holds a slash, which Git Bash may take for a path", () => {
  const found: string[] = [];
  for (const s of sources()) {
    for (const m of s.text.matchAll(/"--jq",\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g)) {
      const filter = m[1] ?? m[2] ?? "";
      if (filter.includes("/")) found.push(`${s.rel}: ${filter}`);
    }
  }
  assert.deepEqual(found, [], "a --jq filter holds a slash (write 'if x == null then d else x end', not 'x // d')");
});

test("a spec's fetch of its branches runs under the clone's account and never waits for a prompt", async (t) => {
  const dir = await mergedProject(t, "idea-x");
  git(dir, "branch", "spec/idea-x");
  addOrigin(dir);
  const fetches: { args: readonly string[]; env: Record<string, string | undefined> }[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts = {}) => {
    if (cmd === "git" && args.includes("fetch")) fetches.push({ args, env: { ...opts.env } });
    return inner(cmd, args, opts);
  };
  const r = await spec(dir, ["resume", "idea-x"], { wrapExec });
  assert.equal(r.code, 0, r.err);
  assert.equal(fetches.length, 2, "the default branch and the spec's own are fetched one by one");
  for (const f of fetches) {
    assert.equal(f.env["GIT_TERMINAL_PROMPT"], "0");
    assert.ok((f.env["GIT_SSH_COMMAND"] ?? "").includes("BatchMode=yes"), `GIT_SSH_COMMAND must carry -o BatchMode=yes: ${f.env["GIT_SSH_COMMAND"]}`);
  }
});
