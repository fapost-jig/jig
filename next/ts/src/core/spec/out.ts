// Where `jig spec` writes. Standard output carries byte strings (one character per byte), because what it prints is
// read from files a person wrote, byte for byte; standard error carries text.

export interface SpecOut {
  /** Bytes for standard output, as a byte string. */
  out(bytes: string): void;
  /** Text for standard error. */
  err(text: string): void;
}

/** A text (UTF-8 when it holds more than ASCII) as the byte string of its encoding. */
export function bytesOf(s: string): string {
  return Buffer.from(s, "utf8").toString("latin1");
}

/** A byte string back as text, for a message. */
export function textOf(bytes: string): string {
  return Buffer.from(bytes, "latin1").toString("utf8");
}

/** The length awk gives a field in the C locale: its bytes. */
export function byteLength(bytes: string): number {
  return bytes.length;
}

/** `printf '%-Ns'`: the byte string padded with spaces to N bytes. */
export function padBytes(bytes: string, width: number): string {
  return bytes.length >= width ? bytes : bytes + " ".repeat(width - bytes.length);
}

/** A command ends with this status, having said why itself (`exit 3` after a line on stderr): not an error of Jig's. */
export class SpecExit extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`exit ${status}`);
    this.name = "SpecExit";
    this.status = status;
  }
}
