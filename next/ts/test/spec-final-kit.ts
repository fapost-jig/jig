// What the tests of an epic's final `jig spec ship` of the new kind share (convention-test-layers; spec-final-*.test.ts): an
// epic on the direct flow over the base project of promote-kit.ts, its spec removed as `jig spec epic --finish` leaves it,
// ready for one ship, at `agent.git: merge` in an unattended clone. The ship itself is `specShipRun` of epic-kit.ts, or
// `shipWith` for a test that has something happen while it runs. It imports only the kits and src/core/, so a test file that
// imports it stays out of the dispatcher.

import { JigError } from "../src/core/errors.ts";
import { specShip } from "../src/core/spec/ship.ts";
import { epicFinishRefusal, finishingDeferral } from "../src/core/task/epic-audit.ts";
import { issueFromId } from "../src/core/task/new.ts";
import { programsEnv, stubRules } from "./land-kit.ts";
import { paths } from "../src/core/os/paths.ts";
import { Stub } from "./forge-stub.ts";
import { DIRECT, removalStaged } from "./epic-kit.ts";
import { Hist, promoteScene, rev } from "./promote-kit.ts";
import { copyProject, coreCtx, git, prototype, writeFile } from "./kit.ts";
import type { ForgeRule, TestCtx } from "./kit.ts";

export interface FinalEpic {
  /** The `Release:` line's level; none for a feature epic. */
  readonly release?: string;
  /** A release epic with no commit naming what its notes describe. */
  readonly noNotes?: boolean;
  /** A release epic whose notes describe the commit before main's tip. */
  readonly staleNotes?: boolean;
  /** One more unchecked roadmap item. A `fog:` item is always there. */
  readonly extra?: string;
  /** The `Issue:` line, and the project's `task.issue_pattern` that reads it. */
  readonly issue?: string;
}

const roadmap = (o: FinalEpic): string => {
  const head = ["# Roadmap: x", "", "Destination: x works.", ...(o.issue === undefined ? [] : [`Issue: ${o.issue}`]), "", "Epic: epic/x", ...(o.release === undefined ? [] : [`Release: ${o.release}`])];
  const items = ["- [x] `t-1` — the one item", ...(o.extra === undefined ? [] : [`- [ ] ${o.extra}`]), "- [ ] fog: later — cannot be stated yet"];
  return [...head, "", "## Phase 1 — all", "", ...items, ""].join("\n");
};

/** A copy, that goes with the test, of the project on the epic of `o`, built once per file. */
export function finalEpic(o: FinalEpic = {}): (t: TestCtx) => Promise<string> {
  const key = JSON.stringify(o);
  const config = o.issue === undefined ? DIRECT : `${DIRECT}task.issue_pattern: '[A-Z]+-[0-9]+'\n`;
  const scene = promoteScene(`spec-final-${key}`, () =>
    new Hist().commit("main", "Declare the epic", { ".ai/config.yaml": config, ".ai/specs/x/roadmap.md": roadmap(o) }).branch("epic/x", "main"),
  );
  return async (t) =>
    copyProject(
      t,
      await prototype(`spec-final-ready-to-ship-${key}`, async (bt) => {
        const dir = await scene(bt);
        if (o.release !== undefined && o.noNotes !== true) {
          new Hist("fixture").exists("epic/x").commit("epic/x", `Release notes\n\nRelease-Notes-Through: ${rev(dir, o.staleNotes === true ? "main~1" : "main")}`).apply(dir);
        }
        git(dir, "checkout", "-q", "-f", "epic/x");
        removalStaged(dir);
        writeFile(dir, ".ai/config.local.yaml", "agent.git: merge\nagent.ci_timeout: 0\nautopilot.unattended: true\n");
        return dir;
      }),
    );
}

/** The forge's fake for the project `dir`, and the project's root as the core takes it. */
export const forgeOf = (dir: string): { stub: Stub; root: string } => ({ stub: new Stub(dir), root: paths.fromOs(dir) });

/** What a ship of `shipWith` said and ended with: exit 1 is a refusal, whose message is on `err`. */
export interface Shipped {
  readonly rc: number;
  readonly out: string;
  readonly err: string;
}

/**
 * `specShipRun` of epic-kit.ts for a test that has something happen while the ship runs: <rules> answer the forge before
 * <stub> does, and <beforeAudit> runs where the ship audits the epic's work, after it has read its level.
 */
export async function shipWith(dir: string, stub: Stub, o: { rules?: ForgeRule[]; beforeAudit?: () => void } = {}): Promise<Shipped> {
  const ctx = coreCtx(dir, { forge: { rules: [...(o.rules ?? []), ...stubRules(stub)], calls: [] }, env: programsEnv() });
  const audit: typeof epicFinishRefusal = (c, q) => {
    o.beforeAudit?.();
    return epicFinishRefusal(c, q);
  };
  let out = "";
  let err = "";
  let rc = 0;
  try {
    await specShip(async () => ctx, ["x", "--message-file", "msg.txt"], dir, { out: (t) => (out += t), err: (t) => (err += t) }, issueFromId, audit, finishingDeferral);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    err += `${e.message}\n`;
    rc = 1;
  }
  return { rc, out, err };
}
