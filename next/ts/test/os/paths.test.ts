import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import nodePath from "node:path";
import { bashTempDir, hostPlatform, installerHome, pathRules, paths, slashed, tempRoot } from "../../src/core/os/paths.ts";

const win = pathRules("win32");
const posix = pathRules("posix");

test("win32: every spelling of an absolute path becomes C:/x", () => {
  for (const p of ["C:\\x", "c:/x", "C:/x", "/c/x", "c:\\x", "\\\\?\\C:\\x"]) assert.equal(win.fromOs(p), "C:/x", p);
  assert.equal(win.fromOs("C:\\Users\\o\\proj\\.ai"), "C:/Users/o/proj/.ai");
  assert.equal(win.fromOs("/c"), "C:/");
  assert.equal(win.fromOs("/d/a/b"), "D:/a/b");
});

test("win32: UNC paths keep their two leading slashes", () => {
  assert.equal(win.fromOs("\\\\srv\\share\\x"), "//srv/share/x");
  assert.equal(win.fromOs("\\\\?\\UNC\\srv\\share\\x"), "//srv/share/x");
  assert.equal(win.toOs("//srv/share/x"), "\\\\srv\\share\\x");
});

test("win32: a trailing slash goes except at a root; .., . and // inside stay", () => {
  assert.equal(win.fromOs("C:\\x\\"), "C:/x");
  assert.equal(win.fromOs("C:\\"), "C:/");
  assert.equal(win.fromOs("C:/"), "C:/");
  assert.equal(win.fromOs("//srv/share/"), "//srv/share");
  assert.equal(win.fromOs("C:/a/../b//c/./d"), "C:/a/../b//c/./d");
  assert.equal(win.fromOs("rel\\a\\b"), "rel/a/b");
  assert.equal(win.fromOs(""), "");
});

test("win32: toOs puts backslashes back, and round-trips", () => {
  assert.equal(win.toOs("C:/Users/o"), "C:\\Users\\o");
  assert.equal(win.toOs("C:/"), "C:\\");
  for (const p of ["C:/a/b", "//srv/share/x", "rel/a"]) assert.equal(win.fromOs(win.toOs(p)), p);
});

test("posix: fromOs and toOs are the identity, byte for byte", () => {
  for (const p of ["/a/b/", "/a/../b", "a//b", "/a\\b", "C:\\x", "/c/x", "./a", "", "/", "//x", "a/./b/"]) {
    assert.equal(posix.fromOs(p), p);
    assert.equal(posix.toOs(p), p);
  }
  assert.equal(posix.delimiter, ":");
  assert.equal(win.delimiter, ";");
});

test("posix: join and resolve give exactly what node:path.posix gives", () => {
  const cases: string[][] = [["/a", "b"], ["a", "..", "b"], ["/a/", "/b"], [".", "jig"], ["/a//b", "c/"], ["a", "", "b"], ["/a", "../.."]];
  for (const c of cases) assert.equal(posix.join(...c), nodePath.posix.join(...c), JSON.stringify(c));
  for (const c of [["/a", "b"], ["/a", "..", "..", "x"], ["/a/b", "/c"]]) assert.equal(posix.resolve(...c), nodePath.posix.resolve(...c));
  assert.equal(posix.dirname("/a/b"), "/a");
  assert.equal(posix.basename("/a/b.txt"), "b.txt");
  assert.equal(posix.isAbsolute("/a"), true);
  assert.equal(posix.isAbsolute("a"), false);
});

test("win32: join, resolve, dirname and basename answer in the internal form", () => {
  assert.equal(win.join("C:/a", "b", "c"), "C:/a/b/c");
  assert.equal(win.join("C:/a", "..", "b"), "C:/b");
  assert.equal(win.join(".", "jig"), "jig");
  assert.equal(win.resolve("C:/a/b", "..", "c"), "C:/a/c");
  assert.equal(win.dirname("C:/a/b"), "C:/a");
  assert.equal(win.dirname("C:/a"), "C:/");
  assert.equal(win.basename("C:/a/b.txt"), "b.txt");
  assert.equal(win.isAbsolute("C:/a"), true);
  assert.equal(win.isAbsolute("//srv/share/x"), true);
  assert.equal(win.isAbsolute("a/b"), false);
});

