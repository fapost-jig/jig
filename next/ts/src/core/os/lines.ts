// Splitting a program's output into lines. Pure; imported by anything that reads git output line by line
// (core/os/process.ts, which only core/exec.ts may import, re-exports it).

/**
 * The lines of a program's output (UTF-8): split at `\n`, one trailing `\r` dropped from each line (CRLF), and no
 * empty piece after a final newline. An empty output has no lines; an empty line in the middle is kept.
 */
export function outputLines(buf: Buffer): string[] {
  return textLines(buf.toString("utf8"));
}

/** `outputLines` of a text already decoded. */
export function textLines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}
