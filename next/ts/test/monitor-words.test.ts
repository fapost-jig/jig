// What a step is called, and whether it runs tests (src/core/monitor/words.ts, commands.ts, tests.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Places } from "../src/core/monitor/places.ts";
import { testsRunBy } from "../src/core/monitor/tests.ts";
import { commandWords, oneLine, stepWords } from "../src/core/monitor/words.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";

test("a command that runs tests is a test run, whatever it is wrapped in", () => {
  for (const c of [
    "npm test",
    "cd app && npm run test:unit -- --grep x",
    "vendor/bin/phpunit --filter Foo",
    "php artisan test",
    "docker compose exec -T app php artisan test --filter=X",
    "docker exec -i php83 bash -lc 'cd /srv && vendor/bin/pest'",
    "FOO=1 timeout 60 python3 -m pytest -q",
    "bash tests/run.sh metrics",
    "node --test test/a.test.ts",
    "node tools/test.ts test/a.test.ts | tail -5",
    ".ai/scripts/jig verify --files a.ts",
    "go test ./...",
    "npm --prefix next/ts test",
    "npm -w web run test:unit",
    "pnpm --filter web test",
    "yarn workspace web test",
    "make -C app build test",
    "mvn -pl core clean verify",
    "cargo +nightly test",
  ])
    assert.equal(testsRunBy(c).test, true, c);
});

test("a command that only reads, lists or names tests is not a test run", () => {
  for (const c of [
    "mvn clean verify -DskipTests",
    "cargo test --no-run",
    "cat tests/run.sh",
    "grep -rn 'npm test' docs",
    "sed -n 1,40p test/monitor-words.test.ts",
    "ls tests && git log -- tests/run.sh",
    "git commit -m 'npm test passes'",
    "cat > notes.md <<'E'\nnpm test\nE",
    "echo vendor/bin/phpunit",
    "npm run build",
    "npm --prefix test run build",
    "npm install test",
    "make -C test build",
    "jig verify --explain",
    "vendor/bin/phpunit --list-tests",
  ])
    assert.equal(testsRunBy(c).test, false, c);
});

test("a check of the whole task is told from one of some files, through a variable, a loop and a shell", () => {
  const whole = (c: string): unknown => testsRunBy(c).whole;
  for (const c of ["jig verify", "J=.ai/scripts/jig; time $J verify --rerun > /x/log 2>&1", "bash -c 'jig verify'"]) assert.equal(whole(c), true, c);
  for (const c of ["jig verify --files a.ts", 'J=.ai/scripts/jig; while read f; do $J verify --files "$f"; done < /x/list', "bash -c 'jig verify --files -'", "jig verify --files a && jig verify", "npm test"]) assert.equal(whole(c), false, c);
});

test("a step says what the agent said; without that, plain words: no argument of a command or a tool", () => {
  const secret = "s3cr3t-value";
  const told = (w: ReturnType<typeof stepWords>): unknown[] => [w?.text, w?.test];
  assert.equal(stepWords("Bash", { command: `curl -H 'X: ${secret}' https://x`, description: "Asks the\nserver" })?.text, "Asks the server");
  assert.deepEqual(told(stepWords("Bash", { command: `cd /srv && TOKEN=${secret} curl -H 'Authorization: ${secret}' https://${secret}.example` })), ["runs curl: asks a web address", false]);
  assert.deepEqual(told(stepWords("Bash", { command: `jig config set --local notify.token ${secret}` })), ["runs jig: config set", false]);
  assert.deepEqual(told(stepWords("Bash", { command: `$CMD_${secret} go` })), ["runs a command", false]);
  assert.deepEqual(told(stepWords("Read", { file_path: "C:\\work\\src\\a.ts" })), ["reads a.ts", false]);
  assert.deepEqual(told(stepWords("WebFetch", { url: `https://x/?t=${secret}`, prompt: secret })), ["reads a web page", false]);
  const connected = ["mcp__terminal__read_terminal", "mcp__076d81c4-2d81-4f51-9511-0b1e5b8e4e0a__read_file", "mcp__odd"].map((tool) => stepWords(tool, { text: secret })?.text);
  assert.deepEqual(connected, ["uses terminal: read terminal", "uses a connected tool: read file", "uses a connected tool"]);
  assert.equal(stepWords("BrandNewTool", { text: secret })?.text, "uses a tool");
  assert.equal(stepWords("TodoWrite", {}), undefined);
});

test("quotes inside a quoted substitution end nothing: what stands in them never becomes the name of a program", () => {
  for (const c of [
    'echo "$(curl -u "user:p;hunter2 x" http://x)"',
    `echo "$(printf '%s' "a)b;hunter2 x")"; true`,
    'echo "${X:-"a;hunter2 b"}"',
    'echo "`cat "a;hunter2 b"`"',
    "echo $'it\\'s;hunter2 x'",
    'echo "$(case x in a) echo "b;hunter2 c";; esac)"',
    'echo "never closed $(a "b;hunter2 c"',
  ])
    assert.doesNotMatch(commandWords(c), /hunter2/, c);
  assert.equal(commandWords('X="$(date "+%s")"; git log'), "runs git: looks at the history");
  assert.equal(stepWords("PowerShell", { command: 'echo "a`"; hunter2 x"' })?.text, "runs a command");
  assert.equal(stepWords("PowerShell", { command: "git status" })?.text, "runs git: looks at the change");
  // A backslash is a part of a path there, and quotes nothing.
  assert.equal(stepWords("PowerShell", { command: "cd app\\api; vendor\\bin\\phpunit" })?.text, "runs the tests");
});

