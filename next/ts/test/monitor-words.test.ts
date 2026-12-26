// What a step is called, and whether it runs tests (src/core/monitor/words.ts, commands.ts, tests.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { showsFailure, testsRunBy, verdictOf } from "../src/core/monitor/tests.ts";
import { commandWords, oneLine, stepWords } from "../src/core/monitor/words.ts";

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

test("a step says what the agent said; without that, plain words: no tool's name, no argument of a command", () => {
  const secret = "s3cr3t-value";
  const told = (w: ReturnType<typeof stepWords>): unknown[] => [w?.text, w?.test];
  assert.equal(stepWords("Bash", { command: `curl -H 'X: ${secret}' https://x`, description: "Asks the\nserver" })?.text, "Asks the server");
  assert.deepEqual(told(stepWords("Bash", { command: `cd /srv && TOKEN=${secret} curl -H 'Authorization: ${secret}' https://${secret}.example` })), ["runs curl", false]);
  assert.deepEqual(told(stepWords("Bash", { command: `jig config set --local notify.token ${secret}` })), ["runs jig config set", false]);
  assert.deepEqual(told(stepWords("Bash", { command: `$CMD_${secret} go` })), ["runs a command", false]);
  assert.deepEqual(told(stepWords("Read", { file_path: "C:\\work\\src\\a.ts" })), ["reads a.ts", false]);
  assert.deepEqual(told(stepWords("WebFetch", { url: `https://x/?t=${secret}`, prompt: secret })), ["reads a web page", false]);
  assert.equal(stepWords("mcp__some_server__send_it", { text: secret })?.text, "uses a connected tool");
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
  assert.equal(commandWords('X="$(date "+%s")"; git log'), "runs git");
  assert.equal(stepWords("PowerShell", { command: 'echo "a`"; hunter2 x"' })?.text, "runs a command");
  assert.equal(stepWords("PowerShell", { command: "git status" })?.text, "runs git");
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
  assert.equal(commandWords('X="$(cat <<< "a;hunter2 b")"; git log'), "runs git");
});

test("the first program that does something names a command", () => {
  assert.equal(commandWords("cd /x && export A=1; git status | head"), "runs git");
  assert.equal(commandWords("sudo -u www env A=b rsync -a x y"), "runs rsync");
  assert.equal(commandWords("for f in a b; do grep -c x $f; done"), "runs grep");
});

test("only a known program is called by its name: a value that stands where a program would is never shown", () => {
  for (const c of ["KEYS=(git ssh)", "KEYS=(sk-live-1 sk-live-2); for k in $KEYS; do curl $k; done", "export T=(tok3n)", "T+=(tok3n); git status", "sk-live-1", "./sk-live-1 --go", "x=1 hunter2 git"])
    assert.equal(commandWords(c), "runs a command", c);
});

test("a text of somebody else's can neither move the cursor nor hide or reorder what is drawn", () => {
  assert.equal(oneLine("a\u001b[2Jb\u001b]0;title\u0007c\r\nd\u202ee\u200bf\u0007"), "abc def");
});

test("a failed test named in the output is seen, and a word about failure elsewhere is not one", () => {
  for (const s of ["ok\n   FAILED  Tests\\Feature\\ATest > it works", "\u001b[41m FAILED \u001b[0m x", "✖ a test (3ms)", "  ⨯ it adds", "12: FAIL src/a.test.ts", "   3   FAILED  Tests\\A", "  | ✖ a test", "without the guard:   Tests:    1 failed, 3 passed", "--- FAIL: TestX"]) assert.equal(showsFailure(s), true, s);
  for (const s of ["no failures", "0 failed", "grep FAILED log", "FAILURES=0", "ℹ fail 0"]) assert.equal(showsFailure(s), false, s);
});

test("what a run of tests said is read from the summary each kind of runner prints", () => {
  const seen = (s: string): unknown => verdictOf(s);
  assert.deepEqual(seen("ok 1\nℹ tests 9\nℹ pass 8\nℹ fail 1"), { passed: 8, failed: 1 });
  assert.deepEqual(seen("OK (12 tests, 30 assertions)"), { passed: 12, failed: 0 });
  assert.deepEqual(seen("Tests: 12, Assertions: 30, Errors: 1, Failures: 2, Skipped: 1."), { passed: 8, failed: 3 });
  assert.deepEqual(seen("  Tests:    1 failed, 3 passed (9 assertions)"), { passed: 3, failed: 1 });
  assert.deepEqual(seen("===== 3 passed in 0.12s ====="), { passed: 3, failed: 0 });
  assert.deepEqual(seen("Test Files  2 passed (2)\n     Tests  14 passed (14)"), { passed: 14, failed: 0 });
  assert.deepEqual(seen("Tests:       1 skipped, 3 passed, 4 total"), { passed: 3, failed: 0 });
  // Several runs one after another: a failure of an earlier one is not hidden by the last.
  assert.deepEqual(seen("ℹ pass 2\nℹ fail 2\nok\nℹ pass 3\nℹ fail 0"), { passed: 5, failed: 2 });
  assert.deepEqual(seen("test result: FAILED. 5 passed; 1 failed; 0 ignored\ntest result: ok. 2 passed; 0 failed; 0 ignored"), { passed: 7, failed: 1 });
  assert.equal(seen("verify: 3 passed, 0 failed\nall good"), undefined);
});
