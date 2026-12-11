// The one fake of the tools a profile module starts, for every profile test: a project in a temporary directory whose tools are
// answered by a program of this file, with no program on a PATH and no shell stub.
//
// The seam is the module's own environment prefix (`host.exec`, `run.exec`): every tool a module starts is started behind it
// (core/verify/profile-lib.ts `where`), and so is the `command -v` question `have` asks. The prefix here is `node <fake.cjs> <state>`,
// so each tool call reaches the fake with the tool's name and arguments; the fake answers from a table (`FakeTool`) and appends the
// call to one log, in order. It runs on every platform: nothing is a POSIX script, nothing is looked up on a PATH.
//
// What the fake answers, besides a tool's `--version` and exit code (per first argument too):
//   - canned stdout and exit code for an exact argument line (`answers`: `go version`, `cargo fmt --version`) or for any line that
//     contains a text (`when`: `go list -f ...`); `%ROOT%` in the stdout is the project's directory;
//   - `sh -c 'command -v <tool>'`, the module asking the environment whether it has a tool: yes for the names in `onPath`;
//   - `sh -c pwd`, the working directory of the environment: the project's directory;
//   - the wrappers a project starts through another word: `sh ./gradlew` is answered as the tool `gradlew`, `bundle exec rubocop` as
//     `rubocop`, `bin/rails` as `rails`; a tool registered under a path (`.venv/bin/ruff`, `vendor/bin/phpunit`) answers to that path.
// A `verbatim` fake (the environment of runenv-fake-env.ts) logs every command as it came, probes and unknown tools included.

import fs from "node:fs";
import path from "node:path";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileModule, ProfileResult } from "../src/core/verify/profile-run.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

/** The profile library over a project in a temporary directory holding `files` (a `.ai/config.yaml` is always there). */
export function profiles(t: { after(fn: () => void): void }, files: Record<string, string> = {}): Profiles {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "config.yaml"), "");
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  const ctx: JigCtx = { root: paths.fromOs(root), exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
  return new Profiles(ctx, () => {});
}

/** The table `jig verify` hands the profile `name`: the merged rows of the stock profiles/<name>/profile.yaml. */
export const stockTable = (t: { after(fn: () => void): void }, name: string): MergedRow[] => profiles(t).merged(path.join(repoRoot, "profiles", name), []);

/** The verdict detail of a check a profile.yaml does not name. */
export const GAP = (role: string): string => `profile.yaml names no check '${role}'; carry your edits onto the stock profile's new profile.yaml`;

/** What a fake tool answers. */
export interface FakeTool {
  /** What `--version` prints (the line is the whole answer; a banner may start with a blank line). */
  version?: string;
  /** The exit code of every other call; 0 by default. */
  rc?: number;
  /** The exit code by the tool's first argument (`analyze`, `format`, `test`). */
  rcBy?: Record<string, number>;
  /** `jest --listTests ...` prints this many test paths. */
  related?: number;
  /** Stdout and exit code per exact argument line (`args.join(" ")`). */
  answers?: Record<string, { out?: string; rc?: number }>;
  /** Stdout and exit code for the first entry whose text is in the argument line; `%ROOT%` in `out` is the project's directory. */
  when?: ReadonlyArray<{ includes: string; out?: string; rc?: number }>;
}

/** A canned answer for any command whose words, joined by a blank, contain `includes` (a `verbatim` fake: first match wins). */
export interface FakeAnswer {
  readonly includes: string;
  readonly stdout: string;
}

