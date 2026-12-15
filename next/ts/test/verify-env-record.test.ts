// One run per shared container (the record of the environment), the processes a run leaves in it, and the ttl of a record. Clones
// whose checks run through one `docker exec … <container>` prefix share that container, so they also wait for each other: the
// record lives in the machine's cache directory (XDG_CACHE_HOME here), not in any clone. `jig verify` runs in-process with the
// environment answered by a fake and the liveness of a holder by an injected pid check, as verify-runenv.test.ts does; the probe
// profile's own verify.sh runs through bash. Moved from tests/verify.t.sh (task bash-tests-to-ts-6): the environment-record,
// orphan-process and ttl tests. Rests on adr-20261125-verify-ends-the-processes-it-started. The waits that need a live process
// beside the run, and a TERM sent to it, are held by verify-processes.test.ts; the sweep against a real /proc by
// runenv-sweep.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { paths } from "../src/core/os/paths.ts";
import { busyClaim, busyRelease, realBusyIo } from "../src/core/verify/busy.ts";
import type { BusyIo } from "../src/core/verify/busy.ts";
import { sharedKey } from "../src/core/verify/runenv.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { installProject, jigIn, probeProfile, skipOnWindows, write } from "./verify-gate-helpers.ts";
import { countLines, verifyAll } from "./verify-project-profiles.ts";
import { tmpDir } from "./helpers.ts";

const has = (out: string, text: string): void => assert.ok(out.includes(text), `missing ${JSON.stringify(text)} in:\n${out}`);
const lacks = (out: string, text: string): void => assert.ok(!out.includes(text), `unexpected ${JSON.stringify(text)} in:\n${out}`);

const PREFIX = "docker exec -i -w /srv/app shared-php";
/** A pid no process needs to have: the holders below are alive or dead by `alive`, not by the machine's table. */
const HOLDER = 424242;

/**
 * A project whose checks run in the container `shared-php`, with the busy ttl at five minutes and a passing `probe` profile that
 * is adapted to the environment, and a `bare` one that is not. Built once per process.
 */
async function envProject(t: { after(fn: () => void): void }): Promise<string> {
  const src = await prototype("verify3-env-record", async (p) => {
    const root = await installProject(p, "generic");
    for (const [key, value] of [
      ["verify.busy_ttl", "5m"],
      ["run.exec", PREFIX],
    ] as const) {
      const r = await jigIn(root, ["config", "set", key, value, "--local"]);
      assert.equal(r.code, 0, r.out);
    }
    probeProfile(root, "probe", "scope: [environment]");
    probeProfile(root, "bare", "");
    return root;
  });
  return copyProject(t, src);
}

interface Env {
  readonly io: RunEnvIo;
  /** The words each sweep call was given after `sh -c <script> sh`. */
  readonly sweeps: string[][];
}

/** The environment as a fake answers it: every probe is fine; a sweep lists `tokens`, ends `ended` per token, or fails with `fail`. */
function fakeEnv(opts: { tokens?: string; ended?: string; fail?: string } = {}): Env {
  const sweeps: string[][] = [];
  return {
    sweeps,
    io: {
      exec,
      onPath: () => false,
      environment: (_prefix, args) => {
        if (args[0] === "sh" && args[1] === "-c" && args.length > 3) {
          sweeps.push([...args.slice(4)]);
          if (opts.fail !== undefined) return Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(`${opts.fail}\n`) });
          return Promise.resolve({ code: 0, stdout: Buffer.from(args[4] === "list" ? (opts.tokens ?? "") : (opts.ended ?? "0\n")), stderr: Buffer.alloc(0) });
        }
        return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
      },
    },
  };
}

/** A BusyIo whose pids in `alive` are live whatever the machine says, and whose waiting never waits (it counts). */
function busyIo(alive: readonly number[] = [], onSleep?: () => void): BusyIo & { slept: number } {
  const io = {
    ...realBusyIo,
    slept: 0,
    alive: (pid: number) => alive.includes(pid),
    sleep: (s: number) => {
      io.slept += s;
      if (io.slept > 10) return Promise.reject(new Error("the run waited for a holder it should not have waited for"));
      onSleep?.();
      return Promise.resolve();
    },
  };
  return io;
}

const recordOf = (root: string, container: string): string => path.join(root, "cache", "jig", "verify-env", container, "busy", "run");
const cloneRecord = (root: string): string => path.join(root, ".ai", "runtime", "verify", "busy");

