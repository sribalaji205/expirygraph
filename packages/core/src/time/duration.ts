import { InputValidationError } from "../errors.js";

export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60 * MS_PER_SECOND;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;
export const MS_PER_WEEK = 7 * MS_PER_DAY;

/** Largest accepted duration: 100 years of 365 days. Keeps arithmetic exact. */
export const MAX_DURATION_MS = 100 * 365 * MS_PER_DAY;

const UNIT_MS: Readonly<Record<string, number>> = Object.freeze({
  ms: 1,
  s: MS_PER_SECOND,
  m: MS_PER_MINUTE,
  h: MS_PER_HOUR,
  d: MS_PER_DAY,
  w: MS_PER_WEEK,
});

const COMPACT_RE = /^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d|w))+$/;
const COMPACT_PART_RE = /(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/g;
// ISO-8601 duration without calendar units (Y, M before T) which have variable length.
const ISO_RE =
  /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
const ISO_CALENDAR_RE = /^P(?:\d+(?:\.\d+)?Y|\d+(?:\.\d+)?M)/;

/** A duration accepted at external boundaries: milliseconds or a string. */
export type DurationInput = number | string;

function finish(ms: number, raw: string): number {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new InputValidationError(`Invalid duration "${raw}".`);
  }
  if (ms > MAX_DURATION_MS) {
    throw new InputValidationError(`Duration "${raw}" exceeds the 100-year maximum.`);
  }
  return Math.round(ms);
}

/**
 * Parses a duration into integer milliseconds.
 *
 * Accepts a non-negative number of milliseconds, a compact string such as
 * `"30m"`, `"1h30m"`, `"250ms"`, `"2d"`, or an ISO-8601 duration such as
 * `"PT30M"` or `"P1DT2H"`. Calendar units (years, months) are rejected because
 * their length varies. Negative values are rejected.
 */
export function parseDuration(input: DurationInput): number {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) {
      throw new InputValidationError(
        `Invalid duration ${String(input)}: must be a non-negative number of milliseconds.`,
      );
    }
    return finish(input, String(input));
  }
  if (typeof input !== "string") {
    throw new InputValidationError("Duration must be a number of milliseconds or a string.");
  }
  const raw = input.trim();
  if (raw.length === 0 || raw.length > 64) {
    throw new InputValidationError(`Invalid duration "${input.slice(0, 64)}".`);
  }
  if (/^\d+$/.test(raw)) {
    return finish(Number(raw), raw);
  }
  const lower = raw.toLowerCase();
  if (COMPACT_RE.test(lower)) {
    let total = 0;
    for (const match of lower.matchAll(COMPACT_PART_RE)) {
      const value = Number(match[1]);
      const unit = UNIT_MS[match[2] as string] as number;
      total += value * unit;
    }
    return finish(total, raw);
  }
  const upper = raw.toUpperCase();
  if (ISO_CALENDAR_RE.test(upper)) {
    throw new InputValidationError(
      `Duration "${raw}" uses years or months, whose length varies. Use weeks, days or smaller units.`,
    );
  }
  const iso = ISO_RE.exec(upper);
  if (iso && upper !== "P" && upper !== "PT" && !upper.endsWith("T")) {
    const [, w, d, h, m, s] = iso;
    const total =
      Number(w ?? 0) * MS_PER_WEEK +
      Number(d ?? 0) * MS_PER_DAY +
      Number(h ?? 0) * MS_PER_HOUR +
      Number(m ?? 0) * MS_PER_MINUTE +
      Number(s ?? 0) * MS_PER_SECOND;
    return finish(total, raw);
  }
  throw new InputValidationError(
    `Invalid duration "${raw}". Use milliseconds, a compact form like "30m" or "1h30m", or ISO-8601 like "PT30M".`,
  );
}

/** Formats milliseconds as a compact human-readable duration, e.g. `1h30m`. */
export function formatDuration(ms: number): string {
  if (ms === Number.POSITIVE_INFINITY) return "unbounded";
  if (!Number.isFinite(ms)) return "unknown";
  const sign = ms < 0 ? "-" : "";
  let rest = Math.abs(Math.round(ms));
  if (rest === 0) return "0ms";
  const parts: string[] = [];
  for (const [unit, size] of [
    ["d", MS_PER_DAY],
    ["h", MS_PER_HOUR],
    ["m", MS_PER_MINUTE],
    ["s", MS_PER_SECOND],
  ] as const) {
    if (rest >= size) {
      parts.push(`${Math.floor(rest / size)}${unit}`);
      rest %= size;
    }
  }
  if (rest > 0) parts.push(`${rest}ms`);
  return sign + parts.join("");
}
