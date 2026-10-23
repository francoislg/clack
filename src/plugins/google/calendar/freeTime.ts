export interface Interval {
  start: number;
  end: number;
}

export interface FreeTimeOptions {
  timeZone: string;
  anyTime: boolean;
}

const WORK_START_HOUR = 9;
const WORK_END_HOUR = 17;
const MS_PER_MINUTE = 60_000;

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

interface WallTime extends LocalDate {
  hour: number;
  minute: number;
  second: number;
}

function wallTimeAt(epoch: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(epoch));
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
    second: part("second"),
  };
}

function wallAsUtc(wall: WallTime): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
}

function offsetAt(epoch: number, timeZone: string): number {
  return wallAsUtc(wallTimeAt(epoch, timeZone)) - epoch;
}

function wallToEpoch(timeZone: string, date: LocalDate, hour: number, minute: number): number {
  const guess = Date.UTC(date.year, date.month - 1, date.day, hour, minute, 0);
  const offset = offsetAt(guess, timeZone);
  const utc = guess - offset;
  const recomputed = offsetAt(utc, timeZone);
  return recomputed === offset ? utc : guess - recomputed;
}

function nextLocalDate(date: LocalDate): LocalDate {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

function isWeekday(date: LocalDate): boolean {
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

function workingHours(window: Interval, timeZone: string): Interval[] {
  const hours: Interval[] = [];
  let date: LocalDate = wallTimeAt(window.start, timeZone);
  while (wallToEpoch(timeZone, date, 0, 0) < window.end) {
    if (isWeekday(date)) {
      hours.push({
        start: wallToEpoch(timeZone, date, WORK_START_HOUR, 0),
        end: wallToEpoch(timeZone, date, WORK_END_HOUR, 0),
      });
    }
    date = nextLocalDate(date);
  }
  return hours;
}

function intersect(a: Interval[], b: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (start < end) result.push({ start, end });
    }
  }
  return result.sort((p, q) => p.start - q.start);
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ start: interval.start, end: interval.end });
    }
  }
  return merged;
}

export function freeSlots(
  busy: Interval[],
  window: Interval,
  durationMinutes: number,
  options: FreeTimeOptions,
): Interval[] {
  const free: Interval[] = [];
  let cursor = window.start;
  for (const block of mergeIntervals(busy)) {
    if (block.end <= cursor) continue;
    if (block.start >= window.end) break;
    if (block.start > cursor) free.push({ start: cursor, end: block.start });
    cursor = Math.max(cursor, block.end);
  }
  if (cursor < window.end) free.push({ start: cursor, end: window.end });

  const candidates = options.anyTime
    ? free
    : intersect(free, workingHours(window, options.timeZone));
  const minLength = durationMinutes * MS_PER_MINUTE;
  return candidates.filter((slot) => slot.end - slot.start >= minLength);
}
