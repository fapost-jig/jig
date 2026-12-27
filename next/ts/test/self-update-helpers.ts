// The world of an in-process `jig self-update` (core/install/self-update.ts): a bare repository holding fake releases is "the
// network", a work repository publishes to it, and the global jig is a checkout of that repository under a temporary HOME.
//
// The command runs in-process (cmdSelfUpdate) with the real git. Where a run would start an installer or ask a checkout
// `jig version`, the test hands in a fake that records the call (the real installer is run by scenario/self-update*.test.ts).
// It imports only kit.ts, helpers.ts and src/core/, so a test file that imports it stays out of the dispatcher. Nothing here touches
// the machine's own install: HOME, PATH and TMPDIR are the world's own.
//
// Moved from tests/self-update.t.sh (task bash-tests-to-ts-7); the layouts are those of
// adr-20261208-the-machine-wide-install-keeps-one-directory-per-version.

import fs from "node:fs";
import path from "node:path";
import { JigError } from "../src/core/errors.ts";
import { exec as realExec } from "../src/core/exec.ts";
import type { ExecFn, InstallerFn, JigVersionFn } from "../src/core/exec.ts";
import { cmdSelfUpdate } from "../src/core/install/self-update.ts";
import { gitEnv, prototype } from "./kit.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";

/** The scenarios here link `jig` into a bin directory and place skills as links. */
export const real = process.platform !== "win32";

export interface World {
  readonly tmp: string;
  readonly home: string;
  /** "The network": the bare repository the releases are published to. */
  readonly bare: string;
  /** The repository releases are made in. */
  readonly work: string;
  readonly scratch: string;
}

export interface Call {
  readonly cmd: string;
  readonly args: readonly string[];
  /** The variables the caller asked for (not the isolation the world adds). */
  readonly env: Readonly<Record<string, string | undefined>> | undefined;
}

export interface Result {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The installers the run started: the interpreter, the release whose script it is, the arguments after it, and the environment. */
  readonly installs: Array<{ readonly shell: string; readonly of: string; readonly args: string[]; readonly env: Readonly<Record<string, string | undefined>> }>;
  /** Every process the run asked for. */
  readonly calls: Call[];
}

