import { looksSecret } from "@expirygraph/core";
import ts from "typescript";
import type {
  AnalyzerFact,
  Certainty,
  CoverageLimitation,
  PatternId,
  PatternInfo,
  QueueDelayFact,
  ResourceFact,
  SourceLocation,
  TimeoutFact,
  ValueSource,
} from "./types.js";
import {
  type ConstTable,
  collectConsts,
  parseJoseRelative,
  parseMsStyle,
  type Resolved,
  resolveValue,
} from "./values.js";

export const PATTERNS: readonly PatternInfo[] = Object.freeze([
  {
    id: "aws-s3-presign",
    description:
      "getSignedUrl(client, command, { expiresIn }) imported from @aws-sdk/s3-request-presigner; expiresIn in seconds, 900 s when omitted.",
  },
  {
    id: "jwt-jsonwebtoken",
    description:
      "sign(payload, key, { expiresIn }) from jsonwebtoken; a number is seconds, a string uses ms-style units (a bare number string is milliseconds).",
  },
  {
    id: "jwt-jose",
    description:
      'new SignJWT(...)…setExpirationTime(x) from jose; a relative string ("2h") is a lifetime, a number is an absolute epoch-seconds expiry.',
  },
  {
    id: "redis-ttl",
    description:
      'In files importing redis, ioredis or @redis/client: set(key, v, "EX"|"PX", n), set(key, v, { EX | PX }), setex/setEx, psetex/pSetEx, expire, pexpire/pExpire.',
  },
  {
    id: "queue-bullmq-delay",
    description:
      "In files importing bullmq: <queue>.add(name, data, { delay }) in milliseconds; resources passed in data are linked.",
  },
  {
    id: "queue-sqs-delay",
    description:
      "new SendMessageCommand({ DelaySeconds }) from @aws-sdk/client-sqs; resources passed in MessageBody/attributes are not linked.",
  },
  {
    id: "timeout-temporal-activity",
    description:
      "proxyActivities({ startToCloseTimeout }) from @temporalio/workflow; a string uses ms-style units, a number is milliseconds.",
  },
  {
    id: "timeout-step-functions-task",
    description: 'An object literal with Type: "Task" and TimeoutSeconds (Amazon States Language written in code).',
  },
]);

interface Binding {
  readonly module: string;
  /** "default", "*" (namespace or require()), or the imported name. */
  readonly imported: string;
}

interface Ctx {
  readonly sf: ts.SourceFile;
  readonly file: string;
  readonly consts: ConstTable;
  readonly bindings: ReadonlyMap<string, Binding>;
  readonly modules: ReadonlySet<string>;
  readonly facts: AnalyzerFact[];
  readonly limitations: CoverageLimitation[];
  /** Variable name → resource id, for values produced by a recognised call. */
  readonly resourceVars: Map<string, string>;
}

function requireModule(expr: ts.Expression | undefined): string | undefined {
  if (!expr) return undefined;
  const e = ts.isAwaitExpression(expr) ? expr.expression : expr;
  if (
    ts.isCallExpression(e) &&
    ts.isIdentifier(e.expression) &&
    e.expression.text === "require" &&
    e.arguments.length === 1 &&
    e.arguments[0] !== undefined &&
    ts.isStringLiteral(e.arguments[0])
  ) {
    return e.arguments[0].text;
  }
  return undefined;
}

