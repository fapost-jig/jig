// What the tests of `jig task ship` of the new kind share beyond land-kit.ts (convention-test-layers; ship-*.test.ts): a run of
// the ship over a copy of a base project (`landBase("direct" | "release" | "unshipped")`), whole through `taskShip` or phase by
// phase through `Shipment`, the `gh` of a machine that holds several accounts, the files of the commit a merge shipped, and a
// commit that lands on origin's main while a ship is under way, the phases of a commit and of a send, what a ship that sent
// nothing leaves, and the checks of the shipping record. It imports only kit.ts, helpers.ts, forge-stub.ts, land-kit.ts
// and src/core/, so a test file that imports it stays out of the dispatcher.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import type { ExecCmd, ExecFn, ExecResult } from "../src/core/exec.ts";
import { Forge } from "../src/core/forge/forge.ts";
import { readSteps } from "../src/core/runsteps.ts";
import { Shipment, Temps, shipArgs, taskShip } from "../src/core/task/ship.ts";
import type { ShipFacts, ShipMessage } from "../src/core/task/ship.ts";
import { Stub } from "./forge-stub.ts";
import { gitEnv, git } from "./kit.ts";
import type { CoreCtx, CoreCtxOpts, TestCtx } from "./kit.ts";
import { configSet, landRun, localSet, refusal } from "./land-kit.ts";
import { cleanEnv, gitConfigEnv, proc } from "./helpers.ts";

/** The command line of `jig task ship T-1 --message-file msg.txt`, to which a test adds its own arguments. */
export const SHIP = ["T-1", "--message-file", "msg.txt"];

/** What a whole ship said and ended with: its exit status (1 for a refusal, whose message is on `err`), stdout and stderr, and both in one. */
export interface ShipResult {
  readonly rc: number;
  readonly out: string;
  readonly err: string;
  readonly all: string;
}

/** A run of the ship over a project: a context whose `gh` and `glab` are `stub`, and the lines collected. */
export interface ShipRun {
  readonly ctx: CoreCtx;
  readonly stub: Stub;
  readonly forge: Forge;
  /** What the run said on stdout and on stderr so far. */
  out(): string;
  err(): string;
  /** `jig task ship T-1 --message-file msg.txt <extra>` whole. */
  ship(...extra: string[]): Promise<ShipResult>;
  /** `jig task ship <argv>` whole, the arguments as given. */
  shipArgv(argv: readonly string[]): Promise<ShipResult>;
  /** The phases of a ship of `ship(...extra)`, over this run's forge and lines. */
  shipment(...extra: string[]): Shipment;
}

/** What a refusal said, or "": the ship's own message. */
const said = (e: unknown): string => {
  if (e instanceof JigError) return `${e.message}\n`;
  throw e;
};

/**
 * A run of the core's ship over the project `dir` (a copy of a base of land-kit.ts): the fake forge is `stub`, found as the
 * programs `gh` and `glab` on PATH, the lines of the run are collected, and the files the ship copies are removed with the
 * test. A second ship is a second `shipRun`: a second command, which remembers nothing of the first.
 */
export function shipRun(t: TestCtx, dir: string, o: { stub?: Stub; env?: Record<string, string>; wrapExec?: CoreCtxOpts["wrapExec"] } = {}): ShipRun {
  // The head of the pull request is HEAD of the project unless the test says otherwise: landRun would take the one a ship recorded.
  const stub = o.stub ?? new Stub(dir);
  const head = stub.head;
  const r = landRun(dir, { ...o, stub });
  r.stub.head = head;
  let out = "";
  let err = "";
  const put = (s: string): void => {
    out += s;
  };
  const say = (s: string): void => {
    err += s;
  };
  const forge = new Forge(r.ctx, { at: undefined }, say);
  const temps = new Temps(r.ctx.env);
  t.after(() => temps.clean());
  const run: ShipRun = {
    ctx: r.ctx,
    stub: r.stub,
    forge,
    out: () => out,
    err: () => err,
    shipArgv: async (argv) => {
      let rc: number;
      try {
        rc = await taskShip(r.ctx, argv, dir, put, say);
      } catch (e) {
        err += said(e);
        rc = 1;
      }
      return { rc, out, err, all: out + err };
    },
    ship: (...extra) => run.shipArgv([...SHIP, ...extra]),
    shipment: (...extra) => new Shipment(r.ctx, shipArgs([...SHIP, ...extra], dir), dir, temps, put, say, forge),
  };
  return run;
}

/**
 * The phases of a ship up to the commit's: the level, the gates and the message, as a test of the phase after them starts. A
 * stop (exit 3 at `none`) is a failure here: the test asked for a ship that goes on.
 */
export async function prepared(run: ShipRun, ...extra: string[]): Promise<{ sh: Shipment; f: ShipFacts; m: ShipMessage }> {
  const sh = run.shipment(...extra);
  const lv = await sh.level();
  if ("rc" in lv) throw new Error(`the ship stopped at the level: exit ${lv.rc}\n${run.err()}`);
  const f = await sh.gates(lv);
  if ("rc" in f) throw new Error(`the ship stopped at the gates: exit ${f.rc}\n${run.err()}`);
  return { sh, f, m: await sh.message(f) };
}

