// What `jig monitor` reads in the file system: the transcripts of a runtime, a piece at a time as they grow, and the records
// other Jig processes leave while they run. Reads only. The storage facade over core/os/files.ts; paths are in the internal form.

import * as os from "../os/files.ts";

export const isFile = os.isFile;
export const readText = os.readText;
export const readDirEntries = os.readDirEntries;
/** Up to `max` bytes from byte `offset` on; undefined when the file cannot be read. */
export const readFrom = os.readFrom;
/** The size of a file in bytes, or undefined. */
export const fileSize = os.fileSize;
/** The mtime of a file in milliseconds, or undefined. */
export const mtimeMs = os.mtimeMs;
export const isDir = os.isDir;
/** The real path of a directory, its links followed; undefined when it is not there. */
export const physicalDir = os.physicalDir;
