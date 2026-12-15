// The SSH command a network call of git runs under (core/git/ssh.ts `batchSsh`): the one git itself would run (the
// environment's GIT_SSH_COMMAND, the clone's core.sshCommand, GIT_SSH) plus the option that makes it fail instead of
// ask, which depends on the program (OpenSSH's -o BatchMode=yes, PuTTY's -batch); and that origin, a release check and
// an owntree fetch pass it to git for the repository they were given.
//
// Moved from tests/gh.t.sh (task bash-tests-to-ts-7): test_git_batch_ssh_*, test_git_ls_remote_tags_*,
// test_git_origin_over_ssh_runs_*.
// Rests on adr-20261111-git-over-https-asks-gh-for-the-clones-account and adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import type { Ctx } from "../src/core/context.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { batchSsh } from "../src/core/git/ssh.ts";
import { checkNewestRelease } from "../src/core/release.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { forgeWorld } from "./gh-helpers.ts";
import type { T } from "./gh-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { execWith, git, taskProject } from "./task-helpers.ts";

/** A clone over an ssh origin, and what batchSsh says for it under `env` (none of the variables that choose git's ssh unless given). */
function sshWorld(t: T): { dir: string; ask(env?: Record<string, string>, repo?: string): Promise<string>; config(key: string, value: string): void } {
  const dir = taskProject(t);
  git(dir, "remote", "add", "origin", "ssh://git@example.invalid/x.git");
  const exec = execWith(dir, undefined);
  return {
    dir,
    ask: (env = {}, repo = dir) => batchSsh({ exec, env }, repo),
    config: (key, value) => void git(dir, "config", key, value),
  };
}

test("with nothing chosen it is plain ssh in batch mode", async (t) => {
  const w = sshWorld(t);
  assert.equal(await w.ask(), "ssh -o BatchMode=yes");
});

test("the environment's command beats the clone's core.sshCommand, which stands when the environment has none (an empty variable is none)", async (t) => {
  const w = sshWorld(t);
  w.config("core.sshCommand", "ssh -i /keys/clone");
  assert.equal(await w.ask({ GIT_SSH_COMMAND: "ssh -i /keys/env" }), "ssh -i /keys/env -o BatchMode=yes");
  assert.equal(await w.ask(), "ssh -i /keys/clone -o BatchMode=yes");
  assert.equal(await w.ask({ GIT_SSH_COMMAND: "" }), "ssh -i /keys/clone -o BatchMode=yes");
});

test("GIT_SSH is quoted for the shell that will run it, and core.sshCommand comes before it, as in git", async (t) => {
  const w = sshWorld(t);
  const gitSsh = { GIT_SSH: "/opt/my keys/it's ssh" };
  assert.equal(await w.ask(gitSsh), "'/opt/my keys/it'\\''s ssh' -o BatchMode=yes");
  w.config("core.sshCommand", "ssh -i /keys/clone");
  assert.equal(await w.ask(gitSsh), "ssh -i /keys/clone -o BatchMode=yes");
});

test("a program that rejects -o gets none: plink and TortoisePlink by the name git would take, however it is written", async (t) => {
  const w = sshWorld(t);
  const cases: [string, string][] = [
    ["/opt/x/plink.exe -batch", "/opt/x/plink.exe -batch"],
    // A Windows path as a Git for Windows user writes it: the name is still plink's.
    ["C:/PuTTY/plink.exe -i key.ppk", "C:/PuTTY/plink.exe -i key.ppk -batch"],
    ["'C:\\PuTTY\\TortoisePlink.EXE' -batch", "'C:\\PuTTY\\TortoisePlink.EXE' -batch"],
    // Unquoted, git's own split eats the backslashes: the program it runs is not a variant it knows, so ssh's.
    ["C:\\PuTTY\\TortoisePlink.EXE -batch", "C:\\PuTTY\\TortoisePlink.EXE -batch -o BatchMode=yes"],
    // An escaped space, a leading blank, a quote in the middle of a word.
    ["/path/Program\\ Files/PuTTY/plink -batch", "/path/Program\\ Files/PuTTY/plink -batch"],
    ["  /opt/x/plink -i k", "  /opt/x/plink -i k -batch"],
    ['"/opt/Pu TTY"/plink.exe', '"/opt/Pu TTY"/plink.exe -batch'],
    ["'/opt/x/plink' -batch", "'/opt/x/plink' -batch"],
    // A quoted program runs to its closing quote: a space in it is not its end.
    ['"/opt/Pu TTY/plink.exe" -batch', '"/opt/Pu TTY/plink.exe" -batch'],
    // plink without -batch gets it: plink's own way not to ask.
    ["/opt/x/plink -i key.ppk", "/opt/x/plink -i key.ppk -batch"],
  ];
  for (const [configured, want] of cases) {
    w.config("core.sshCommand", configured);
    assert.equal(await w.ask(), want, configured);
  }
  // GIT_SSH: the name comes from the program itself, not from its quoted form.
  git(w.dir, "config", "--unset", "core.sshCommand");
  assert.equal(await w.ask({ GIT_SSH: "/opt/Pu TTY/plink.exe" }), "'/opt/Pu TTY/plink.exe' -batch");
  assert.equal(await w.ask({ GIT_SSH: "/home/o'neil/bin/plink" }), "'/home/o'\\''neil/bin/plink' -batch");
});

