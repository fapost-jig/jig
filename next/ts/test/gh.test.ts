// `jig gh` (cli/gh.ts, core/gh/*): which account gh is run as, found with a stand-in for gh and git that answers like
// the ones of tests/gh.t.sh, and what reaches the child (its environment, never its arguments).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runGh } from "../src/cli/gh.ts";
import type { LooseProject } from "../src/core/context.ts";
import type { ExecFn, ExecOpts } from "../src/core/exec.ts";
import { tmpDir } from "./helpers.ts";

const KEYS = { local: new Set(["github.account"]), localOnly: new Set(["github.account"]) };

interface Call {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly env: ExecOpts["env"];
  readonly inherit: boolean;
}

interface World {
  readonly dir: string;
  readonly calls: Call[];
  readonly out: string[];
  readonly err: string[];
  run(...args: string[]): Promise<number>;
  /** The calls of gh whose first words are these. */
  called(...words: string[]): Call[];
}

interface Opts {
  origin?: string | undefined;
  /** `gh auth status` output; one line per account, the active one marked. */
  accounts?: { login: string; active?: boolean; token?: boolean }[];
  /** Logins that may push to the repository. */
  pushers?: string[];
  rc?: number;
  env?: Record<string, string>;
  configAccount?: string;
  ghOnPath?: boolean;
  memo?: string;
  /** What `ssh -G <host>` prints, by host. */
  ssh?: Record<string, string>;
  sshOnPath?: boolean;
}

function world(t: { after(fn: () => void): void }, o: Opts = {}): World {
  const dir = tmpDir(t, "jig-gh-");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  // Only looked up, never started (exec is faked): an .exe on Windows, where a `#!` script counts only with its shell.
  const exe = process.platform === "win32" ? ".exe" : "";
  if (o.ghOnPath !== false) fs.writeFileSync(path.join(bin, `gh${exe}`), "#!/bin/sh\n", { mode: 0o755 });
  if (o.sshOnPath === true) fs.writeFileSync(path.join(bin, `ssh${exe}`), "#!/bin/sh\n", { mode: 0o755 });
  const repo = path.join(dir, "clone");
  fs.mkdirSync(path.join(repo, ".ai", "runtime"), { recursive: true });
  if (o.configAccount !== undefined) fs.writeFileSync(path.join(repo, ".ai", "config.local.yaml"), `github.account: ${o.configAccount}\n`);
  if (o.memo !== undefined) fs.writeFileSync(path.join(repo, ".ai", "runtime", "gh-account"), o.memo);
  const accounts = o.accounts ?? [];
  const calls: Call[] = [];
  const origin = "origin" in o ? o.origin : "https://github.com/acme/widget.git";
  const tokenOf = (env: ExecOpts["env"]): string => env?.["GH_TOKEN"] ?? env?.["GH_ENTERPRISE_TOKEN"] ?? "";
  const exec: ExecFn = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts?.env, inherit: opts?.inherit === true });
    const done = (code: number, stdout = "", stderr = ""): Promise<{ code: number; stdout: Buffer; stderr: Buffer }> =>
      Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) });
    if (cmd === "git") {
      const tail = args.slice(-3).join(" ");
      if (tail === "remote get-url origin") return origin === undefined ? done(2) : done(0, `${origin}\n`);
      return done(1);
    }
    if (cmd === "ssh") return done(0, o.ssh?.[args[1] as string] ?? "");
    if (cmd !== "gh") return done(127);
    if (args[0] === "auth" && args[1] === "status") {
      const lines = [args[3] as string];
      for (const a of accounts) lines.push(`  ✓ Logged in to ${args[3]} account ${a.login} (keyring)`, `  - Active account: ${a.active === true}`);
      return done(1, "", `${lines.join("\n")}\n`);
    }
    if (args[0] === "auth" && args[1] === "token") {
      const user = args[args.indexOf("--user") + 1];
      const a = accounts.find((x) => x.login === user);
      return a === undefined || a.token === false ? done(1) : done(0, `tok-${user}\r\n`);
    }
    if (args[0] === "api") {
      const tok = tokenOf(opts?.env);
      const who = tok.startsWith("tok-") ? tok.slice(4) : (accounts.find((x) => x.active === true)?.login ?? "");
      return done(0, o.pushers?.includes(who) === true ? "true false false\n" : "false false false\n");
    }
    return done(o.rc ?? 0);
  };
  const project: LooseProject = {
    base: { root: repo, exec, clock: { epoch: () => 0 }, env: { PATH: bin, ...(o.env ?? {}) } },
    root: repo,
    keys: KEYS,
    lib: undefined,
    initialised: true,
  };
  const out: string[] = [];
  const err: string[] = [];
  return {
    dir: repo,
    calls,
    out,
    err,
    run: (...args) => runGh(args, project, { out: (s) => out.push(s), err: (s) => err.push(s) }),
    called: (...words) => calls.filter((c) => c.cmd === "gh" && words.every((w, i) => c.args[i] === w)),
  };
}