/** The environment `container`'s record, held by `pid` of another clone, with `extra` lines. */
function hold(root: string, container: string, pid: number, extra = ""): string {
  const file = recordOf(root, container);
  write(root, path.relative(root, file), `checkout: /other-clone\npid: ${pid}\n${extra}`);
  return file;
}

function age(file: string, seconds: number): void {
  const then = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, then, then);
}

/** `jig verify --rerun --profile probe` in the project (a green run is never carried over here: each call runs the profile). */
const probe = (root: string, env: Env, extra: { env?: Record<string, string>; busyIo?: BusyIo; profile?: string } = {}) =>
  verifyAll(root, ["--rerun", "--profile", extra.profile ?? "probe"], {
    env: { XDG_CACHE_HOME: path.join(root, "cache"), ...(extra.env ?? {}) },
    runEnvIo: env.io,
    ...(extra.busyIo !== undefined ? { busyIo: extra.busyIo } : {}),
  });

// --- the shared key --------------------------------------------------------------------------------------------------------------

test("the shared key is the container of a docker exec prefix, passed over its options, quotes and attached values", () => {
  const key = (exec: string): string => sharedKey(exec);
  assert.equal(key("docker exec -i -u devilbox -w /shared/httpd/a devilbox-php-1"), "devilbox-php-1");
  assert.equal(key("docker container exec -i -w /app web"), "web");
  for (const none of ["docker compose exec -T -u sail -w /var/www/html laravel.test", "ddev exec --raw", "devcontainer exec --workspace-folder .", "", "docker exec -i -w /x"]) {
    assert.equal(key(none), "", none);
  }
  const php = [
    "docker exec -i php env APP_ENV=testing",
    "docker exec 'php'",
    'docker exec -it "php" ls',
    "docker exec -iu devilbox php",
    "docker exec -iw /a php",
    "docker exec -w/var/www php",
    "docker exec -uwww php",
    "docker exec -iuwww -eFOO=bare php",
    "docker exec -w/var/app php",
  ];
  for (const prefix of php) assert.equal(key(prefix), "php", prefix);
  assert.equal(key("docker exec --user=x --workdir=/y c"), "c");
  assert.equal(key("docker exec -i ifs-php env A=b"), "ifs-php");
  assert.equal(key("docker container exec -e A=b --env-file f --privileged d"), "d");
});

// --- the environment's record -----------------------------------------------------------------------------------------------------

test("a run writes the environment's record and the clone's, and gives both back", skipOnWindows, async (t) => {
  const root = await envProject(t);
  write(root, ".ai/profiles/probe/verify.sh", `#!/usr/bin/env bash\ncp "$XDG_CACHE_HOME/jig/verify-env/shared-php/busy/run" seen-env.txt\nexit 0\n`, 0o755);
  const r = await probe(root, fakeEnv());
  assert.equal(r.code, 0, r.out);
  const seen = fs.readFileSync(path.join(root, "seen-env.txt"), "utf8");
  has(seen, `checkout: ${root}`);
  has(seen, "pid: ");
  assert.ok(!fs.existsSync(path.dirname(recordOf(root, "shared-php"))));
  assert.ok(!fs.existsSync(cloneRecord(root)));
  // A finished run ends nothing in the container, and says nothing of it.
  lacks(r.out, "verify: ended");
  lacks(r.out, "could not check");
});

test("a live record of another container never holds the run; a dead holder's and an expired record are taken over", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const other = hold(root, "other-php", HOLDER);
  let r = await probe(root, fakeEnv(), { busyIo: busyIo([HOLDER]) });
  assert.equal(r.code, 0, r.out);
  lacks(r.out, "verify: waited");
  has(r.out, "RESULT probe: pass");
  assert.match(fs.readFileSync(other, "utf8"), /checkout: \/other-clone/);

  // a record whose pid is dead is taken over, and given back at the end
  const mine = hold(root, "shared-php", HOLDER);
  r = await probe(root, fakeEnv(), { busyIo: busyIo([]) });
  assert.equal(r.code, 0, r.out);
  lacks(r.out, "verify: waited");
  has(r.out, "RESULT probe: pass");
  assert.ok(!fs.existsSync(mine));

  // a record past its ttl is taken over although its holder is alive
  assert.equal((await jigIn(root, ["config", "set", "verify.busy_ttl", "20s", "--local"])).code, 0);
  age(hold(root, "shared-php", HOLDER), 60 * 60);
  const io = busyIo([HOLDER]);
  r = await probe(root, fakeEnv(), { busyIo: io });
  assert.equal(r.code, 0, r.out);
  assert.equal(io.slept, 0, r.out);
  lacks(r.out, "verify: waited");
  has(r.out, "RESULT probe: pass");
});

