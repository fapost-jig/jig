import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as os from "../../src/core/os/files.ts";
import { paths } from "../../src/core/os/paths.ts";
import { tmpDir } from "../helpers.ts";

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

test("renameWithRetry: EPERM twice, then success", () => {
  let calls = 0;
  const waits: number[] = [];
  os.renameWithRetry("a", "b", {
    platform: "win32",
    sleep: (ms) => waits.push(ms),
    rename: () => {
      if (++calls <= 2) throw errno("EPERM");
    },
  });
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);
  assert.ok(waits[1]! > waits[0]!, "the wait grows");
});

test("renameWithRetry: a persistent EPERM gives up after a bounded time, with the last error", () => {
  let calls = 0;
  let slept = 0;
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    calls = 0;
    slept = 0;
    assert.throws(
      () =>
        os.renameWithRetry("a", "b", {
          platform: "win32",
          sleep: (ms) => (slept += ms),
          rename: () => {
            calls++;
            throw errno(code);
          },
        }),
      (e: NodeJS.ErrnoException) => e.code === code,
    );
    assert.equal(calls, 7);
    assert.ok(slept < 1000, `waits ${slept} ms`);
  }
});

test("renameWithRetry: ENOENT is not retried, and neither is anything on posix", () => {
  let calls = 0;
  assert.throws(() => os.renameWithRetry("a", "b", { platform: "win32", sleep: () => {}, rename: () => { calls++; throw errno("ENOENT"); } }));
  assert.equal(calls, 1);
  calls = 0;
  assert.throws(() => os.renameWithRetry("a", "b", { platform: "posix", sleep: () => {}, rename: () => { calls++; throw errno("EPERM"); } }));
  assert.equal(calls, 1);
});

test("writeViaTemp over an existing file, with the default and a chosen temporary name", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  const file = `${dir}/state`;
  fs.writeFileSync(path.join(dir, "state"), "old\n");
  assert.equal(os.writeViaTemp(file, "new\n"), true);
  assert.equal(fs.readFileSync(path.join(dir, "state"), "utf8"), "new\n");
  assert.equal(os.writeViaTemp(file, "again\n", `${dir}/.tmp.state.${process.pid}`), true);
  assert.equal(os.readText(file), "again\n");
  assert.deepEqual(fs.readdirSync(path.join(dir)), ["state"]);
});

test("writeViaTemp fails quietly when the directory is missing; replaceFile throws and leaves no temporary", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  assert.equal(os.writeViaTemp(`${dir}/no/such/file`, "x"), false);
  assert.throws(() => os.replaceFile(`${dir}/no/such/file`, "x", `${dir}/no/such/file.tmp`), /ENOENT/);
  assert.deepEqual(fs.readdirSync(path.join(dir)), []);
});

test("questions answer false or undefined, never throw", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  fs.writeFileSync(path.join(dir, "f.txt"), "hello\n");
  fs.mkdirSync(path.join(dir, "d"));
  assert.equal(os.isFile(`${dir}/f.txt`), true);
  assert.equal(os.isFile(`${dir}/d`), false);
  assert.equal(os.isDir(`${dir}/d`), true);
  assert.equal(os.isDir(`${dir}/nope`), false);
  assert.equal(os.isSymlink(`${dir}/f.txt`), false);
  assert.equal(os.isReadableFile(`${dir}/f.txt`), true);
  assert.equal(os.isReadableFile(`${dir}/d`), false);
  assert.equal(os.exists(`${dir}/f.txt`), true);
  assert.equal(os.exists(`${dir}/nope`), false);
  assert.equal(os.readText(`${dir}/nope`), undefined);
  assert.equal(os.readText(`${dir}/f.txt`), "hello\n");
  assert.throws(() => os.readFile(`${dir}/nope`), /ENOENT/);
  assert.equal(typeof os.mtimeMs(`${dir}/f.txt`), "number");
  assert.equal(os.mtimeMs(`${dir}/nope`), undefined);
  assert.equal(os.lstatKind(`${dir}/f.txt`), "file");
  assert.equal(os.lstatKind(`${dir}/d`), "dir");
  assert.equal(os.lstatKind(`${dir}/nope`), undefined);
  assert.equal(os.isExecutableFile(`${dir}/d`), false);
});

test("gitRunsHook on Windows, where no file has an executable bit: a #! line or a program, and <name>.exe only where the name is free", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  const runs = (name: string): boolean => os.gitRunsHook(`${dir}/${name}`, "win32");
  // Mode 0755 stands for Windows, where `access` calls every existing file executable.
  fs.writeFileSync(path.join(dir, "text"), "exit 0\n", { mode: 0o755 });
  assert.equal(runs("text"), false);
  fs.writeFileSync(path.join(dir, "script"), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
  assert.equal(runs("script"), true);
  fs.writeFileSync(path.join(dir, "program"), "MZ\0\0", { mode: 0o644 });
  assert.equal(runs("program"), true);
  fs.writeFileSync(path.join(dir, "built.exe"), "MZ\0\0", { mode: 0o644 });
  assert.equal(runs("built"), true);
  fs.writeFileSync(path.join(dir, "text.exe"), "MZ\0\0", { mode: 0o644 });
  assert.equal(runs("text"), false, "git takes the plain name first");
  assert.equal(runs("nope"), false);
  fs.mkdirSync(path.join(dir, "d"));
  assert.equal(runs("d"), false);
});

