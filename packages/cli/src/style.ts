import { formatDuration, redactText } from "@expirygraph/core";

export interface Style {
  readonly enabled: boolean;
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  yellow(s: string): string;
  green(s: string): string;
  cyan(s: string): string;
}

const wrap = (on: boolean, open: number, close: number) => (s: string) =>
  on ? `\u001b[${open}m${s}\u001b[${close}m` : s;

export function createStyle(enabled: boolean): Style {
  return {
    enabled,
    bold: wrap(enabled, 1, 22),
    dim: wrap(enabled, 2, 22),
    red: wrap(enabled, 31, 39),
    yellow: wrap(enabled, 33, 39),
    green: wrap(enabled, 32, 39),
    cyan: wrap(enabled, 36, 39),
  };
}

/**
 * Colour only for an interactive terminal, and never when NO_COLOR is set to a
 * non-empty value (https://no-color.org), TERM is "dumb" or --no-color is given.
 */
export function colorEnabled(opts: {
  readonly isTTY: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly flag: boolean;
}): boolean {
  if (!opts.flag || !opts.isTTY) return false;
  const noColor = opts.env.NO_COLOR;
  if (noColor !== undefined && noColor !== "") return false;
  return opts.env.TERM !== "dumb";
}

/** "+40m" style offset of `iso` from `startIso`; "-" for null; "unbounded" for Infinity. */
export function offsetFrom(startMs: number, value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "-";
  const ms = typeof value === "string" ? Date.parse(value) : value;
  if (ms === Number.POSITIVE_INFINITY) return "unbounded";
  if (!Number.isFinite(ms)) return "-";
  const delta = ms - startMs;
  return delta < 0 ? `-${formatDuration(-delta)}` : `+${formatDuration(delta)}`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "-";
  return formatDuration(ms);
}

/** Pads columns; every cell is redacted first so a table can never print a secret. */
export function table(rows: readonly (readonly string[])[], indent = "  "): string[] {
  const clean = rows.map((r) => r.map((c) => redactText(c)));
  const widths: number[] = [];
  for (const row of clean) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return clean.map(
    (row) =>
      indent +
      row
        .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
        .join("  ")
        .trimEnd(),
  );
}

/** Deep-copies JSON-safe data, redacting every string that looks like a secret. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = redactDeep(v);
    }
    return out as T;
  }
  return value;
}
