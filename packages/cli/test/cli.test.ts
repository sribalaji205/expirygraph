import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ResourceInputSchema } from "@expirygraph/core";
import { describe, expect, it } from "vitest";
import { loadAnalyzer } from "../src/analyze.js";
import { loadMcpServer } from "../src/mcp.js";
import { VERSION } from "../src/version.js";
import { cli, NOW, NOW_MS, ROOT, tempDir, UNKNOWN_YAML, videoJson, withFile } from "./helpers.js";

const ESC = "\u001b[";

describe("global options", () => {
  it("prints the version, matching package.json", async () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
    for (const flag of ["--version", "-v"]) {
      const r = await cli([flag]);
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe(VERSION);
    }
  });

  it("prints help with every command and exits 0", async () => {
    const r = await cli(["--help"]);
    expect(r.code).toBe(0);
    for (const cmd of ["init", "check", "graph", "explain", "simulate", "mcp", "analyze"]) expect(r.out).toContain(cmd);
  });

  it("prints help when run without arguments", async () => {
    const r = await cli([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: expirygraph");
  });

  it("exits 2 for an unknown command or option", async () => {
    expect((await cli(["frobnicate"])).code).toBe(2);
    expect((await cli(["check", "x.yaml", "--bogus"])).code).toBe(2);
    expect((await cli(["check"])).code).toBe(2);
    expect((await cli(["check", "examples/signed-url-worker/unsafe.yaml", "--format", "xml"])).code).toBe(2);
  });
});

describe("init", () => {
  it("writes the example, refuses to overwrite it, and overwrites with --force", async () => {
    const dir = tempDir();
    const first = await cli(["init"], { cwd: dir });
    expect(first.code).toBe(0);
    expect(existsSync(join(dir, "expirygraph.yaml"))).toBe(true);

    const again = await cli(["init"], { cwd: dir });
    expect(again.code).toBe(2);
    expect(again.err).toContain("already exists");

    const forced = await cli(["init", "--force"], { cwd: dir });
    expect(forced.code).toBe(0);
  });

  it("writes to a chosen file, and that file reports the documented EG003 violation", async () => {
    const dir = tempDir();
    expect((await cli(["init", "custom.yml"], { cwd: dir })).code).toBe(0);
    const r = await cli(["check", "custom.yml", "--now", NOW, "--format", "json"], { cwd: dir });
    expect(r.code).toBe(1);
    const json = JSON.parse(r.out);
    expect(json.findings[0].ruleId).toBe("EG003");
    expect(json.findings[0].evidence.deficitMs).toBe(10 * 60_000);
  });
});

describe("check: exit codes", () => {
  const examples = readdirSync(join(ROOT, "examples")).filter((d) =>
    existsSync(join(ROOT, "examples", d, "safe.yaml")),
  );

  it("covers all four examples", () => {
    expect(examples.sort()).toEqual([
      "checkpoint-resume",
      "credential-expiration",
      "human-approval",
      "signed-url-worker",
    ]);
  });

  for (const dir of ["checkpoint-resume", "credential-expiration", "human-approval", "signed-url-worker"]) {
    it(`${dir}: unsafe exits 1, safe exits 0`, async () => {
      const unsafe = await cli(["check", `examples/${dir}/unsafe.yaml`, "--now", NOW]);
      expect(unsafe.code, unsafe.out + unsafe.err).toBe(1);
      expect(unsafe.out).toContain("VIOLATION");
      const safe = await cli(["check", `examples/${dir}/safe.yaml`, "--now", NOW]);
      expect(safe.code, safe.out + safe.err).toBe(0);
      expect(safe.out).toContain("VALID");
    });
  }

  it("reports the rule each unsafe example is about", async () => {
    const expected: Record<string, string> = {
      "signed-url-worker": "EG003",
      "credential-expiration": "EG005",
      "human-approval": "EG002",
      "checkpoint-resume": "EG009",
    };
    for (const [dir, rule] of Object.entries(expected)) {
      const r = await cli(["check", `examples/${dir}/unsafe.yaml`, "--now", NOW, "--format", "json"]);
      const json = JSON.parse(r.out);
      expect(json.findings.map((f: { ruleId: string }) => f.ruleId)).toContain(rule);
    }
  });

  it("exits 3 for UNKNOWN by default and with --fail-on-unknown, 0 with --no-fail-on-unknown", async () => {
    const dir = withFile("unknown.yaml", UNKNOWN_YAML);
    const def = await cli(["check", "unknown.yaml", "--now", NOW], { cwd: dir });
    expect(def.code).toBe(3);
    expect(def.out).toContain("UNKNOWN");
    expect((await cli(["check", "unknown.yaml", "--fail-on-unknown", "--now", NOW], { cwd: dir })).code).toBe(3);
    const lenient = await cli(["check", "unknown.yaml", "--no-fail-on-unknown", "--now", NOW], { cwd: dir });
    expect(lenient.code).toBe(0);
    expect(lenient.out).toContain("do not fail this run");
    const json = JSON.parse(
      (await cli(["check", "unknown.yaml", "--no-fail-on-unknown", "--format", "json", "--now", NOW], { cwd: dir }))
        .out,
    );
    expect(json).toMatchObject({ verdict: "UNKNOWN", exitCode: 0, failOnUnknown: false });
  });
});

describe("check: JSON report", () => {
  it("has a stable, versioned shape with the key numbers", async () => {
    const r = await cli(["check", "examples/signed-url-worker/unsafe.yaml", "--now", NOW, "--format", "json"]);
    expect(r.code).toBe(1);
    const json = JSON.parse(r.out);
    expect(json).toMatchObject({
      schemaVersion: 1,
      tool: { name: "expirygraph", version: VERSION },
      input: { file: "unsafe.yaml", format: "yaml", kind: "workflow" },
      verdict: "VIOLATION",
      exitCode: 1,
      failOnUnknown: true,
      workflowId: "video-processing",
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    });
    const f = json.findings[0];
    expect(f).toMatchObject({
      ruleId: "EG003",
      code: "DEPENDENCY_EXPIRES_EARLIER",
      verdict: "VIOLATION",
      resourceId: "input-video",
      operationId: "download",
      remediation: { action: "EXTEND_DEPENDENCY_LIFETIME" },
    });
    expect(f.evidence).toMatchObject({
      availableLifetimeMs: 30 * 60_000,
      requiredLifetimeMs: 40 * 60_000,
      deficitMs: 10 * 60_000,
    });
    expect(json.timeline.map((t: { id: string }) => t.id)).toEqual(["queue-wait", "preprocess", "download"]);
  });

  it("never includes a directory path, only the file name", async () => {
    const r = await cli([
      "check",
      join(ROOT, "examples/signed-url-worker/safe.yaml"),
      "--format",
      "json",
      "--now",
      NOW,
    ]);
    expect(JSON.parse(r.out).input.file).toBe("safe.yaml");
    expect(r.out).not.toContain(ROOT);
  });
});

describe("check: configuration formats", () => {
  it("reads JSON files", async () => {
    const dir = withFile("video.json", videoJson("1h"));
    const r = await cli(["check", "video.json", "--format", "json", "--now", NOW], { cwd: dir });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).input.format).toBe("json");
  });

  it("sniffs JSON and YAML when the extension is unknown", async () => {
    const jsonDir = withFile("video.conf", videoJson());
    expect(
      JSON.parse((await cli(["check", "video.conf", "--format", "json", "--now", NOW], { cwd: jsonDir })).out).input
        .format,
    ).toBe("json");
    const yamlDir = withFile("unknown.conf", UNKNOWN_YAML);
    expect(
      JSON.parse((await cli(["check", "unknown.conf", "--format", "json", "--now", NOW], { cwd: yamlDir })).out).input
        .format,
    ).toBe("yaml");
  });

  it("gives the same verdict for the YAML and JSON forms of the same workflow", async () => {
    const yaml = await cli(["check", "examples/signed-url-worker/unsafe.yaml", "--format", "json", "--now", NOW]);
    const dir = withFile("video.json", videoJson());
    const json = await cli(["check", "video.json", "--format", "json", "--now", NOW], { cwd: dir });
    expect(JSON.parse(json.out).findings[0].evidence.deficitMs).toBe(
      JSON.parse(yaml.out).findings[0].evidence.deficitMs,
    );
  });
});

