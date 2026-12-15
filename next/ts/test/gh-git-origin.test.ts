// Git over https as the account of the clone (core/forge/forge.ts `gitOrigin`, `originAccount`, `shipPush`): git is handed
// the account the clone names through a one-call credential helper that asks gh for that account's token — never the
// token itself — and never waits for a prompt; a push refuses with nothing pushed when no account can be named, a read
// warns once and goes on with git's own credentials; the call is cut off at the deadline.
//
// The helper is run for real where the scenario is what git does with it (`git credential fill|approve|reject` with the
// person's own helper beside it): the program the helper calls, `gh auth token`, is replaced in its text by a node script
// that prints `tok-<login>` — a stand-in the helper's text names, not a program on PATH — so these run on POSIX only.
//
// Moved from tests/gh.t.sh (task bash-tests-to-ts-7): test_git_origin_* (the jig_git_origin library function: the port's
// counterpart is Forge.gitOrigin).
// Rests on adr-20261111-git-over-https-asks-gh-for-the-clones-account.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { realNow } from "../src/core/forge/net.ts";
import { forgeWorld } from "./gh-helpers.ts";
import type { ForgeWorld, T } from "./gh-helpers.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { gitEnv } from "./task-helpers.ts";

const posixOnly = { skip: process.platform === "win32" ? "the helper is a POSIX shell function that git runs through sh" : false };
const ALICE_BOB = [{ login: "alice", active: true }, { login: "bob" }];

/** The `-c credential...` options a git call of the Forge carried: everything before core.fsmonitor. */
function credOf(args: readonly string[] | undefined): string[] {
  assert.ok(args !== undefined);
  const end = args.indexOf("core.fsmonitor=false");
  assert.ok(end > 0, args.join(" "));
  return args.slice(0, end - 1);
}

/** What the Forge hands git for one network call: the credential options (empty when git is left as it is). */
async function credFor(w: ForgeWorld, verb = "ls-remote"): Promise<string[]> {
  await w.forge().gitOrigin([verb, "origin"]);
  return credOf(w.net.at(-1)?.args);
}

/** The person's own helper in the clone: it answers every host as alice and logs each action it is asked for. */
function ownHelper(t: T, w: ForgeWorld): string {
  const log = path.join(tmpDir(t), "own.log");
  fs.writeFileSync(log, "");
  w.gitConfig("credential.helper", `!f() { cat >/dev/null; echo "$1" >> '${log}'; test "$1" = get && printf 'username=alice\\npassword=own-alice\\n'; return 0; }; f`);
  return log;
}

/** The credential options with the call to gh in the helper replaced by a script that prints `tok-<login>`. */
function runnable(t: T, cred: readonly string[]): string[] {
  const script = path.join(tmpDir(t), "fake-gh.js");
  fs.writeFileSync(script, 'process.stdout.write("tok-" + process.argv[process.argv.indexOf("--user") + 1] + "\\n");\n');
  return cred.map((a) => a.replace("gh auth token", `'${process.execPath}' '${script}' auth token`));
}

/** `git <cred> credential <verb>` in the clone; `user:password` of what a fill gave. */
function credential(w: ForgeWorld, cred: readonly string[], verb: "fill" | "approve" | "reject", host = "github.com"): string {
  const input = `protocol=https\nhost=${host}\n${verb === "fill" ? "path=acme/widget.git" : "username=bob\npassword=tok-bob"}\n\n`;
  const r = proc("git", [...cred, "credential", verb], { cwd: w.dir, env: cleanEnv({ ...gitEnv(w.dir), GIT_TERMINAL_PROMPT: "0" }), input });
  assert.equal(r.code, 0, r.stderr);
  const pick = (k: string): string => r.stdout.split("\n").find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1) ?? "";
  return `${pick("username")}:${pick("password")}`;
}

test("over https git is handed the named account, not the person's helper: the account named, or found, and the person's helper is not even asked", posixOnly, async (t) => {
  for (const how of ["named", "detected"]) {
    const w = forgeWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
    const log = ownHelper(t, w);
    if (how === "named") w.local("github.account: bob");
    const cred = await credFor(w);
    assert.equal(credential(w, runnable(t, cred), "fill"), "bob:tok-bob", how);
    assert.equal(fs.readFileSync(log, "utf8"), "", `${how}: the person's own helper was asked`);
    assert.deepEqual(w.calls.filter((c) => c.args[0] === "auth" && c.args[1] === "switch"), [], how);
  }
});

