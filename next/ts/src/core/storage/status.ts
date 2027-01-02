// The files `jig status` reads and writes (core/status): the task workspace, the runtime records, the page and its
// counts. The status modules reach the file system through here only (test/architecture.test.ts).

export {
  fileSize,
  isDir,
  isFile,
  isSymlink,
  makeDirs,
  mtimeMs,
  physicalDir,
  readBytes,
  readDir,
  readLink,
  readText,
  readTextIfThere,
  writeViaTemp,
} from "../os/files.ts";
