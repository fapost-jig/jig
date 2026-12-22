// What the tests of `status ready`'s context check share (convention-test-layers, layer 2; context-ready-gate*.test.ts):
// a project with the three globals and a convention bound to `tests/**` (or one whose convention requires a document nobody
// wrote, or no knowledge at all) and T-1 filed by the core at a class, built once per file; `gate`, a run of the core's
// `contextGate` in a context of its own; `ready`, `jig task set T-1 status ready` through the core; `ack`, `jig context
// acknowledge` through the core. The check rests on adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds.
// It imports only kit.ts, helpers.ts and src/core/, so a test file that imports it stays out of the dispatcher.

import { acknowledge } from "../src/core/context/ledger.ts";
import { JigError } from "../src/core/errors.ts";
import { contextGate } from "../src/core/task/contextgate.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskSet } from "../src/core/task/set.ts";
import { taskStart } from "../src/core/task/start.ts";
import { copyProject, coreCtx, git, prototype, readFile, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

export const TESTS_DOC = ".ai/knowledge/conventions/tests.md";

/** What T-1's change binds when it adds a file under `tests/`: the three globals and the convention for `tests/**`. */
export const BOUND = [".ai/knowledge/ARCHITECTURE.md", ".ai/knowledge/GLOSSARY.md", ".ai/knowledge/RULES.md", TESTS_DOC] as const;

const STATE = ".ai/workspace/tasks/T-1/state";

const quiet = (): void => undefined;

export interface ProjectOpts {
  /** T-1's class. */
  readonly cls: string;
  /** Whether T-1 is started in the project's checkout (default) or only filed. */
  readonly started?: boolean;
  /**
   * The knowledge committed on the base: the globals and the convention for `tests/**` (default), the same convention
   * requiring a document nobody wrote (`broken`), or none at all.
   */
  readonly knowledge?: "convention" | "broken" | "none";
}

/** The repository on `main` with its knowledge committed, into the existing directory `dir`; no task yet. */
function buildBase(dir: string, knowledge: NonNullable<ProjectOpts["knowledge"]>): void {
  makeProject(dir, "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "config");
  if (knowledge === "none") return;
  for (const g of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  const requires = knowledge === "broken" ? "requires:\n  - convention-gone\n" : "";
  writeFile(dir, TESTS_DOC, `---\nid: convention-tests\ntype: convention\nstatus: active\npaths:\n  - "tests/**"\n${requires}---\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "knowledge and a convention for tests");
}

/** T-1 filed by the core at `o.cls` in the project `dir`, and started there unless `o.started` is false. */
async function fileTask(dir: string, o: ProjectOpts): Promise<void> {
  await taskNew(coreCtx(dir), ["T-1", "--class", o.cls], async () => "", quiet);
  if (o.started !== false) await taskStart(coreCtx(dir), ["T-1"], quiet);
}

/** Build the project of shape `o` into the existing directory `dir`: a repository on `main`, its knowledge, T-1 filed (and started). */
export async function buildProject(dir: string, o: ProjectOpts): Promise<void> {
  buildBase(dir, o.knowledge ?? "convention");
  await fileTask(dir, o);
}

/**
 * A copy of the project of shape `o`, built once per file by the first test that asks for that shape. The shapes of one
 * knowledge share its repository, built once: a shape is a copy of it with T-1 filed.
 */
export function project(o: ProjectOpts): (t: TestCtx) => Promise<string> {
  const knowledge = o.knowledge ?? "convention";
  return async (t) =>
    copyProject(
      t,
      await prototype(`context-ready-${JSON.stringify(o)}`, async (bt) => {
        const base = prototype(`context-ready-base-${knowledge}`, (b) => {
          const dir = tmpDir(b);
          buildBase(dir, knowledge);
          return dir;
        });
        const dir = copyProject(bt, base);
        await fileTask(dir, o);
        return dir;
      }),
    );
}

/** What a run gave: the refusal's message ("" when it passed) and what it said on stderr. */
export interface GateRun {
  readonly refused: string;
  readonly err: string;
}

async function caught(run: (err: (s: string) => void) => Promise<unknown>): Promise<GateRun> {
  let err = "";
  try {
    await run((s) => (err += s));
    return { refused: "", err };
  } catch (e) {
    if (e instanceof JigError) return { refused: e.message, err };
    throw e;
  }
}

/** The context check of `status ready` for T-1, run from `dir`, in a context of its own. */
export const gate = (dir: string): Promise<GateRun> => caught((err) => contextGate(coreCtx(dir), "T-1", err));

/** `jig task set T-1 <key> <value>` through the core, from `dir`, in a context of its own. */
export const setTask = (dir: string, key: string, value: string): Promise<GateRun> =>
  caught((err) => taskSet(coreCtx(dir), ["T-1", key, value], err));

/** `jig task set T-1 status ready` through the core: every gate of the sign-off, then the status. */
export const ready = (dir: string): Promise<GateRun> => setTask(dir, "status", "ready");

/** `jig context acknowledge --task T-1 --stage <stage> --files <files>` through the core, from `dir`. */
export async function ack(dir: string, stage = "implement", files: readonly string[] = BOUND): Promise<void> {
  const silent = { out: quiet, err: quiet };
  await acknowledge(coreCtx(dir), { task: "T-1", filesArg: files.join(","), filesStdin: false, stage, revoke: false }, async () => "", silent);
}

/** T-1's state file. */
export const stateText = (dir: string): string => readFile(dir, STATE);

/** A key of T-1's state: what follows the colon, trimmed, or undefined. */
export const stateValue = (dir: string, key: string): string | undefined =>
  stateText(dir).split("\n").find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim();

/** T-1's state as a task filed before the check has it: no `context_guard` line. */
export const fileBeforeTheCheck = (dir: string): void =>
  writeFile(dir, STATE, stateText(dir).split("\n").filter((l) => !l.startsWith("context_guard:")).join("\n"));

/** A file under `tests/`, which the convention binds, written and left uncommitted: T-1's change. */
export const addTest = (dir: string, text = "a test\n"): void => writeFile(dir, "tests/a.test.txt", text);
