// Which files are tests, by name, and whether a `jig verify --files` list names nothing else: such a run may go beside a run of
// another checkout (verify.test_files_skip_wait, adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). The profiles
// of php, python, ruby, dart and shell take their rules from here. The node profile's own rule is broader than the one here
// (`x.test.helper.ts` is a test to it), and a list that may skip the queue needs the narrow one.

import * as vfs from "../storage/verify-files.ts";
import { mapApply } from "./map.ts";
import { TEST_EXTS } from "./profiles/node.ts";

const base = (f: string): string => f.slice(f.lastIndexOf("/") + 1);

/** PHPUnit and Pest. */
export const phpTestFile = (f: string): boolean => base(f).endsWith("Test.php");

/** pytest's default naming. */
export const pythonTestFile = (f: string): boolean => (base(f).startsWith("test_") && f.endsWith(".py")) || f.endsWith("_test.py");

/** RSpec and Minitest, each in its own folder. */
export const rubyTestFile = (f: string): boolean => (f.startsWith("spec/") && f.endsWith("_spec.rb")) || (f.startsWith("test/") && f.endsWith("_test.rb"));

export const dartTestFile = (f: string): boolean => f.endsWith("_test.dart");

/** A test file of tests/run.sh. */
export const shellTestFile = (f: string): boolean => f.startsWith("tests/") && f.endsWith(".t.sh") && f.length >= "tests/.t.sh".length;

const nodeTestFile = (f: string): boolean => TEST_EXTS.some((e) => base(f).endsWith(`.test.${e}`) || base(f).endsWith(`.spec.${e}`));

/** A test file of any of these stacks, whichever profiles are active. */
export function isTestFile(f: string): boolean {
  return [nodeTestFile, phpTestFile, pythonTestFile, rubyTestFile, dartTestFile, shellTestFile].some((rule) => rule(f));
}

/**
 * Whether every one of `files` (relative to `root`) is a test file that is there, and none of the project's `maps` (their texts)
 * sends one of them to the full set or to several filters: then what is run is more than the file named.
 */
export function onlyTestFiles(root: string, files: readonly string[], maps: readonly string[]): boolean {
  if (files.length === 0 || !files.every((f) => isTestFile(f) && vfs.isFile(`${root}/${f}`))) return false;
  return maps.every((map) =>
    mapApply(map, files).every((line) => {
      const decision = line.slice(line.indexOf("\t") + 1);
      return decision !== "ALL" && !decision.includes(" ");
    }),
  );
}