/**
 * `Forge.shipPr` as `Shipment.send` calls it for T-1 after the ship has said what it sends (a commit of the task is ahead of the base):
 * the url the forge answers, or its refusal. Where the pull request's body is read from is a file of the clone's runtime.
 */
export async function openPr(run: ShipRun, dir: string, o: { base?: string; say?: (s: string) => void } = {}): Promise<string> {
  run.forge.shipSends = "1 commit(s) on task/T-1";
  const body = path.join(dir, ".ai", "runtime", "pr-body.txt");
  fs.mkdirSync(path.dirname(body), { recursive: true });
  fs.writeFileSync(body, "");
  return run.forge.shipPr("task ship", "task/T-1", o.base ?? "main", "Ship T-1", body, o.say ?? (() => undefined), { draft: false, reviewers: "", syncDraft: true });
}

/** The commit the project is at. */
export const headOf = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();

/** The bare origin has the branch (read there, so a project whose origin reads as GitHub's is not asked over the network). */
export const originHas = (dir: string, branch: string): boolean => git(path.join(dir, "origin.git"), "for-each-ref", "--format=%(refname)", `refs/heads/${branch}`).trim() !== "";

/** The commit origin's main is at. */
export const originMain = (dir: string): string => git(path.join(dir, "origin.git"), "rev-parse", "refs/heads/main").trim();

/** The files of the commit the merge level shipped: the one by its message, which the reflog still holds after the merge. */
export const shippedFiles = (dir: string): string => git(dir, "show", "--name-only", "--format=", shippedCommit(dir)).trim();

/** The commit the merge level shipped, by its message (`Ship T-1`): after the merge the checkout is back on main and the task's branch is gone. */
export const shippedCommit = (dir: string): string => git(dir, "log", "-g", "-1", "--format=%H", "--grep=^Ship T-1", "HEAD").trim();

let advances = 0;

/**
 * `rship_advance_origin <subject>`: an empty commit lands on origin's main, written into the bare repository by one
 * `git fast-import` (what another person's push does); this clone's own main stays where it was.
 */
export function advanceOrigin(dir: string, subject: string): void {
  const origin = path.join(dir, "origin.git");
  const stream = `commit refs/heads/main\ncommitter jig-tests <tests@jig.invalid> ${1700001000 + ++advances} +0000\ndata ${Buffer.byteLength(subject)}\n${subject}\nfrom refs/heads/main^0\n\n`;
  const r = proc("git", ["fast-import", "--quiet"], { cwd: origin, env: cleanEnv(gitEnv(dir)), input: stream });
  if (r.code !== 0) throw new Error(`git fast-import: ${r.stderr}`);
}

const done = (code: number, stdout = "", stderr = ""): Promise<ExecResult> => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });

/**
 * `ship_ambiguous_setup`'s `gh`: three accounts, alice (active) and bob and carol, of which only bob and carol may push; the
 * token of each is `tok-<login>`, and `api user` answers as the token says (carol without one, as the account the
 * environment's own token names). The project reads as GitHub's example/example to Jig while git still reaches the bare
 * origin. Every `gh` call is logged as `<arguments> GH_TOKEN=<value>`; `refuse` makes `pr create` fail the way GitHub does for
 * an account that is not a collaborator. Each `run` is a ship of its own over the same fake forge (`stub`).
 */
export function accounts(
  t: TestCtx,
  dir: string,
  o: { refuse?: boolean; stub?: Stub } = {},
): { run(extra: readonly string[], env?: Record<string, string>): Promise<ShipResult>; forgeRun(env?: Record<string, string>): ShipRun; tokenLog: string[]; stub: Stub } {
  const origin = path.join(dir, "origin.git");
  // Fetches go to GitHub's URL (rewritten to the bare repository below); pushes go to the bare repository itself.
  git(dir, "remote", "set-url", "origin", "https://github.com/example/example.git");
  git(dir, "remote", "set-url", "--push", "origin", origin);
  const stub = o.stub ?? new Stub(dir);
  const tokenLog: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "gh") {
      const token = opts.env?.["GH_TOKEN"] ?? "";
      tokenLog.push(`${args.join(" ")} GH_TOKEN=${token}`);
      if (args[0] === "auth" && args[1] === "status") {
        return done(0, ["github.com", ...["alice", "bob", "carol"].flatMap((a) => [`  Logged in to github.com account ${a} (keyring)`, `  - Active account: ${a === "alice"}`])].join("\n") + "\n");
      }
      if (args[0] === "auth" && args[1] === "token") {
        const user = args[args.indexOf("--user") + 1] ?? "";
        return ["alice", "bob", "carol"].includes(user) ? done(0, `tok-${user}\n`) : done(1);
      }
      if (args[0] === "api" && args.includes("user")) return done(0, token.startsWith("tok-") ? `${token.slice(4)}\n` : "carol\n");
      if (args[0] === "api") return done(0, token === "tok-bob" || token === "tok-carol" ? "true false false\n" : "false false false\n");
      if (o.refuse === true && args[0] === "pr" && args[1] === "create") return done(1, "", "pull request create failed: GraphQL: must be a collaborator (createPullRequest)\n");
    }
    if (cmd === "git" && !args.includes("get-url") && !args.includes("config")) {
      const env = { ...opts.env, ...gitConfigEnv(`url.${origin}.insteadOf`, "https://github.com/example/example.git") };
      return inner(cmd, args, { ...opts, env });
    }
    return inner(cmd, args, opts);
  };
  return {
    tokenLog,
    stub,
    run: (extra, env = {}) => shipRun(t, dir, { stub, env, wrapExec }).ship(...extra),
    forgeRun: (env = {}) => shipRun(t, dir, { stub, env, wrapExec }),
  };
}

