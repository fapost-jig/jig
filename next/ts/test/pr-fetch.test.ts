// `jig pr fetch` (core/pr/fetch.ts) and `jig pr followup` (core/pr/followup.ts): the issue lookup — the pattern as awk
// reads it, and the candidates it finds — and the merge base GitHub's diff starts at, on a history with several.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { JigError } from "../src/core/errors.ts";
import { exec } from "../src/core/exec.ts";
import type { ExecFn } from "../src/core/exec.ts";
import type { PrEnv } from "../src/core/pr/common.ts";
import { PatternUnreadable, ereToJs, issueCandidates, prFetch } from "../src/core/pr/fetch.ts";
import { prFollowup } from "../src/core/pr/followup.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";

const PAT = "[A-Z]+-[0-9]+";

test("a candidate in the head branch counts at the segment's end or before - _ .", () => {
  assert.deepEqual(issueCandidates(PAT, "task/SRD-2455-fix-login", "Fix the login", "It is broken."), ["SRD-2455\thead branch"]);
  assert.deepEqual(issueCandidates(PAT, "SRD-1_x", "", ""), ["SRD-1\thead branch"]);
  assert.deepEqual(issueCandidates(PAT, "SRD-1x", "", ""), []);
});

test("title and body take whole words only, and a bare number needs a hash", () => {
  const lines = issueCandidates(PAT, "feature", "SRD-10: add it (SRD-1010x is not it)", "Closes SRD-10, relates to SRD-11, xSRD-12 and SRD-13.");
  assert.deepEqual(lines, ["SRD-10\ttitle, body", "SRD-11\tbody", "SRD-13\tbody"]);
  assert.deepEqual(issueCandidates("[0-9]+", "feature", "Fix it for 99", "See #99\nand 7"), ["99\tbody"]);
});

test("at most five candidates, then a `more` line", () => {
  const body = "A-1 B-2 C-3 D-4 E-5 F-6 G-7";
  assert.deepEqual(issueCandidates(PAT, "feature", "", body), ["A-1\tbody", "B-2\tbody", "C-3\tbody", "D-4\tbody", "E-5\tbody", "more\t-"]);
});

test("awk takes the longest match of an alternation", () => {
  assert.deepEqual(issueCandidates("[A-Z]+|[A-Z]+-[0-9]+", "x", "SRD-5", ""), ["SRD-5\ttitle"]);
});

test("a pattern awk cannot read is refused when it is first used", () => {
  assert.throws(() => issueCandidates("[A-Z", "task/SRD-1", "t", "b"), PatternUnreadable);
  assert.throws(() => ereToJs("(?:a)"), PatternUnreadable);
  assert.throws(() => ereToJs("a)"), PatternUnreadable);
});

test("POSIX classes and escapes read as in an ERE", () => {
  assert.equal(new RegExp(`^${ereToJs("[[:upper:]]+\\.[[:digit:]]{2}")}$`).test("AB.12"), true);
  assert.equal(new RegExp(`^${ereToJs("[]a]+")}$`).test("]a]"), true);
});

// --- GitHub's merge base on a history with several ---------------------------------------------------------------

const PR_URL = "https://github.com/acme/widget/pull/7";

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const r = proc("git", args, { cwd, env });
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

interface Scene {
  p: PrEnv;
  clone: string;
  record: string;
  out: string[];
  /** Every `gh api` endpoint asked, in order. */
  asked: string[];
  /** What the fake forge answers for `compare/<from>...<to>`, by `<to>`; a missing key makes gh fail. */
  compare: Map<string, string>;
  /** The reviews the fake forge lists, as `S` lines of the reviews filter. */
  reviews: string[];
  oldHead: string;
  prBase: string;
  head: string;
  /** The two merge bases of the criss-cross, the one git names first. */
  gitPick: string;
  other: string;
}

/**
 * A criss-cross: a1 and c1 each merged into the other's branch (a2, c2). The pull request's head sits on a2 and its base
 * is c2, so a1 and c1 are both merge bases and `git merge-base` names one of them.
 */