test("the helper holds no backslash, and the token is in no argument, no environment and no warning: only the helper's answer to git holds it", async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB });
  w.local("github.account: bob");
  const cred = await credFor(w);
  assert.equal(cred.length, 4);
  assert.equal(cred[1], "credential.https://github.com.helper=", "the person's helpers are reset first");
  assert.ok(cred[3]?.includes("gh auth token --hostname github.com --user bob"), cred.join(" "));
  // Git Bash on Windows turns a backslash in an argument to git.exe into `/`: a helper that wrote `\n` reached git as one line.
  for (const a of cred) assert.ok(!a.includes("\\"), `the helper holds a backslash: ${a}`);
  const call = w.net.at(-1);
  assert.ok(call !== undefined);
  assert.ok(!call.args.join(" ").includes("tok-"), "the token was an argument of git");
  assert.ok(!JSON.stringify(call.env).includes("tok-"), "the token was in git's environment");
  assert.equal(call.env?.["GIT_TERMINAL_PROMPT"], "0");
  assert.ok((call.env?.["GIT_SSH_COMMAND"] ?? "").includes("BatchMode=yes"));
  assert.deepEqual(w.said, []);
});

test("git never stores or erases in the person's helper through the account's, and another host stays with the person's helper", posixOnly, async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB });
  const log = ownHelper(t, w);
  w.local("github.account: bob");
  const cred = runnable(t, await credFor(w));
  credential(w, cred, "approve");
  credential(w, cred, "reject");
  assert.equal(fs.readFileSync(log, "utf8"), "", "the person's helper was told to store or erase");
  // The option is for github.com alone: gitlab.com is the person's helper's, as git has it.
  assert.equal(credential(w, cred, "fill", "gitlab.com"), "alice:own-alice");
  assert.equal(fs.readFileSync(log, "utf8"), "get\n");
});

test("git is left as it is when no account is named: none may push, a token in the environment, another forge, forge: none, ssh, plain http", async (t) => {
  // Several accounts, none may push: gh's own choice, and git's own helper.
  const none = forgeWorld(t, { accounts: ALICE_BOB });
  assert.deepEqual(await credFor(none), []);
  // A token in the environment is in charge, as it is for gh.
  const env = forgeWorld(t, { accounts: ALICE_BOB, env: { GH_TOKEN: "from-env" } });
  env.local("github.account: bob");
  assert.deepEqual(await credFor(env), []);
  // Over ssh gh is asked nothing.
  const ssh = forgeWorld(t, { origin: "git@github.com:acme/widget.git", accounts: ALICE_BOB, pushers: ["bob"] });
  assert.deepEqual(await credFor(ssh), []);
  assert.deepEqual(ssh.calls, [], "gh was asked about an SSH origin");
  // Never a token to plain http.
  const http = forgeWorld(t, { origin: "http://github.com/acme/widget.git", accounts: ALICE_BOB });
  http.local("github.account: bob");
  assert.deepEqual(await credFor(http), []);
  // Another forge, and the team's `forge: none`, ask gh nothing.
  const lab = forgeWorld(t, { origin: "https://gitlab.com/acme/widget.git", accounts: ALICE_BOB });
  assert.deepEqual(await credFor(lab), []);
  const off = forgeWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
  fs.appendFileSync(path.join(off.dir, ".ai", "config.yaml"), "forge: none\n");
  assert.deepEqual(await credFor(off), []);
  for (const w of [lab, off]) assert.deepEqual(w.calls, [], "gh was asked although Jig chooses nothing here");
});

test("a push reads the push URL, a fetch the fetch URL; nothing but a login goes into the helper", async (t) => {
  const w = forgeWorld(t, { origin: "git@github.com:acme/widget.git", accounts: ALICE_BOB });
  w.gitConfig("remote.origin.pushurl", "https://github.com/acme/widget.git");
  w.local("github.account: bob");
  assert.equal((await credFor(w, "push")).length, 4, "push");
  assert.equal((await credFor(w, "fetch")).length, 0, "fetch");

  const odd = forgeWorld(t, { accounts: [{ login: "alice", active: true }, { login: "b;ob" }] });
  odd.local("github.account: b;ob");
  assert.deepEqual(await credFor(odd), []);
});