test("the variant setting decides over the program name: the environment's over the config's, an explicit ssh keeps the option, an unknown one is OpenSSH", async (t) => {
  const w = sshWorld(t);
  w.config("core.sshCommand", "/opt/x/mysshwrapper -q");
  w.config("ssh.variant", "simple");
  assert.equal(await w.ask(), "/opt/x/mysshwrapper -q");
  assert.equal(await w.ask({ GIT_SSH_VARIANT: "plink" }), "/opt/x/mysshwrapper -q -batch");
  // The environment's variant beats the config's, both ways.
  assert.equal(await w.ask({ GIT_SSH_VARIANT: "ssh" }), "/opt/x/mysshwrapper -q -o BatchMode=yes");
  // An explicit ssh keeps the option even for a program named plink.
  w.config("core.sshCommand", "/opt/x/plink");
  assert.equal(await w.ask({ GIT_SSH_VARIANT: "ssh" }), "/opt/x/plink -o BatchMode=yes");
  // A setting git does not know, in any case, is OpenSSH to git: so to Jig.
  w.config("ssh.variant", "Plink");
  assert.equal(await w.ask(), "/opt/x/plink -o BatchMode=yes");
});

test("a worktree reads its clone's core.sshCommand", noSymlinks, async (t) => {
  const w = sshWorld(t);
  w.config("core.sshCommand", "ssh -i /keys/clone");
  const tree = path.join(tmpDir(t), "wt");
  git(w.dir, "worktree", "add", "-q", "-b", "wt-ssh", tree);
  assert.equal(await w.ask({}, tree), "ssh -i /keys/clone -o BatchMode=yes");
});

test("a release check runs under the ssh command of the repository it is given, not of the project's", async (t) => {
  const project = sshWorld(t);
  project.config("core.sshCommand", "ssh -i /keys/project");
  const tree = tmpDir(t);
  git(tree, "init", "-q");
  git(tree, "remote", "add", "origin", "ssh://git@example.invalid/jig.git");
  git(tree, "config", "core.sshCommand", "ssh -i /keys/tree");
  const seen: { args: readonly string[]; ssh: string | undefined }[] = [];
  const real = execWith(tree, undefined);
  const exec: ExecFn = (cmd, args, opts) => {
    if (args.includes("ls-remote")) {
      seen.push({ args, ssh: opts?.env?.["GIT_SSH_COMMAND"] });
      return Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    }
    return real(cmd, args, opts);
  };
  const ctx: Pick<Ctx, "exec" | "env"> = { exec, env: {} };
  assert.equal((await checkNewestRelease(ctx, tree)).code, 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.ssh, "ssh -i /keys/tree -o BatchMode=yes");
  assert.deepEqual(seen[0]?.args.slice(0, 2), ["-C", tree]);
});

test("origin over ssh runs the clone's core.sshCommand in batch mode, and GIT_SSH when nothing else is set, with git never prompting", async (t) => {
  const w = forgeWorld(t, { origin: "ssh://git@example.invalid/x.git" });
  w.gitConfig("core.sshCommand", "/keys/fakessh marker-from-config");
  await w.forge().gitOrigin(["ls-remote", "--heads", "origin"]);
  assert.equal(w.net.length, 1);
  assert.equal(w.net[0]?.env?.["GIT_SSH_COMMAND"], "/keys/fakessh marker-from-config -o BatchMode=yes");
  assert.equal(w.net[0]?.env?.["GIT_TERMINAL_PROMPT"], "0");
  assert.deepEqual(w.calls, [], "gh was asked about an SSH origin");

  const bare = forgeWorld(t, { origin: "ssh://git@example.invalid/x.git", env: { GIT_SSH: "/keys/fakessh" } });
  await bare.forge().gitOrigin(["ls-remote", "--heads", "origin"]);
  assert.equal(bare.net[0]?.env?.["GIT_SSH_COMMAND"], "'/keys/fakessh' -o BatchMode=yes");
});
