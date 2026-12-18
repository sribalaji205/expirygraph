import ts from "typescript";
import type { ValueSource } from "./types.js";

export type Resolved =
  | { readonly kind: "number"; readonly value: number; readonly source: ValueSource }
  | { readonly kind: "string"; readonly value: string; readonly source: ValueSource }
  | { readonly kind: "unknown"; readonly reason: string };

/** Same-file `const` declarations with an initializer, keyed by name; names declared more than once are excluded. */
export type ConstTable = ReadonlyMap<string, ts.Expression>;

export function collectConsts(sf: ts.SourceFile): ConstTable {
  const seen = new Map<string, ts.Expression | null>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclarationList(node)) {
      const isConst = (node.flags & ts.NodeFlags.Const) !== 0;
      for (const decl of node.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        // Any second declaration of the name (const or not) makes it ambiguous.
        if (seen.has(name) || !isConst || !decl.initializer) seen.set(name, null);
        else seen.set(name, decl.initializer);
      }
    } else if (ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
      const n = node.name;
      if (n && ts.isIdentifier(n)) seen.set(n.text, null);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const table = new Map<string, ts.Expression>();
  for (const [name, init] of seen) if (init) table.set(name, init);
  return table;
}

const unknown = (reason: string): Resolved => ({ kind: "unknown", reason });

/**
 * Resolves an expression to a number or string without running code: literals,
 * `+ - * /` over numeric literals, parentheses, `as`/`satisfies`, and identifiers
 * bound to a single same-file `const` whose value resolves the same way.
 */
export function resolveValue(expr: ts.Expression, consts: ConstTable, depth = 0): Resolved {
  if (depth > 8) return unknown("constant chain is too deep");
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return resolveValue(expr.expression, consts, depth);
  }
  if (ts.isNumericLiteral(expr)) return { kind: "number", value: Number(expr.text), source: "literal" };
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return { kind: "string", value: expr.text, source: "literal" };
  }
  if (ts.isIdentifier(expr)) {
    const init = consts.get(expr.text);
    if (!init) return unknown(`"${expr.text}" is not a same-file constant with a literal value`);
    const inner = resolveValue(init, consts, depth + 1);
    return inner.kind === "unknown" ? inner : { ...inner, source: "const" };
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    const ops: Partial<Record<ts.SyntaxKind, (a: number, b: number) => number>> = {
      [ts.SyntaxKind.PlusToken]: (a, b) => a + b,
      [ts.SyntaxKind.MinusToken]: (a, b) => a - b,
      [ts.SyntaxKind.AsteriskToken]: (a, b) => a * b,
      [ts.SyntaxKind.SlashToken]: (a, b) => a / b,
    };
    const fn = ops[op];
    if (!fn) return unknown("expression uses an operator other than + - * /");
    const left = resolveValue(expr.left, consts, depth + 1);
    const right = resolveValue(expr.right, consts, depth + 1);
    if (left.kind !== "number" || right.kind !== "number") {
      return left.kind === "unknown" ? left : right.kind === "unknown" ? right : unknown("non-numeric arithmetic");
    }
    const value = fn(left.value, right.value);
    if (!Number.isFinite(value)) return unknown("arithmetic does not give a finite number");
    const source: ValueSource = left.source === "const" || right.source === "const" ? "const" : "literal";
    return { kind: "number", value, source };
  }
  if (ts.isTemplateExpression(expr)) return unknown("template string with substitutions");
  return unknown(`${ts.SyntaxKind[expr.kind]} is computed at runtime`);
}

const MS = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  y: 31_557_600_000,
} as const;

/**
 * Parses the `ms`-library style strings that jsonwebtoken and Temporal accept
 * ("15m", "2 days", "1.5h"); a bare number string means milliseconds.
 * Returns undefined for anything else, including negative values.
 */
export function parseMsStyle(input: string): number | undefined {
  const m =
    /^(\d+(?:\.\d+)?|\.\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(
      input.trim(),
    );
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? "ms").toLowerCase();
  let factor: number;
  if (/^(milliseconds?|msecs?|ms)$/.test(unit)) factor = MS.ms;
  else if (/^(seconds?|secs?|s)$/.test(unit)) factor = MS.s;
  else if (/^(minutes?|mins?|m)$/.test(unit)) factor = MS.m;
  else if (/^(hours?|hrs?|h)$/.test(unit)) factor = MS.h;
  else if (/^(days?|d)$/.test(unit)) factor = MS.d;
  else if (/^(weeks?|w)$/.test(unit)) factor = MS.w;
  else factor = MS.y;
  const value = Math.round(n * factor);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Parses a jose `setExpirationTime` relative string ("2h", "+2 hours",
 * "30 minutes from now"). Past values ("-1h", "1h ago") return undefined.
 */
export function parseJoseRelative(input: string): number | undefined {
  const m =
    /^(\+)?(\d+(?:\.\d+)?) ?(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)(?: from now)?$/i.exec(
      input.trim(),
    );
  if (!m || m[2] === undefined || m[3] === undefined) return undefined;
  return parseMsStyle(`${m[2]}${m[3]}`);
}

/** Formats milliseconds as a duration string the core parser accepts ("900s", "1500ms"). */
export function formatDuration(ms: number): string {
  if (ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}
