import { describe, expect, it } from "vitest";
import { InputValidationError } from "../src/errors.js";
import { fixedClock, ManualClock } from "../src/time/clock.js";
import { formatDuration, MAX_DURATION_MS, parseDuration } from "../src/time/duration.js";
import { formatTimestamp, parseTimestamp, resolveTimeRef } from "../src/time/timestamp.js";

describe("parseDuration", () => {
  it.each([
    ["250ms", 250],
    ["45s", 45_000],
    ["30m", 1_800_000],
    ["1h30m", 5_400_000],
    ["2d", 172_800_000],
    ["1w", 604_800_000],
    ["1.5h", 5_400_000],
    ["1H30M", 5_400_000],
    ["PT30M", 1_800_000],
    ["P1DT2H", 93_600_000],
    ["PT0.5S", 500],
    ["P2W", 1_209_600_000],
    ["1500", 1500],
    [0, 0],
    [1234, 1234],
  ] as const)("parses %s", (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each(["", "abc", "-5m", "5 minutes", "P1Y", "P1M", "P", "PT", "P1DT", "m30", "1x", "1h-30m"])(
    "rejects %j",
    (input) => {
      expect(() => parseDuration(input)).toThrow(InputValidationError);
    },
  );

  it("rejects negative, non-finite and oversized numbers", () => {
    expect(() => parseDuration(-1)).toThrow(InputValidationError);
    expect(() => parseDuration(Number.NaN)).toThrow(InputValidationError);
    expect(() => parseDuration(Number.POSITIVE_INFINITY)).toThrow(InputValidationError);
    expect(() => parseDuration(MAX_DURATION_MS + 1)).toThrow(/100-year/);
  });

  it("explains calendar units", () => {
    expect(() => parseDuration("P1M")).toThrow(/years or months/);
  });

  it("formats durations", () => {
    expect(formatDuration(5_400_000)).toBe("1h30m");
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(1)).toBe("1ms");
    expect(formatDuration(-60_000)).toBe("-1m");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("unbounded");
  });
});

describe("parseTimestamp", () => {
  it("parses ISO-8601 with Z and offsets", () => {
    expect(parseTimestamp("2026-01-01T00:00:00Z")).toBe(Date.UTC(2026, 0, 1));
    expect(parseTimestamp("2026-01-01T05:30:00+05:30")).toBe(Date.UTC(2026, 0, 1));
    expect(parseTimestamp("2026-01-01T00:00:00.123Z")).toBe(Date.UTC(2026, 0, 1) + 123);
    expect(parseTimestamp("2026-01-01T00:00Z")).toBe(Date.UTC(2026, 0, 1));
  });

  it("accepts epoch ms and Date", () => {
    expect(parseTimestamp(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(parseTimestamp(new Date(5))).toBe(5);
  });

  it.each([
    "2026-01-01T00:00:00", // no zone: ambiguous
    "2026-02-30T00:00:00Z", // impossible date
    "2026-13-01T00:00:00Z",
    "2026-01-01T24:00:00Z",
    "2026-01-01",
    "yesterday",
    "",
  ])("rejects %j", (input) => {
    expect(() => parseTimestamp(input)).toThrow(InputValidationError);
  });

  it("rejects non-integer and out-of-range epochs", () => {
    expect(() => parseTimestamp(1.5)).toThrow(InputValidationError);
    expect(() => parseTimestamp(-1)).toThrow(InputValidationError);
    expect(() => parseTimestamp(new Date(Number.NaN))).toThrow(InputValidationError);
  });

  it("formats as ISO UTC", () => {
    expect(formatTimestamp(Date.UTC(2026, 0, 1))).toBe("2026-01-01T00:00:00.000Z");
  });

  it("resolves time references", () => {
    const ref = Date.UTC(2026, 0, 1);
    expect(resolveTimeRef("2h", ref)).toBe(ref + 7_200_000);
    expect(resolveTimeRef("+2h", ref)).toBe(ref + 7_200_000);
    expect(resolveTimeRef({ offset: "PT1M" }, ref)).toBe(ref + 60_000);
    expect(resolveTimeRef("2026-01-02T00:00:00Z", ref)).toBe(Date.UTC(2026, 0, 2));
  });
});

describe("clocks", () => {
  it("fixedClock never moves", () => {
    const c = fixedClock(42);
    expect(c.now()).toBe(42);
    expect(c.now()).toBe(42);
  });

  it("ManualClock moves only forward and only when told", () => {
    const c = new ManualClock(100);
    c.advance(50);
    expect(c.now()).toBe(150);
    expect(() => c.advance(-1)).toThrow(RangeError);
  });
});