describe("check: invalid input exits 2", () => {
  it("missing file", async () => {
    const r = await cli(["check", "does-not-exist.yaml"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Cannot read configuration file");
  });

  it("malformed YAML and JSON", async () => {
    const y = withFile("bad.yaml", "workflow: [unclosed\n  - x: :\n");
    const yr = await cli(["check", "bad.yaml"], { cwd: y });
    expect(yr.code).toBe(2);
    expect(yr.err).toContain("Could not parse YAML");
    const j = withFile("bad.json", '{"workflow": ');
    const jr = await cli(["check", "bad.json"], { cwd: j });
    expect(jr.code).toBe(2);
    expect(jr.err).toContain("Could not parse JSON");
  });

  it("a misspelled field, with the path to it", async () => {
    const dir = withFile("typo.json", videoJson().replace('"maxDuration":"15m"', '"maxDuraton":"15m"'));
    const r = await cli(["check", "typo.json"], { cwd: dir });
    expect(r.code).toBe(2);
    expect(r.err).toContain("workflow.operations.1");
    expect(r.err).toContain("maxDuraton");
  });

  it("an empty file, a top-level list and a scalar", async () => {
    for (const [name, content] of [
      ["empty.yaml", ""],
      ["list.yaml", "- a\n- b\n"],
      ["scalar.json", "42"],
    ] as const) {
      const r = await cli(["check", name], { cwd: withFile(name, content) });
      expect(r.code, name).toBe(2);
    }
  });

  it("__proto__, constructor and prototype keys in JSON and YAML", async () => {
    const cases: [string, string][] = [
      ["proto.json", '{"__proto__": {"polluted": true}, "workflow": {"id": "w", "operations": []}}'],
      ["ctor.json", '{"workflow": {"id": "w", "operations": [], "constructor": {"x": 1}}}'],
      ["proto.yaml", "__proto__:\n  polluted: true\nworkflow:\n  id: w\n  operations: []\n"],
      ["prototype.yaml", "workflow:\n  id: w\n  operations: []\n  prototype: 1\n"],
    ];
    for (const [name, content] of cases) {
      const r = await cli(["check", name], { cwd: withFile(name, content) });
      expect(r.code, `${name}: ${r.err}`).toBe(2);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }
  });

  it("a YAML alias bomb", async () => {
    const levels = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]'];
    for (let i = 1; i < 9; i += 1) {
      const prev = String.fromCharCode(96 + i);
      const cur = String.fromCharCode(97 + i);
      levels.push(`${cur}: &${cur} [${Array(10).fill(`*${prev}`).join(",")}]`);
    }
    const r = await cli(["check", "bomb.yaml"], { cwd: withFile("bomb.yaml", `${levels.join("\n")}\n`) });
    expect(r.code).toBe(2);
    expect(r.err.length).toBeLessThan(2_000);
  });

  it("a file over 1 MiB, before parsing it", async () => {
    const big = `# ${"x".repeat(1024 * 1024)}\n${UNKNOWN_YAML}`;
    const r = await cli(["check", "big.yaml"], { cwd: withFile("big.yaml", big) });
    expect(r.code).toBe(2);
    expect(r.err).toContain("larger than");
  });

  it("nesting deeper than 64 levels", async () => {
    const deep = `{"workflow": {"id": "w", "operations": []}, "x": ${"[".repeat(100)}${"]".repeat(100)}}`;
    const r = await cli(["check", "deep.json"], { cwd: withFile("deep.json", deep) });
    expect(r.code).toBe(2);
    expect(r.err).toContain("nested deeper than 64");
  });

  it("an invalid --now", async () => {
    const r = await cli(["check", "examples/signed-url-worker/safe.yaml", "--now", "yesterday"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--now");
  });

  it("never echoes a secret-looking value from the configuration", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const signed = "https://bucket.s3.amazonaws.com/v.mp4?X-Amz-Signature=abcdef0123456789";
    const yaml = UNKNOWN_YAML.replace("type: temp-file", `type: temp-file\n    ttl: "${jwt}"`);
    const r = await cli(["check", "secret.yaml"], { cwd: withFile("secret.yaml", yaml) });
    expect(r.code).toBe(2);
    expect(r.err).not.toContain(jwt);

    // A short value that reaches the duration parser, whose error quotes it.
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const keyYaml = UNKNOWN_YAML.replace("type: temp-file", `type: temp-file\n    ttl: "${awsKey}"`);
    const rk = await cli(["check", "key.yaml"], { cwd: withFile("key.yaml", keyYaml) });
    expect(rk.code).toBe(2);
    expect(rk.err).toContain("resources.report-file.ttl");
    expect(rk.err).not.toContain(awsKey);
    expect(rk.err).toContain("[REDACTED]");

    const bad = `${UNKNOWN_YAML}\n  extra: "${signed}"\n`;
    const r2 = await cli(["check", "secret2.yaml"], { cwd: withFile("secret2.yaml", bad) });
    expect(r2.code).toBe(2);
    expect(r2.err + r2.out).not.toContain("abcdef0123456789");
  });

  it("checkpoint files reject unknown top-level keys", async () => {
    const r = await cli(["check", "cp.yaml"], {
      cwd: withFile("cp.yaml", "checkpoint:\n  id: c\n  resources: []\nworkflow:\n  id: w\n  operations: []\n"),
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain("workflow");
  });
});

describe("colour and determinism", () => {
  const file = "examples/signed-url-worker/unsafe.yaml";

  it("uses colour only on a terminal without NO_COLOR or --no-color", async () => {
    expect((await cli(["check", file, "--now", NOW], { isTTY: true })).out).toContain(ESC);
    expect((await cli(["check", file, "--now", NOW], { isTTY: false })).out).not.toContain(ESC);
    expect((await cli(["check", file, "--now", NOW], { isTTY: true, env: { NO_COLOR: "1" } })).out).not.toContain(ESC);
    expect((await cli(["--no-color", "check", file, "--now", NOW], { isTTY: true })).out).not.toContain(ESC);
    expect((await cli(["check", file, "--now", NOW], { isTTY: true, env: { TERM: "dumb" } })).out).not.toContain(ESC);
    // NO_COLOR set to an empty string does not disable colour (no-color.org).
    expect((await cli(["check", file, "--now", NOW], { isTTY: true, env: { NO_COLOR: "" } })).out).toContain(ESC);
  });

  it("gives identical output for the same --now", async () => {
    const a = await cli(["check", file, "--now", NOW, "--format", "json"]);
    const b = await cli(["check", file, "--now", NOW, "--format", "json"]);
    expect(a.out).toBe(b.out);
    expect(JSON.parse(a.out).evaluatedAt).toBe("2026-01-01T00:00:00.000Z");
    const later = await cli(["check", file, "--now", "2026-06-01T12:00:00Z", "--format", "json"]);
    expect(JSON.parse(later.out).evaluatedAt).toBe("2026-06-01T12:00:00.000Z");
  });
});

describe("graph", () => {
  it("prints a Mermaid flowchart with relations, semantics and the violation highlighted", async () => {
    const r = await cli(["graph", "examples/signed-url-worker/unsafe.yaml", "--format", "mermaid", "--now", NOW]);
    expect(r.code).toBe(0);
    expect(r.out.startsWith("flowchart LR\n")).toBe(true);
    expect(r.out).toContain("|BOUNDED_BY|");
    expect(r.out).toContain("|START_ONLY|");
    expect(r.out).toMatch(/class [ro0-9,]+ violation/);
    expect(r.out).toContain("o1 --> o2");
  });

  it("escapes labels and shows undefined references", async () => {
    const yaml = `workflow:
  id: w
  operations:
    - id: a
      maxDuration: 1m
      requiredResources: [ghost]
resources:
  - id: r
    type: 'say "hi" <b>'
    ttl: 1h
`;
    const r = await cli(["graph", "g.yaml", "--now", NOW], { cwd: withFile("g.yaml", yaml) });
    expect(r.code).toBe(0);
    expect(r.out).toContain("say #quot;hi#quot; #lt;b#gt;");
    expect(r.out).toContain("ghost<br/>(not defined)");
  });

  it("refuses checkpoint files", async () => {
    const r = await cli(["graph", "examples/checkpoint-resume/unsafe.yaml"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("checkpoint");
  });
});

describe("explain", () => {
  it("describes a rule by id or code", async () => {
    const byId = await cli(["explain", "EG003"]);
    expect(byId.code).toBe(0);
    expect(byId.out).toContain("DEPENDENCY_EXPIRES_EARLIER");
    const byCode = await cli(["explain", "dependency_expires_earlier"]);
    expect(byCode.out).toBe(byId.out);
  });

  it("lists every rule without an argument, as text and JSON", async () => {
    const text = await cli(["explain"]);
    expect(text.out.trim().split("\n")).toHaveLength(10);
    const json = JSON.parse((await cli(["explain", "--format", "json"])).out);
    expect(json.rules.map((r: { id: string }) => r.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `EG${String(i + 1).padStart(3, "0")}`),
    );
    expect(JSON.parse((await cli(["explain", "EG009", "--format", "json"])).out).rule.code).toBe(
      "STALE_CHECKPOINT_RESOURCE",
    );
  });

  it("exits 2 for an unknown rule", async () => {
    const r = await cli(["explain", "EG999"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("EG001");
  });
});

describe("simulate", () => {
  it("shows operation windows, resource expiries and where requirements land", async () => {
    const r = await cli(["simulate", "examples/signed-url-worker/unsafe.yaml", "--now", NOW]);
    expect(r.code).toBe(0);
    const download = r.out.split("\n").find((l) => l.trimStart().startsWith("download "));
    expect(download).toContain("+40m");
    expect(r.out).toMatch(/input-video\s+known\s+\+1h\s+\+30m\s+signing-credential/);
    expect(r.out).toMatch(/download\s+input-video\s+START_ONLY\s+\+40m\s+\+30m/);
  });

  it("emits JSON with requirement status", async () => {
    const r = await cli(["simulate", "examples/signed-url-worker/unsafe.yaml", "--now", NOW, "--format", "json"]);
    const json = JSON.parse(r.out);
    expect(json).toMatchObject({ schemaVersion: 1, kind: "simulation", workflowId: "video-processing" });
    expect(json.requirements[0]).toMatchObject({
      operationId: "download",
      resourceId: "input-video",
      neededUntil: "2026-01-01T00:40:00.000Z",
      expiresAt: "2026-01-01T00:30:00.000Z",
    });
    expect(json.requirements[0].status).not.toBe("ok");
  });

  it("works for checkpoint files (timeline only)", async () => {
    const r = await cli(["simulate", "examples/checkpoint-resume/unsafe.yaml", "--format", "json"]);
    expect(r.code).toBe(0);
    const json = JSON.parse(r.out);
    expect(json.workflowStartAt).toBe("2026-01-01T03:00:00.000Z");
    expect(json.requirements).toEqual([]);
  });
});

describe("mcp", () => {
  it("starts the MCP server and passes --now through", async () => {
    const calls: { now?: number }[] = [];
    const r = await cli(["mcp", "--now", NOW], {
      startMcp: async (o) => {
        calls.push(o);
      },
    });
    expect(r.code).toBe(0);
    expect(calls).toEqual([{ now: NOW_MS }]);
    expect(r.out).toBe("");
  });

  it("exits 2 with an install hint when the server package is not available", async () => {
    const r = await cli(["mcp"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("@expirygraph/mcp-server");
  });

  it("rejects an invalid --now with exit 2", async () => {
    const r = await cli(["mcp", "--now", "soon"], { startMcp: async () => {} });
    expect(r.code).toBe(2);
  });

  it("loads the server package lazily", async () => {
    const mod = await loadMcpServer();
    expect(typeof mod.serveStdio).toBe("function");
    expect(typeof mod.createExpiryGraphServer).toBe("function");
  });
});

describe("analyze", () => {
  const FIXTURES = "packages/analyzer-typescript/fixtures";

  it("prints facts, limitations and the scope as text", async () => {
    const r = await cli(["analyze", FIXTURES], { loadAnalyzer });
    expect(r.code).toBe(0);
    expect(r.out).toContain("5 file(s) scanned");
    expect(r.out).toMatch(/presign-worker\.ts:11:\d+\s+aws-s3-presign/);
    expect(r.out).toContain("Not analysable (UNKNOWN)");
    expect(r.out).toContain("only the listed call shapes");
    expect(r.out).not.toContain("\u001b[");
  });

  it("emits a JSON report whose resources pass the core schema", async () => {
    const r = await cli(["analyze", FIXTURES, "--format", "json"], { loadAnalyzer });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    expect(report.schemaVersion).toBe(1);
    expect(report.facts.length).toBeGreaterThan(10);
    expect(report.facts[0].file).toMatch(/^packages\/analyzer-typescript\/fixtures\//);
    for (const res of report.config.resources) expect(() => ResourceInputSchema.parse(res)).not.toThrow();
  });

  it("emits YAML", async () => {
    const r = await cli(["analyze", `${FIXTURES}/cache.ts`, "--format", "yaml"], { loadAnalyzer });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^schemaVersion: 1/);
    expect(r.out).toContain("redis:report:latest");
  });

  it("writes --out and refuses to overwrite without --force", async () => {
    const dir = tempDir();
    const out = join(dir, "facts.json");
    const first = await cli(["analyze", FIXTURES, "--format", "json", "--out", out], { loadAnalyzer });
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^Wrote .*facts\.json: \d+ fact\(s\)/);
    expect(JSON.parse(readFileSync(out, "utf8")).schemaVersion).toBe(1);
    const again = await cli(["analyze", FIXTURES, "--out", out], { loadAnalyzer });
    expect(again.code).toBe(2);
    expect(again.err).toContain("already exists");
    const forced = await cli(["analyze", FIXTURES, "--out", out, "--force"], { loadAnalyzer });
    expect(forced.code).toBe(0);
  });

  it("reports a missing path as skipped, not as a crash", async () => {
    const r = await cli(["analyze", "no-such-dir", "--format", "json"], { loadAnalyzer });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).filesSkipped).toEqual([{ file: "no-such-dir", reason: "not found or not readable" }]);
  });

  it("exits 2 with an install hint when the analyzer package is not available", async () => {
    const r = await cli(["analyze", FIXTURES]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("@expirygraph/analyzer-typescript");
  });

  it("rejects an unknown --format", async () => {
    expect((await cli(["analyze", FIXTURES, "--format", "xml"], { loadAnalyzer })).code).toBe(2);
  });
});