test("the environment's record is off under verify.busy_ttl: 0 and in CI, and a record of another run is left alone", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const file = hold(root, "shared-php", HOLDER);
  assert.equal((await jigIn(root, ["config", "set", "verify.busy_ttl", "0", "--local"])).code, 0);
  let io = busyIo([HOLDER]);
  let r = await probe(root, fakeEnv(), { busyIo: io });
  assert.equal(r.code, 0, r.out);
  assert.equal(io.slept, 0);
  lacks(r.out, "verify: waited");
  assert.match(fs.readFileSync(file, "utf8"), /checkout: \/other-clone/);

  assert.equal((await jigIn(root, ["config", "set", "verify.busy_ttl", "5m", "--local"])).code, 0);
  io = busyIo([HOLDER]);
  r = await probe(root, fakeEnv(), { busyIo: io, env: { CI: "1" } });
  assert.equal(r.code, 0, r.out);
  assert.equal(io.slept, 0);
  lacks(r.out, "verify: waited");
  assert.match(fs.readFileSync(file, "utf8"), /checkout: \/other-clone/);
});

test("with no cache directory a run holds no environment record and still runs", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const r = await probe(root, fakeEnv(), { env: { XDG_CACHE_HOME: "", HOME: "" } });
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT probe: pass");
  assert.ok(!fs.existsSync(path.join(root, "cache")));
});

test("a run releases only the record it took: an inherited JIG_VERIFY_ENV is reset, and no path that is not an environment's is touched", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const other = hold(root, "other-php", HOLDER);
  const r = await probe(root, fakeEnv(), { busyIo: busyIo([HOLDER]), env: { JIG_VERIFY_ENV: path.dirname(path.dirname(other)) } });
  assert.equal(r.code, 0, r.out);
  assert.match(fs.readFileSync(other, "utf8"), /checkout: \/other-clone/);

  // The release deletes only what this code builds: a directory of another shape is refused.
  const cache = path.join(root, "cache");
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: { XDG_CACHE_HOME: cache }, keys: KEY_LISTS, lib: undefined };
  const kept = [path.join(cache, "jig", "verify-env", "a", "b"), path.join(cache, "elsewhere")];
  for (const dir of kept) write(root, path.join("cache", path.relative(cache, dir), "busy", "run"), "");
  const odd = [...kept, path.join(cache, "jig", "verify-env", ".."), `/x${path.join(cache, "jig", "verify-env", "other-php")}`];
  for (const dir of odd) busyRelease(realBusyIo, ctx, dir, false);
  for (const dir of kept) assert.ok(fs.existsSync(path.join(dir, "busy", "run")), dir);
  assert.ok(fs.existsSync(other));
});

test("a release without `own` takes a record of another pid away, and one with it leaves it", (t) => {
  const dir = tmpDir(t);
  // The port takes a record directory in its internal form (`/` between parts): busyRelease checks it ends in `/.ai/runtime/verify`.
  const run = paths.join(paths.fromOs(dir), ".ai", "runtime", "verify");
  const ctx: JigCtx = { root: dir, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: undefined };
  fs.mkdirSync(path.join(run, "busy"), { recursive: true });
  fs.writeFileSync(path.join(run, "busy", "run"), "checkout: /other\npid: 999999\nttl: 60\n");
  busyRelease(realBusyIo, ctx, run, true);
  assert.ok(fs.existsSync(path.join(run, "busy", "run")), "another pid's record survived its own release");
  // Taking over a dead or expired record passes no `own`, and still removes it.
  busyRelease(realBusyIo, ctx, run, false);
  assert.ok(!fs.existsSync(path.join(run, "busy")));
  // A record of this very process is given back by its own release.
  assert.equal(busyClaim(realBusyIo, dir, run, 60), true);
  busyRelease(realBusyIo, ctx, run, true);
  assert.ok(!fs.existsSync(path.join(run, "busy")));
});