const memoOf = (w: World): string => {
  try {
    return fs.readFileSync(path.join(w.dir, ".ai", "runtime", "gh-account"), "utf8");
  } catch {
    return "";
  }
};

/** The one call that ran the user's command (the one that took our stdio). */
function ran(w: World): Call {
  const c = w.calls.filter((x) => x.inherit);
  assert.equal(c.length, 1);
  return c[0] as Call;
}

const TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

test("a token in the environment: gh runs as it is, and nothing is asked of gh first", async (t) => {
  // The setting does not stand over it either.
  for (const configured of [{}, { configAccount: "b" }]) {
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN"]) {
      const w = world(t, { env: { [name]: "ci-token" }, accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["a"], ...configured });
      assert.equal(await w.run("pr", "list"), 0, name);
      assert.deepEqual(ran(w).args, ["pr", "list"], name);
      assert.equal(ran(w).env, undefined, name);
      assert.deepEqual([w.called("auth"), w.called("api"), memoOf(w)], [[], [], ""], name);
    }
  }
});

test("an enterprise token does not stand in for a github.com clone", async (t) => {
  const w = world(t, { env: { GH_ENTERPRISE_TOKEN: "x" }, accounts: [{ login: "a", active: true }] });
  await w.run("pr", "list");
  assert.equal(ran(w).env?.["GH_TOKEN"], "tok-a");
});

test("github.account: that account's token is gh's only one, whoever is active", async (t) => {
  const w = world(t, { configAccount: "b", accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["a"] });
  assert.equal(await w.run("pr", "list"), 0);
  const env = ran(w).env ?? {};
  assert.equal(env["GH_TOKEN"], "tok-b");
  for (const v of TOKENS.slice(1)) assert.ok(v in env && env[v] === undefined, v);
  assert.equal(memoOf(w), "");
});