const PROGRAM = String.raw`"use strict";
const fs = require("node:fs");
const [cfgFile, ...raw] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
let words = raw;
if (words[0] === "env" && /^JIG_VERIFY_RUN=/.test(words[1] || "")) words = words.slice(2);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const base = (w) => String(w).replace(/^.*[\\/]/, "").replace(/\.(cmd|exe)$/, "");
const say = (s) => process.stdout.write(String(s).split("%ROOT%").join(cfg.root));
const onPath = (name) => (cfg.onPath === null ? hasOwn(cfg.tools, name) : cfg.onPath.indexOf(name) >= 0);
const record = (name, args) => fs.appendFileSync(cfg.log, JSON.stringify({ line: [name].concat(args).join(" "), raw: raw.join(" "), name: name, args: args }) + "\n");
const joined = words.join(" ");
if (cfg.verbatim) record(words[0], words.slice(1));
for (const a of cfg.answers || []) {
  if (joined.indexOf(a.includes) >= 0) { say(a.stdout); process.exit(0); }
}
if (words[0] === "sh" && words[1] === "-c") {
  if (/command -v/.test(words[2] || "")) process.exit(onPath(words[4]) ? 0 : 1);
  if (words[2] === "pwd") { say(cfg.root + "\n"); process.exit(0); }
}
if (!cfg.verbatim) {
  if (words[0] === "sh" && words[1] !== undefined && words[1][0] !== "-") words = words.slice(1);
  if (words[0] === "bundle" && words[1] === "exec") words = words.slice(2);
}
if ((cfg.unrunnable || []).indexOf(words[0]) >= 0) process.exit(126);
const key = hasOwn(cfg.tools, words[0]) ? words[0] : base(words[0]);
if (!hasOwn(cfg.tools, key)) process.exit(127);
const tool = cfg.tools[key];
const args = words.slice(1);
const line = args.join(" ");
const logCall = () => { if (!cfg.verbatim) record(key, args); };
const hit = tool.answers && tool.answers[line];
if (hit) { logCall(); if (hit.out !== undefined) say(hit.out + "\n"); process.exit(hit.rc || 0); }
const versionAsked = cfg.verbatim ? args.some((a) => a === "--version" || a === "version" || a === "-version") : args[0] === "--version";
if (versionAsked && tool.version !== undefined) { say(tool.version + "\n"); process.exit(0); }
logCall();
for (const w of tool.when || []) {
  if (line.indexOf(w.includes) >= 0) { if (w.out !== undefined) say(w.out + "\n"); process.exit(w.rc || 0); }
}
if (args.indexOf("--listTests") >= 0) {
  for (let i = 0; i < (tool.related || 0); i++) console.log("related-" + i + ".test.js");
  process.exit(0);
}
const by = tool.rcBy && tool.rcBy[args[0]];
process.exit(by !== undefined ? by : tool.rc || 0);
`;

/** How a fake environment starts. */
export interface FakeToolsOptions {
  readonly tools?: Record<string, FakeTool>;
  /** The names `command -v` finds; `null`: every tool of the table. */
  readonly onPath?: string[] | null;
  /** Log every command as it came, the unknown ones and the probes too, and answer a version flag wherever it stands. */
  readonly verbatim?: boolean;
  readonly answers?: readonly FakeAnswer[];
  /** Commands (their first word) the environment finds but cannot run: exit 126. */
  readonly unrunnable?: readonly string[];
  /** The directory `sh -c pwd` and `%ROOT%` stand for. */
  readonly root?: string;
}

interface Record_ {
  line: string;
  raw: string;
  name: string;
  args: string[];
}

/** The fake environment in `dir`: its program, its state and its log. `prefix` is what a module takes as `host.exec.prefix`. */
export class FakeTools {
  readonly prefix: string[];
  tools: Record<string, FakeTool>;
  onPath: string[] | null;
  answers: readonly FakeAnswer[];
  unrunnable: readonly string[];
  root: string;
  private readonly verbatim: boolean;
  private readonly cfg: string;
  private readonly log: string;

  constructor(dir: string, o: FakeToolsOptions = {}) {
    const program = path.join(dir, "fake.cjs");
    this.cfg = path.join(dir, "tools.json");
    this.log = path.join(dir, "calls.log");
    this.tools = o.tools ?? {};
    this.onPath = o.onPath === undefined ? [] : o.onPath;
    this.answers = o.answers ?? [];
    this.unrunnable = o.unrunnable ?? [];
    this.verbatim = o.verbatim ?? false;
    this.root = o.root ?? dir;
    fs.writeFileSync(program, PROGRAM);
    this.prefix = [process.execPath, program, this.cfg];
    this.sync();
  }

  /** Write what the environment holds, for the next call to read; `run` does it, and so does `setTools`. */
  sync(): void {
    const state = { tools: this.tools, onPath: this.onPath, log: this.log, root: this.root, verbatim: this.verbatim, answers: this.answers, unrunnable: this.unrunnable };
    fs.writeFileSync(this.cfg, JSON.stringify(state));
  }