function collectImports(sf: ts.SourceFile): { bindings: Map<string, Binding>; modules: Set<string> } {
  const bindings = new Map<string, Binding>();
  const modules = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const module = node.moduleSpecifier.text;
      modules.add(module);
      const clause = node.importClause;
      if (clause?.name) bindings.set(clause.name.text, { module, imported: "default" });
      const nb = clause?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) bindings.set(nb.name.text, { module, imported: "*" });
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          bindings.set(el.name.text, { module, imported: (el.propertyName ?? el.name).text });
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      const module = node.moduleReference.expression.text;
      modules.add(module);
      bindings.set(node.name.text, { module, imported: "*" });
    } else if (ts.isVariableDeclaration(node)) {
      const module = requireModule(node.initializer);
      if (module !== undefined) {
        modules.add(module);
        if (ts.isIdentifier(node.name)) bindings.set(node.name.text, { module, imported: "*" });
        else if (ts.isObjectBindingPattern(node.name)) {
          for (const el of node.name.elements) {
            if (!ts.isIdentifier(el.name)) continue;
            const prop = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
            bindings.set(el.name.text, { module, imported: prop });
          }
        }
      }
    } else if (ts.isCallExpression(node)) {
      const module = requireModule(node);
      if (module !== undefined) modules.add(module);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { bindings, modules };
}

/** True when `expr` names `name` imported from `module` (named import, or a member of a default/namespace import). */
function refersTo(ctx: Ctx, expr: ts.Expression, module: string, name: string): boolean {
  if (ts.isIdentifier(expr)) {
    const b = ctx.bindings.get(expr.text);
    return b !== undefined && b.module === module && b.imported === name;
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.name.text === name) {
    const b = ctx.bindings.get(expr.expression.text);
    return b !== undefined && b.module === module && (b.imported === "default" || b.imported === "*");
  }
  return false;
}

function loc(ctx: Ctx, node: ts.Node): SourceLocation {
  const { line, character } = ctx.sf.getLineAndCharacterOfPosition(node.getStart(ctx.sf));
  return { file: ctx.file, line: line + 1, column: character + 1 };
}

const ID_UNSAFE = /[^A-Za-z0-9._:/@-]/g;

/** A stable, schema-valid id: `<prefix>:<file>:<line>`, keeping the end of long paths. */
function positionalId(prefix: string, at: SourceLocation): string {
  const tail = `:${at.line}`;
  const room = 128 - prefix.length - 1 - tail.length;
  let file = at.file.replace(ID_UNSAFE, "-");
  if (file.length > room) file = file.slice(file.length - room);
  file = file.replace(/^[^A-Za-z0-9]+/, "");
  return `${prefix}:${file}${tail}`;
}

type PropLookup =
  { readonly found: true; readonly expr: ts.Expression } | { readonly found: false; readonly spread: boolean };

function prop(obj: ts.ObjectLiteralExpression, name: string): PropLookup {
  let spread = false;
  for (const p of obj.properties) {
    if (ts.isSpreadAssignment(p)) spread = true;
    const pn = p.name;
    const key = pn && (ts.isIdentifier(pn) || ts.isStringLiteral(pn)) ? pn.text : undefined;
    if (key !== name) continue;
    if (ts.isPropertyAssignment(p)) return { found: true, expr: p.initializer };
    if (ts.isShorthandPropertyAssignment(p)) return { found: true, expr: p.name };
  }
  return { found: false, spread };
}

function limit(ctx: Ctx, pattern: PatternId, node: ts.Node, reason: string): void {
  ctx.limitations.push({ ...loc(ctx, node), pattern, verdict: "UNKNOWN", reason });
}

function certaintyOf(source: ValueSource): Certainty {
  return source === "literal" ? "explicit" : "inferred";
}

/** Records the variable a call result is assigned to (`const url = await getSignedUrl(...)`). */
function assignedName(call: ts.Expression): string | undefined {
  let node: ts.Node = call;
  while (node.parent && (ts.isAwaitExpression(node.parent) || ts.isParenthesizedExpression(node.parent))) {
    node = node.parent;
  }
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  return undefined;
}

function addResource(
  ctx: Ctx,
  call: ts.Expression,
  fact: Omit<ResourceFact, "kind" | "file" | "line" | "column" | "resourceId"> & { readonly resourceId?: string },
  prefix: string,
): void {
  const at = loc(ctx, call);
  const resourceId = fact.resourceId ?? positionalId(prefix, at);
  ctx.facts.push({ ...fact, ...at, kind: "resource", resourceId });
  const name = assignedName(call);
  if (name !== undefined) ctx.resourceVars.set(name, resourceId);
}