test("cleanRel: a backslash separates on win32 only; leading ./ go, repeatedly", () => {
  assert.equal(win.cleanRel(".\\a\\b"), "a/b");
  assert.equal(win.cleanRel("./.\\a"), "a");
  assert.equal(posix.cleanRel("./././a/b"), "a/b");
  assert.equal(posix.cleanRel("a\\b"), "a\\b");
  assert.equal(posix.cleanRel("a/./b"), "a/./b");
  assert.equal(posix.cleanRel(".hidden"), ".hidden");
});

test("same, inside and relTo: bytes on posix, case-folded on win32", () => {
  assert.equal(posix.same("/a/B", "/a/b"), false);
  assert.equal(win.same("C:/a/B", "c:/A/b"), true);
  assert.equal(posix.inside("/a/b", "/a/b"), true);
  assert.equal(posix.inside("/a/b", "/a/b/c"), true);
  assert.equal(posix.inside("/a/b", "/a/bc"), false);
  assert.equal(posix.inside("/a/b", "/a/B/c"), false);
  assert.equal(win.inside("C:/a/b", "c:/A/B/c"), true);
  assert.equal(win.inside("C:/a/b", "C:/a/bc"), false);
  assert.equal(posix.relTo("/a/b", "/a/b/c/d"), "c/d");
  assert.equal(posix.relTo("/a/b", "/a/b"), "");
  assert.equal(posix.relTo("/a/b", "/x"), undefined);
  assert.equal(posix.relTo("/", "/x/y"), "x/y");
  assert.equal(win.relTo("C:/a", "c:/A/Dir/File"), "Dir/File");
  assert.equal(win.relTo("C:/", "C:/x"), "x");
  assert.equal(win.relTo("C:/a", "D:/a/x"), undefined);
});

test("PATH entries and variable lookup", () => {
  assert.deepEqual(posix.pathEntries("/a:/b::/c"), ["/a", "/b", "", "/c"]);
  assert.deepEqual(win.pathEntries('C:\\bin;"D:\\my tools";;E:\\x\\'), ["C:/bin", "D:/my tools", "", "E:/x"]);
  assert.equal(posix.envGet({ Path: "x" }, "PATH"), undefined);
  assert.equal(posix.envGet({ PATH: "p" }, "PATH"), "p");
  assert.equal(win.envGet({ Path: "x" }, "PATH"), "x");
  assert.equal(win.envGet({ PATH: "a", Path: "b" }, "PATH"), "a");
  assert.equal(win.envGet({}, "PATH"), undefined);
});

test("the host's rules match the platform, and slashed asks at call time", (t) => {
  assert.equal(paths.platform, process.platform === "win32" ? "win32" : "posix");
  assert.equal(hostPlatform(), paths.platform);
  assert.equal(slashed("a\\b/c"), process.platform === "win32" ? "a/b/c" : "a\\b/c");
  const saved = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  t.after(() => Object.defineProperty(process, "platform", saved));
  Object.defineProperty(process, "platform", { value: "win32" });
  assert.equal(slashed("c:\\Users\\o"), "C:/Users/o");
});

test("the temporary directory is TMPDIR as bash reads it, else the system's, never a bare /tmp on Windows", () => {
  assert.equal(tempRoot({}, "win32", "C:\\Users\\me\\AppData\\Local\\Temp"), "C:/Users/me/AppData/Local/Temp");
  assert.equal(tempRoot({ TMPDIR: "/tmp" }, "win32", "C:\\Users\\me\\AppData\\Local\\Temp"), "C:/Users/me/AppData/Local/Temp");
  assert.equal(tempRoot({ TMPDIR: "/c/scratch/" }, "win32", "C:\\T"), "C:/scratch");
  assert.equal(tempRoot({ TMPDIR: "/var/tmp/" }, "linux", "/tmp"), "/var/tmp");
  assert.equal(tempRoot({}, "darwin", "/var/folders/x/T"), "/var/folders/x/T");
  assert.equal(tempRoot({ TMPDIR: "" }, "linux", "/tmp"), "/tmp");
});

