---
id: convention-test-layers
type: convention
status: active
domains: []
paths:
  - "next/ts/test/**"
  - next/ts/tools/test-layers.ts
  - next/ts/tools/budget.ts
  - next/ts/tools/git-count.ts
summary: "How a test of next/ts is written: three test layers (core on data, core with git on a repository built once per file through test/kit.ts's coreCtx, the whole CLI only in test/scenario/), the ratchet of old-kind files that only shrinks, the 2 s per-file budget, and the rule that old tests go only when new ones show the same result."
reviewed_at: 2026-12-19
---
# Tests of next/ts are written in three test layers

Every new test of the TypeScript port is of the new kind (a *test layer* here is a layer of tests, not a profile layer of
`jig verify`): a function of the core tested on data or on a repository built
once per file, and the whole command line only in `next/ts/test/scenario/`. The files of the old kind are listed in
`next/ts/test/ratchet.tsv` and rewritten step by step (spec fast-tests); the list only shrinks. Why, and the numbers:
adr-20261218-jig-tests-are-written-in-three-layers.

## Practice

| Rule | Rationale |
|---|---|
| **Test layer 1, data.** A function of the core (`next/ts/src/core/**`) called on plain values: a text, rows, a parsed file. No process, no repository. When the decision a test needs is buried in a function that also runs git, it is moved into a pure function in the same task, locally; no layer is built ahead of the tests that need it. | Milliseconds a test. Most of what Jig decides is a function of text it has already read. |
| **Test layer 2, the core with git.** A function of the core called with `coreCtx(root)` from `next/ts/test/kit.ts`, on a repository the file builds once and copies for each test (`repoOnce(key, build)`). The context is one run: its executor is `runExec` over real git and the fake forge, wrapped the way `run()` wraps it; the clock is pinned to `PINNED_NOW`; `ctx.gitCalls` lists the git processes it really started. `coreCtx(root, { wrapExec })` puts a wrapper of the test's own between `runExec` and the real executor, for a git that fails or speaks another language; `gitCalls` then lists the calls the wrapper answered too. A test that needs a second command makes a second context. The forge is always the fake one (`forge(rules)`), and a call no rule answers fails the test. | Git stays real where Jig's behaviour depends on it, and a file pays for its repository once, not per test. Recorded git answers (the "One executor" sentence of adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language) are not used: they bind a test to the exact git command lines, so a refactor of the core breaks them (adr-20261218-jig-tests-are-written-in-three-layers replaces that sentence). A test that skipped `runExec` would never see the run's memory of git's and the forge's answers (adr-20261212-a-run-remembers-gits-answers-to-reads, adr-20261216-a-run-remembers-the-forges-answers-to-reads), and a stale answer would show only end to end. |
| **A command whose cost is git is cut into phases, and each phase is tested alone.** Calling the whole command's function through `coreCtx` costs the same git as calling it through the CLI: `taskPromote` started 52 git processes, about 1.3 s on the owner's Mac, either way. So the command is split in its own file, as a move of code, into functions with explicit inputs (for `jig task promote`: the gates, the judgement of the branch against the tested commit, the send, the merge of the pull request), and the forge-only part takes a narrow interface (`PromoteForge`) that a layer-1 test answers with a plain object. One or two layer-2 tests still run the whole function, so that the joins between the phases are seen. A file's histories are written by one `git fast-import` (`Hist` in `next/ts/test/promote-kit.ts`), not by one process per commit. `jig task land` was cut the same way (`Landing.gates`, `fetched`, `approvalGate`, `send`, `resolved`, with `approvalVerdict`, `landArgs` and `humanAnswer` on data); its tests share `test/land-kit.ts`, and the fake `gh`/`glab` of ship and land is `Stub` of `test/forge-stub.ts`, which `task-prdo-helpers.ts` re-exports for the files of the old kind. `jig upgrade` was cut the same way: the class `Upgrade` of `core/install/upgrade.ts` is exported and its phases (`treeBegin`, `unmerged`, `finishTree`, `shipBranch`, `moveBase`, `superseded`, `fallBack`, `finish`, `shipFromCheckout`) run on a tiny project, a manifest and an origin with no install (`test/upgrade-kit.ts`), its words and decisions on data (`effectiveOf`, `unmergedRefusal`, `treeNextWords`, `handoffPlan`, and `pickLanding`, `landJson` of `--land`); a whole run with an install, made in-process by the core's `cmdInit`, is the one test of its file. A launcher a test hands a run to writes its report to a file, never to stdout or stderr: `handToJig` gives it the test process's own streams. | Without the cut, a rewrite moves the old cost into new files and meets the budget only by splitting a file per test. The promotion files went from 102 tests, 6806 git processes and about 145 s on the Mac to 119 tests in 18 files, 1940 git processes and about 48 s, the merge decisions (50 tests) at no git at all; the landing files from 27 tests, 7135 git processes and about 147 s to 81 tests in 13 files, 1476 git processes and about 36 s; the upgrade files from 54 tests, 5095 git processes and about 66 s to 97 tests in 27 files, 2915 git processes and about 73 s. There the sum of time did not fall: each of the 27 files pays a start of node and a build of its project, and the gain is the git a test no longer starts (what Windows pays for most) and the phases `tools/affected-tests.ts` selects by their imports. |
| **Test layer 3, the scenario.** A test that drives the whole command line (`run()` of `src/cli/run.ts`, through `jig()` of `test/task-helpers.ts`) lives in `next/ts/test/scenario/`. It checks only what belongs to the CLI: exit codes, what is printed, and the dispatcher's own words (usage, an unknown subcommand, a stray argument). One or two scenarios with real git per command, no more. | The dispatcher loads every command. A test through it costs a run of the CLI, and `tools/affected-tests.ts` selects it for no source file but the CLI's. |
| A test file outside `test/scenario/` must not reach `src/cli/run.ts` or `src/cli/main.ts` through its imports. Imports are followed through `test/`, `tools/` and `src/cli/`, and an `import type` does not count. Nor does the file itself import `exec` from `src/core/exec.ts` or anything from `src/core/os/process.ts`: its context comes from the kit. The tests of the executor itself (`test/os/**`, `test/exec.test.ts`, `test/exec-memo.test.ts`) are exempt. `test/test-layers.test.ts` holds this rule against the tree. | `task-helpers.ts`, `fixture-helpers.ts` and `config-helpers.ts` import the dispatcher, so taking one `writeFile` from them made a test drive the CLI. The kit holds the same helpers without the dispatcher, and the old modules re-export them. |
| **The ratchet.** `next/ts/test/ratchet.tsv` lists each file of the old kind with its number of tests and its reason. The reasons are `dispatcher`, `executor`, or `slow`; `slow` means over 1.5 s on Linux, measured 2026-12-18. The list only shrinks. No file joins it. A listed file gets no new test: its count of `test(`/`it(` call sites may not rise, and when the count falls the list is lowered to match. A row added to a table that a loop turns into tests is a new test too, though the count does not see it. A listed file is not renamed or moved: it is rewritten to the new kind, and its line goes. `node tools/test-layers.ts` prints what the list should say of the tree. CI's `ts-checks` compares the list with the base commit's (`--base`) and refuses a new line or a higher count. | Agents copy the nearest example, and the nearest example is old. Without the ratchet the old kind would grow faster than it shrinks (spec fast-tests, failure hunt). The count that may not rise is what makes "new tests are of the new kind" hold inside an old file too. |
| **The time budget.** A test file not on the list, a scenario included, takes at most 2 s. CI judges it on Linux, where every pull request runs `ts`. `tools/budget.ts` divides each file's time by the run's speed: the median ratio of the share's times to the mean of the last three green runs of `main`, never below 1. The time counted is that of the file's top-level tests and suites, a suite's hooks included (`tools/durations.ts`). Work at the top level of the module, in a top-level `before`, or in the body of a `describe` is not counted, so setup goes in a test or in a suite's hook (`repoOnce` builds in the first test that asks for a copy). A share with a file over the budget fails. A file over the budget is split, or its checks are moved down a layer. It is never moved into `scenario/`, or onto the list, to escape. | One measurement on a loaded runner is noise. The run's own speed against recent green runs takes the noise out without letting a regression through. The budget also sees git started around the kit (a helper, `node:child_process`, the bundle), because that git costs time. |
| **Old tests are deleted only when the new ones show the same result** (owner, 2026-12-18). Three conditions come first. (1) A case map names, for every assertion of the old file, the new test that checks it, or why it is dropped (for example, it checked bash-only plumbing). (2) The old and the new tests run green on the same tree. (3) Planted faults in the source the old file exercises are run against both: a flipped condition, a dropped refusal, a changed output word, a skipped git write. Every fault the old tests catch, the new ones catch too. The three tables go into the task's documents, and a summary goes into the pull request. Line coverage (Node's `--experimental-test-coverage`) is an extra signal, not the gate. | Coverage counts lines, not behaviour. A deleted scenario can take a check of quoting, Windows paths or a refusal with it while every line still reads as covered. A fault that the old file caught and the new one misses is such a check, found while the old file still exists. |
| Measure the git processes a file starts with `NODE_OPTIONS=--import=./tools/git-count.ts JIG_GIT_COUNT_DIR=<dir> node tools/test.ts <files>`, then `node tools/git-count.ts --sum <dir>`. Git started by a bash or a bundle child is not counted. A rewrite reports the file's time and git processes before and after. | This is the number a rewrite exists to lower. One git process costs about 36 ms on the owner's Mac and 50–100 ms on Windows. |

