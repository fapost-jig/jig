// The entry point: `node src/cli/main.ts` in development, the same file bundled into dist/jig.mjs.

import { fileURLToPath } from "node:url";
import { paths } from "../core/os/paths.ts";
import { run } from "./run.ts";
import { stdinTerminal, stdoutScreen } from "../core/os/terminal.ts";

// Replaced by tools/bundle.ts; undefined when running from source.
declare const __JIG_VERSION__: string | undefined;

const baked = typeof __JIG_VERSION__ === "string" ? __JIG_VERSION__ : undefined;

async function readStdinBytes(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function readStdin(): Promise<string> {
  return (await readStdinBytes()).toString("utf8");
}

// A reader that stops early (`jig task list | head`) closes the pipe: bash dies of SIGPIPE without a word, and so does
// the port, instead of printing Node's stack for an unhandled EPIPE. 141 is what a shell reports for that death.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EPIPE") process.exit(141);
    throw e;
  });
}

process.exitCode = await run({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: paths.fromOs(process.cwd()),
  entryDir: paths.dirname(paths.fromOs(fileURLToPath(import.meta.url))),
  bakedVersion: baked,
  stdin: readStdin,
  stdinBytes: readStdinBytes,
  stdinTerminal: stdinTerminal(),
  stdoutTerminal: process.stdout.isTTY === true,
  screen: stdoutScreen,
  io: {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    outBytes: (bytes) => process.stdout.write(bytes),
  },
});
