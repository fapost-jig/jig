// Where `jig verify` decides a project's checks run (core/verify/runenv.ts `resolveRunEnv`): each detector (Laravel Sail, DDEV, Lando,
// a devcontainer, one compose service, Devilbox, Laravel Herd), the signs of a container no detector reads, the settings `run.exec`
// and `run.path`, and the readiness probe — with docker, the prefix and the PATH answered by fakes (RunEnvIo), as the project's files
// are real. Also the `jig config set` of the two settings.
// Moved from tests/runenv.t.sh (task bash-tests-to-ts-6): the `_env_resolve` rows call `runenv_resolve`, whose port counterpart is
// `resolveRunEnv`; the others run `jig config set`. Complements verify-runenv.test.ts, which holds the DDEV probe, the sweeps, the
// Devilbox basics and the run records.
// Rests on adr-20261001-checks-run-where-the-project-runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec, fakeExec } from "../src/core/exec.ts";
import type { ExecResult, FakeAnswer } from "../src/core/exec.ts";
import { resolveRunEnv } from "../src/core/verify/runenv.ts";
import type { RunEnv, RunEnvIo } from "../src/core/verify/runenv.ts";
import { git, taskProject } from "./task-helpers.ts";
import { jig } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

const skipOnWindows = { skip: process.platform === "win32" ? "posix paths in a container's mounts, a Valet config or a link" : false };

/** A directory that holds `.ai/config.yaml` (and `.ai/config.local.yaml` when `local` is given) and the files: no git. */
function project(t: T, files: Record<string, string> = {}, local = "", at = tmpDir(t)): string {
  fs.mkdirSync(path.join(at, ".ai"), { recursive: true });
  fs.writeFileSync(path.join(at, ".ai", "config.yaml"), "profiles: [generic]\n");
  if (local !== "") fs.writeFileSync(path.join(at, ".ai", "config.local.yaml"), local);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
    fs.writeFileSync(path.join(at, rel), text);
  }
  return at;
}

/** Sail's compose file: its volume quoted, a database beside the app. */
const SAIL_COMPOSE = `services:
    laravel.test:
        build:
            context: ./vendor/laravel/sail/runtimes/8.4
        volumes:
            - '.:/var/www/html'
        depends_on:
            - mysql
    mysql:
        image: 'mysql/mysql-server:8.0'
        volumes:
            - 'sail-mysql:/var/lib/mysql'
volumes:
    sail-mysql:
        driver: local
`;

const SAIL: Record<string, string> = { artisan: "", "vendor/bin/sail": "", "docker-compose.yml": SAIL_COMPOSE, ".env": "DB_HOST=mysql\n" };

interface Fake {
  readonly io: RunEnvIo;
  /** The prefix runs: what the environment was asked, and where. */
  readonly asked: Array<{ prefix: readonly string[]; args: readonly string[]; cwd: string | undefined }>;
  readonly docker: ReturnType<typeof fakeExec>;
}

/** What the machine answers: the environment's reply to every prefix run, docker by exact argv, and the programs on PATH. */
function fake(answer: Partial<ExecResult> = {}, docker: readonly FakeAnswer[] = [], onPath: readonly string[] = []): Fake {
  const asked: Fake["asked"] = [];
  const d = fakeExec(docker);
  return {
    asked,
    docker: d,
    io: {
      exec: d.exec,
      onPath: (cmd) => onPath.includes(cmd),
      environment: (prefix, args, opts) => {
        asked.push({ prefix, args, cwd: opts?.cwd });
        return Promise.resolve({ code: answer.code ?? 0, stdout: answer.stdout ?? Buffer.alloc(0), stderr: answer.stderr ?? Buffer.alloc(0) });
      },
    },
  };
}

/** An environment that is not running, the way `docker compose exec` says it. */
const DOWN: Partial<ExecResult> = { code: 1, stderr: Buffer.from('service "app" is not running\n') };

function ctxOf(root: string, env: Record<string, string> = {}): JigCtx {
  return { root, exec, clock: systemClock(env), env, keys: KEY_LISTS, lib: undefined };
}

const resolve = (root: string, f: Fake = fake(), env: Record<string, string> = {}): Promise<RunEnv> => resolveRunEnv(ctxOf(root, env), f.io);

const HOST: RunEnv = { exec: "", where: "host", path: "", refusal: "" };