test("a quoted substitution that cannot be followed for certain names nothing, and what it holds never becomes a word on the screen", () => {
  const doc = "$(cat <<'EOF'\nit's \"half; hunter2 a\nb) ; hunter2 c\nEOF\n)";
  for (const c of [
    `git commit -m "${doc}"`,
    `git commit -m "${doc}" && hunter2 push`,
    `X="${doc.replace("<<'EOF'", "<<-EOF")}"; git log`,
    'echo "$((1<<2))"; git log',
    'echo "$(true; case x in a) echo "b;hunter2 c";; esac)"',
    'echo "$( # it\'s\n ls)"; hunter2 d',
    'echo "$(cat <<EOF\nnever ended"; hunter2 e',
    "echo 'never ended; hunter2 f",
  ])
    assert.equal(commandWords(c), "runs a command", c);
  // What stands after such a text is still told apart: the tests run there are tests, the ones it speaks of are none.
  assert.equal(testsRunBy(`git commit -m "${doc}" && npm test`).test, true);
  assert.equal(testsRunBy(`git commit -m "${doc.replace("hunter2 c", "npm test")}"`).test, false);
  assert.equal(commandWords('X="$(cat <<< "a;hunter2 b")"; git log'), "runs git: looks at the history");
});

test("the first program that does something names a command", () => {
  assert.equal(commandWords("cd /x && export A=1; git status | head"), "runs git: looks at the change");
  assert.equal(commandWords("sudo -u www env A=b rsync -a x y"), "runs rsync");
  assert.equal(commandWords("for f in a b; do grep -c x $f; done"), "runs grep: searches the files");
});

test("only a known program is called by its name: a value that stands where a program would is never shown", () => {
  for (const c of ["KEYS=(git ssh)", "KEYS=(sk-live-1 sk-live-2); for k in $KEYS; do curl $k; done", "export T=(tok3n)", "T+=(tok3n); git status", "sk-live-1", "./sk-live-1 --go", "x=1 hunter2 git"])
    assert.equal(commandWords(c), "runs a command", c);
});

test("a text of somebody else's can neither move the cursor nor hide or reorder what is drawn", () => {
  assert.equal(oneLine("a\u001b[2Jb\u001b]0;title\u0007c\r\nd\u202ee\u200bf\u0007"), "abc def");
});

test("a command with no description says what its program does and to what: only a file that is there, in the clone, is named, and never another word of it", (t) => {
  const root = path.join(tmpDir(t), "jig");
  const owner = "src/core/monitor/owner.ts";
  fs.mkdirSync(path.join(root, "src/core/monitor"), { recursive: true });
  for (const f of [owner, "a.ts", "b.ts", "../hunter2-outside.ts"]) fs.writeFileSync(path.join(root, f), "x\n");
  const cwd = paths.fromOs(root);
  const places = new Places({ root: cwd, treeRoot: `${cwd}.worktrees`, trees: new Map(), taskOf: () => undefined });
  const said = (command: string): string => commandWords(command, cwd, (p) => places.nameOf(p));
  for (const [command, words] of [
    ["find src/core/monitor -name '*.ts'", "runs find: looks through core/monitor"],
    [`sed -n 1,40p ${owner}`, "runs sed: reads owner.ts"],
    [`sed -i '' s/a/b/ ${owner}`, "runs sed: edits owner.ts"],
    [`cat ${owner} a.ts b.ts`, "runs cat: reads owner.ts and 2 more"],
    ["grep -rn 'x y' src/core/monitor | head -5", "runs grep: searches core/monitor"],
    ["ls -la src/core/monitor", "runs ls: looks through core/monitor"],
    [`wc -l ${owner}`, "runs wc: counts lines of owner.ts"],
    [`cat ${cwd}/${owner}`, "runs cat: reads owner.ts"],
    ['cd src/core && for f in monitor/*.ts; do wc -l "$f"; done', "runs wc: counts lines of a file"],
    [`F=${owner}; mkdir -p /x/y; cat "$F"`, "runs cat: reads owner.ts"],
    ["git -C /x/y diff --stat", "runs git: looks at the change"],
    ["jig context resolve --task T-1", "runs jig: context resolve"],
    ["python3 - <<'E'\nprint(1)\nE", "runs python3: a script of its own"],
    ["rsync -a a.ts b.ts", "runs rsync"],
    // A pattern, a token, an address, a file elsewhere or one that is not there.
    ["grep hunter2 hunter2.txt", "runs grep: searches the files"],
    ["cat hunter2", "runs cat: reads a file"],
    ["cat ../hunter2-outside.ts", "runs cat: reads a file"],
    ["curl -H 'X: hunter2' https://hunter2.example/a.ts", "runs curl: asks a web address"],
    ["git log --grep=hunter2 hunter2", "runs git: looks at the history"],
    ["git hunter2", "runs git"],
    ["sed -n '/hunter2/p' $HUNTER2", "runs sed: reads a file"],
    ["node -e 'hunter2'", "runs node: a script of its own"],
    ["cp a.ts hunter2", "runs cp: copies a.ts"],
    ["rm -rf hunter2", "runs rm: removes files"],
    ["jig Hunter2 x", "runs jig"],
  ] as const)
    assert.equal(said(command), words, command);
});
