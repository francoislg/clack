const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** How a search date argument must be written, for error messages. */
export const INVALID_DATE_HINT = "use an RFC 3339 date-time with an offset, or YYYY-MM-DD.";

/** Whether a `YYYY-MM-DD` date names a real calendar day (no rollover, e.g. Feb 30). */
function isCalendarDate(date: string): boolean {
  const [year, month, day] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

/** An RFC 3339 instant with an offset, or a YYYY-MM-DD date read as midnight UTC, as a UTC ISO string; undefined when invalid. */
export function parseSearchDate(value: string): string | undefined {
  const candidate = DATE_ONLY.test(value)
    ? `${value}T00:00:00Z`
    : DATE_TIME.test(value)
      ? value
      : undefined;
  if (candidate === undefined) return undefined;
  const parsed = Date.parse(candidate);
  if (Number.isNaN(parsed)) return undefined;
  if (DATE_ONLY.test(value)) {
    if (new Date(parsed).toISOString().slice(0, 10) !== value) return undefined;
  } else if (!isCalendarDate(value.slice(0, 10))) {
    return undefined;
  }
  return new Date(parsed).toISOString();
}
