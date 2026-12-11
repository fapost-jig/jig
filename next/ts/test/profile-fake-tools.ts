// A test helper for the profile modules that start tools (node, dart): a project in a temporary directory whose tools are
// answered by a script of the test's own, with no program on a PATH and no shell stub.
//
// The seam is the module's own environment prefix (`host.exec`, `run.exec`): every tool a module starts is started behind it
// (core/verify/profile-lib.ts `where`), and so is the `command -v` question `have` asks. The prefix here is `node <fake.cjs>`, so
// each tool call reaches the fake with the tool's name and arguments; the fake answers `--version`, `jest --listTests`, the
// `command -v` question and every other call from a table (`FakeTool`) and appends the call to one log, in order. It runs on
// every platform: nothing is a POSIX script, nothing is looked up on a PATH.

import fs from "node:fs";
import path from "node:path";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileModule, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

/** What a fake tool answers: its `--version` line, its exit code (per first argument too), and how many files `--listTests` lists. */
export interface FakeTool {
  version?: string;
  rc?: number;
  /** The exit code by the tool's first argument (`analyze`, `format`, `test`). */
  rcBy?: Record<string, number>;
  /** `jest --listTests ...` prints this many test paths. */
  related?: number;
}

const FAKE = `"use strict";
const fs = require("node:fs");
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_CFG, "utf8"));
const argv = process.argv.slice(2);
if (argv[0] === "sh") process.exit(cfg.onPath.includes(argv[4]) ? 0 : 1);
const name = argv[0].replace(/^.*[\\\\/]/, "").replace(/\\.(cmd|exe)$/, "");
const args = argv.slice(1);
const tool = cfg.tools[name];
if (tool === undefined) process.exit(127);
if (args[0] === "--version") {
  console.log(tool.version);
  process.exit(0);
}
fs.appendFileSync(cfg.log, [name, ...args].join(" ") + "\\n");
if (args.includes("--listTests")) {
  for (let i = 0; i < (tool.related || 0); i++) console.log("related-" + i + ".test.js");
  process.exit(0);
}
const by = tool.rcBy && tool.rcBy[args[0]];
process.exit(by !== undefined ? by : tool.rc || 0);
`;

type T = { after(fn: () => void): void };

export const changed = (files: string[], fullRun = "") => ({ files, base: "", fullRun });

/** A project directory, its fake tools (`tools`; the names in `onPath` answer `command -v`) and the calls they received. */
export class FakeProject {
  readonly base: string;
  readonly root: string;
  readonly tools: Record<string, FakeTool> = {};
  onPath: string[] = [];
  private readonly log: string;
  private readonly cfg: string;
  private readonly script: string;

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
    this.log = path.join(this.base, "calls.log");
    this.cfg = path.join(this.base, "tools.json");
    this.script = path.join(this.base, "fake.cjs");
    fs.writeFileSync(this.script, FAKE);
  }

  /** A project file (and its directories); empty by default. */
  file(rel: string, text = ""): this {
    fs.mkdirSync(path.dirname(path.join(this.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(this.root, rel), text);
    return this;
  }

  /** A fake tool, on the PATH of the run (`command -v` answers yes) unless `local`: then it is only the file `rel` of the project. */
  tool(name: string, answer: FakeTool, local?: string): this {
    this.tools[name] = answer;
    if (local === undefined) this.onPath.push(name);
    else this.file(local);
    return this;
  }

  /** The calls the tools received, `<tool> <arguments>` each, in order (`--version` questions are not calls). */
  calls(): string[] {
    return fs.existsSync(this.log) ? fs.readFileSync(this.log, "utf8").split("\n").filter((l) => l !== "") : [];
  }

  /** The calls of one tool. */
  callsOf(tool: string): string[] {
    return this.calls().filter((c) => c === tool || c.startsWith(`${tool} `));
  }

  run(over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
    fs.writeFileSync(this.cfg, JSON.stringify({ tools: this.tools, onPath: this.onPath, log: this.log }));
    const input: ProfileInput = { name: this.name, dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: this.table, streams: "merged", ...over };
    const env: Record<string, string | undefined> = { PATH: "", FAKE_CFG: this.cfg, ...(process.env["SystemRoot"] !== undefined ? { SystemRoot: process.env["SystemRoot"] } : {}) };
    return this.module(input, { root: this.root, env, tmpDir: this.base, exec: { prefix: [process.execPath, this.script], token: "" } });
  }

  /** The plan of the same run: what would run, nothing started. */
  explain(over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
    return this.run({ explain: true, streams: "separate", ...over });
  }
}