test("under a deadline git gets the helper and a bound; a git that stays silent is cut off, with the line that says so", async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB });
  w.local("github.account: bob");
  const r = await w.forge({ at: realNow() + 600 }).gitOrigin(["ls-remote", "--heads", "origin"]);
  assert.equal(r.code, 0);
  const call = w.net.at(-1);
  assert.ok(call !== undefined && call.timeoutMs !== undefined && call.timeoutMs > 0 && call.timeoutMs <= 120000, String(call?.timeoutMs));
  assert.ok(call.args.join(" ").includes("credential.https://github.com.helper="));
  assert.ok(!JSON.stringify(call.env).includes("tok-"));

  // Three seconds, not one: Jig's own preparation runs inside the budget.
  const silent = forgeWorld(t, { accounts: ALICE_BOB, netTimedOut: true });
  silent.local("github.account: bob");
  const cut = await silent.forge({ at: realNow() + 600 }, { JIG_NET_CALL: "3" }).gitOrigin(["ls-remote", "--heads", "origin"]);
  assert.equal(cut.code, 124);
  assert.equal(cut.stderr, "git: no answer within 3s; cut off\n");
  assert.equal(cut.stdout, "");
});

test("a push refuses with nothing pushed when no account is named; a read warns once and goes on with git's own credentials", async (t) => {
  const w = forgeWorld(t, { accounts: [{ login: "alice", active: true }, { login: "bob" }, { login: "carol" }], pushers: ["bob", "carol"] });
  const push = w.forge();
  push.shipSends = "x";
  await assert.rejects(push.shipPush("task ship", "main", () => undefined), (e: Error) => {
    assert.ok(e.message.includes("task ship: several gh accounts may push"), e.message);
    assert.ok(e.message.includes("Nothing was pushed"), e.message);
    return true;
  });
  assert.deepEqual(w.net, [], "git push ran");

  const read = forgeWorld(t, { accounts: [{ login: "alice", active: true }, { login: "bob" }, { login: "carol" }], pushers: ["bob", "carol"] });
  const forge = read.forge();
  await forge.originAccount("task start", "read");
  await forge.originAccount("task start", "read");
  assert.equal(read.said.filter((s) => s.includes("reaching origin with git's own credentials")).length, 1, read.said.join(""));
  await forge.gitOrigin(["fetch", "origin"]);
  assert.deepEqual(credOf(read.net.at(-1)?.args), [], "git's own credentials");
});

test("a ship at push level pushes as the named account", async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB });
  w.local("github.account: bob");
  const forge = w.forge();
  forge.shipSends = "x";
  const said: string[] = [];
  await forge.shipPush("task ship", "main", (s) => said.push(s));
  assert.deepEqual(said, ["pushed main\n"]);
  const push = w.net.find((c) => c.args.includes("push"));
  assert.ok(push !== undefined);
  assert.ok(push.args.join(" ").includes("credential.https://github.com.helper="), push.args.join(" "));
  assert.ok(push.args.join(" ").includes("--user bob"), push.args.join(" "));
  assert.deepEqual(push.args.slice(-4), ["push", "-u", "origin", "main"]);
});

test("a remembered account that was the only one keeps the push after a second one signs in", posixOnly, async (t) => {
  const w = forgeWorld(t, { accounts: [{ login: "alice", active: true }] });
  ownHelper(t, w);
  assert.equal(credential(w, runnable(t, await credFor(w)), "fill"), "alice:tok-alice");
  assert.equal(fs.readFileSync(path.join(w.dir, ".ai", "runtime", "gh-account"), "utf8"), "https://github.com/acme/widget.git\talice\tonly\n");
  // bob signs in later and becomes active: the pull request stays alice's, so does the push.
  w.state.accounts = [{ login: "alice" }, { login: "bob", active: true }];
  assert.equal(credential(w, runnable(t, await credFor(w)), "fill"), "alice:tok-alice");
});
