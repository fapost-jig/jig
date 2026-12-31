// The edit hook in the project's environment, on data (core/editcheck/container.ts, filter.ts) and on the plan of the checks
// (plan.ts): which prefixes it may start, what it reads from a run, and what it sends into the container.

import assert from "node:assert/strict";
import { test } from "node:test";
import { guardArgs, outcomeOf, readGuarded, shownPrefix, startsNothing } from "../src/core/editcheck/container.ts";
import { onlyFile } from "../src/core/editcheck/filter.ts";
import { planChecks } from "../src/core/editcheck/plan.ts";
import { pathRules } from "../src/core/os/paths.ts";
import { prefixWords } from "../src/core/verify/runenv.ts";
import { project } from "./editcheck-helpers.ts";

test("only a docker exec or compose exec that starts nothing may be run at an edit", () => {
  for (const prefix of [
    "docker compose exec -T -u sail -w /var/www/html laravel.test",
    "docker compose exec -T -w /app app",
    "docker exec -i -w /app name",
    "docker exec -i -u devilbox -w /shared/httpd/x name",
    "docker container exec -it name",
    "docker compose -f a.yml --project-name=x --env-file .env exec --index 2 -e A=b app",
    "docker compose --file=a.yml --profile dev exec app",
    "docker exec -u d app",
    "docker exec -ud app",
    "docker exec -w /d --env=D=1 app",
  ]) {
    assert.equal(startsNothing(prefixWords(prefix)), true, prefix);
  }
  for (const prefix of [
    "ddev exec --raw",
    "devcontainer exec --workspace-folder .",
    "./bin/wrapper",
    "/usr/local/bin/docker exec app",
    "docker run img",
    "docker compose run app",
    "docker compose up -d",
    "docker compose -f a.yml run exec",
    "docker compose --unknown exec app",
    "docker -H x exec app",
    "docker compose exec -d app",
    "docker exec -itd app",
    "docker exec -di app",
    "docker exec --detach app",
    "docker exec --detach=true app",
    "docker exec --unknown app",
    "docker exec -T app",
    "docker exec app ./wrapper",
    "docker compose exec -T app sh -c",
    "docker exec -i",
    "docker exec -u",
    "docker exec",
    "docker compose",
  ]) {
    assert.equal(startsNothing(prefixWords(prefix)), false, prefix);
  }
});

test("the message names the container and none of the prefix's options, which may hold a secret", () => {
  for (const [prefix, shown] of [
    ["docker exec -e API_KEY=s3cret -i -w /app app", "docker exec app"],
    ["docker container exec --env=API_KEY=s3cret app", "docker exec app"],
    ["docker compose --env-file /home/me/.env -f a.yml exec -T -u sail -w /var/www/html laravel.test", "docker compose exec laravel.test"],
  ] as const) {
    const words = prefixWords(prefix);
    assert.equal(startsNothing(words), true, prefix);
    assert.equal(shownPrefix(words), shown);
  }
});

test("a run answers with the text and status between its own markers, warnings of the client aside", () => {
  const out = 'WARN[0000] compose.yaml: `version` is obsolete\n\njig-begin t-1-2 /var/www my app\r\nline one\r\n\r\nline two\n\njig-end t-1-2 1\r\nWARN after\n';
  assert.deepEqual(readGuarded(out, "t-1-2"), { kind: "ended", cwd: "/var/www my app", code: 1, text: "line one\n\nline two" });
  // Output with no last newline, and none at all.
  assert.deepEqual(readGuarded("\njig-begin t /a\nx\njig-end t 2\n", "t"), { kind: "ended", cwd: "/a", code: 2, text: "x" });
  assert.deepEqual(readGuarded("\njig-begin t /a\n\njig-end t 0\n", "t"), { kind: "ended", cwd: "/a", code: 0, text: "" });
  // Another run's markers are text.
  assert.deepEqual(readGuarded("jig-begin other /a\njig-end other 1\n", "t"), { kind: "none" });
  // The client's own status is never read: a finished run is what its end marker says.
  assert.deepEqual(outcomeOf(1, "\njig-begin t /a\nx\n\njig-end t 0\n", "t"), { kind: "answered", cwd: "/a", code: 0, text: "x" });
});

test("a limit before the check started is the environment's silence, not a slow check", () => {
  assert.deepEqual(outcomeOf("timeout", "", "t"), { kind: "unanswered" });
  assert.deepEqual(outcomeOf("timeout", "WARN[0000] something\n", "t"), { kind: "unanswered" });
  assert.deepEqual(outcomeOf(1, "Error response from daemon: container is not running\n", "t"), { kind: "unanswered" });
  assert.deepEqual(outcomeOf("timeout", "\njig-begin t /a\nhalf", "t"), { kind: "slow" });
});

test("a run that began and did not end, with no limit, is neither a finding nor a slow check", () => {
  // The container was stopped under it: the client answers 1 or 137, and nothing is remembered.
  assert.deepEqual(outcomeOf(137, "\njig-begin t /a\nsrc/a.ts: error", "t"), { kind: "cut" });
  assert.deepEqual(outcomeOf(1, "\njig-begin t /a\n", "t"), { kind: "cut" });
});

