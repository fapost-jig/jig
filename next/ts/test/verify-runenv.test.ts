// Where `jig verify` runs a project's checks (core/verify/runenv.ts), the host runtime warnings of a plan (hostruntime.ts) and the
// run records (busy.ts), with docker, the environment's prefix, the clock and the pids answered by fakes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec, fakeExec } from "../src/core/exec.ts";
import type { ExecResult, FakeAnswer } from "../src/core/exec.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { ago, busyAcquire, busyClaim, busyHolder, busyRefresh, busyRelease, busyValue, envDir, keepInterval, realBusyIo } from "../src/core/verify/busy.ts";
import type { BusyIo, Held } from "../src/core/verify/busy.ts";
import { hrSatisfies } from "../src/core/verify/hostruntime.ts";
import { prefixWords, resolveRunEnv, sharedKey, Sweeper, unixPath } from "../src/core/verify/runenv.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { makeProject, tmpDir } from "./helpers.ts";

// The root in the port's own form, forward slashes on Windows too, as the command line finds it (storage/project.ts).
function ctxOf(root: string, env: Record<string, string> = {}, execFn: JigCtx["exec"] = exec): JigCtx {
  return { root: root.replaceAll("\\", "/"), exec: execFn, clock: systemClock(env), env, keys: KEY_LISTS, lib: undefined };
}

interface EnvCall {
  readonly prefix: readonly string[];
  readonly args: readonly string[];
  readonly cwd: string | undefined;
}

function io(answer: (call: EnvCall) => Partial<ExecResult> = () => ({}), docker: readonly FakeAnswer[] = [], onPath: readonly string[] = []): { io: RunEnvIo; calls: EnvCall[]; docker: ReturnType<typeof fakeExec> } {
  const calls: EnvCall[] = [];
  const d = fakeExec(docker);
  return {
    calls,
    docker: d,
    io: {
      exec: d.exec,
      onPath: (cmd) => onPath.includes(cmd),
      environment: (prefix, args, opts) => {
        const call = { prefix, args, cwd: opts?.cwd };
        calls.push(call);
        const a = answer(call);
        return Promise.resolve({ code: a.code ?? 0, stdout: a.stdout ?? Buffer.alloc(0), stderr: a.stderr ?? Buffer.alloc(0) });
      },
    },
  };
}

test("the host: no detector reads the project, CI is set, or the shell is already inside the environment", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  const f = io();
  assert.deepEqual(await resolveRunEnv(ctxOf(root), f.io), { exec: "", where: "host", path: "", refusal: "" });
  assert.equal((await resolveRunEnv(ctxOf(root, { CI: "1" }), f.io)).where, "host (CI is set)");
  fs.mkdirSync(path.join(root, ".ddev"));
  fs.writeFileSync(path.join(root, ".ddev", "config.yaml"), "name: x\n");
  assert.equal((await resolveRunEnv(ctxOf(root, { IS_DDEV_PROJECT: "true" }), f.io)).exec, "");
  assert.equal(f.calls.length, 0);
});

test("DDEV is detected, probed through its prefix in the project's directory, and run through it", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  fs.mkdirSync(path.join(root, ".ddev"));
  fs.writeFileSync(path.join(root, ".ddev", "config.yaml"), "name: x\n");
  const f = io();
  const env = await resolveRunEnv(ctxOf(root), f.io);
  assert.deepEqual(env, { exec: "ddev exec --raw", where: "ddev exec --raw (DDEV, detected)", path: "", refusal: "" });
  assert.deepEqual(f.calls, [{ prefix: ["ddev", "exec", "--raw"], args: ["sh", "-c", "cat .git 2>/dev/null; exit 0"], cwd: root }]);
});