test("bash's ${TMPDIR:-/tmp} is the Windows temporary directory there, and TMPDIR as it is set elsewhere", () => {
  const winTemp = "C:\\Users\\me\\AppData\\Local\\Temp";
  // PowerShell and cmd set no TMPDIR: a bare /tmp would be \tmp of the current drive, which does not exist.
  assert.equal(bashTempDir({}, "win32", winTemp), "C:/Users/me/AppData/Local/Temp");
  assert.equal(bashTempDir({ TMPDIR: "" }, "win32", winTemp), "C:/Users/me/AppData/Local/Temp");
  assert.equal(bashTempDir({ TMPDIR: "/tmp" }, "win32", winTemp), "C:/Users/me/AppData/Local/Temp");
  assert.equal(bashTempDir({ TMPDIR: "/tmp/run" }, "win32", winTemp), "C:/Users/me/AppData/Local/Temp/run");
  assert.equal(bashTempDir({ TMPDIR: "D:\\scratch\\" }, "win32", winTemp), "D:/scratch");
  // Elsewhere nothing changes: what a run prints or records stays what bash's does, a trailing slash included.
  assert.equal(bashTempDir({}, "linux", "/var/tmp"), "/tmp");
  assert.equal(bashTempDir({ TMPDIR: "" }, "darwin", "/var/folders/x/T"), "/tmp");
  assert.equal(bashTempDir({ TMPDIR: "/var/folders/x/T/" }, "darwin", "/elsewhere"), "/var/folders/x/T/");
});

test("no call site reads TMPDIR itself: every one goes through os/paths.ts", () => {
  const src = nodePath.join(import.meta.dirname, "..", "..", "src");
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = nodePath.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts") && p !== nodePath.join(src, "core", "os", "paths.ts") && /\["TMPDIR"\]|\.TMPDIR\b/.test(fs.readFileSync(p, "utf8"))) {
        offenders.push(nodePath.relative(src, p));
      }
    }
  };
  walk(src);
  assert.deepEqual(offenders, []);
});

test("the installers' home is USERPROFILE on Windows, as install.ps1 reads it, else HOME", () => {
  assert.equal(installerHome({ USERPROFILE: "C:\\Users\\me" }, "win32"), "C:/Users/me");
  assert.equal(installerHome({ USERPROFILE: "C:\\Users\\me\\", HOME: "D:/elsewhere" }, "win32"), "C:/Users/me");
  assert.equal(installerHome({ HOME: "C:/Users/me" }, "win32"), "C:/Users/me");
  assert.equal(installerHome({ USERPROFILE: "C:\\Users\\me", HOME: "/home/me" }, "linux"), "/home/me");
  assert.equal(installerHome({}, "darwin"), "");
});

test("relative climbs out of the root, folds case on Windows only, and leaves another volume whole", () => {
  assert.equal(posix.relative("/a/repo", "/a/repo.worktrees/T-1"), "../repo.worktrees/T-1");
  assert.equal(posix.relative("/a/repo", "/a/repo/w"), "w");
  assert.equal(posix.relative("/a/repo", "/a/repo"), ".");
  assert.equal(posix.relative("/a/repo", "/A/repo"), "../../A/repo");
  assert.equal(posix.relative("/", "/x"), "x");
  assert.equal(win.relative("C:/a/Repo", "C:/A/repo.worktrees/T-1"), "../repo.worktrees/T-1");
  assert.equal(win.relative("C:/a/Repo", "C:/A/repo/w"), "w");
  assert.equal(win.relative("C:/a/repo", "D:/a/repo"), "D:/a/repo");
  assert.equal(win.relative("//srv/share/repo", "//SRV/share/w"), "../w");
  assert.equal(win.relative("//srv/share/repo", "//srv/other/w"), "//srv/other/w");
  assert.equal(win.relative("C:/a", "//srv/share/w"), "//srv/share/w");
});
