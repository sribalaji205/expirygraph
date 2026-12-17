import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { redactText } from "@expirygraph/core";
import { parseAllDocuments } from "yaml";

/** Largest configuration file read, checked before the file is read. */
export const MAX_CONFIG_BYTES = 1024 * 1024;
/** Deepest nesting accepted in a configuration document. */
export const MAX_CONFIG_DEPTH = 64;
/** Most values (objects, arrays and scalars) accepted in a configuration document. */
export const MAX_CONFIG_NODES = 250_000;
/** Most YAML alias expansions; blocks "billion laughs" style documents. */
export const MAX_YAML_ALIASES = 100;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type ConfigFormat = "yaml" | "json";

export interface LoadedConfig {
  readonly format: ConfigFormat;
  readonly data: unknown;
}

export interface ConfigLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxAliases: number;
}

export const DEFAULT_CONFIG_LIMITS: ConfigLimits = Object.freeze({
  maxBytes: MAX_CONFIG_BYTES,
  maxDepth: MAX_CONFIG_DEPTH,
  maxNodes: MAX_CONFIG_NODES,
  maxAliases: MAX_YAML_ALIASES,
});

/** A configuration file could not be read, parsed or accepted. Maps to exit code 2. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(redactText(message));
    this.name = "ConfigError";
  }
}

/** Picks the parser from the extension; unknown extensions are sniffed from the first character. */
export function detectFormat(path: string, text: string): ConfigFormat {
  const ext = extname(path).toLowerCase();
  if (ext === ".json") return "json";
  if (ext === ".yaml" || ext === ".yml") return "yaml";
  const first = text.trimStart()[0];
  return first === "{" || first === "[" ? "json" : "yaml";
}

function pathLabel(path: readonly (string | number)[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((p) => (typeof p === "number" ? `[${p}]` : p))
    .join(".")
    .replace(/\.\[/g, "[");
}

/**
 * Rejects documents that are too deep or too large and keys that could
 * pollute prototypes (`__proto__`, `constructor`, `prototype`). Runs
 * iteratively so a deep document cannot overflow the call stack.
 */
export function checkTree(value: unknown, limits: ConfigLimits = DEFAULT_CONFIG_LIMITS): void {
  const stack: { value: unknown; path: (string | number)[] }[] = [{ value, path: [] }];
  let nodes = 0;
  while (stack.length > 0) {
    const { value: v, path } = stack.pop() as { value: unknown; path: (string | number)[] };
    nodes += 1;
    if (nodes > limits.maxNodes) {
      throw new ConfigError(`Configuration has more than ${limits.maxNodes} values.`);
    }
    if (path.length > limits.maxDepth) {
      throw new ConfigError(`Configuration is nested deeper than ${limits.maxDepth} levels at ${pathLabel(path)}.`);
    }
    if (v === null || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i -= 1) stack.push({ value: v[i], path: [...path, i] });
      continue;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      throw new ConfigError(`Unsupported value type at ${pathLabel(path)}.`);
    }
    for (const key of Object.keys(v)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new ConfigError(`Forbidden key "${key}" at ${pathLabel([...path, key])}.`);
      }
      stack.push({ value: (v as Record<string, unknown>)[key], path: [...path, key] });
    }
  }
}

function describeParseError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // First line only: parser messages can quote whole lines of the input.
  return (message.split("\n")[0] ?? message).slice(0, 300);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Could not parse JSON: ${describeParseError(error)}`);
  }
}

/**
 * Parses exactly one YAML document with the core schema. Unknown tags (such as
 * `!!js/function`) and every other parser warning are errors rather than
 * values, and the library's own logging is silenced so it cannot print parts
 * of the input to stderr.
 */
function parseYamlText(text: string, limits: ConfigLimits): unknown {
  const docs = parseAllDocuments(text, { uniqueKeys: true, merge: false, schema: "core", logLevel: "silent" });
  if (docs.length === 0) throw new ConfigError("Configuration is empty.");
  if (docs.length > 1) {
    // A later document would otherwise be silently ignored.
    throw new ConfigError(`Configuration must contain one YAML document; found ${docs.length}.`);
  }
  const doc = docs[0] as (typeof docs)[number];
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const kind = doc.errors.length > 0 ? "Could not parse YAML" : "Unsupported YAML";
    throw new ConfigError(`${kind}: ${problem.code} at line ${problem.linePos?.[0]?.line ?? "?"}`);
  }
  try {
    return doc.toJS({ maxAliasCount: limits.maxAliases });
  } catch (error) {
    throw new ConfigError(`Could not parse YAML: ${describeParseError(error)}`);
  }
}

/** Parses configuration text. Throws `ConfigError` for anything that is not an acceptable document. */
export function parseConfigText(
  text: string,
  format: ConfigFormat,
  limits: ConfigLimits = DEFAULT_CONFIG_LIMITS,
): unknown {
  if (Buffer.byteLength(text, "utf8") > limits.maxBytes) {
    throw new ConfigError(`Configuration is larger than ${limits.maxBytes} bytes.`);
  }
  const data = format === "json" ? parseJson(text) : parseYamlText(text, limits);
  if (data === null || data === undefined) throw new ConfigError("Configuration is empty.");
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new ConfigError("Configuration must be a mapping (object) at the top level.");
  }
  checkTree(data, limits);
  return data;
}

/** Reads and parses a YAML or JSON configuration file, checking its size before reading it. */
export function loadConfigFile(path: string, limits: ConfigLimits = DEFAULT_CONFIG_LIMITS): LoadedConfig {
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new ConfigError(`Not a file: ${path}`);
    size = stat.size;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Cannot read configuration file: ${path}`);
  }
  if (size > limits.maxBytes) {
    throw new ConfigError(`Configuration file is larger than ${limits.maxBytes} bytes (${size} bytes).`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch {
    throw new ConfigError(`Configuration file is not valid UTF-8 text: ${path}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const format = detectFormat(path, text);
  return { format, data: parseConfigText(text, format, limits) };
}