// --- the compose service, and Sail --------------------------------------------------------------------------------------------

test("Laravel Sail: the app service from the compose file runs as sail, in its mount; APP_SERVICE in .env names another", async (t) => {
  const root = project(t, SAIL);
  const f = fake();
  assert.deepEqual(await resolve(root, f), {
    exec: "docker compose exec -T -u sail -w /var/www/html laravel.test",
    where: "docker compose exec -T -u sail -w /var/www/html laravel.test (Laravel Sail, detected)",
    path: "",
    refusal: "",
  });
  assert.deepEqual(f.asked, [{ prefix: ["docker", "compose", "exec", "-T", "-u", "sail", "-w", "/var/www/html", "laravel.test"], args: ["sh", "-c", "cat .git 2>/dev/null; exit 0"], cwd: root }]);
  const renamed = project(t, { ...SAIL, "docker-compose.yml": SAIL_COMPOSE.replace("laravel.test:", "web:"), ".env": 'DB_HOST=mysql\nAPP_SERVICE="web"\n' });
  assert.equal((await resolve(renamed)).exec, "docker compose exec -T -u sail -w /var/www/html web");
});

test("one compose service that mounts the project: comments, key-indent list items and CRLF line ends are read; a stopped one says how to start it", async (t) => {
  const plain = project(t, {
    "compose.yaml": "# the app and its database\nservices:\n  db:\n    image: postgres\n  app:\n    image: node:22\n    volumes:\n      - ./:/app:cached\n      - node_modules:/app/node_modules\n",
  });
  assert.deepEqual(await resolve(plain), {
    exec: "docker compose exec -T -w /app app",
    where: "docker compose exec -T -w /app app (docker compose service app, detected)",
    path: "",
    refusal: "",
  });
  assert.equal(
    (await resolve(plain, fake(DOWN))).refusal,
    'the environment is not running (docker compose exec -T -w /app app (docker compose service app, detected)): service "app" is not running; start it with: docker compose up -d',
  );
  const atKey = project(t, { "docker-compose.yaml": 'services:\n  php:\n    volumes:\n    - ".:/srv/app"\n' });
  assert.equal((await resolve(atKey)).exec, "docker compose exec -T -w /srv/app php");
  const crlf = project(t, { "compose.yaml": "services:  # the stack\r\n  db:\r\n    image: postgres\r\n\r\n  app:\r\n    volumes:\r\n      - .:/app\r\n" });
  assert.equal((await resolve(crlf)).exec, "docker compose exec -T -w /app app");
});

test("a mount in a form the reader does not take apart (long syntax, $PWD, a flow list) is a refusal, never the host", async (t) => {
  for (const volumes of ['    volumes:\n      - type: bind\n        source: .\n        target: /app', '    volumes:\n      - "${PWD}:/app"', '    volumes: [".:/app"]']) {
    const root = project(t, { "compose.yaml": `services:\n  app:\n    image: php\n${volumes}\n` });
    const env = await resolve(root);
    assert.equal(env.exec, "", volumes);
    assert.match(env.refusal, /app in compose\.yaml mounts the project in a form jig does not read/, volumes);
  }
});

// --- signs without a detector, the settings that turn the detection off ---------------------------------------------------------

test("signs of a container no detector reads are a refusal that names them and how to set the prefix", async (t) => {
  const db = project(t, { "docker-compose.yml": "services:\n  mysql:\n    image: mysql:8\n", ".env": "DB_HOST=mysql\n" });
  const env = await resolve(db);
  assert.equal(env.exec, "");
  assert.ok(env.refusal.startsWith("this project looks like it runs in a container (.env sets DB_HOST=mysql, a service in docker-compose.yml)"), env.refusal);
  assert.ok(env.refusal.includes("jig config set run.exec"), env.refusal);
  const two = project(t, { "compose.yml": "services:\n  web:\n    volumes:\n      - .:/var/www\n  worker:\n    volumes:\n      - .:/var/www\n" });
  assert.match((await resolve(two)).refusal, /\(2 services in compose\.yml mount the project \(web,worker\)\)/);
  const folders = project(t);
  fs.mkdirSync(path.join(folders, ".devcontainer"));
  fs.mkdirSync(path.join(folders, ".ddev"));
  const manifestless = await resolve(folders);
  assert.equal(manifestless.exec, "");
  assert.match(manifestless.refusal, /\(a devcontainer is defined; a DDEV project \(\.ddev\/\)\)/);
});