test("a run nested in one that holds the environment does not wait for it", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const file = hold(root, "shared-php", HOLDER, "ttl: 7200\n");
  const io = busyIo([HOLDER]);
  const r = await probe(root, fakeEnv(), { busyIo: io, env: { JIG_VERIFY_ENV_HELD: path.dirname(path.dirname(file)) } });
  assert.equal(r.code, 0, r.out);
  lacks(r.out, "waiting for it");
  assert.equal(io.slept, 0);
  has(r.out, "RESULT probe: pass");
  assert.match(fs.readFileSync(file, "utf8"), /checkout: \/other-clone/);
});

test("a record without a ttl line is judged by the waiter's ttl", skipOnWindows, async (t) => {
  const root = await envProject(t);
  assert.equal((await jigIn(root, ["config", "set", "verify.busy_ttl", "30m", "--local"])).code, 0);
  // 31 minutes old, its holder alive: past the waiter's 30m, and the record names no ttl of its own.
  age(hold(root, "shared-php", HOLDER), 1860);
  const io = busyIo([HOLDER]);
  const r = await probe(root, fakeEnv(), { busyIo: io });
  assert.equal(r.code, 0, r.out);
  assert.equal(io.slept, 0, r.out);
  lacks(r.out, "verify: waited");
  has(r.out, "RESULT probe: pass");
});

// --- processes a run leaves in the container -----------------------------------------------------------------------------------------

test("only a profile that declares `environment` is handed the run's token; the caller's token is never leaked, and on the host there is none", skipOnWindows, async (t) => {
  const root = await envProject(t);
  write(root, ".ai/profiles/probe/verify.sh", '#!/usr/bin/env bash\necho "probe: token=${JIG_VERIFY_RUN_TOKEN:-<unset>}"\nexit 0\n', 0o755);
  const run = (profiles: string, extra: Record<string, string> = {}) =>
    verifyAll(root, ["--rerun", "--profile", profiles], { env: { XDG_CACHE_HOME: path.join(root, "cache"), JIG_VERIFY_RUN_TOKEN: "leaked", JIG_VERIFY_RUN_HOST: "testhost", ...extra }, runEnvIo: fakeEnv().io });
  let r = await run("probe,bare");
  assert.equal(r.code, 0, r.out);
  lacks(r.out, "leaked");
  has(r.out, "RESULT bare: skip (not adapted to run in");
  assert.match(r.out, /probe: token=testhost-[0-9]+-[0-9]+\n/);
  assert.ok(!fs.existsSync(path.join(root, "bare.ran")));

  // On the host there is no prefix, so no token either, whatever the caller had.
  assert.equal((await jigIn(root, ["config", "set", "run.exec", "host", "--local"])).code, 0);
  r = await run("probe");
  has(r.out, "probe: token=<unset>");
});

test("a run that ends before its profiles did ends what it started in the environment, and gives both records back", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const env = fakeEnv({ ended: "1\n" });
  const r = await verifyAll(root, ["--rerun", "--profile", "probe"], {
    env: { XDG_CACHE_HOME: path.join(root, "cache"), JIG_VERIFY_RUN_HOST: "testhost" },
    runEnvIo: env.io,
    runScript: () => Promise.reject(new Error("the run was cut short")),
  });
  assert.equal(r.code, 1, r.out);
  has(r.out, `verify: ended 1 processes this run left in ${PREFIX}`);
  // listed the leftovers once, then ended this run's own token
  assert.equal(env.sweeps.length, 2);
  assert.equal(env.sweeps[0]?.[0], "list");
  assert.equal(env.sweeps[1]?.[0], "end");
  assert.match(env.sweeps[1]?.[1] ?? "", /^testhost-[0-9]+-[0-9]+$/);
  assert.ok(!fs.existsSync(path.dirname(recordOf(root, "shared-php"))));
  assert.ok(!fs.existsSync(cloneRecord(root)));
});

test("a check that cannot run in the environment says one line and changes nothing", skipOnWindows, async (t) => {
  const root = await envProject(t);
  const r = await probe(root, fakeEnv({ fail: "container went away" }));
  assert.equal(r.code, 0, r.out);
  has(r.out, "RESULT probe: pass");
  has(r.out, ": container went away");
  assert.equal(countLines(r.out, "could not check"), 1, r.out);
});
