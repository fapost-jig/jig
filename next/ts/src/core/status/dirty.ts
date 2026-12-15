// The flags of the status page's redraw a command collects while it runs (`_JIG_PAGE_DIRTY` of scripts/lib/common.sh
// and the touches and flushes the writers ask for); core/status/status.ts draws them when the command ended. A module
// of its own, with no imports, so every writer can mark the page without depending on the page's drawing.

export const redraw = {
  /** `jig_status_page_dirty`: a record write landed in this command. */
  dirty: false,
  /** A `jig_status_page_flush` was asked for. */
  flush: false,
  /** The `jig_status_page_touch` calls asked for, in order; true for `--full`. */
  touches: [] as boolean[],
};

/** `jig_status_page_dirty` (the second half of `jig_record_changed`): this command changed what the page shows. */
export function pageDirty(): void {
  redraw.dirty = true;
}

/** `jig_status_page_touch [--full]`, asked for: redraw the page when the command ends; `full` recounts. */
export function pageTouchLater(full = false): void {
  redraw.touches.push(full);
}

/** `jig_status_page_flush`, asked for: redraw the page when the command ends, if it changed something. */
export function pageFlushLater(): void {
  redraw.flush = true;
}