/** The text of a file of the project. */
export const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");

/**
 * The shipping record as the ship's wait for CI sees it: the first `pr checks` of the forge copies what the record holds then
 * (its text and the files beside it), as the bash tests' `gh-hook-checks.sh` did. Read `seen` once the ship is over.
 */
export function watchRecord(dir: string, run: ShipRun): { text: string | undefined; listing: string[] | undefined } {
  const seen: { text: string | undefined; listing: string[] | undefined } = { text: undefined, listing: undefined };
  const records = path.join(dir, ".ai", "runtime", "shipping");
  run.ctx.forge.rules.unshift({
    cmd: "gh",
    match: /^pr checks/,
    answer: (args) => {
      if (seen.text === undefined && fs.existsSync(path.join(records, "T-1"))) {
        seen.text = fs.readFileSync(path.join(records, "T-1"), "utf8");
        seen.listing = fs.readdirSync(records);
      }
      return run.stub.gh(args);
    },
  });
  return seen;
}

/** Where a ship says it is each time it asks git or the forge something, each place once; for `shipRun`'s `wrapExec`. */
export function watchSteps(dir: string): { readonly at: string[]; readonly wrapExec: NonNullable<CoreCtxOpts["wrapExec"]> } {
  const at: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    for (const s of readSteps(dir)) if (`${s.task}: ${s.step}` !== at.at(-1)) at.push(`${s.task}: ${s.step}`);
    return inner(cmd, args, opts);
  };
  return { at, wrapExec };
}

/** The phases up to the commit, then the commit, in a run of its own; the run says what it said. */
export async function commitPhase(t: TestCtx, dir: string, ...extra: string[]): Promise<ShipRun> {
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run, ...extra);
  await sh.commit(f, m);
  return run;
}

/** The refusal of the commit phase. */
export async function refusedCommit(t: TestCtx, dir: string, ...extra: string[]): Promise<{ run: ShipRun; message: string }> {
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run, ...extra);
  const r = await refusal(sh.commit(f, m));
  return { run, message: r.message };
}

/** Nothing was sent: origin has no branch of the task and the forge was asked nothing. */
export function sentNothing(dir: string, run: ShipRun): void {
  assert.ok(!originHas(dir, "task/T-1"), "the branch must not be pushed");
  assert.deepEqual(run.ctx.forge.calls, [], "the forge must not be asked anything");
}

/** A tracked change in the project's config that the index leaves out, beside the staged ship.txt. */
export const leaveOut = (dir: string): void => fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "tracked edit\n");

/** The phases up to and including the commit, then `send`: what it answered. */
export async function sendPhase(run: ShipRun): Promise<{ answer: Awaited<ReturnType<ReturnType<ShipRun["shipment"]>["send"]>> }> {
  const { sh, f, m } = await prepared(run);
  await sh.commit(f, m);
  return { answer: await sh.send(f, m) };
}

/**
 * What a ship that waited for CI left of its shipping record: a pid, a start, one numeric deadline, no temporary file beside it,
 * and the record gone once the wait ended. `seen` is what `watchRecord` collected.
 */
export function assertShippingRecord(dir: string, seen: { text: string | undefined; listing: string[] | undefined }): void {
  assert.ok(seen.text !== undefined, "no record while the ship waited");
  assert.ok(/^pid: /m.test(seen.text), seen.text);
  assert.ok(/^since: 20/m.test(seen.text), seen.text);
  assert.equal(seen.text.split("\n").filter((l) => /^deadline: [0-9]+$/.test(l)).length, 1, "the record carries a numeric deadline");
  assert.deepEqual(seen.listing, ["T-1"], "no temporary file is left beside the record");
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "runtime", "shipping", "T-1")), "the record goes when the wait ends");
}

/** Set the project `dir` to `git.staging_land: external`, staged with the task's change, at the git level `level`. */
export function externalLand(dir: string, level: string): void {
  configSet(dir, "git.staging_land", "external");
  git(dir, "add", ".ai/config.yaml");
  localSet(dir, "agent.git", level);
}