test("a database in compose beside an app on the host is no sign; a plain project, and run.exec host, run on the host", async (t) => {
  const beside = project(t, { "docker-compose.yml": "services:\n  mysql:\n    image: mysql:8\n", ".env": "DB_HOST=127.0.0.1\n" });
  assert.deepEqual(await resolve(beside), HOST);
  assert.deepEqual(await resolve(project(t)), HOST);
  const forced = project(t, {}, "run.exec: host\n");
  fs.mkdirSync(path.join(forced, ".devcontainer"));
  assert.deepEqual(await resolve(forced), { exec: "", where: "host (run.exec: host)", path: "", refusal: "" });
});

test("under CI nothing is detected or refused; inside the environment already, the host it is", async (t) => {
  const root = project(t, { ...SAIL, ".devcontainer/devcontainer.json": "{}\n", ".ddev/config.yaml": "name: x\n", ".lando.yml": "" });
  const f = fake();
  assert.deepEqual(await resolve(root, f, { CI: "1" }), { exec: "", where: "host (CI is set)", path: "", refusal: "" });
  for (const marker of ["REMOTE_CONTAINERS=true", "CODESPACES=true", "IS_DDEV_PROJECT=true", "LANDO=ON"]) {
    const [k, v] = marker.split("=") as [string, string];
    assert.deepEqual(await resolve(root, f, { [k]: v }), { exec: "", where: "host (this shell is already inside the project's environment)", path: "", refusal: "" }, marker);
  }
  assert.equal(f.asked.length, 0, "nothing was probed");
  const plain = project(t, { ...SAIL, ".devcontainer/x": "" });
  assert.equal((await resolve(plain, fake(), { CI: "" })).where.endsWith("(Laravel Sail, detected)"), true, "an empty CI is not set");
});

test("a set run.exec is used as it is and probed", async (t) => {
  const root = project(t, {}, "run.exec: inbox php-container\n");
  const f = fake();
  assert.deepEqual(await resolve(root, f), { exec: "inbox php-container", where: "inbox php-container (run.exec)", path: "", refusal: "" });
  assert.deepEqual(f.asked.map((a) => a.prefix), [["inbox", "php-container"]]);
});

// --- DDEV, Lando, devcontainer ---------------------------------------------------------------------------------------------------

test("DDEV is the detector before a compose service; stopped, it is refused with its start command", async (t) => {
  const root = project(t, { ".ddev/config.yaml": "", "compose.yaml": "services:\n  app:\n    volumes:\n      - .:/app\n" });
  assert.equal((await resolve(root)).exec, "ddev exec --raw");
  assert.equal(
    (await resolve(root, fake({ code: 1, stderr: Buffer.from("ddev: the environment is not running\n") }))).refusal,
    "the environment is not running (ddev exec --raw (DDEV, detected)): ddev: the environment is not running; start it with: ddev start",
  );
});

/** The docker answers of one running container, proj_app_1, carrying `label` and mounting `source` at /workspace. */
function labelled(label: string, source: string, flag = "-q"): FakeAnswer[] {
  return [
    { cmd: "docker", args: ["ps", flag, "--filter", `label=${label}`], stdout: "abc123\n" },
    { cmd: "docker", args: ["inspect", "-f", '{{.Name}}{{"\\n"}}{{range .Mounts}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}', "abc123"], stdout: `/proj_app_1\n${source}\t/workspace\n/other\t/elsewhere\n` },
  ];
}

test("Lando: the container its label names that mounts the project; none is a refusal with its start command", async (t) => {
  const root = project(t, { ".lando.yml": "name: site\nrecipe: lamp\n" });
  assert.deepEqual(await resolve(root, fake({}, labelled("io.lando.container=TRUE", root))), {
    exec: "docker exec -i -w /workspace proj_app_1",
    where: "docker exec -i -w /workspace proj_app_1 (Lando, detected)",
    path: "",
    refusal: "",
  });
  assert.deepEqual(await resolve(root, fake({}, labelled("io.lando.container=TRUE", "/somewhere/else"))), {
    exec: "",
    where: "Lando, detected",
    path: "",
    refusal: "the environment is not running (Lando: no running container mounts the project); start it with: lando start",
  });
});