test("github.account that gh holds no token for is refused before gh runs, naming what gh holds", async (t) => {
  const w = world(t, { configAccount: "ghost", accounts: [{ login: "a", active: true }, { login: "b" }] });
  await assert.rejects(w.run("pr", "list"), { message: /^gh: github\.account is ghost, and gh gives no token for it on github\.com \(accounts gh holds: a b;/ });
  assert.equal(w.calls.filter((c) => c.inherit).length, 0);
  // A gh older than 2.40 holds the account and gives no token for it: the active one, which may push, is not taken instead.
  const old = world(t, { configAccount: "b", accounts: [{ login: "a", active: true }, { login: "b", token: false }], pushers: ["a"] });
  await assert.rejects(old.run("pr", "list"), { message: /^gh: github\.account is b, .*2\.40/ });
  assert.equal(old.calls.filter((c) => c.inherit).length, 0);
});

test("the one account gh holds is used and remembered", async (t) => {
  const w = world(t, { accounts: [{ login: "solo", active: true }] });
  await w.run("pr", "list");
  assert.equal(ran(w).env?.["GH_TOKEN"], "tok-solo");
  assert.equal(memoOf(w), "https://github.com/acme/widget.git\tsolo\tonly\n");
  assert.deepEqual(w.called("api"), []);
});

test("a token gh will not give for the only account, and no account at all: gh runs as it is", async (t) => {
  const a = world(t, { accounts: [{ login: "solo", active: true, token: false }] });
  await a.run("pr", "list");
  assert.deepEqual([ran(a).env, memoOf(a)], [undefined, ""]);
  const b = world(t, { accounts: [] });
  await b.run("pr", "list");
  assert.deepEqual([ran(b).env, memoOf(b)], [undefined, ""]);
});

test("of several accounts, the only one that may push is detected and remembered", async (t) => {
  const w = world(t, { accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["b"] });
  await w.run("pr", "list");
  assert.equal(ran(w).env?.["GH_TOKEN"], "tok-b");
  assert.equal(memoOf(w), "https://github.com/acme/widget.git\tb\tdetected\n");
});

test("several may push: the active one is used; without it, a refusal", async (t) => {
  // The active one is not the first that may push: the token is its own.
  const w = world(t, { accounts: [{ login: "a" }, { login: "b", active: true }], pushers: ["a", "b"] });
  await w.run("pr", "list");
  assert.equal(ran(w).env?.["GH_TOKEN"], "tok-b");
  assert.equal(memoOf(w), "https://github.com/acme/widget.git\tb\tdetected\n");
  const x = world(t, { accounts: [{ login: "a" }, { login: "b" }, { login: "c", active: true }], pushers: ["a", "b"] });
  await assert.rejects(x.run("pr", "list"), { message: /several gh accounts may push to acme\/widget \(a b\) and the active one \(c\) is not among them; name this clone's: jig config set --local github\.account <login>/ });
  assert.equal(x.calls.filter((c) => c.inherit).length, 0);
  assert.equal(memoOf(x), "");
});

test("none may push: gh is left to its own choice, and nothing is remembered", async (t) => {
  const w = world(t, { accounts: [{ login: "a", active: true }, { login: "b" }], pushers: [] });
  await w.run("pr", "list");
  assert.equal(ran(w).env, undefined);
  assert.equal(memoOf(w), "");
});

test("a memo of this origin is used while gh gives its token, one of another origin is ignored", async (t) => {
  const url = "https://github.com/acme/widget.git";
  const hit = world(t, { memo: `${url}\tb\tdetected\n`, accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["a"] });
  await hit.run("pr", "list");
  assert.equal(ran(hit).env?.["GH_TOKEN"], "tok-b");
  assert.deepEqual(hit.called("api"), []);
  const other = world(t, { memo: "https://github.com/other/repo.git\tb\tdetected\n", accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["a"] });
  await other.run("pr", "list");
  assert.equal(ran(other).env?.["GH_TOKEN"], "tok-a");
  assert.equal(memoOf(other), `${url}\ta\tdetected\n`);
  // The setting is stronger than what was remembered.
  const set = world(t, { configAccount: "a", memo: `${url}\tb\tdetected\n`, accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["b"] });
  await set.run("pr", "list");
  assert.equal(ran(set).env?.["GH_TOKEN"], "tok-a");
});

test("a remembered account gh no longer gives a token for is found again", async (t) => {
  const w = world(t, { memo: "https://github.com/acme/widget.git\tb\tdetected\n", accounts: [{ login: "a", active: true }, { login: "b", token: false }], pushers: ["a"] });
  await w.run("pr", "list");
  assert.equal(ran(w).env?.["GH_TOKEN"], "tok-a");
  assert.equal(memoOf(w), "https://github.com/acme/widget.git\ta\tdetected\n");
});

test("a token is never an argument, and the stored token is asked for with no token variable set", async (t) => {
  const w = world(t, { accounts: [{ login: "solo", active: true }] });
  await w.run("pr", "view", "7");
  for (const c of w.calls) assert.ok(!c.args.some((a) => a.includes("tok-")), c.args.join(" "));
  const asked = w.called("auth", "token")[0] as Call;
  for (const v of TOKENS) assert.ok(v in (asked.env ?? {}) && asked.env?.[v] === undefined, v);
});

test("an enterprise server gets its token in the enterprise variable; a *.ghe.com tenant in GH_TOKEN", async (t) => {
  const ent = world(t, { origin: "https://git.corp.example/acme/widget.git", accounts: [{ login: "solo", active: true }] });
  await ent.run("pr", "list");
  assert.equal(ran(ent).env?.["GH_ENTERPRISE_TOKEN"], "tok-solo");
  assert.ok("GH_TOKEN" in (ran(ent).env ?? {}) && ran(ent).env?.["GH_TOKEN"] === undefined);
  assert.deepEqual(ent.called("auth", "status")[0]?.args.slice(2), ["--hostname", "git.corp.example"]);
  const ghe = world(t, { origin: "https://acme.ghe.com/acme/widget.git", accounts: [{ login: "solo", active: true }] });
  await ghe.run("pr", "list");
  assert.equal(ran(ghe).env?.["GH_TOKEN"], "tok-solo");
});

test("every form of an origin names the host and the repository", async (t) => {
  const forms: [string, string, string][] = [
    ["https://github.com/acme/widget.git", "github.com", "acme/widget"],
    ["https://user@github.com/acme/widget", "github.com", "acme/widget"],
    ["https://github.com:443/acme/widget/", "github.com", "acme/widget"],
    ["git@github.com:acme/widget.git", "github.com", "acme/widget"],
    ["ssh://git@github.com/acme/widget.git", "github.com", "acme/widget"],
    ["ssh://git@ssh.github.com:443/acme/widget.git", "github.com", "acme/widget"],
    ["git@ssh.github.com:acme/widget.git", "github.com", "acme/widget"],
    ["https://GitHub.com/acme/widget.git", "github.com", "acme/widget"],
    ["HTTPS://GitHub.com/acme/widget.git", "github.com", "acme/widget"],
  ];
  for (const [url, host, slug] of forms) {
    const w = world(t, { origin: url, accounts: [{ login: "a", active: true }, { login: "b" }], pushers: ["b"] });
    await w.run("pr", "list");
    assert.deepEqual(w.called("auth", "status")[0]?.args.slice(2), ["--hostname", host], url);
    assert.deepEqual(w.called("api")[0]?.args.slice(0, 4), ["api", "--hostname", host, `repos/${slug}`], url);
    assert.equal(memoOf(w), `${url}\tb\tdetected\n`, "remembered with the URL as it is written");
  }
});

test("an ssh alias is resolved with ssh -G, when ssh is there", async (t) => {
  const w = world(t, {
    origin: "git@github-personal:acme/widget.git",
    ssh: { "github-personal": "user git\nhostname GitHub.com\nport 22\n" },
    sshOnPath: true,
    accounts: [{ login: "solo", active: true }],
  });
  await w.run("pr", "list");
  assert.deepEqual(w.calls.find((c) => c.cmd === "ssh")?.args, ["-G", "github-personal"]);
  assert.deepEqual(w.called("auth", "status")[0]?.args.slice(2), ["--hostname", "github.com"]);
  const without = world(t, { origin: "git@github-personal:acme/widget.git", accounts: [{ login: "solo", active: true }] });
  await without.run("pr", "list");
  assert.equal(without.calls.some((c) => c.cmd === "ssh"), false);
  assert.deepEqual(without.called("auth", "status")[0]?.args.slice(2), ["--hostname", "github-personal"]);
});

test("an origin that names no repository (or none at all): gh runs as it is", async (t) => {
  for (const origin of ["https://github.com/acme", "https://github.com/acme/widget/extra", "/srv/git/widget.git", "git@github.com:widget", undefined]) {
    const w = world(t, { origin, accounts: [{ login: "solo", active: true }] });
    assert.equal(await w.run("pr", "list"), 0, String(origin));
    assert.equal(ran(w).env, undefined, String(origin));
    assert.deepEqual(w.called("auth"), [], String(origin));
  }
});

test("gh's exit status is returned and its arguments reach it whole", async (t) => {
  const w = world(t, { rc: 3 });
  assert.equal(await w.run("pr", "create", "--title", "a b", "--body", "it's"), 3);
  assert.deepEqual(ran(w).args, ["pr", "create", "--title", "a b", "--body", "it's"]);
  assert.deepEqual(w.out, []);
  assert.deepEqual(w.err, []);
});

test("gh missing: refused before anything is run", async (t) => {
  const w = world(t, { ghOnPath: false });
  await assert.rejects(w.run("pr", "list"), { message: /^gh: the GitHub CLI is not installed \(https:\/\/cli\.github\.com\)$/ });
  assert.equal(w.calls.length, 0);
});
