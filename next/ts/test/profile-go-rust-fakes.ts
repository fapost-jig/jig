// A test helper for the go and rust profile modules: profile-fake-tools.ts, extended with what those two need and the base fake
// does not answer — canned stdout for a tool's own questions (`go version`, `cargo fmt --version`, `go list -f ...`) and the
// `sh -c pwd` the go module asks under an environment prefix. Same seam: the module's `host.exec` prefix is `node <fake.cjs>`, no
// program on a PATH, no shell stub, so it runs on every platform. Every call a tool receives, probes included, is logged in order.
//
// Written for tests/profile-go.t.sh and tests/profile-rust.t.sh (task bash-tests-to-ts-6); the base helper is not edited.

import fs from "node:fs";
import path from "node:path";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileModule, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

/** What a fake tool answers: stdout and exit code per exact argument line (`answers`), then per first argument (`rcBy`), then `rc`. */
export interface Tool {
  /** `args.join(" ")` -> what the call prints and exits with. */
  answers?: Record<string, { out?: string; rc?: number }>;
  rcBy?: Record<string, number>;
  rc?: number;
  /** `go list -f '{{.ImportPath}} ...'` and `go list -f '{{.Dir}} {{join .Deps ...}}'` print these lines (`%ROOT%` is the project's directory); unset: exit 1. */
  listImp?: string;
  listDep?: string;
}

const FAKE = `"use strict";
const fs = require("node:fs");
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_CFG, "utf8"));
const argv = process.argv.slice(2);
if (argv[0] === "sh") {
  if (argv[1] === "-c" && argv[2] === "pwd") { console.log(cfg.root); process.exit(0); }
  process.exit(cfg.onPath.includes(argv[4]) ? 0 : 1);
}
const name = argv[0].replace(/^.*[\\\\/]/, "").replace(/\\.(cmd|exe)$/, "");
const args = argv.slice(1);
const tool = cfg.tools[name];
if (tool === undefined) process.exit(127);
fs.appendFileSync(cfg.log, [name, ...args].join(" ") + "\\n");
const say = (s) => process.stdout.write(s.split("%ROOT%").join(cfg.root));
const hit = tool.answers && tool.answers[args.join(" ")];
if (hit) { if (hit.out !== undefined) say(hit.out + "\\n"); process.exit(hit.rc || 0); }
if (name === "go" && args[0] === "list") {
  const text = String(args[2]).includes("ImportPath") ? tool.listImp : tool.listDep;
  if (text === undefined) process.exit(1);
  say(text + "\\n");
  process.exit(0);
}
const by = tool.rcBy && tool.rcBy[args[0]];
process.exit(by !== undefined ? by : tool.rc || 0);
`;

type T = { after(fn: () => void): void };

export const changed = (files: string[], fullRun = "") => ({ files, base: "", fullRun });

/** A project directory, its fake tools (`tools`; the names in `onPath` answer `command -v`) and the calls they received. */
export class Project {
  readonly base: string;
  readonly root: string;
  readonly tools: Record<string, Tool> = {};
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

  /** A fake tool on the PATH of the run (`command -v` answers yes). */
  tool(name: string, answer: Tool): this {
    this.tools[name] = answer;
    this.onPath.push(name);
    return this;
  }

  /** Every call the tools received, `<tool> <arguments>` each, in order (probes and version questions included). */
  calls(): string[] {
    return fs.existsSync(this.log) ? fs.readFileSync(this.log, "utf8").split("\n").filter((l) => l !== "") : [];
  }

  /** The calls that start one of `prefixes` (the checks, not the probes). */
  runs(...prefixes: string[]): string[] {
    return this.calls().filter((c) => prefixes.some((p) => c === p || c.startsWith(`${p} `)));
  }

  run(over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
    fs.writeFileSync(this.cfg, JSON.stringify({ tools: this.tools, onPath: this.onPath, log: this.log, root: this.root }));
    const input: ProfileInput = { name: this.name, dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: this.table, streams: "merged", ...over };
    const env: Record<string, string | undefined> = { PATH: "", FAKE_CFG: this.cfg, ...(process.env["SystemRoot"] !== undefined ? { SystemRoot: process.env["SystemRoot"] } : {}) };
    return this.module(input, { root: this.root, env, tmpDir: this.base, exec: { prefix: [process.execPath, this.script], token: "" } });
  }

  /** The plan of the same run: what would run, nothing started. */
  explain(over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
    return this.run({ explain: true, streams: "separate", ...over });
  }
}