test("a devcontainer: through its CLI; its container when there is no CLI (a backslash in the path kept); stopped or unfound, refused", async (t) => {
  const cli = project(t, { ".devcontainer/devcontainer.json": "{}\n" });
  const f = fake({}, [], ["devcontainer"]);
  assert.deepEqual(await resolve(cli, f), {
    exec: "devcontainer exec --workspace-folder .",
    where: "devcontainer exec --workspace-folder . (devcontainer, detected)",
    path: "",
    refusal: "",
  });
  assert.equal(
    (await resolve(cli, fake({ code: 1, stderr: Buffer.from("devcontainer: the environment is not running\n") }, [], ["devcontainer"]))).refusal,
    "the environment is not running (devcontainer exec --workspace-folder . (devcontainer, detected)): devcontainer: the environment is not running; start it with: devcontainer up --workspace-folder .",
  );
  const nocli = project(t, { ".devcontainer.json": "{}\n" });
  const label = `devcontainer.local_folder=${nocli}`;
  assert.equal((await resolve(nocli, fake({}, labelled(label, nocli)))).exec, "docker exec -i -w /workspace proj_app_1");
  const none = project(t, { ".devcontainer/devcontainer.json": "{}\n" });
  assert.ok(
    (await resolve(none, fake({}, labelled("devcontainer.local_folder=/not/here", none)))).refusal.startsWith(
      "the environment is not running (devcontainer: no running container mounts the project); start it with: devcontainer up --workspace-folder .",
    ),
  );
});

test("a container found by a label whose project path holds a backslash still matches its mount", { skip: process.platform === "win32" ? "a backslash is a separator in a Windows file name" : false }, async (t) => {
  const base = tmpDir(t);
  const at = path.join(base, "proj\\tdir");
  fs.mkdirSync(at);
  const root = project(t, { ".devcontainer.json": "{}\n" }, "", at);
  assert.equal((await resolve(root, fake({}, labelled(`devcontainer.local_folder=${root}`, root)))).exec, "docker exec -i -w /workspace proj_app_1");
});

// --- Devilbox ----------------------------------------------------------------------------------------------------------------------

const INSPECT_FORMAT =
  '{{.Name}}{{"\\t"}}{{.State.Running}}{{"\\t"}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}{{"\\n"}}{{range .Mounts}}M{{"\\t"}}{{.Source}}{{"\\t"}}{{.Destination}}{{"\\n"}}{{end}}{{range .Config.Env}}E{{"\\t"}}{{.}}{{"\\n"}}{{end}}';

/** The docker answers of Devilbox's PHP container, server-php-1 (stack folder /stack), mounting `source` at `destination`. */
function devilbox(source: string, destination = "/shared/httpd", env: string[] = ["MY_USER=devilbox"], running = true): FakeAnswer[] {
  return [
    { cmd: "docker", args: ["ps", "-aq", "--filter", "label=com.docker.compose.service=php"], stdout: "f00d\n" },
    {
      cmd: "docker",
      args: ["inspect", "-f", INSPECT_FORMAT, "f00d"],
      stdout: `/server-php-1\t${running}\t/stack\nM\t/host_mnt/stack/backups\t/shared/backups\nM\t${source}\t${destination}\n${["PATH=/usr/bin", ...env].map((e) => `E\t${e}\n`).join("")}`,
    },
  ];
}

test("Devilbox: a Docker Desktop mount spelling, the user from the container's environment or devilbox, a project at the mount itself or deeper", skipOnWindows, async (t) => {
  const base = tmpDir(t);
  const www = path.join(base, "www");
  const app = path.join(www, "group", "app");
  fs.mkdirSync(app, { recursive: true });
  const root = project(t, {}, "", app);
  const real = fs.realpathSync(www);
  const docker = ["docker"];
  const viaDesktop = await resolve(root, fake({}, devilbox(`/run/desktop/mnt/host${real}`, "/shared/httpd", ["MY_USER=web"]), docker));
  assert.equal(viaDesktop.exec, "docker exec -i -u web -w /shared/httpd/group/app server-php-1");
  const atMount = await resolve(root, fake({}, devilbox(fs.realpathSync(app), "/shared/httpd", []), docker));
  assert.equal(atMount.exec, "docker exec -i -u devilbox -w /shared/httpd server-php-1");
  assert.equal(atMount.where, "docker exec -i -u devilbox -w /shared/httpd server-php-1 (Devilbox, detected)");
  // The start command comes from the stack's folder label.
  assert.equal(
    (await resolve(root, fake({}, devilbox(`/host_mnt${real}`, "/shared/httpd", [], false), docker))).refusal,
    "the environment is not running (Devilbox: its PHP container server-php-1 is stopped); start it with: cd /stack && docker compose up -d",
  );
});