## Example

The first file rewritten this way was `spec-list-text.test.ts`. It became `test/spec-list.test.ts` (layers 1 and 2) and
`test/scenario/spec.test.ts` (the dispatcher's words and one end-to-end `jig spec list`):

```ts
// layer 1: data in, answer out
const progress = (roadmap: string): string => progressLine(phaseCounts(bytesOf(roadmap), NONE, true), NONE);
assert.equal(progress("- [x] `T-1` — done\n"), "roadmap 1/1 done, 0 filed, fog 0");

// layer 2: one repository for the file, a copy and a core context for each test
const repo = repoOnce("plain-repo", (t) => { const dir = tmpDir(t); git(dir, "init", "-q", "-b", "main", "."); …; return dir; });
test("…", async (t) => {
  const dir = repo(t);
  writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
  const rows = await listRows(coreCtx(dir));
  …
});
```

## Rationale

The suite was ported from bash one to one. 302 of 400 files drove Jig through the dispatcher against real git. The whole
suite took about 1050–1100 s serially on Linux CI and 8300–10400 s on Windows. A local `jig verify` that reached the command
tests ran the whole suite. A test of the core is selected by `tools/affected-tests.ts` from the files it imports, and it
starts a fraction of the processes. Behaviour that belongs to the CLI is tested in one place.
