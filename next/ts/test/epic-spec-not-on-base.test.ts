// An epic whose spec is only on its own branch (convention-test-layers, layers 1 and 2): Jig reads specs from the working
// copy, so such an epic is invisible to `jig spec list` and `jig status` until its spec is declared on the base. Status,
// doctor and the refusals of the spec commands say so, with the way out (core/spec/onepic.ts). Found in a user's project,
// where an epic cut by hand had its spec on origin/epic/<id> alone and vanished from Jig once its last tasks were abandoned.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEpicSpecs } from "../src/core/doctor/doctor.ts";
import { specClose } from "../src/core/spec/close.ts";
import { epicOnlyHint, notOnBaseLine, specsOnlyOnEpics } from "../src/core/spec/onepic.ts";
import { epicNotOnBaseItems } from "../src/core/status/attention.ts";
import { specLines } from "../src/core/status/specs.ts";
import { coreCtx, git, gitEnv, repoOnce } from "./kit.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";

/** `data <n>` and the text, as git fast-import reads a blob or a message. */
const data = (text: string): string => `data ${Buffer.byteLength(text)}\n${text}\n`;

/** The two files of spec <id>, as fast-import's inline changes. */
const spec = (id: string): string =>
  `M 100644 inline .ai/specs/${id}/spec.md\n${data(`# Epic ${id}\n`)}M 100644 inline .ai/specs/${id}/roadmap.md\n${data(`# ${id}\n\nEpic: epic/${id}\n`)}`;

/** A commit (mark <n>) on <branch> from mark <from>, merging <merge>, with <changes>. */
const commit = (n: number, branch: string, from: number | undefined, changes: string, merge?: number): string =>
  `commit refs/heads/${branch}\nmark :${n}\ncommitter jig-tests <tests@jig.invalid> ${1700000000 + n} +0000\n${data(`commit ${n}`)}` +
  `${from !== undefined ? `from :${from}\n` : ""}${merge !== undefined ? `merge :${merge}\n` : ""}${changes}\n`;

/**
 * main with spec a (its epic declared there) and a README. Epics: x — spec only on origin/epic/x (and a local branch at the
 * same tip); w — spec only on a local epic/w, never pushed; a — spec on the base; y — a spec main had and removed; z — merged
 * into main, then its spec removed there; v — no spec at all. One fast-import, not a process a commit.
 */
const repo = repoOnce("epic-spec-not-on-base", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main");
  const stream = [
    commit(1, "main", undefined, `M 100644 inline README\n${data("base\n")}${spec("a")}`),
    `reset refs/heads/epic/a\nfrom :1\n\n`,
    commit(2, "epic/x", 1, spec("x")),
    `reset refs/remotes/origin/epic/x\nfrom :2\n\n`,
    commit(3, "epic/w", 1, spec("w")),
    commit(4, "main", 1, `M 100644 inline .ai/specs/y/roadmap.md\n${data("# y\n\nEpic: epic/y\n")}`),
    commit(5, "epic/y", 4, `M 100644 inline y.txt\n${data("y\n")}`),
    commit(6, "main", 4, "D .ai/specs/y\n"),
    commit(7, "epic/z", 6, spec("z")),
    `reset refs/remotes/origin/epic/z\nfrom :7\n\n`,
    commit(8, "main", 6, spec("z"), 7),
    commit(9, "main", 8, "D .ai/specs/z\n"),
    `reset refs/heads/epic/v\nfrom :9\n\n`,
  ].join("");
  const r = proc("git", ["fast-import", "--quiet"], { cwd: dir, env: cleanEnv(gitEnv(dir)), input: stream });
  if (r.code !== 0) throw new Error(`git fast-import: ${r.stderr}`);
  git(dir, "reset", "-q", "--hard", "main");
  return dir;
});

test("the words name the branch, the base and the pull request that declares the spec", () => {
  assert.equal(
    notOnBaseLine({ id: "x", branch: "epic/x", ref: "refs/remotes/origin/epic/x" }, "main"),
    "epic not on base: x — its spec is only on origin/epic/x, so Jig cannot see this epic; declare it on main: a pull request that adds .ai/specs/x/ (its roadmap.md with the line `Epic: epic/x`) to main",
  );
  assert.equal(
    notOnBaseLine({ id: "w", branch: "epic/w", ref: "refs/heads/epic/w" }, "main"),
    "epic not on base: w — its spec is only on epic/w (local), so Jig cannot see this epic; declare it on main: a pull request that adds .ai/specs/w/ (its roadmap.md with the line `Epic: epic/w`) to main",
  );
});

// One context for the whole read, as one `jig status` is: git's answers are remembered across the readers.
test("the epics whose spec only their branch has are found, origin first, and no other; status, doctor and the spec commands say so", async (t) => {
  const ctx = coreCtx(repo(t));
  const found = await specsOnlyOnEpics(ctx);
  assert.deepEqual(
    found.map((s) => `${s.id} ${s.branch} ${s.ref}`),
    ["w epic/w refs/heads/epic/w", "x epic/x refs/remotes/origin/epic/x"],
  );
  const lines = await specLines(ctx);
  assert.ok(lines.includes("specs: 1 (jig spec list)"));
  assert.deepEqual(
    lines.filter((l) => l.startsWith("epic not on base: ")).map((l) => l.slice(0, 20)),
    ["epic not on base: w ", "epic not on base: x "],
  );
  const items = await epicNotOnBaseItems(ctx);
  assert.deepEqual(
    items.map((i) => [i.kind, i.stype, i.sid, i.tasks, i.title, i.detail]),
    [
      ["epic-spec-not-on-base", "project", "", "", "An epic is invisible to Jig: its spec is not on the base branch", "w: its spec is only on epic/w (local)"],
      ["epic-spec-not-on-base", "project", "", "", "An epic is invisible to Jig: its spec is not on the base branch", "x: its spec is only on origin/epic/x"],
    ],
  );
  assert.match(items[1]?.todo ?? "", /a pull request that adds \.ai\/specs\/x\/ \(its roadmap\.md with the line `Epic: epic\/x`\) to main/);
  const warned: string[] = [];
  await checkEpicSpecs(ctx, { warn: (check, what, fix) => warned.push(`${check} | ${what} | ${fix ?? ""}`) });
  assert.deepEqual(warned, [
    "epic spec | w: its spec is only on epic/w (local), so Jig cannot see this epic | declare it on main: a pull request that adds .ai/specs/w/ (its roadmap.md with the line `Epic: epic/w`) to main",
    "epic spec | x: its spec is only on origin/epic/x, so Jig cannot see this epic | declare it on main: a pull request that adds .ai/specs/x/ (its roadmap.md with the line `Epic: epic/x`) to main",
  ]);
  assert.equal(await epicOnlyHint(ctx, "a"), "");
  assert.equal(await epicOnlyHint(ctx, "nothing"), "");
  const out = { out: (): void => undefined, err: (): void => undefined };
  await assert.rejects(specClose(() => Promise.resolve(ctx), ["x"], out, true), (e: Error) => {
    assert.equal(
      e.message,
      "spec close: no such spec: .ai/specs/x\nhint: x — its spec is only on origin/epic/x, so Jig cannot see this epic; declare it on main: a pull request that adds .ai/specs/x/ (its roadmap.md with the line `Epic: epic/x`) to main",
    );
    return true;
  });
});
