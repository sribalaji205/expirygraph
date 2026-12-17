import { describe, expect, it } from "vitest";
import { ConfigError, checkTree, DEFAULT_CONFIG_LIMITS, detectFormat, parseConfigText } from "../src/config.js";
import { classifyDocument } from "../src/evaluate.js";
import { colorEnabled, offsetFrom, table } from "../src/style.js";

describe("detectFormat", () => {
  it("uses the extension first, then the first character", () => {
    expect(detectFormat("a.json", "x: 1")).toBe("json");
    expect(detectFormat("a.YAML", "{}")).toBe("yaml");
    expect(detectFormat("a.yml", "{}")).toBe("yaml");
    expect(detectFormat("a.cfg", '  {"a":1}')).toBe("json");
    expect(detectFormat("a", "[1]")).toBe("json");
    expect(detectFormat("a", "a: 1")).toBe("yaml");
  });
});

describe("parseConfigText", () => {
  it("parses YAML and JSON mappings", () => {
    expect(parseConfigText("a: 1\n", "yaml")).toEqual({ a: 1 });
    expect(parseConfigText('{"a": 1}', "json")).toEqual({ a: 1 });
  });

  it("rejects duplicate YAML keys and multiple documents", () => {
    expect(() => parseConfigText("a: 1\na: 2\n", "yaml")).toThrow(ConfigError);
    expect(() => parseConfigText("a: 1\n---\nb: 2\n", "yaml")).toThrow(ConfigError);
  });

  it("rejects unknown YAML tags instead of resolving them", () => {
    expect(() => parseConfigText('a: !!js/function "function () { return 1 }"\n', "yaml")).toThrow(
      /Unsupported YAML: TAG_RESOLVE_FAILED/,
    );
    expect(() => parseConfigText("a: !custom 1\n", "yaml")).toThrow(ConfigError);
  });

  it("stops YAML alias expansion at the alias limit", () => {
    const doc = "a: &a [1, 1]\nb: [*a, *a, *a, *a]\n";
    expect(() => parseConfigText(doc, "yaml", { ...DEFAULT_CONFIG_LIMITS, maxAliases: 2 })).toThrow(ConfigError);
    expect(parseConfigText(doc, "yaml")).toEqual({
      a: [1, 1],
      b: [
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ],
    });
  });

  it("enforces the byte limit", () => {
    expect(() => parseConfigText("a: 1\n", "yaml", { ...DEFAULT_CONFIG_LIMITS, maxBytes: 3 })).toThrow(/larger than 3/);
  });
});

describe("checkTree", () => {
  it("counts values and depth without recursion", () => {
    const deep: unknown[] = [];
    let cur = deep;
    for (let i = 0; i < 10_000; i += 1) {
      const next: unknown[] = [];
      cur.push(next);
      cur = next;
    }
    expect(() => checkTree(deep)).toThrow(/nested deeper/);
    expect(() => checkTree(Array(300_000).fill(1))).toThrow(/more than/);
    expect(() => checkTree({ a: [1, { b: "c" }] })).not.toThrow();
  });

  it("names the path to a forbidden key", () => {
    const value = JSON.parse('{"workflow": {"operations": [{"__proto__": 1}]}}');
    expect(() => checkTree(value)).toThrow('Forbidden key "__proto__" at workflow.operations[0].__proto__');
  });

  it("rejects objects that are not plain", () => {
    expect(() => checkTree({ d: new Date(0) })).toThrow(/Unsupported value type at d/);
  });
});

describe("classifyDocument", () => {
  it("treats a document with a checkpoint key as a checkpoint file", () => {
    expect(classifyDocument({ workflow: {} }).kind).toBe("workflow");
    expect(classifyDocument({ checkpoint: {}, resumeAt: "2026-01-01T00:00:00Z" }).kind).toBe("checkpoint");
    expect(() => classifyDocument({ checkpoint: {}, version: 2 })).toThrow(/version/);
    expect(() => classifyDocument({ checkpoint: {}, resumeAt: true })).toThrow(/resumeAt/);
  });
});

describe("style helpers", () => {
  it("formats offsets from the workflow start", () => {
    const start = Date.parse("2026-01-01T00:00:00Z");
    expect(offsetFrom(start, "2026-01-01T00:40:00.000Z")).toBe("+40m");
    expect(offsetFrom(start, start - 7_200_000)).toBe("-2h");
    expect(offsetFrom(start, null)).toBe("-");
    expect(offsetFrom(start, Number.POSITIVE_INFINITY)).toBe("unbounded");
  });

  it("aligns tables and redacts every cell", () => {
    const rows = table([
      ["a", "bb"],
      ["ccc", "https://x.example/v?X-Amz-Signature=deadbeef"],
    ]);
    expect(rows[0]).toBe("  a    bb");
    expect(rows[1]).not.toContain("deadbeef");
  });

  it("decides colour from TTY, NO_COLOR, TERM and the flag", () => {
    expect(colorEnabled({ isTTY: true, env: {}, flag: true })).toBe(true);
    expect(colorEnabled({ isTTY: false, env: {}, flag: true })).toBe(false);
    expect(colorEnabled({ isTTY: true, env: { NO_COLOR: "0" }, flag: true })).toBe(false);
    expect(colorEnabled({ isTTY: true, env: {}, flag: false })).toBe(false);
  });
});