function scene(t: { after(fn: () => void): void }): Scene {
  const dir = tmpDir(t, "jig-prfetch-");
  const env = cleanEnv({ HOME: dir, GIT_CONFIG_GLOBAL: path.join(dir, "no-gitconfig") });
  const bare = path.join(dir, "origin.git").replaceAll("\\", "/");
  const clone = path.join(dir, "widget");
  fs.mkdirSync(clone);
  git(dir, env, "init", "-q", "--bare", "-b", "main", bare);
  git(clone, env, "init", "-q", "-b", "main", ".");
  const commit = (m: string): string => {
    git(clone, env, "commit", "-q", "--allow-empty", "-m", m);
    return git(clone, env, "rev-parse", "HEAD");
  };
  commit("B0");
  git(clone, env, "checkout", "-q", "-b", "a");
  const a1 = commit("a1");
  git(clone, env, "checkout", "-q", "-b", "c", "main");
  const c1 = commit("c1");
  git(clone, env, "checkout", "-q", "a");
  git(clone, env, "merge", "-q", "--no-ff", "-m", "a2", c1);
  const a2 = git(clone, env, "rev-parse", "HEAD");
  git(clone, env, "checkout", "-q", "c");
  git(clone, env, "merge", "-q", "--no-ff", "-m", "c2", a1);
  const c2 = git(clone, env, "rev-parse", "HEAD");
  git(clone, env, "checkout", "-q", "a");
  const head = commit("h");
  git(clone, env, "push", "-q", bare, `${c2}:refs/heads/main`, `${head}:refs/pull/7/head`);
  git(clone, env, "remote", "add", "origin", "https://github.com/acme/widget.git");
  git(clone, env, "config", `url.${bare}.insteadOf`, "https://github.com/acme/widget.git");

  const mbs = git(clone, env, "merge-base", "--all", c2, head).split("\n");
  assert.equal(mbs.length, 2, "the history is a criss-cross");
  const gitPick = git(clone, env, "merge-base", c2, head);
  const other = mbs.find((m) => m !== gitPick) as string;

  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\n", { mode: 0o755 });
  const s: Scene = {
    p: undefined as unknown as PrEnv,
    clone,
    record: path.join(clone, ".git", "jig", "pr", "7", "record"),
    out: [],
    asked: [],
    compare: new Map(),
    reviews: [],
    oldHead: a2,
    prBase: c2,
    head,
    gitPick,
    other,
  };
  const done = (code: number, stdout = ""): Promise<{ code: number; stdout: Buffer; stderr: Buffer }> =>
    Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
  const fake: ExecFn = (cmd, args, opts) => {
    if (cmd === "git") return exec(cmd, args, { ...opts, env: { HOME: dir, GIT_CONFIG_GLOBAL: path.join(dir, "no-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", ...(opts?.env ?? {}) } });
    if (cmd !== "gh") return done(127);
    if (args[0] === "auth" && args[1] === "status") {
      return done(1, "github.com\n  \u2713 Logged in to github.com account alice (keyring)\n  - Active account: true\n");
    }
    if (args[0] === "auth" && args[1] === "token") return done(0, "tok-alice\n");
    const endpoint = args.slice(3).find((a) => !a.startsWith("--")) ?? "";
    const filter = args[args.indexOf("--jq") + 1] ?? "";
    s.asked.push(endpoint);
    if (endpoint === "repos/acme/widget") return done(0, "false true true false false false\n");
    if (endpoint === "user") return done(0, "alice\n");
    if (endpoint === "repos/acme/widget/pulls/7") {
      return filter.includes(".head.ref") ? done(0, "feature\nAdd a feature\n") : done(0, `main\t${s.head}\topen\t${s.prBase}\tfalse\t2\n`);
    }
    const cmp = /^repos\/acme\/widget\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(endpoint);
    if (cmp !== null) {
      const answer = s.compare.get(cmp[2] as string);
      return answer === undefined ? done(1) : done(0, `${answer}\n`);
    }
    if (endpoint.startsWith("repos/acme/widget/pulls/7/reviews")) return done(0, s.reviews.join("\n") + (s.reviews.length > 0 ? "\n" : ""));
    if (endpoint.startsWith("repos/acme/widget/pulls/7/comments")) return done(0);
    return done(1);
  };
  s.p = {
    base: { root: clone, exec: fake, clock: systemClock({}), env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, HOME: dir } },
    keys: { local: new Set(), localOnly: new Set() },
    lib: undefined,
    deadline: { at: undefined },
    out: (x) => void s.out.push(x),
    err: () => {},
  };
  return s;
}

test("fetch takes GitHub's merge base where git picks another of several", async (t) => {
  const s = scene(t);
  assert.notEqual(s.gitPick, s.other);
  s.compare.set(s.head, s.other);
  assert.equal(await prFetch(s.p, [PR_URL]), 0);
  assert.ok(s.asked.includes(`repos/acme/widget/compare/${s.prBase}...${s.head}`));
  assert.match(fs.readFileSync(s.record, "utf8"), new RegExp(`^merge_base: ${s.other}$`, "m"));
  const out = s.out.join("");
  assert.match(out, new RegExp(`^merge base: ${s.other}$`, "m"));
  assert.match(out, new RegExp(`^diff: git -C ${s.clone.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")} diff ${s.other} ${s.head}$`, "m"));
});