test("an environment that does not answer is refused with its own last line and how to start it", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  fs.writeFileSync(path.join(root, "docker-compose.yml"), "services:\n  app:\n    volumes:\n      - .:/var/www/html\n");
  fs.mkdirSync(path.join(root, "vendor", "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, "vendor", "bin", "sail"), "");
  fs.writeFileSync(path.join(root, ".env"), "APP_SERVICE=app\n");
  const f = io(() => ({ code: 1, stderr: Buffer.from('\nservice "app" is not running\n\n') }));
  const env = await resolveRunEnv(ctxOf(root), f.io);
  assert.equal(
    env.refusal,
    'the environment is not running (docker compose exec -T -u sail -w /var/www/html app (Laravel Sail, detected)): service "app" is not running; start it with: ./vendor/bin/sail up -d',
  );
});

test("an environment that mounts another checkout of a worktree is refused", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "run.exec: docker exec -i box\n");
  fs.rmSync(path.join(root, ".git"), { recursive: true, force: true });
  fs.writeFileSync(path.join(root, ".git"), "gitdir: /here/.git/worktrees/mine\n");
  const other = io(() => ({ stdout: Buffer.from("gitdir: /elsewhere\n") }));
  assert.match((await resolveRunEnv(ctxOf(root), other.io)).refusal, /^the environment does not see this checkout \(docker exec -i box \(run\.exec\)\)/);
  const same = io(() => ({ stdout: Buffer.from("gitdir: /here/.git/worktrees/mine\r\n") }));
  assert.deepEqual(await resolveRunEnv(ctxOf(root), same.io), { exec: "docker exec -i box", where: "docker exec -i box (run.exec)", path: "", refusal: "" });
});

test("a prefix whose program cannot be started reads as an environment that is not running", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "run.exec: nosuch-tool exec\n");
  const f: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.reject(new Error("ENOENT")) };
  assert.equal(
    (await resolveRunEnv(ctxOf(root), f)).refusal,
    "the environment is not running (nosuch-tool exec (run.exec)): nosuch-tool: command not found; start it, then run jig verify again",
  );
});

// The fixture's mount is a POSIX host path under Docker Desktop's `/host_mnt`; a Windows path has no such spelling.
test("Devilbox: the PHP container whose data directory holds the project, as its user, at the same path", { skip: process.platform === "win32" ? "the mount is a POSIX host path" : false }, async (t) => {
  const base = tmpDir(t);
  const data = path.join(base, "data");
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(data, "site"));
  const root = makeProject(path.join(data, "site"), "profiles: [generic]\n");
  const real = fs.realpathSync(data);
  const inspect = (running: string): FakeAnswer[] => [
    { cmd: "docker", args: ["ps", "-aq", "--filter", "label=com.docker.compose.service=php"], stdout: "abc\n" },
    {
      cmd: "docker",
      args: [
        "inspect",
        "-f",
        '{{.Name}}{{"\\t"}}{{.State.Running}}{{"\\t"}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}{{"\\n"}}{{range .Mounts}}M{{"\\t"}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}{{range .Config.Env}}E{{"\\t"}}{{.}}{{"\\n"}}{{end}}',
        "abc",
      ],
      stdout: `/devilbox_php_1\t${running}\t/opt/devilbox\nM\t/host_mnt${real}/\t/shared/httpd\nE\tMY_USER=me\n`,
    },
  ];
  const up = io(() => ({}), inspect("true"), ["docker"]);
  const env = await resolveRunEnv(ctxOf(root), up.io);
  assert.equal(env.exec, "docker exec -i -u me -w /shared/httpd/site devilbox_php_1");
  assert.equal(env.where, "docker exec -i -u me -w /shared/httpd/site devilbox_php_1 (Devilbox, detected)");
  const down = io(() => ({}), inspect("false"), ["docker"]);
  assert.equal(
    (await resolveRunEnv(ctxOf(root), down.io)).refusal,
    "the environment is not running (Devilbox: its PHP container devilbox_php_1 is stopped); start it with: cd /opt/devilbox && docker compose up -d",
  );
  // No docker on PATH: nothing is asked, the host it is.
  const none = io(() => ({}), [], []);
  assert.equal((await resolveRunEnv(ctxOf(root), none.io)).where, "host");
  assert.equal(none.docker.calls.length, 0);
});

