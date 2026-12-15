// What the `jig verify` test files share (task bash-tests-to-ts-6, moved from tests/verify.t.sh at v0.51.2): `jigIn` and `verify` run
// the command in-process in a project, with a PATH of its own and a result of exit code and output; `installProject`, `installedCopy`
// and `installFrom` build a project `jig init` installed (a copy built once per process, or from a released source); and the small
// fixtures: `write`, `commitAll`, a probe profile, a stub shellcheck, `NO_DOCKER_PATH`.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { gitEnv, git } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

export interface Verdict {
  readonly code: number;
  /** stdout and stderr together, in the order written: the `$OUT` of the bash tests. */
  readonly out: string;
  readonly err: string;
}

/** Programs a run here must not find: a container runtime a detector would ask, and a global `jig` a project's jig reads its source from. */
const HIDDEN = /^(docker|docker-compose|podman|devcontainer|ddev|lando|herd|jig)(-.*|\.exe|\.cmd)?$/;

/**
 * The PATH of a run here: this one without a directory that holds docker or a global `jig`, so no detector asks this machine's
 * containers and a project's own jig reads no other framework source. A directory left out often holds bash, git and the core tools
 * too (`/usr/bin` on a CI runner holds docker): outside Windows the other programs of those directories are linked into one
 * directory of this process, kept on the PATH in their place.
 */
export const NO_DOCKER_PATH = ((): string => {
  const dirs = (process.env["PATH"] ?? "").split(path.delimiter).filter((d) => d !== "");
  const hides = (d: string): boolean => fs.existsSync(path.join(d, "docker")) || fs.existsSync(path.join(d, "jig"));
  const kept = dirs.filter((d) => !hides(d));
  const left = dirs.filter(hides);
  if (left.length === 0 || process.platform === "win32") return kept.join(path.delimiter);
  const links = fs.mkdtempSync(path.join(os.tmpdir(), "jig-ts-path-"));
  process.on("exit", () => fs.rmSync(links, { recursive: true, force: true }));
  for (const d of left) {
    let names: string[];
    try {
      names = fs.readdirSync(d);
    } catch {
      continue;
    }
    for (const name of names) {
      if (HIDDEN.test(name) || fs.existsSync(path.join(links, name))) continue;
      try {
        fs.symlinkSync(path.join(d, name), path.join(links, name));
      } catch {
        // A name that cannot be linked is left out; the run finds it nowhere, as before.
      }
    }
  }
  return [...kept, links].join(path.delimiter);
})();

export interface RunOpts {
  /** Directories put before the PATH of the run. */
  readonly bin?: readonly string[];
  readonly env?: Record<string, string>;
  /** Where the entry of the command sits; the package's own by default (the checkout above it is the framework source). */
  readonly entryDir?: string;
}

/** `jig <argv>` in-process in `cwd`: real git, a PATH of `opts.bin` before the machine's own (docker left out), the clock not pinned. */
export async function jigIn(cwd: string, argv: readonly string[], opts: RunOpts = {}): Promise<Verdict> {
  let out = "";
  let err = "";
  const code = await run({
    argv: [...argv],
    env: { ...cleanEnv(gitEnv(cwd)), PWD: cwd, PATH: [...(opts.bin ?? []), NO_DOCKER_PATH].join(path.delimiter), ...(opts.env ?? {}) },
    cwd,
    entryDir: opts.entryDir ?? path.join(packageRoot, "src", "cli"),
    io: {
      out: (t) => (out += t),
      err: (t) => {
        out += t;
        err += t;
      },
    },
  });
  return { code, out, err };
}

export const verify = (cwd: string, args: readonly string[], opts: RunOpts = {}): Promise<Verdict> => jigIn(cwd, ["verify", ...args], opts);

export function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

/** `fixture_repo` plus `jig init --from <repoRoot> --unreleased --profiles <profiles>` committed: a clean tree on `main`. */
export async function installProject(t: TestCtx, profiles: string, extra: readonly string[] = []): Promise<string> {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  git(root, "init", "-q", "-b", "main", ".");
  fs.writeFileSync(path.join(root, "README.md"), "# fixture\n");
  commitAll(root, "init");
  const r = await jigIn(root, ["init", "--from", bundledCheckout(), "--unreleased", "--profiles", profiles, ...extra]);
  assert.equal(r.code, 0, r.out);
  commitAll(root, "jig init");
  return root;
}

