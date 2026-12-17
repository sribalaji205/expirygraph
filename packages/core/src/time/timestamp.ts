import { InputValidationError } from "../errors.js";
import { type DurationInput, parseDuration } from "./duration.js";

/** Earliest and latest accepted instants (years 1970 to 9999). */
export const MIN_TIMESTAMP_MS = 0;
export const MAX_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

// Full date-time with mandatory zone designator. Naive local times are refused
// because their meaning depends on the machine's time zone.
const ISO_TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

/** A timestamp accepted at external boundaries. */
export type TimestampInput = number | string | Date;

/**
 * Parses a timestamp into epoch milliseconds.
 *
 * Accepts epoch milliseconds, a `Date`, or an ISO-8601 date-time with an
 * explicit `Z` or `±hh:mm` offset. Rejects impossible calendar dates (for
 * example 30 February) instead of letting them roll over.
 */
export function parseTimestamp(input: TimestampInput): number {
  let ms: number;
  if (input instanceof Date) {
    ms = input.getTime();
  } else if (typeof input === "number") {
    if (!Number.isInteger(input)) {
      throw new InputValidationError(`Invalid timestamp ${String(input)}: epoch milliseconds must be an integer.`);
    }
    ms = input;
  } else if (typeof input === "string") {
    const raw = input.trim();
    const m = ISO_TS_RE.exec(raw);
    if (!m) {
      throw new InputValidationError(
        `Invalid timestamp "${raw.slice(0, 64)}". Use ISO-8601 with a zone, e.g. "2026-01-01T00:00:00Z".`,
      );
    }
    const [, y, mo, d, h, mi, s] = m;
    const year = Number(y);
    const month = Number(mo);
    const day = Number(d);
    const hour = Number(h);
    const minute = Number(mi);
    const second = Number(s ?? 0);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      month < 1 ||
      month > 12 ||
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      throw new InputValidationError(`Invalid timestamp "${raw}": not a real calendar date-time.`);
    }
    ms = Date.parse(raw);
  } else {
    throw new InputValidationError("Timestamp must be epoch milliseconds, a Date or an ISO-8601 string.");
  }
  if (!Number.isFinite(ms) || ms < MIN_TIMESTAMP_MS || ms > MAX_TIMESTAMP_MS) {
    throw new InputValidationError("Timestamp is outside the supported range (1970 to 9999).");
  }
  return ms;
}

/** Formats epoch milliseconds as ISO-8601 UTC. */
export function formatTimestamp(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * A point in time given either absolutely (timestamp) or as an offset from a
 * reference instant (typically the workflow start).
 *
 * Strings that look like ISO date-times are absolute; anything else is parsed
 * as a duration offset (an optional leading `+` is allowed).
 */
export type TimeRefInput = TimestampInput | { offset: DurationInput };

export function resolveTimeRef(input: TimeRefInput, reference: number): number {
  if (typeof input === "object" && input !== null && !(input instanceof Date)) {
    return reference + parseDuration(input.offset);
  }
  if (typeof input === "string") {
    const raw = input.trim();
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return parseTimestamp(raw);
    return reference + parseDuration(raw.startsWith("+") ? raw.slice(1) : raw);
  }
  return parseTimestamp(input);
}