test("a devcontainer without its CLI is reached through the container its tooling labelled", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  fs.writeFileSync(path.join(root, ".devcontainer.json"), "{}\n");
  const real = fs.realpathSync(root);
  const answers: FakeAnswer[] = [
    { cmd: "docker", args: ["ps", "-q", "--filter", `label=devcontainer.local_folder=${root}`], stdout: "" },
    { cmd: "docker", args: ["ps", "-q", "--filter", `label=devcontainer.local_folder=${real}`], stdout: "c1\n" },
    { cmd: "docker", args: ["inspect", "-f", '{{.Name}}{{"\\n"}}{{range .Mounts}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}', "c1"], stdout: `/dev_c\n/x\t/y\n${real}\t/workspaces/p\n` },
  ];
  if (real === root) answers.splice(1, 1);
  if (real === root) answers[0] = { cmd: "docker", args: ["ps", "-q", "--filter", `label=devcontainer.local_folder=${root}`], stdout: "c1\n" };
  const f = io(() => ({}), answers, []);
  assert.equal((await resolveRunEnv(ctxOf(root), f.io)).exec, "docker exec -i -w /workspaces/p dev_c");
});

test("the shared key: only a docker exec prefix names a container; options and quotes are passed over", () => {
  assert.equal(sharedKey("docker exec -i -u me -w /x box"), "box");
  assert.equal(sharedKey("docker container exec --user=me -iw/x 'box'"), "box");
  assert.equal(sharedKey("docker exec -iu me box"), "box");
  assert.equal(sharedKey("docker compose exec -T app"), "");
  assert.equal(sharedKey("ddev exec --raw"), "");
  assert.deepEqual(prefixWords("  docker\texec  -i box\nignored"), ["docker", "exec", "-i", "box"]);
  assert.equal(unixPath("C:\\Users\\x"), "/c/Users/x");
  assert.equal(unixPath("/opt/x"), "/opt/x");
});

test("the sweep: tokens listed and ended through the prefix; one line, once, when the environment cannot be asked", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  const said: string[] = [];
  const ok = io((c) => ({ stdout: Buffer.from(c.args[4] === "list" ? "h-1-2\nh-3-4\n" : "3\n") }));
  const env = { exec: "docker exec -i box", where: "docker exec -i box (run.exec)", path: "", refusal: "" };
  const s = new Sweeper(ok.io, ctxOf(root), env, (l) => said.push(l));
  assert.deepEqual(await s.list(), ["h-1-2", "h-3-4"]);
  assert.equal(await s.end("h-1-2"), 3);
  assert.deepEqual(ok.calls[1]?.args.slice(3), ["sh", "end", "h-1-2", "2"]);
  const bad = io(() => ({ code: 1, stderr: Buffer.from("no such container\n") }));
  const b = new Sweeper(bad.io, ctxOf(root), env, (l) => said.push(l));
  assert.equal(await b.list(), undefined);
  assert.equal(await b.end("x"), undefined);
  assert.deepEqual(said, ["verify: could not check docker exec -i box (run.exec) for leftover processes: no such container"]);
});

test("host runtime constraints: composer and npm dialects, alternatives, and what is not read", () => {
  assert.equal(hrSatisfies("8.3.4", "^8.2", "composer"), 0);
  assert.equal(hrSatisfies("8.1.0", "^8.2", "composer"), 1);
  assert.equal(hrSatisfies("8.1.0", "^7.4 || ^8.0", "composer"), 0);
  assert.equal(hrSatisfies("2.0.0", "~1.2", "composer"), 1);
  assert.equal(hrSatisfies("1.9.0", "~1.2", "composer"), 0);
  assert.equal(hrSatisfies("1.9.0", "~1.2", "npm"), 1);
  assert.equal(hrSatisfies("20.11.1", ">=18 <21", "npm"), 0);
  assert.equal(hrSatisfies("20.11.1", ">= 22", "npm"), 1);
  assert.equal(hrSatisfies("3.12.4", "3.12", "prefix"), 0);
  assert.equal(hrSatisfies("3.11.4", "3.12", "prefix"), 1);
  assert.equal(hrSatisfies("8.3.0", "8.1 - 8.5", "composer"), 2);
  assert.equal(hrSatisfies("8.3.0", ">8.2", "composer"), 2);
  assert.equal(hrSatisfies("8.3.0", "8.x", "composer"), 0);
  assert.equal(hrSatisfies("8.3.0", "dev-main", "composer"), 2);
});