/** A copy of an installed project built once per process for `key`. */
export async function installedCopy(t: TestCtx, key: string, profiles: string): Promise<string> {
  return copyProject(t, await prototype(key, (p) => installProject(p, profiles)));
}

/**
 * A framework source cut down to what an install reads, committed and tagged as the release it declares, so that a project
 * installed from it has a source `jig verify` can ask what is still to be placed (an unreleased checkout answers 4: unknown).
 * Built once per process.
 */
export function releasedSource(): string {
  return prototype("verify-gate-released-source", (p) => {
    const src = path.join(tmpDir(p), "src");
    for (const d of ["scripts", "skills", "templates", "profiles", "adapters"]) fs.cpSync(path.join(repoRoot, d), path.join(src, d), { recursive: true });
    // A release carries the bundle a copy-mode install needs.
    fs.writeFileSync(path.join(src, "scripts", "jig.mjs"), "// bundle placeholder\n");
    const version = fs.readFileSync(path.join(src, "scripts", "VERSION"), "utf8").trim();
    git(src, "init", "-q", ".");
    commitAll(src, "release");
    git(src, "tag", "-a", `v${version}`, "-m", `v${version}`);
    return src;
  });
}

/** A project installed from `src` in copy or link mode, committed. Its own jig reads no framework checkout (see `ownJig`). */
export async function installFrom(t: TestCtx, src: string, profiles: string, extra: readonly string[] = []): Promise<string> {
  const root = path.join(tmpDir(t), "proj");
  fs.mkdirSync(root);
  git(root, "init", "-q", "-b", "main", ".");
  fs.writeFileSync(path.join(root, "README.md"), "# fixture\n");
  commitAll(root, "init");
  const r = await jigIn(root, ["init", "--from", src, "--profiles", profiles, ...extra], { entryDir: path.dirname(src) });
  assert.equal(r.code, 0, r.out);
  commitAll(root, "jig init");
  return root;
}

/** The options of a run by the project's own jig: an entry that sits in no framework checkout, so the source is the one the manifest names. */
export const ownJig = (root: string): RunOpts => ({ entryDir: path.dirname(root) });

export function write(root: string, rel: string, text: string, mode?: number): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text, mode === undefined ? {} : { mode });
}

/**
 * `_fixture_probe_profile <name> <scope-line>`: a profile at `.ai/profiles/<name>` whose verify.sh reports the scope variables it
 * observes (with the contents of the files list) and touches `<name>.ran` in the project root. `scopeLine` is a whole profile.yaml
 * line (`scope: [changed]`) or "" to omit the key.
 */
export function probeProfile(root: string, name: string, scopeLine: string): void {
  const yaml = [`name: ${name}`, "description: fixture profile reporting the scope env vars it receives.", "detect: always", ...(scopeLine === "" ? [] : [scopeLine])];
  write(root, `.ai/profiles/${name}/profile.yaml`, `${yaml.join("\n")}\n`);
  write(
    root,
    `.ai/profiles/${name}/verify.sh`,
    `#!/usr/bin/env bash
touch "${name}.ran"
echo "${name}: scope=\${JIG_VERIFY_SCOPE:-<unset>}"
if [ -n "\${JIG_VERIFY_FILES:-}" ] && [ -f "\${JIG_VERIFY_FILES:-}" ]; then
  echo "${name}: files-set"
  cat "\$JIG_VERIFY_FILES"
else
  echo "${name}: files-unset"
fi
if [ -n "\${JIG_VERIFY_MAPPED:-}" ] && [ -f "\${JIG_VERIFY_MAPPED:-}" ]; then
  echo "${name}: mapped-set"
  cat "\$JIG_VERIFY_MAPPED"
else
  echo "${name}: mapped-unset"
fi
exit 0
`,
    0o755,
  );
}

/** `sc_stub <version> <exit>`: a `shellcheck` in `bin` that answers `--version` and lints with `exit`; it logs the paths it is given to `log` when asked. */
export function shellcheckStub(bin: string, version: string, exit: number, log?: string): void {
  const logLine = log === undefined ? "" : `for a in "$@"; do case "$a" in -*) continue ;; esac; printf '%s\\n' "$a" >> '${log}'; done\n`;
  write(bin, "shellcheck", `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf 'ShellCheck - shell script analysis tool\\n'\n  printf 'version: ${version}\\n'\n  exit 0\nfi\n${logLine}exit ${exit}\n`, 0o755);
}

export const skipOnWindows = { skip: process.platform === "win32" ? "the scenario runs a POSIX script (a stub tool or a project's own verify.sh through bash)" : false };
export { proc };
