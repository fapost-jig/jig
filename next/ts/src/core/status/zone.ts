// Times on the status page in the reader's zone (`_status_zone` and `_status_when` of scripts/lib/status.sh): bash asks
// `date` for `%z %Z` and names a zero offset `UTC` whatever the abbreviation says. The zone's abbreviation is asked of
// Intl: the US English name first (EST), the British one for a European zone (EET), else the offset as tzdata spells a
// zone without a name (+03, +0530).

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

/** The zone's name at a moment, as `date +%Z` gives it, a zero offset named `UTC`. */
function zoneName(d: Date): string {
  const off = -d.getTimezoneOffset();
  if (off === 0) return "UTC";
  const short = (locale: string): string => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
    } catch {
      return "";
    }
  };
  for (const loc of ["en-US", "en-GB"]) {
    const n = short(loc);
    if (n !== "" && !/^(GMT|UTC)([+-]|$)/.test(n)) return n;
  }
  const a = Math.abs(off);
  const sign = off < 0 ? "-" : "+";
  return a % 60 === 0 ? `${sign}${pad(Math.trunc(a / 60))}` : `${sign}${pad(Math.trunc(a / 60))}${pad(a % 60)}`;
}

/** `date '+%Y-%m-%d %H:%M[:%S] %z %Z' | _status_zone` at `epoch` seconds, in the process's zone. */
export function localStamp(epoch: number, seconds: boolean): string {
  const d = new Date(epoch * 1000);
  const day = `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ""}`;
  return `${day} ${time} ${zoneName(d)}`;
}

/** `jig_utc_epoch`: seconds of a UTC `YYYY-MM-DDTHH:MM:SSZ`, or undefined. */
export function utcEpoch(iso: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(iso);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return undefined;
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000);
}

/** `_status_when`: a UTC time in the reader's zone, `YYYY-MM-DD HH:MM <zone>`; the input as it is when it does not parse. */
export function whenLocal(iso: string): string {
  const e = utcEpoch(iso);
  return e === undefined ? iso : localStamp(e, false);
}