function numeric(r: Resolved, what: string): { value: number; source: ValueSource } | { reason: string } {
  if (r.kind === "unknown") return { reason: `${what}: ${r.reason}` };
  if (r.kind !== "number") return { reason: `${what} is a string where a number is expected` };
  if (!(r.value >= 0)) return { reason: `${what} is negative` };
  return { value: r.value, source: r.source };
}

// --- patterns ---------------------------------------------------------------

const PRESIGNER = "@aws-sdk/s3-request-presigner";
const SIGV4_MAX_SECONDS = 604_800;
const PRESIGN_DEFAULT_SECONDS = 900;

function presign(ctx: Ctx, call: ts.CallExpression): void {
  if (!refersTo(ctx, call.expression, PRESIGNER, "getSignedUrl")) return;
  const pattern: PatternId = "aws-s3-presign";
  const notes = ["Effective lifetime is also bounded by the signing credentials, which are not visible in source."];
  const opts = call.arguments[2];
  let seconds: number;
  let source: ValueSource;
  if (opts === undefined) {
    seconds = PRESIGN_DEFAULT_SECONDS;
    source = "library-default";
  } else if (!ts.isObjectLiteralExpression(opts)) {
    limit(ctx, pattern, call, "presigning options are not an object literal");
    return;
  } else {
    const p = prop(opts, "expiresIn");
    if (!p.found) {
      if (p.spread) {
        limit(ctx, pattern, call, "expiresIn may come from a spread object");
        return;
      }
      seconds = PRESIGN_DEFAULT_SECONDS;
      source = "library-default";
    } else {
      const n = numeric(resolveValue(p.expr, ctx.consts), "expiresIn");
      if ("reason" in n) {
        limit(ctx, pattern, call, n.reason);
        return;
      }
      seconds = n.value;
      source = n.source;
    }
  }
  if (source === "library-default")
    notes.push(`expiresIn omitted: the SDK default of ${PRESIGN_DEFAULT_SECONDS} s applies.`);
  if (seconds > SIGV4_MAX_SECONDS)
    notes.push(`expiresIn exceeds the SigV4 maximum of ${SIGV4_MAX_SECONDS} s; S3 rejects it.`);
  addResource(
    ctx,
    call,
    {
      pattern,
      resourceType: "s3-presigned-url",
      ttlMs: Math.round(seconds * 1_000),
      certainty: certaintyOf(source),
      source,
      notes,
    },
    "s3-url",
  );
}

function jsonwebtoken(ctx: Ctx, call: ts.CallExpression): void {
  if (!refersTo(ctx, call.expression, "jsonwebtoken", "sign")) return;
  const pattern: PatternId = "jwt-jsonwebtoken";
  const opts = call.arguments[2];
  if (opts === undefined || ts.isFunctionLike(opts)) {
    limit(ctx, pattern, call, "no options: the token expires only if the payload sets exp");
    return;
  }
  if (!ts.isObjectLiteralExpression(opts)) {
    limit(ctx, pattern, call, "sign options are not an object literal");
    return;
  }
  const p = prop(opts, "expiresIn");
  if (!p.found) {
    limit(
      ctx,
      pattern,
      call,
      p.spread
        ? "expiresIn may come from a spread object"
        : "no expiresIn: the token expires only if the payload sets exp",
    );
    return;
  }
  const r = resolveValue(p.expr, ctx.consts);
  let ms: number | undefined;
  if (r.kind === "number") ms = r.value >= 0 ? Math.round(r.value * 1_000) : undefined;
  else if (r.kind === "string") ms = parseMsStyle(r.value);
  if (r.kind === "unknown") {
    limit(ctx, pattern, call, `expiresIn: ${r.reason}`);
    return;
  }
  if (ms === undefined) {
    limit(ctx, pattern, call, "expiresIn is not a duration jsonwebtoken accepts");
    return;
  }
  const notes = ["Decoded lifetime only: expiry does not prove the token is accepted or authorized."];
  if (r.kind === "string" && /^\d+$/.test(r.value.trim())) {
    notes.push("A numeric string is milliseconds in jsonwebtoken, not seconds.");
  }
  addResource(
    ctx,
    call,
    { pattern, resourceType: "jwt", ttlMs: ms, certainty: certaintyOf(r.source), source: r.source, notes },
    "jwt",
  );
}