test("the diagnostics of the edited file are found under the container's own path", () => {
  const rules = pathRules("posix");
  const here = { container: "/var/www/html", root: "/home/u/p" };
  const out = [
    "/var/www/html/pkg/src/a.ts(1,1): error TS1: absolute in the container",
    "src/a.ts(2,2): error TS2: relative",
    "/var/www/html/pkg/src/b.ts(3,3): error TS3: another file",
    "/elsewhere/pkg/src/a.ts(4,4): error TS4: outside the project",
    "/var/www/html-old/pkg/src/a.ts(5,5): error TS5: a sibling folder",
  ].join("\n");
  assert.equal(onlyFile("tsc", out, "/home/u/p/pkg", "/home/u/p/pkg/src/a.ts", rules, here), out.split("\n").slice(0, 2).join("\n"));
  assert.equal(onlyFile("mypy", "/app/a.py:3: error: x\n/app/b.py:4: error: y", "/p", "/p/a.py", rules, { container: "/app", root: "/p" }), "/app/a.py:3: error: x");
  assert.equal(onlyFile("mypy", "/a.py:3: error: x", "/p", "/p/a.py", rules, { container: "/", root: "/p" }), "/a.py:3: error: x");
  // A Windows host: the container's paths are still POSIX.
  assert.equal(onlyFile("tsc", "/app/src/a.ts(1,1): error TS1: x", "C:/p", "C:/p/src/a.ts", pathRules("win32"), { container: "/app", root: "C:/p" }), "/app/src/a.ts(1,1): error TS1: x");
});

test("in the environment a check names the project's tool from its own folder, and nothing of this machine", (t) => {
  const p = project(t, "git.base_branch: main\n", { VIRTUAL_ENV: "/host/venv", PATH: "/nonexistent" });
  p.put("package.json", "{}\n");
  p.put("pkg/package.json", "{}\n");
  p.put("pkg/eslint.config.js", "");
  p.put("pkg/tsconfig.json", "{}\n");
  p.put("node_modules/.bin/eslint", "");
  p.put("node_modules/.bin/eslint.cmd", "");
  p.put("node_modules/.bin/tsc", "");
  p.put("node_modules/.bin/prettier.cmd", "");
  const ts = p.put("pkg/src/a.ts", "");
  p.put("php/composer.json", "{}\n");
  p.put("php/phpstan.neon", "");
  p.put("php/vendor/bin/phpstan", "");
  p.put("php/vendor/bin/pint.bat", "");
  const php = p.put("php/src/A.php", "");
  p.put("py/pyproject.toml", "[tool.mypy]\n");
  p.put("py/.venv/bin/ruff", "");
  p.put("py/venv/bin/ruff", "");
  p.put("py/.venv/Scripts/mypy.exe", "");
  const py = p.put("py/a.py", "");
  const sh = p.put("scripts/x.sh", "echo\n");
  const plan = (file: string): unknown[] => planChecks(p.ctx, file, undefined, true).map((c) => [c.id, c.dir.slice(p.root.length + 1), c.candidates ?? [c.exe], c.args.join(" ")]);
  assert.deepEqual(plan(ts), [
    ["eslint", "pkg", ["../node_modules/.bin/eslint"], "src/a.ts"],
    ["tsc", "pkg", ["../node_modules/.bin/tsc"], "--noEmit -p tsconfig.json --pretty false"],
  ]);
  assert.deepEqual(plan(php), [["phpstan", "php", ["vendor/bin/phpstan"], "analyse --no-progress src/A.php"]]);
  assert.deepEqual(plan(py), [
    ["ruff", "py", [".venv/bin/ruff", "venv/bin/ruff", "ruff"], "check a.py"],
    ["ruff format", "py", [".venv/bin/ruff", "venv/bin/ruff", "ruff"], "format --check a.py"],
    ["mypy", "py", ["mypy"], "a.py"],
  ]);
  // shellcheck is the environment's: whether this machine has one is not asked.
  assert.deepEqual(plan(sh), [["shellcheck", "", ["shellcheck"], "-s bash -e SC1091 scripts/x.sh"]]);
  // The command the message shows starts at the project's root, as on this machine.
  assert.equal(planChecks(p.ctx, ts, undefined, true)[0]?.shown, "node_modules/.bin/eslint src/a.ts");
  assert.deepEqual(
    guardArgs({ token: "h-1-2", dir: "pkg", files: [["abc", "pkg/src/a.ts"]], tools: ["a", "b"], args: ["x y"] }).filter((w) => !w.includes("\n")),
    ["env", "NO_COLOR=1", "FORCE_COLOR=0", "JIG_VERIFY_RUN=h-1-2", "sh", "-c", "sh", "h-1-2", "pkg", "1", "abc", "pkg/src/a.ts", "2", "a", "b", "x y"],
  );
});
