// Shared by task-land-staging, task-ship-autopilot-git, task-ship-flow-change and config-keys-readers (.test.ts): small forms of
// the bash fixtures of the staging flow's sections of tests/task.t.sh (the `sed -i`-by-hand edits of a task's state and of the
// config, and `sland_as_bob`) on the Ship of task-prdo-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { jig as runJig, taskDir } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { gitConfigEnv } from "./helpers.ts";

export const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
export const PR = "https://github.com/example/example/pull/99";

export const stateFile = (s: Ship): string => path.join(taskDir(s.dir, "T-1"), "state");

/** Rewrite the project's config.yaml and stage it (`sed ... > config.yaml.tmp; mv; git add`). */
export function rewriteConfig(s: Ship, fn: (text: string) => string): void {
  const f = path.join(s.dir, ".ai", "config.yaml");
  fs.writeFileSync(f, fn(fs.readFileSync(f, "utf8")));
  s.git("add", ".ai/config.yaml");
}

/** The commit the clone is at. */
export const head = (s: Ship): string => s.git("rev-parse", "HEAD").trim();

/**
 * `sland_as_bob`: the project reads as GitHub's example/example to Jig while git still reaches the bare origin, and its `gh`
 * holds two accounts, alice (active) and bob, the one this clone names. Returns `jig <argv>` run so, and the token each
 * `gh` call of the forge's was made with, `<arguments> GH_TOKEN=<value>`.
 */
export function asBob(s: Ship): { jig(...argv: string[]): Promise<Result & { all: string }>; tokenLog: string[] } {
  s.git("remote", "set-url", "origin", "https://github.com/example/example.git");
  s.local("github.account", "bob");
  const tokenLog: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "gh" && args[0] === "auth" && args[1] === "status") {
      return Promise.resolve({
        code: 0,
        stdout: Buffer.from(
          "github.com\n  Logged in to github.com account alice (keyring)\n  - Active account: true\n  Logged in to github.com account bob (keyring)\n  - Active account: false\n",
        ),
        stderr: Buffer.from(""),
      });
    }
    if (cmd === "gh" && args[0] === "auth" && args[1] === "token") {
      const at = args.indexOf("--user");
      return Promise.resolve({ code: at >= 0 ? 0 : 1, stdout: Buffer.from(at >= 0 ? `tok-${args[at + 1]}\n` : ""), stderr: Buffer.from("") });
    }
    if (cmd === "gh") tokenLog.push(`${args.join(" ")} GH_TOKEN=${opts.env?.["GH_TOKEN"] ?? ""}`);
    let env = opts.env;
    // git reaches GitHub's URL at the bare repository; `remote get-url` and `config` alone still show the URL.
    if (cmd === "git" && !args.includes("get-url") && !args.includes("config")) {
      env = { ...env, ...gitConfigEnv(`url.${s.origin}.insteadOf`, "https://github.com/example/example.git") };
    }
    return inner(cmd, args, { ...opts, env });
  };
  const jig = async (...argv: string[]): Promise<Result & { all: string }> => {
    const r = await runJig(s.dir, argv, { env: s.env, forge: s.forge, wrapExec });
    return { ...r, all: r.out + r.err };
  };
  return { jig, tokenLog };
}

/** The pull request was opened into `branch`. */
export const assertPrBase = (s: Ship, branch: string): void =>
  assert.ok((s.stub.createArgv ?? "").includes(`--base\n${branch}\n`), `the pull request must go into ${branch}: ${s.stub.createArgv}`);