type TestBusyIo = { -readonly [K in keyof BusyIo]: BusyIo[K] } & { slept: number; ticks: { seconds: number; fn: () => void; on: boolean }[] };

function busyIo(pid: number, now: number, alive: readonly number[] = []): TestBusyIo {
  const o: TestBusyIo = {
    slept: 0,
    ticks: [],
    now: () => now + o.slept,
    pid,
    alive: (p: number) => alive.includes(p),
    sleep: (s: number) => {
      o.slept += s;
      return Promise.resolve();
    },
    every: (seconds: number, fn: () => void) => {
      const tick = { seconds, fn, on: true };
      o.ticks.push(tick);
      return () => {
        tick.on = false;
      };
    },
  };
  return o;
}

/** Set a file's mtime `seconds` into the past, as a run that has gone on that long without a refresh would leave it. */
function backdate(file: string, seconds: number): void {
  const then = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, then, then);
}

test("the run record: claimed exclusively, read by its holder's ttl, given back only by its own pid", (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  const dir = `${root.replaceAll("\\", "/")}/.ai/runtime/verify`;
  const ctx = ctxOf(root);
  const mine = busyIo(100, Math.floor(Date.now() / 1000));
  assert.equal(busyClaim(mine, root, dir, 1800), true);
  assert.equal(busyClaim(mine, root, dir, 1800), false);
  assert.equal(fs.readFileSync(path.join(dir, "busy", "run"), "utf8"), `checkout: ${root}\npid: 100\nttl: 1800\nsince: ${mine.now()}\n`);
  assert.equal(busyValue(path.join(dir, "busy", "run"), "ttl"), "1800");
  // Its own pid is no holder; another live pid is; a dead one is not.
  assert.equal(busyHolder(mine, dir, 1800), undefined);
  const other = busyIo(200, Math.floor(Date.now() / 1000), [100]);
  assert.deepEqual(busyHolder(other, dir, 1800), [0, root]);
  assert.equal(busyHolder(busyIo(200, Math.floor(Date.now() / 1000)), dir, 1800), undefined);
  // Past the holder's own ttl it is gone, whatever the waiter's setting.
  assert.equal(busyHolder(busyIo(200, Math.floor(Date.now() / 1000) + 2000, [100]), dir, 99999), undefined);
  busyRelease(other, ctx, dir, true);
  assert.ok(fs.existsSync(path.join(dir, "busy", "run")), "another pid's release leaves the record");
  busyRelease(mine, ctx, dir, true);
  assert.ok(!fs.existsSync(path.join(dir, "busy")));
  // A path this code does not build is never touched.
  fs.mkdirSync(path.join(root, "elsewhere", "busy"), { recursive: true });
  fs.writeFileSync(path.join(root, "elsewhere", "busy", "run"), "pid: 100\n");
  busyRelease(mine, ctx, path.join(root, "elsewhere"), false);
  assert.ok(fs.existsSync(path.join(root, "elsewhere", "busy", "run")));
  assert.equal(ago(59), "59s");
  assert.equal(ago(61), "1m");
  assert.equal(ago(7300), "2h");
});