function rootsInSignJwt(ctx: Ctx, expr: ts.Expression): boolean {
  let e: ts.Expression = expr;
  for (let i = 0; i < 32; i += 1) {
    if (ts.isNewExpression(e)) return refersTo(ctx, e.expression, "jose", "SignJWT");
    if (ts.isParenthesizedExpression(e)) e = e.expression;
    else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) e = e.expression.expression;
    else return false;
  }
  return false;
}

function jose(ctx: Ctx, call: ts.CallExpression): void {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "setExpirationTime") return;
  if (!rootsInSignJwt(ctx, callee.expression)) return;
  const pattern: PatternId = "jwt-jose";
  const arg = call.arguments[0];
  if (arg === undefined) return;
  const r = resolveValue(arg, ctx.consts);
  const notes = ["Decoded lifetime only: expiry does not prove the token is accepted or authorized."];
  if (r.kind === "unknown") {
    limit(ctx, pattern, call, `setExpirationTime: ${r.reason}`);
    return;
  }
  if (r.kind === "number") {
    if (!Number.isInteger(r.value) || r.value < 0) {
      limit(ctx, pattern, call, "setExpirationTime number is not an epoch-seconds timestamp");
      return;
    }
    addResource(
      ctx,
      call,
      {
        pattern,
        resourceType: "jwt",
        expiresAtMs: r.value * 1_000,
        certainty: certaintyOf(r.source),
        source: r.source,
        notes: [...notes, "A number is an absolute expiry (epoch seconds)."],
      },
      "jwt",
    );
    return;
  }
  const ms = parseJoseRelative(r.value);
  if (ms === undefined) {
    limit(ctx, pattern, call, "setExpirationTime string is not a future relative time jose accepts");
    return;
  }
  addResource(
    ctx,
    call,
    { pattern, resourceType: "jwt", ttlMs: ms, certainty: certaintyOf(r.source), source: r.source, notes },
    "jwt",
  );
}

const REDIS_MODULES = ["redis", "ioredis", "@redis/client"];
const REDIS_SECONDS = new Set(["setex", "setEx", "expire"]);
const REDIS_MILLIS = new Set(["psetex", "pSetEx", "pexpire", "pExpire"]);

const ID_SAFE = /^[A-Za-z0-9._:/@-]+$/;

function redisKeyId(keyExpr: ts.Expression | undefined, at: SourceLocation): { id: string; note?: string } {
  if (keyExpr && (ts.isStringLiteral(keyExpr) || ts.isNoSubstitutionTemplateLiteral(keyExpr))) {
    const key = keyExpr.text;
    const id = `redis:${key}`;
    if (id.length <= 128 && ID_SAFE.test(key) && !looksSecret(key)) return { id };
    return {
      id: positionalId("redis-key", at),
      note: "The key has characters ids cannot hold; the id names the call site.",
    };
  }
  return { id: positionalId("redis-key", at), note: "The key is computed at runtime; the id names the call site." };
}