test("fetch refuses a merge base this clone does not hold below the head", async (t) => {
  const s = scene(t);
  s.compare.set(s.head, s.prBase);
  await assert.rejects(prFetch(s.p, [PR_URL]), (e: unknown) => e instanceof JigError && /does not hold below the head/.test(e.message) && e.message.includes(s.prBase));
  assert.equal(fs.existsSync(s.record), false);
});

test("fetch refuses when GitHub names no merge base", async (t) => {
  const s = scene(t);
  await assert.rejects(prFetch(s.p, [PR_URL]), (e: unknown) => e instanceof JigError && /pr fetch: GitHub named no merge base for the diff of /.test(e.message));
  s.compare.set(s.head, "not-a-sha");
  await assert.rejects(prFetch(s.p, [PR_URL]), /GitHub named no merge base/);
  assert.equal(fs.existsSync(s.record), false);
});

async function fetchedWithReview(t: { after(fn: () => void): void }): Promise<Scene> {
  const s = scene(t);
  s.compare.set(s.head, s.other);
  assert.equal(await prFetch(s.p, [PR_URL]), 0);
  s.reviews.push(`S\t1\talice\tid=x head=${s.oldHead} part=0\t2026-01-01T00:00:00Z\thttps://x`);
  s.out.length = 0;
  return s;
}

test("followup measures the earlier head's merge base as GitHub does", async (t) => {
  const s = await fetchedWithReview(t);
  // The forge puts the earlier head's merge base where it put the fetched one: no rebase, so no range-diff, whichever
  // of the two merge bases git would name for it.
  s.compare.set(s.oldHead, s.other);
  assert.equal(await prFollowup(s.p, ["7"]), 0);
  assert.ok(s.asked.includes(`repos/acme/widget/compare/${s.prBase}...${s.oldHead}`));
  const out = s.out.join("");
  assert.match(out, /^interdiff: /m);
  assert.doesNotMatch(out, /range-diff/);
  assert.match(fs.readFileSync(path.join(path.dirname(s.record), "followup"), "utf8"), new RegExp(`^old_merge_base: ${s.other}$`, "m"));
});

test("followup shows a range-diff when GitHub's old merge base differs from the fetched one", async (t) => {
  const s = await fetchedWithReview(t);
  s.compare.set(s.oldHead, s.gitPick);
  assert.equal(await prFollowup(s.p, ["7"]), 0);
  assert.match(s.out.join(""), new RegExp(`^range-diff: git -C .* range-diff ${s.gitPick}\\.\\.${s.oldHead} ${s.other}\\.\\.${s.head}`, "m"));
});

test("followup leaves the old merge base out when GitHub's answer is not below the earlier head", async (t) => {
  const s = await fetchedWithReview(t);
  s.compare.set(s.oldHead, s.head);
  assert.equal(await prFollowup(s.p, ["7"]), 0);
  assert.doesNotMatch(s.out.join(""), /range-diff/);
  assert.match(fs.readFileSync(path.join(path.dirname(s.record), "followup"), "utf8"), /^old_merge_base: $/m);
});

test("followup of a record without pr_base_sha asks git, as the fetch that wrote it did", async (t) => {
  const s = await fetchedWithReview(t);
  const rec = fs.readFileSync(s.record, "utf8");
  fs.writeFileSync(s.record, rec.replace(/^pr_base_sha: .*\n/m, ""));
  s.asked.length = 0;
  assert.equal(await prFollowup(s.p, ["7"]), 0);
  assert.equal(s.asked.some((e) => e.includes("/compare/")), false);
  const baseTip = /^base_sha: (.*)$/m.exec(rec)?.[1] as string;
  const r = proc("git", ["merge-base", baseTip, s.oldHead], { cwd: s.clone, env: cleanEnv({ HOME: path.dirname(s.clone), GIT_CONFIG_GLOBAL: path.join(path.dirname(s.clone), "no-gitconfig") }) });
  assert.equal(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(path.dirname(s.record), "followup"), "utf8"), new RegExp(`^old_merge_base: ${r.stdout.trim()}$`, "m"));
});

test("followup falls back to git's merge base when GitHub does not answer for the earlier head", async (t) => {
  const s = await fetchedWithReview(t);
  // No compare answer for the earlier head: the fake gh fails that call.
  assert.equal(await prFollowup(s.p, ["7"]), 0);
  const r = proc("git", ["merge-base", s.prBase, s.oldHead], { cwd: s.clone, env: cleanEnv({ HOME: path.dirname(s.clone), GIT_CONFIG_GLOBAL: path.join(path.dirname(s.clone), "no-gitconfig") }) });
  assert.equal(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(path.dirname(s.record), "followup"), "utf8"), new RegExp(`^old_merge_base: ${r.stdout.trim()}$`, "m"));
});
