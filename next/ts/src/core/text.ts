// What somebody else wrote, made safe to show a person or an agent.

/**
 * A text of somebody else's made safe to draw, its blanks as they are (a file's name): no escape sequence, no control
 * character and none of the marks that reorder, hide or restyle text, so it can neither move the cursor nor pass for another
 * part of the screen. A line break is one blank.
 */
export function printable(text: string): string {
  return text
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|.)/g, "")
    .replace(/[\t\r\n\u0085\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\u{1f3fb}-\u{1f3ff}]/gu, "");
}

/** `printable`, as prose: blanks folded, none at either end. */
export function oneLine(text: string): string {
  return printable(text)
    .replace(/ {2,}/g, " ")
    .trim();
}

/** `text` within `max` characters, the ellipsis of a cut one included. */
export function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
