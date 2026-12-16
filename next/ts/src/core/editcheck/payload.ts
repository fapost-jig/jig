// What the runtime's edit hook names as edited (the payload of Claude Code's `PostToolUse` on `Edit|Write|MultiEdit`, and of
// Codex's `PostToolUse` on `apply_patch`): the files, as absolute paths in the internal form. Read as the other hooks read their
// payload (core/hooks.ts): top-level strings only, the payload as a whole is never parsed.

import { hookString, hookText } from "../hooks.ts";
import { fromGitBash } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { paths } from "../os/paths.ts";

/**
 * The paths a Codex `apply_patch` patch writes: `*** Add File: <p>` and `*** Update File: <p>`, an update that is moved as the
 * path `*** Move to: <p>` names (the old path is gone), and never `*** Delete File: <p>`. In the order the patch names them,
 * each once. The paths are as the patch spells them.
 */
export function patchPaths(patch: string): string[] {
  const out: string[] = [];
  const put = (p: string): void => {
    if (p !== "" && !out.includes(p)) out.push(p);
  };
  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("*** Add File: ")) put(line.slice("*** Add File: ".length).trim());
    else if (line.startsWith("*** Update File: ")) put(line.slice("*** Update File: ".length).trim());
    else if (line.startsWith("*** Move to: ")) {
      // The file the preceding update names is renamed: the moved-to path replaces it.
      const to = line.slice("*** Move to: ".length).trim();
      const prev = out.length > 0 ? out.length - 1 : -1;
      if (prev >= 0 && to !== "") out.splice(prev, 1);
      put(to);
    }
  }
  return out;
}

/**
 * The files an edit hook's payload says were edited, absolute: Claude Code's `tool_input.file_path`, and for Codex the paths
 * of the patch in `tool_input.command` when the tool is `apply_patch`. A relative path is the payload's `cwd`'s (else
 * `fallbackDir`'s); a Git Bash spelling and a Windows path spelled with backslashes are read as the host reads them. Nothing
 * for a payload that names no file.
 */
export function editedFiles(payload: string, fallbackDir: string, rules: PathRules = paths): string[] {
  const named = hookString(payload, "cwd");
  const base = named === undefined ? fallbackDir : rules.fromOs(fromGitBash(named));
  const raw: string[] = [];
  const file = hookString(payload, "file_path");
  if (file !== undefined) raw.push(file);
  else if (hookString(payload, "tool_name") === "apply_patch") {
    const patch = hookText(payload, "command") ?? hookText(payload, "input");
    if (patch !== undefined) raw.push(...patchPaths(patch));
  }
  const out: string[] = [];
  for (const r of raw) {
    const p = rules.fromOs(fromGitBash(r));
    const abs = rules.isAbsolute(p) ? rules.resolve(p) : rules.resolve(base, p);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}