export function gitIn(w: World, dir: string, ...args: string[]): string {
  const r = proc("git", ["-C", dir, ...args], { env: cleanEnv(gitEnv(w.home)) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A bare repository and a work repository that publishes to it, in a temporary HOME. */
export function world(t: { after(fn: () => void): void }): World {
  const tmp = tmpDir(t);
  const w: World = { tmp, home: path.join(tmp, "home"), bare: path.join(tmp, "origin.git"), work: path.join(tmp, "work"), scratch: path.join(tmp, "scratch") };
  for (const d of [w.home, w.work, w.scratch]) fs.mkdirSync(d, { recursive: true });
  gitIn(w, tmp, "init", "-q", "--bare", "-b", "main", w.bare);
  gitIn(w, w.work, "init", "-q", "-b", "main", ".");
  gitIn(w, w.work, "remote", "add", "origin", w.bare);
  return w;
}

/**
 * A world of its own over releases `publish` made once per file: another machine, with a HOME and a checkout of its own, on the same
 * network. The runs only read the network, so the machines of a file may share it.
 */
export function machine(t: { after(fn: () => void): void }, network: string, publish: (w: World) => void): World {
  const shared = prototype(`self-update-${network}`, (bt) => {
    const w = world(bt);
    publish(w);
    return w.tmp;
  });
  const tmp = fs.realpathSync(tmpDir(t));
  const w: World = { tmp, home: path.join(tmp, "home"), bare: path.join(shared, "origin.git"), work: path.join(shared, "work"), scratch: path.join(tmp, "scratch") };
  for (const d of [w.home, w.scratch]) fs.mkdirSync(d, { recursive: true });
  return w;
}

export interface ReleaseOpts {
  /** What the release's `jig version` answers when it is not the label (a tag whose code declares another number). */
  readonly said?: string;
  /** Not tagged: a commit of the development channel. */
  readonly untagged?: boolean;
  /** Its code declares no version: no scripts/lib/version.sh. */
  readonly undeclared?: boolean;
  /** The text of its install.sh; the fake one, which knows the Node step alone, by default. */
  readonly installSh?: string;
  /** The text of its scripts/jig; one that does nothing by default. */
  readonly jig?: string;
}

/** An installer that knows the Node step alone, as every release since 0.51.2's follower does, and says whose it is. */
const installSh = (label: string): string => `#!/bin/sh\n# install.sh of ${label}: --runtime-only places Node and nothing else\nexit 0\n`;

const put = (w: World, rel: string, text: string, mode = 0o644): void => {
  const file = path.join(w.work, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
};

/** Publish a fake release `label`: a framework tree that declares `label`, the skill it places, and the tag `v<label>`. */
export function release(w: World, label: string, o: ReleaseOpts = {}): void {
  put(w, "skills/.keep", "");
  put(w, "skills/jig-pr-review/SKILL.md", `skill of ${label}\n`);
  put(w, "templates/.keep", "");
  put(w, "scripts/jig", o.jig ?? "#!/usr/bin/env bash\n", 0o755);
  if (o.undeclared !== true) put(w, "scripts/lib/version.sh", `JIG_VERSION="${label}"\n`);
  put(w, "install.sh", o.installSh ?? installSh(label), 0o755);
  put(w, "scripts/SAID", `${o.said ?? label}\n`);
  gitIn(w, w.work, "add", "-A");
  gitIn(w, w.work, "commit", "-q", "-m", `release ${label}`);
  if (o.untagged !== true) gitIn(w, w.work, "tag", `v${label}`);
  gitIn(w, w.work, "push", "-q", "origin", "main", "--tags");
}

/** An ordinary commit that keeps the declared version and carries no tag. */
export function plainCommit(w: World, name: string): void {
  put(w, `${name}.txt`, `${name}\n`);
  gitIn(w, w.work, "add", "-A");
  gitIn(w, w.work, "commit", "-q", "-m", name);
  gitIn(w, w.work, "push", "-q", "origin", "main", "--tags");
}

export const share = (w: World): string => path.join(w.home, ".local", "share");
export const bin = (w: World): string => path.join(w.home, ".local", "bin");
/** 0.51.2's install root: one checkout. */
export const root = (w: World): string => path.join(share(w), "jig");

/** 0.51.2's layout: one checkout at the install root at `ref` (a tag detaches it, a branch tracks it), and the link to its dispatcher. */
export function legacyAt(w: World, ref: string): string {
  fs.mkdirSync(share(w), { recursive: true });
  fs.mkdirSync(bin(w), { recursive: true });
  gitIn(w, w.tmp, "clone", "-q", "--branch", ref, w.bare, root(w));
  fs.symlinkSync("../share/jig/scripts/jig", path.join(bin(w), "jig"));
  return fs.realpathSync(root(w));
}

/** Where an install is: the root that holds `versions/`, and the directory of the `jig` link. */
export interface Place {
  readonly root: string;
  readonly bin: string;
}

/** The layout of adr-20261208: `ref` (a release tag or a branch) in a folder of `versions/` the link selects. */
export function versionAt(w: World, ref: string, at: Place = { root: root(w), bin: bin(w) }): string {
  const dir = path.join(at.root, "versions", ref.replace(/^v/, ""));
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(at.bin, { recursive: true });
  gitIn(w, w.tmp, "clone", "-q", "--branch", ref, w.bare, dir);
  fs.symlinkSync(path.relative(at.bin, path.join(dir, "scripts", "jig")), path.join(at.bin, "jig"));
  return fs.realpathSync(dir);
}

/** Version `main` of the development channel, a checkout in `versions/main` the link selects. */
export const branchVersion = (w: World): string => versionAt(w, "main");

/** A scripts/jig that answers `jig version` as a release does. */
export const answers = (label: string, status = 0): string => `#!/usr/bin/env bash\ncase "\${1:-}" in version) echo "jig ${label}" ;; esac\nexit ${status}\n`;

/** What `jig version` says for a release of the fake world: the line `scripts/SAID` holds; nothing when it is not there. */
const said: JigVersionFn = (dir) => {
  try {
    return Promise.resolve(fs.readFileSync(path.join(dir, "scripts", "SAID"), "utf8").trim());
  } catch {
    return Promise.resolve(undefined);
  }
};

export interface RunOpts {
  readonly lib?: string;
  /** Extra variables of the run's environment. */
  readonly env?: Record<string, string>;
  /** The release in 0.51.2's checkout is really asked `jig version`: its scripts/jig runs (`answers`), instead of SAID being read. */
  readonly probe?: boolean;
  /** What the installer does besides recording its call, and its exit status when it is not 0. */
  readonly installer?: (call: Result["installs"][number]) => number | void;
}

/** `jig self-update <args>` in-process, as `runSelfUpdate` runs it: a refusal is `jig: error: <message>` and status 1. */
export async function selfUpdate(w: World, args: readonly string[] = [], o: RunOpts = {}): Promise<Result> {
  let out = "";
  let err = "";
  const installs: Result["installs"] = [];
  const calls: Call[] = [];
  const exec: ExecFn = (cmd, a, opts = {}) => {
    calls.push({ cmd, args: [...a], env: opts.env });
    return realExec(cmd, a, { ...opts, env: { ...gitEnv(w.home), ...opts.env } });
  };
  const install: InstallerFn = (shell, a, opts) => {
    const whose = /^# install\.sh of (\S+):/m.exec(fs.readFileSync(a[0] as string, "utf8"))?.[1] ?? "unknown";
    const call = { shell, of: whose, args: a.slice(1) as string[], env: opts.env };
    installs.push(call);
    return Promise.resolve(o.installer?.(call) || 0);
  };
  let code: number;
  try {
    code = await cmdSelfUpdate({
      args,
      env: { HOME: w.home, PATH: bin(w), TMPDIR: w.scratch, ...o.env },
      cwd: w.tmp,
      exec,
      lib: o.lib,
      out: (s) => (out += s),
      err: (s) => (err += s),
      install,
      ...(o.probe === true ? {} : { version: said }),
    });
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    err += `jig: error: ${e.message}\n`;
    code = 1;
  }
  return { code, out, err, installs, calls };
}