function redis(ctx: Ctx, call: ts.CallExpression): void {
  if (!REDIS_MODULES.some((m) => ctx.modules.has(m))) return;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return;
  const method = callee.name.text;
  const args = call.arguments;
  const pattern: PatternId = "redis-ttl";
  let ttlExpr: ts.Expression | undefined;
  let unitMs = 1_000;
  if (method === "set") {
    const third = args[2];
    if (args.length >= 4 && third && ts.isStringLiteral(third) && /^(ex|px)$/i.test(third.text)) {
      ttlExpr = args[3];
      unitMs = /^px$/i.test(third.text) ? 1 : 1_000;
    } else if (third && ts.isObjectLiteralExpression(third)) {
      const ex = prop(third, "EX");
      const px = prop(third, "PX");
      if (ex.found) ttlExpr = ex.expr;
      else if (px.found) {
        ttlExpr = px.expr;
        unitMs = 1;
      } else return; // set without a TTL: the key does not expire (not a lifetime fact)
    } else return;
  } else if (REDIS_SECONDS.has(method) || REDIS_MILLIS.has(method)) {
    if (args.length < 2) return;
    ttlExpr = args[1];
    unitMs = REDIS_MILLIS.has(method) ? 1 : 1_000;
  } else return;
  if (!ttlExpr) return;
  const n = numeric(resolveValue(ttlExpr, ctx.consts), "TTL");
  if ("reason" in n) {
    limit(ctx, pattern, call, n.reason);
    return;
  }
  const at = loc(ctx, call);
  const key = redisKeyId(args[0], at);
  addResource(
    ctx,
    call,
    {
      pattern,
      resourceId: key.id,
      resourceType: "redis-key",
      ttlMs: Math.round(n.value * unitMs),
      certainty: certaintyOf(n.source),
      source: n.source,
      notes: [
        `${method}() sets the TTL; later writes without a TTL remove it.`,
        ...(key.note !== undefined ? [key.note] : []),
      ],
    },
    "redis-key",
  );
}

function carried(ctx: Ctx, data: ts.Expression | undefined): string[] {
  if (!data) return [];
  const ids = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const id = ctx.resourceVars.get(node.text);
      if (id !== undefined) ids.add(id);
    }
    ts.forEachChild(node, visit);
  };
  visit(data);
  return [...ids].sort();
}

function bullmq(ctx: Ctx, call: ts.CallExpression): void {
  if (!ctx.modules.has("bullmq")) return;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "add") return;
  const opts = call.arguments[2];
  if (!opts || !ts.isObjectLiteralExpression(opts)) return;
  const p = prop(opts, "delay");
  if (!p.found) return;
  const pattern: PatternId = "queue-bullmq-delay";
  const n = numeric(resolveValue(p.expr, ctx.consts), "delay");
  if ("reason" in n) {
    limit(ctx, pattern, call, n.reason);
    return;
  }
  const at = loc(ctx, call);
  const fact: QueueDelayFact = {
    ...at,
    kind: "queue-delay",
    pattern,
    operationId: positionalId("queue", at),
    minDelayMs: Math.round(n.value),
    carriesResources: carried(ctx, call.arguments[1]),
    certainty: certaintyOf(n.source),
    source: n.source,
    notes: ["delay is the minimum wait; the actual wait also depends on queue backlog and workers."],
  };
  ctx.facts.push(fact);
}

function sqs(ctx: Ctx, node: ts.NewExpression): void {
  if (!refersTo(ctx, node.expression, "@aws-sdk/client-sqs", "SendMessageCommand")) return;
  const input = node.arguments?.[0];
  if (!input || !ts.isObjectLiteralExpression(input)) return;
  const p = prop(input, "DelaySeconds");
  if (!p.found) return;
  const pattern: PatternId = "queue-sqs-delay";
  const n = numeric(resolveValue(p.expr, ctx.consts), "DelaySeconds");
  if ("reason" in n) {
    limit(ctx, pattern, node, n.reason);
    return;
  }
  const at = loc(ctx, node);
  ctx.facts.push({
    ...at,
    kind: "queue-delay",
    pattern,
    operationId: positionalId("queue", at),
    minDelayMs: Math.round(n.value * 1_000),
    carriesResources: [],
    certainty: certaintyOf(n.source),
    source: n.source,
    notes: ["DelaySeconds is the minimum wait; the actual wait also depends on consumers."],
  });
}