test("gitRunsHook on POSIX is the executable bit, whatever the file says", { skip: process.platform === "win32" }, (t) => {
  const dir = paths.fromOs(tmpDir(t));
  fs.writeFileSync(path.join(dir, "on"), "exit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "off"), "#!/bin/sh\n", { mode: 0o644 });
  assert.equal(os.gitRunsHook(`${dir}/on`, "posix"), true);
  assert.equal(os.gitRunsHook(`${dir}/off`, "posix"), false);
});

test("readHead returns what was read, fewer bytes for a short file", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  fs.writeFileSync(path.join(dir, "a"), "---\nx");
  fs.writeFileSync(path.join(dir, "b"), "-");
  assert.equal(os.readHead(`${dir}/a`, 3)?.toString("latin1"), "---");
  assert.equal(os.readHead(`${dir}/b`, 3)?.length, 1);
  assert.equal(os.readHead(`${dir}/nope`, 3), undefined);
});

test("readDir and readDirEntries list names and kinds; a missing directory is undefined", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  fs.writeFileSync(path.join(dir, "f.md"), "x");
  fs.mkdirSync(path.join(dir, "sub"));
  assert.deepEqual(os.readDir(dir)?.sort(), ["f.md", "sub"]);
  const kinds = Object.fromEntries((os.readDirEntries(dir) ?? []).map((e) => [e.name, e.kind]));
  assert.deepEqual(kinds, { "f.md": "file", sub: "dir" });
  assert.equal(os.readDir(`${dir}/nope`), undefined);
  assert.equal(os.readDirEntries(`${dir}/nope`), undefined);
});

test("makeDirs, makeDir, createExclusive, unlink, removeDir, removeForce", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  os.makeDirs(`${dir}/a/b/c`);
  assert.equal(os.isDir(`${dir}/a/b/c`), true);
  os.makeDirs(`${dir}/a/b/c`); // again: no error
  assert.throws(() => os.makeDir(`${dir}/a/b/c`), /EEXIST/);
  assert.throws(() => os.makeDir(`${dir}/x/y`), /ENOENT/);
  assert.equal(os.createExclusive(`${dir}/claim`), true);
  assert.equal(os.createExclusive(`${dir}/claim`), false);
  os.unlink(`${dir}/claim`);
  assert.equal(os.exists(`${dir}/claim`), false);
  os.removeDir(`${dir}/a/b/c`);
  assert.equal(os.isDir(`${dir}/a/b/c`), false);
  os.removeForce(`${dir}/never-existed`);
  os.writeFile(`${dir}/w`, "t");
  os.rename(`${dir}/w`, `${dir}/w2`);
  assert.equal(os.readText(`${dir}/w2`), "t");
});

test("realPath and physicalDir answer in the internal form", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  const real = os.realPath(dir);
  assert.ok(!real.includes("\\"), real);
  if (process.platform === "win32") assert.match(real, /^[A-Z]:\//);
  assert.equal(os.physicalDir(dir), real);
  assert.equal(os.physicalDir(`${dir}/nope`), undefined);
  fs.writeFileSync(path.join(dir, "f"), "x");
  assert.equal(os.physicalDir(`${dir}/f`), undefined);
  assert.throws(() => os.realPath(`${dir}/nope`));
});

test("symlinkSupported returns a boolean and leaves nothing behind; readLink gives a target", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  const ok = os.symlinkSupported(dir);
  assert.equal(typeof ok, "boolean");
  assert.deepEqual(fs.readdirSync(path.join(dir)), []);
  if (ok) {
    fs.symlinkSync("target-file", path.join(dir, "ln"));
    assert.equal(os.isSymlink(`${dir}/ln`), true);
    assert.equal(os.lstatKind(`${dir}/ln`), "symlink");
    assert.equal(os.readLink(`${dir}/ln`), "target-file");
  }
  assert.equal(os.readLink(`${dir}/not-a-link`), undefined);
});

test("sameName folds case on win32 only", () => {
  assert.equal(os.sameName("README.md", "readme.MD", "win32"), true);
  assert.equal(os.sameName("README.md", "readme.MD", "posix"), false);
  assert.equal(os.sameName("a", "a", "posix"), true);
});

test("createExclusive: the file is ours once the exclusive open succeeds, even when closing it fails", (t) => {
  const dir = paths.fromOs(tmpDir(t));
  const file = `${dir}/claim`;
  // Close the descriptor for real, then fail as a close can (EIO, EINTR): the claim must still be this caller's.
  const realClose = fs.closeSync;
  t.mock.method(fs, "closeSync", (fd: number) => {
    realClose(fd);
    throw errno("EIO");
  });
  assert.equal(os.createExclusive(file), true, "a created file was reported as somebody else's");
  t.mock.restoreAll();
  assert.ok(fs.existsSync(paths.toOs(file)));
  assert.equal(os.createExclusive(file), false, "the second maker is still refused");
});

test("copyFileOlder: the same bytes, dated to a whole second no later than the source, and a throw without a source", (t) => {
  const dir = tmpDir(t);
  const src = path.join(dir, "src");
  const dest = path.join(dir, "dest");
  fs.writeFileSync(src, Buffer.from([0, 255, 10, 13, 10]));
  fs.writeFileSync(dest, "a longer text that was there before");
  fs.utimesSync(src, 1_600_000_000.75, 1_600_000_000.75);
  os.copyFileOlder(paths.fromOs(src), paths.fromOs(dest));
  assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(src));
  assert.equal(fs.statSync(dest).mtimeMs, 1_600_000_000_000);
  assert.throws(() => os.copyFileOlder(paths.fromOs(path.join(dir, "absent")), paths.fromOs(dest)));
});