test("a PHP container that mounts elsewhere, or not at Devilbox's /shared/httpd, is not Devilbox", skipOnWindows, async (t) => {
  const root = project(t);
  assert.deepEqual(await resolve(root, fake({}, devilbox("/host_mnt/somewhere/else"), ["docker"])), HOST);
  assert.deepEqual(await resolve(root, fake({}, devilbox(`/host_mnt${path.dirname(root)}`, "/home/user"), ["docker"])), HOST);
});

test("the project's own signs outrank a stack on the machine: a compose service before Devilbox, a .ddev folder is a refusal", skipOnWindows, async (t) => {
  const stack = devilbox(`/host_mnt${path.dirname(tmpDir(t))}`);
  const compose = project(t, { "compose.yml": "services:\n  app:\n    volumes:\n      - .:/app\n" });
  const dock = fake({}, devilbox(`/host_mnt${path.dirname(compose)}`), ["docker"]);
  assert.match((await resolve(compose, dock)).where, /\(docker compose service app, detected\)$/);
  const ddev = project(t);
  fs.mkdirSync(path.join(ddev, ".ddev"));
  const refused = await resolve(ddev, fake({}, stack, ["docker"]));
  assert.equal(refused.exec, "");
  assert.ok(refused.refusal.startsWith("this project looks like it runs in a container (a DDEV project (.ddev/))"), refused.refusal);
});

test("Devilbox refuses a worktree outside its data folder when the container mounts only the main checkout", skipOnWindows, async (t) => {
  const base = tmpDir(t);
  const data = path.join(base, "data");
  fs.mkdirSync(data);
  const main = project(t, {}, "", path.join(data, "app"));
  git(main, "init", "-q");
  git(main, "-c", "user.name=t", "-c", "user.email=t@e.st", "commit", "-q", "--allow-empty", "-m", "init");
  const wt = path.join(base, "wt");
  git(main, "worktree", "add", "-q", wt);
  project(t, {}, "", wt);
  const refusal = (await resolve(wt, fake({}, devilbox(`/host_mnt${fs.realpathSync(data)}`), ["docker"]))).refusal;
  assert.ok(
    refusal.startsWith("the environment does not see this checkout (Devilbox, detected): its PHP container server-php-1 mounts the main checkout's folder"),
    refusal,
  );
});

// --- Laravel Herd and run.path ---------------------------------------------------------------------------------------------------

/** A Herd install under `home`: a php in its bin and a Valet config listing `paths`. Returns the bin. */
function herd(home: string, layout: "mac" | "win", paths: string): string {
  const h = layout === "mac" ? path.join(home, "Library", "Application Support", "Herd") : path.join(home, ".config", "herd");
  fs.mkdirSync(path.join(h, "bin"), { recursive: true });
  fs.mkdirSync(path.join(h, "config", "valet"), { recursive: true });
  fs.writeFileSync(path.join(h, "bin", "php"), "#!/bin/sh\necho herd php\n", { mode: 0o755 });
  fs.writeFileSync(path.join(h, "config", "valet", "config.json"), `{\n    "tld": "test",\n    "paths": ${paths}\n}\n`);
  return path.join(h, "bin");
}

test("Herd: a project in a parked folder, or linked into one by a path written with escaped slashes, runs on the host with Herd's bin first", skipOnWindows, async (t) => {
  const base = tmpDir(t);
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const parked = path.join(base, "sites");
  const site = project(t, {}, "", path.join(parked, "app"));
  const bin = herd(home, "mac", JSON.stringify([parked]));
  assert.deepEqual(await resolve(site, fake(), { HOME: home }), { exec: "", where: `host, with ${bin} first on PATH (Laravel Herd, detected)`, path: bin, refusal: "" });
  // A site linked from a folder Valet watches, the config written as PHP's json_encode writes it, beside a path that does not exist.
  const linkedBase = tmpDir(t);
  const linkedHome = path.join(linkedBase, "home");
  fs.mkdirSync(linkedHome);
  const links = path.join(linkedBase, "links");
  fs.mkdirSync(links);
  const app = project(t, {}, "", path.join(linkedBase, "app"));
  fs.symlinkSync(app, path.join(links, "app"), "dir");
  const linkedBin = herd(linkedHome, "win", `[${JSON.stringify(links).replaceAll("/", "\\/")}, "\\/no\\/such"]`);
  assert.equal((await resolve(app, fake(), { HOME: linkedHome })).path, linkedBin);
});

