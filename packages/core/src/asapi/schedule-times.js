// When a scheduled task is due: from its rule (five cron fields, or one date and time) and its time zone to moments in
// time. No state, no I/O.
//
// Clock changes: a time the clock skips (02:30 in spring) runs after the change, moved by the same hour; a time it
// passes twice (01:30 in autumn) runs the first time only.
// Monthly on the 29th to 31st: a shorter month uses its last day.
import { cronFields, tzParts } from './cron.js';

const MINUTE = 60_000, DAY = 86_400_000;
/** 29 February is the rarest day a rule can name: up to eight years apart. */
const SEARCH_DAYS = 366 * 8 + 2;
const LOCAL_TIME = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/;

/** Milliseconds the wall clock of the zone is ahead of UTC at this moment. */
function offsetAt(time, timeZone) {
  const parts = tzParts(new Date(time), timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(time / MINUTE) * MINUTE;
}

/** The moment a wall clock in the zone shows this time. `wall` is the clock reading written as if it were UTC. */
function momentOf(wall, timeZone) {
  const before = offsetAt(wall - DAY, timeZone), after = offsetAt(wall + DAY, timeZone);
  if (offsetAt(wall - before, timeZone) === before) return wall - before; // also the first of two
  if (offsetAt(wall - after, timeZone) === after) return wall - after;
  return wall - before; // skipped by the clock
}

/** A local date and time ("2026-12-28T09:00") as a moment; null when it is not one. */
export function parseLocalTime(text, timeZone) {
  const parts = LOCAL_TIME.exec(String(text ?? ''))?.slice(1).map(Number);
  if (!parts) return null;
  const wall = Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4]), check = new Date(wall);
  if (check.getUTCMonth() !== parts[1] - 1 || check.getUTCDate() !== parts[2] || check.getUTCHours() !== parts[3] || check.getUTCMinutes() !== parts[4]) return null;
  return new Date(momentOf(wall, timeZone));
}

/** The clock reading of a moment in the zone, as parseLocalTime reads it. */
export function toLocalTime(date, timeZone) {
  const { year, month, day, hour, minute } = tzParts(date, timeZone), two = value => String(value).padStart(2, '0');
  return `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}`;
}

function dayMatches(fields, date) {
  const day = date.getUTCDate(), month = date.getUTCMonth() + 1;
  if (!fields.months.has(month)) return false;
  const onWeekday = fields.weekdays.has(date.getUTCDay());
  if (!fields.dayLimited) return onWeekday;
  if (fields.weekdayLimited) return fields.days.has(day) || onWeekday;
  if (fields.days.has(day)) return true;
  if (fields.days.size !== 1 || fields.months.size !== 12) return false;
  const last = new Date(Date.UTC(date.getUTCFullYear(), month, 0)).getUTCDate();
  return day === last && [...fields.days][0] > last;
}

/** Due moments of one calendar day (midnight written as UTC), in order. */
function momentsOf(fields, day, timeZone) {
  if (!dayMatches(fields, new Date(day))) return [];
  const moments = new Set();
  for (const hour of fields.hours) for (const minute of fields.minutes) moments.add(momentOf(day + hour * 3_600_000 + minute * MINUTE, timeZone));
  return [...moments].sort((a, b) => a - b);
}

const localDay = (time, timeZone) => {
  const { year, month, day } = tzParts(new Date(time), timeZone);
  return Date.UTC(year, month - 1, day);
};

/** The end of a rule: a local date counts to the end of that day. */
function endOf(text, timeZone) {
  if (!text) return Infinity;
  const day = /^\d{4}-\d\d-\d\d$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN;
  return Number.isFinite(day) ? momentOf(day + DAY, timeZone) - 1 : Date.parse(text);
}

/** @typedef {{ cron_expression: string, timezone?: string, once_at?: string | null, ended_at?: string | null }} ScheduleRule once_at is a local time, ended_at a local date (or a moment) */

/** Reads a rule; null when it cannot be read, so that a damaged record never runs. */
function read(rule) {
  const timeZone = rule.timezone || 'UTC', end = endOf(rule.ended_at, timeZone);
  if (rule.once_at) {
    const at = parseLocalTime(rule.once_at, timeZone)?.getTime();
    return at === undefined || at > end ? null : { at };
  }
  try { return { fields: cronFields(rule.cron_expression), timeZone, end }; } catch { return null; }
}

/** The first due moment after `after`, or null. @param {ScheduleRule} rule @param {Date} after */
export function nextDue(rule, after) {
  const parsed = read(rule), from = after.getTime();
  if (!parsed) return null;
  if (parsed.at !== undefined) return parsed.at > from ? new Date(parsed.at) : null;
  const start = localDay(from, parsed.timeZone) - DAY;
  for (let index = 0; index < SEARCH_DAYS; index++) {
    const found = momentsOf(parsed.fields, start + index * DAY, parsed.timeZone).find(at => at > from);
    if (found !== undefined) return found <= parsed.end ? new Date(found) : null;
  }
  return null;
}

/** The latest due moment in (after, now], or null. @param {ScheduleRule} rule @param {Date} after @param {Date} now */
export function latestDue(rule, after, now) {
  const parsed = read(rule), from = after.getTime();
  if (!parsed) return null;
  if (parsed.at !== undefined) return parsed.at > from && parsed.at <= now.getTime() ? new Date(parsed.at) : null;
  const to = Math.min(now.getTime(), parsed.end);
  if (from >= to) return null;
  const first = localDay(from, parsed.timeZone) - DAY;
  for (let day = localDay(to, parsed.timeZone) + DAY; day >= first; day -= DAY) {
    const found = momentsOf(parsed.fields, day, parsed.timeZone).findLast(at => at <= to);
    if (found !== undefined) return found > from ? new Date(found) : null;
  }
  return null;
}

/** Due moments in (from, to], at most `limit`. @param {ScheduleRule} rule @param {Date} from @param {Date} to */
export function dueBetween(rule, from, to, limit = 200) {
  const parsed = read(rule), start = from.getTime(), end = Math.min(to.getTime(), parsed?.end ?? 0), out = [];
  if (!parsed) return out;
  if (parsed.at !== undefined) return parsed.at > start && parsed.at <= to.getTime() ? [new Date(parsed.at)] : out;
  for (let day = localDay(start, parsed.timeZone) - DAY; day <= end + 2 * DAY; day += DAY) {
    for (const at of momentsOf(parsed.fields, day, parsed.timeZone)) {
      if (at <= start || at > end) continue;
      if (out.push(new Date(at)) >= limit) return out;
    }
  }
  return out;
}