function temporal(ctx: Ctx, call: ts.CallExpression): void {
  if (!refersTo(ctx, call.expression, "@temporalio/workflow", "proxyActivities")) return;
  const opts = call.arguments[0];
  const pattern: PatternId = "timeout-temporal-activity";
  if (!opts || !ts.isObjectLiteralExpression(opts)) {
    if (opts) limit(ctx, pattern, call, "activity options are not an object literal");
    return;
  }
  const p = prop(opts, "startToCloseTimeout");
  if (!p.found) {
    limit(
      ctx,
      pattern,
      call,
      p.spread
        ? "startToCloseTimeout may come from a spread object"
        : "no startToCloseTimeout: activity duration is unbounded here",
    );
    return;
  }
  const r = resolveValue(p.expr, ctx.consts);
  if (r.kind === "unknown") {
    limit(ctx, pattern, call, `startToCloseTimeout: ${r.reason}`);
    return;
  }
  const ms = r.kind === "number" ? (r.value >= 0 ? Math.round(r.value) : undefined) : parseMsStyle(r.value);
  if (ms === undefined) {
    limit(ctx, pattern, call, "startToCloseTimeout is not a duration Temporal accepts");
    return;
  }
  const at = loc(ctx, call);
  const fact: TimeoutFact = {
    ...at,
    kind: "timeout",
    pattern,
    operationId: positionalId("activity", at),
    maxDurationMs: ms,
    certainty: certaintyOf(r.source),
    source: r.source,
    notes: ["Per attempt; retries (retry policy) can extend the total time."],
  };
  ctx.facts.push(fact);
}

function stepFunctions(ctx: Ctx, obj: ts.ObjectLiteralExpression): void {
  const type = prop(obj, "Type");
  if (!type.found || !ts.isStringLiteral(type.expr) || type.expr.text !== "Task") return;
  const t = prop(obj, "TimeoutSeconds");
  if (!t.found) return;
  const pattern: PatternId = "timeout-step-functions-task";
  const n = numeric(resolveValue(t.expr, ctx.consts), "TimeoutSeconds");
  if ("reason" in n) {
    limit(ctx, pattern, obj, n.reason);
    return;
  }
  const at = loc(ctx, obj);
  const parent = obj.parent;
  const stateName =
    parent && ts.isPropertyAssignment(parent) && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name))
      ? parent.name.text.replace(ID_UNSAFE, "-")
      : undefined;
  ctx.facts.push({
    ...at,
    kind: "timeout",
    pattern,
    operationId: stateName ? `state:${stateName}`.slice(0, 128) : positionalId("state", at),
    maxDurationMs: Math.round(n.value * 1_000),
    certainty: certaintyOf(n.source),
    source: n.source,
    notes: ["Per attempt; Retry blocks can extend the total time."],
  });
}

/** Analyses one file's text and returns its facts and coverage limitations. */
export function analyzeText(file: string, text: string): { facts: AnalyzerFact[]; limitations: CoverageLimitation[] } {
  const kind = /\.(tsx|jsx)$/i.test(file)
    ? ts.ScriptKind.TSX
    : /\.(js|mjs|cjs)$/i.test(file)
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const { bindings, modules } = collectImports(sf);
  const ctx: Ctx = {
    sf,
    file,
    consts: collectConsts(sf),
    bindings,
    modules,
    facts: [],
    limitations: [],
    resourceVars: new Map(),
  };
  const calls: ts.CallExpression[] = [];
  const news: ts.NewExpression[] = [];
  const objects: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    else if (ts.isNewExpression(node)) news.push(node);
    else if (ts.isObjectLiteralExpression(node)) objects.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // Resource-producing calls first, so queue calls can link the variables they pass.
  for (const call of calls) {
    presign(ctx, call);
    jsonwebtoken(ctx, call);
    jose(ctx, call);
    redis(ctx, call);
  }
  for (const call of calls) {
    bullmq(ctx, call);
    temporal(ctx, call);
  }
  for (const n of news) sqs(ctx, n);
  for (const o of objects) stepFunctions(ctx, o);
  const order = (a: SourceLocation, b: SourceLocation) => a.line - b.line || a.column - b.column;
  ctx.facts.sort(order);
  ctx.limitations.sort(order);
  return { facts: ctx.facts, limitations: ctx.limitations };
}
