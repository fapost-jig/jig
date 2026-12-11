// Shared by the knowledge-new-create and knowledge-review-reports tests (task bash-tests-to-ts-4): the framework's own
// knowledge templates in a project, and a reader of a directory.

import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./helpers.ts";

/** The framework's `templates/knowledge` copied into the project's `.ai/templates/knowledge`, as `jig init` installs them. */
export function installTemplates(dir: string): void {
  fs.cpSync(path.join(repoRoot, "templates", "knowledge"), path.join(dir, ".ai", "templates", "knowledge"), { recursive: true });
}

/** The files directly in a directory of the project; none when it does not exist. */
export function filesIn(dir: string, rel: string): string[] {
  const d = path.join(dir, rel);
  return fs.existsSync(d) ? fs.readdirSync(d).sort() : [];
}