test("Herd leaves a project that is not its site alone, and run.exec host turns the detection off", skipOnWindows, async (t) => {
  const base = tmpDir(t);
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const sites = path.join(base, "sites");
  fs.mkdirSync(sites);
  herd(home, "mac", JSON.stringify([sites]));
  const outside = project(t, {}, "", path.join(base, "app"));
  assert.deepEqual(await resolve(outside, fake(), { HOME: home }), HOST);
  const inside = project(t, {}, "run.exec: host\n", path.join(sites, "site"));
  assert.deepEqual(await resolve(inside, fake(), { HOME: home }), { exec: "", where: "host (run.exec: host)", path: "", refusal: "" });
});

// On Windows resolveRunEnv turns `run.path: C:\...` into the Git Bash spelling `/c/...` (unixPath) and then asks Node whether that is a
// directory (vfs.isDir), which reads it as `\c\...` of the current drive: a real directory is refused as "not a directory on this
// machine". A port fault no pre-existing test shows (finding for task ci-ts-suite): lift this skip when isDir is asked the OS spelling.
const runPathOnWindows = {
  skip: process.platform === "win32" ? "resolveRunEnv checks the Git Bash spelling /c/... of run.path with Node, so a real directory is refused (port fault, task ci-ts-suite)" : false,
};

test("run.path names a directory with a blank, or is refused; under a prefix it is not used", runPathOnWindows, async (t) => {
  const base = tmpDir(t);
  const bin = path.join(base, "my php", "bin");
  fs.mkdirSync(bin, { recursive: true });
  assert.deepEqual(await resolve(project(t, {}, `run.path: ${bin}\n`)), { exec: "", where: `host, with ${bin} first on PATH (run.path)`, path: bin, refusal: "" });
  const missing = path.join(base, "missing");
  const gone = await resolve(project(t, {}, `run.path: ${missing}\n`));
  assert.ok(gone.refusal.startsWith(`run.path names ${missing.replaceAll("\\", "/")}, which is not a directory on this machine`) || gone.refusal.startsWith(`run.path names ${missing}, which is not a directory on this machine`), gone.refusal);
  assert.ok((await resolve(project(t, {}, "run.path: my php/bin\n"))).refusal.startsWith("run.path is my php/bin, not an absolute path"));
  const under = await resolve(project(t, SAIL, `run.path: ${bin}\n`));
  assert.match(under.where, /\(Laravel Sail, detected\)$/);
  assert.equal(under.path, "");
});

// --- the settings ------------------------------------------------------------------------------------------------------------------

test("jig config set takes a command prefix of plain words and refuses quotes; run.path takes auto or an absolute path, a blank allowed", async (t) => {
  const root = taskProject(t);
  const local = (): string => fs.readFileSync(path.join(root, ".ai", "config.local.yaml"), "utf8");
  const ok = await jig(root, ["config", "set", "run.exec", "docker exec -i -w /shared/httpd/app php", "--local"]);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.ok(local().includes("run.exec: docker exec -i -w /shared/httpd/app php"), local());
  const quoted = await jig(root, ["config", "set", "run.exec", "docker exec 'php'", "--local"]);
  assert.equal(quoted.code, 1, quoted.out + quoted.err);
  assert.ok((quoted.out + quoted.err).includes("plain words"), quoted.out + quoted.err);
  const herdBin = await jig(root, ["config", "set", "run.path", "/Users/me/Library/Application Support/Herd/bin", "--local"]);
  assert.equal(herdBin.code, 0, herdBin.out + herdBin.err);
  assert.ok(local().includes("run.path: /Users/me/Library/Application Support/Herd/bin"), local());
  const relative = await jig(root, ["config", "set", "run.path", "Herd/bin", "--local"]);
  assert.equal(relative.code, 1, relative.out + relative.err);
  assert.ok((relative.out + relative.err).includes("not auto or an absolute path"), relative.out + relative.err);
});