  /** Replace what the environment holds; the log stays. */
  setTools(tools: Record<string, FakeTool>): void {
    this.tools = tools;
    this.sync();
  }

  private records(): Record_[] {
    if (!fs.existsSync(this.log)) return [];
    return fs.readFileSync(this.log, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record_);
  }

  /** The calls, `<tool> <arguments>` each, in order (a version question is not one; a verbatim fake logs every command). */
  calls(): string[] {
    return this.records().map((r) => r.line);
  }

  /** Every command as it arrived, the run token (`env JIG_VERIFY_RUN=<token>`) included. */
  rawCalls(): string[] {
    return this.records().map((r) => r.raw);
  }

  /** The arguments of each call of one tool, one list per call: a path with a space stays one argument. */
  argv(tool: string): string[][] {
    return this.records().filter((r) => r.name === tool).map((r) => r.args);
  }

  clear(): void {
    fs.rmSync(this.log, { force: true });
  }
}

type T = { after(fn: () => void): void };

export const changed = (files: string[], fullRun = "") => ({ files, base: "", fullRun });

/** A project directory, its fake tools (`tools`; the names in `onPath` answer `command -v`) and the calls they received. */
export class FakeProject {
  readonly base: string;
  readonly root: string;
  readonly env: FakeTools;
  private readonly module: ProfileModule;
  private readonly name: string;
  private readonly table: MergedRow[];

  constructor(t: T, module: ProfileModule, name: string, table: MergedRow[]) {
    this.module = module;
    this.name = name;
    this.table = table;
    this.base = tmpDir(t);
    this.root = path.join(this.base, "proj");
    fs.mkdirSync(this.root, { recursive: true });
    this.env = new FakeTools(this.base, { root: this.root });
  }

  get tools(): Record<string, FakeTool> {
    return this.env.tools;
  }

  get onPath(): string[] {
    return this.env.onPath ?? [];
  }

  set onPath(names: string[]) {
    this.env.onPath = names;
  }

  /** A project file (and its directories); empty by default. */
  file(rel: string, text = ""): this {
    fs.mkdirSync(path.dirname(path.join(this.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(this.root, rel), text);
    return this;
  }

  /**
   * A fake tool, on the PATH of the run (`command -v` answers yes) unless `local`: then it is only the file `local` of the project,
   * the way a project's own `vendor/bin/phpunit` or `.venv/bin/ruff` is. A tool whose name is a path answers to that path.
   */
  tool(name: string, answer: FakeTool, local?: string): this {
    this.env.tools[name] = answer;
    if (local === undefined) this.onPath.push(name);
    else this.file(local);
    return this;
  }

  /** The calls the tools received, `<tool> <arguments>` each, in order (`--version` questions are not calls). */
  calls(): string[] {
    return this.env.calls();
  }

  /** The calls of one tool. */
  callsOf(tool: string): string[] {
    return this.calls().filter((c) => c === tool || c.startsWith(`${tool} `));
  }

  /** The calls that start one of `prefixes` (the checks, not the probes). */
  runs(...prefixes: string[]): string[] {
    return this.calls().filter((c) => prefixes.some((p) => c === p || c.startsWith(`${p} `)));
  }

  /** The arguments of each call of one tool, one list per call. */
  argv(tool: string): string[][] {
    return this.env.argv(tool);
  }

  clear(): void {
    this.env.clear();
  }

  run(over: Partial<ProfileInput> = {}, env: Record<string, string | undefined> = {}): Promise<ProfileResult> {
    this.env.sync();
    const input: ProfileInput = { name: this.name, dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: this.table, streams: "merged", ...over };
    const hostEnv: Record<string, string | undefined> = { PATH: "", ...(process.env["SystemRoot"] !== undefined ? { SystemRoot: process.env["SystemRoot"] } : {}), ...env };
    return this.module(input, { root: this.root, env: hostEnv, tmpDir: this.base, exec: { prefix: this.env.prefix, token: "" } });
  }

  /** The plan of the same run: what would run, nothing started. */
  explain(over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
    return this.run({ explain: true, streams: "separate", ...over });
  }
}