test("acquire: waits while a live run holds the clone, then holds it and tells its children; off under CI and ttl 0", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  const dir = `${root.replaceAll("\\", "/")}/.ai/runtime/verify`;
  const ctx = ctxOf(root, { HOME: root });
  const now = Math.floor(Date.now() / 1000);
  // A live holder that ends after two polls.
  const holder = busyIo(100, now);
  busyClaim(holder, root, dir, 1800);
  const alive = [100];
  const me = busyIo(200, now, alive);
  const realSleep = me.sleep;
  let polls = 0;
  me.sleep = (s: number) => {
    polls++;
    if (polls === 2) alive.pop();
    return realSleep(s);
  };
  const said: string[] = [];
  const info: string[] = [];
  const held: Held = { clone: "", env: "" };
  const exported = await busyAcquire(me, ctx, { say: (l) => said.push(l), info: (l) => info.push(l) }, "box", held);
  assert.deepEqual(said, [`verify: waited 4s for the run in ${root}`]);
  assert.match(info[0] ?? "", /^verify: another run holds this clone \(in .*, started 0s ago\); waiting for it$/);
  assert.equal(held.clone, dir);
  assert.equal(held.env, envDir(ctx, "box"));
  assert.deepEqual(exported, { JIG_VERIFY_BUSY_HELD: dir, JIG_VERIFY_ENV_HELD: envDir(ctx, "box") });
  assert.equal(busyValue(path.join(dir, "busy", "run"), "pid"), "200");
  // A run nested in one that holds both waits for neither.
  const nested: Held = { clone: "", env: "" };
  const ctx2 = ctxOf(root, { HOME: root, ...(exported as Record<string, string>) });
  assert.deepEqual(await busyAcquire(busyIo(300, now, [200]), ctx2, { say: () => {}, info: () => {} }, "box", nested), {});
  assert.deepEqual(nested, { clone: "", env: "" });
  busyRelease(me, ctx, held.clone, true);
  busyRelease(me, ctx, held.env, true);
  const off: Held = { clone: "", env: "" };
  assert.deepEqual(await busyAcquire(me, ctxOf(root, { CI: "1" }), { say: () => {}, info: () => {} }, "", off), {});
  assert.deepEqual(off, { clone: "", env: "" });
});

test("a live run outliving its ttl keeps the record: refreshed while it holds it, and a dead holder still frees it", async (t) => {
  const root = makeProject(tmpDir(t), "profiles: [generic]\nverify.busy_ttl: 1s\n");
  const dir = `${root.replaceAll("\\", "/")}/.ai/runtime/verify`;
  const file = path.join(dir, "busy", "run");
  const ctx = ctxOf(root, { HOME: root });
  const now = Math.floor(Date.now() / 1000);
  const run = busyIo(100, now);
  const held: Held = { clone: "", env: "" };
  await busyAcquire(run, ctx, { say: () => {}, info: () => {} }, "", held);
  assert.equal(held.clone, dir);
  // One refresh, at least once a minute and three times within the ttl.
  assert.equal(run.ticks.length, 1);
  assert.equal(run.ticks[0]?.seconds, 1);
  assert.equal(keepInterval(1800), 60);
  assert.equal(keepInterval(90), 30);
  // The run has gone on past its ttl of one second: without a refresh a waiter takes the record from a live run.
  backdate(file, 10);
  const waiter = busyIo(200, Math.floor(Date.now() / 1000), [100]);
  assert.equal(busyHolder(waiter, dir, 1), undefined);
  // The refresh makes it live again, and the age said is from the claim, not from the last refresh.
  run.ticks[0]?.fn();
  const later = Math.floor(Date.now() / 1000) + 1;
  assert.deepEqual(busyHolder(busyIo(200, later, [100]), dir, 1), [later - now, root]);
  // The same record, fresh, with its holder dead: free at once.
  assert.equal(busyHolder(busyIo(200, Math.floor(Date.now() / 1000)), dir, 1), undefined);
  // A record another run took over is never refreshed by this one.
  fs.writeFileSync(file, `checkout: /taker\npid: 300\nttl: 1\n`);
  backdate(file, 10);
  busyRefresh(run, dir);
  assert.equal(busyHolder(busyIo(200, Math.floor(Date.now() / 1000), [300]), dir, 1), undefined);
  // The release stops the refresh.
  held.keep?.();
  assert.equal(run.ticks[0]?.on, false);
});

test("the real refresh timer does not keep the process alive and stops when asked", async () => {
  let n = 0;
  const stop = realBusyIo.every(0.01, () => {
    n++;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  stop();
  const seen = n;
  assert.ok(seen >= 1, "the timer fired");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(n, seen, "no tick after the stop");
});
