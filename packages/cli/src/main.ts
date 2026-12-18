import { writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  ExpiryGraphError,
  findRule,
  InputValidationError,
  LimitExceededError,
  parseTimestamp,
  RULE_CATALOG,
  redactText,
} from "@expirygraph/core";
import { Command, CommanderError, Option } from "commander";
import {
  type AnalyzerModule,
  AnalyzerUnavailableError,
  analyzeJson,
  analyzeText,
  analyzeYaml,
  loadAnalyzer,
} from "./analyze.js";
import { ConfigError, loadConfigFile } from "./config.js";
import { analyzeWorkflowDocument, type ConfigDocument, classifyDocument, evaluateDocument } from "./evaluate.js";
import { mermaidGraph } from "./graph.js";
import { McpUnavailableError, startMcpServer } from "./mcp.js";
import { EXIT, exitCodeFor, jsonReport, textReport } from "./report.js";
import { buildSimulation, simulationJson, simulationText } from "./simulate.js";
import { colorEnabled, createStyle, type Style, table } from "./style.js";
import { INIT_TEMPLATE } from "./template.js";
import { VERSION } from "./version.js";

/** Everything the CLI touches outside its own code, so tests can run it in-process. */
export interface CliIO {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** True when stdout is an interactive terminal (colour is allowed). */
  readonly isTTY: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  /** Current time in epoch milliseconds, used when --now is not given. */
  readonly now: () => number;
  /** Starts the MCP server over stdio (`expirygraph mcp`); absent when it is not available. */
  readonly startMcp?: (options: { readonly now?: number }) => Promise<void>;
  /** Loads the source analyzer (`expirygraph analyze`); absent when it is not available. */
  readonly loadAnalyzer?: () => Promise<AnalyzerModule>;
}

export function processIO(): CliIO {
  return {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
    isTTY: process.stdout.isTTY === true,
    env: process.env,
    cwd: process.cwd(),
    now: () => Date.now(),
    startMcp: startMcpServer,
    loadAnalyzer,
  };
}

interface Loaded {
  readonly file: string;
  readonly format: "yaml" | "json";
  readonly doc: ConfigDocument;
  readonly now: number;
}

function resolveNow(io: CliIO, now: string | undefined): number {
  if (now === undefined) return io.now();
  try {
    return parseTimestamp(now);
  } catch {
    throw new InputValidationError(`--now: invalid timestamp "${now}" (use ISO-8601, e.g. 2026-01-01T00:00:00Z)`);
  }
}

function load(io: CliIO, file: string, now: string | undefined): Loaded {
  const nowMs = resolveNow(io, now);
  const { format, data } = loadConfigFile(resolve(io.cwd, file));
  return { file: basename(file), format, doc: classifyDocument(data), now: nowMs };
}

/** Prints an error and returns exit code 2. Values that look like secrets are redacted. */
function reportError(io: CliIO, style: Style, error: unknown): number {
  const prefix = style.red("error:");
  if (error instanceof InputValidationError) {
    io.stderr(`${prefix} invalid configuration\n`);
    const issues = error.issues.length > 0 ? error.issues : [error.message];
    for (const issue of issues.slice(0, 20)) io.stderr(`  - ${redactText(issue)}\n`);
    if (issues.length > 20) io.stderr(`  … and ${issues.length - 20} more\n`);
  } else if (error instanceof LimitExceededError || error instanceof ConfigError || error instanceof ExpiryGraphError) {
    io.stderr(`${prefix} ${redactText(error.message)}\n`);
  } else {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${prefix} unexpected failure: ${redactText(message)}\n`);
  }
  return EXIT.ERROR;
}

function buildProgram(io: CliIO, setCode: (code: number) => void, styleRef: { style: Style }): Command {
  const program = new Command();
  const styleFor = (opts: { color?: boolean }): Style => {
    styleRef.style = createStyle(colorEnabled({ isTTY: io.isTTY, env: io.env, flag: opts.color !== false }));
    return styleRef.style;
  };
  const guard = (fn: () => number) => {
    try {
      setCode(fn());
    } catch (error) {
      setCode(reportError(io, styleRef.style, error));
    }
  };

  program
    .name("expirygraph")
    .description("Find operations that may need a resource after it has expired.")
    .version(VERSION, "-v, --version", "print the version")
    .option("--no-color", "disable coloured output (NO_COLOR is also honoured)")
    .showHelpAfterError("(run expirygraph --help for usage)")
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.stdout(s),
      writeErr: (s) => io.stderr(s),
    });
  const globals = () => program.opts<{ color?: boolean }>();

  program
    .command("init")
    .description("write an example configuration file")
    .argument("[file]", "file to create", "expirygraph.yaml")
    .option("-f, --force", "overwrite the file if it exists")
    .action((file: string, opts: { force?: boolean }) =>
      guard(() => {
        styleFor(globals());
        const target = resolve(io.cwd, file);
        try {
          writeFileSync(target, INIT_TEMPLATE, { flag: opts.force ? "w" : "wx", encoding: "utf8" });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new ConfigError(`${file} already exists; use --force to overwrite it.`);
          }
          throw new ConfigError(`Cannot write ${file}.`);
        }
        io.stdout(`Created ${file}. Next: expirygraph check ${file}\n`);
        return EXIT.PASS;
      }),
    );

  program
    .command("check")
    .description("validate a workflow or checkpoint configuration")
    .argument("<file>", "YAML or JSON configuration")
    .addOption(new Option("--format <format>", "output format").choices(["text", "json"]).default("text"))
    .option("--fail-on-unknown", "exit 3 when the result is UNKNOWN (default)")
    .option("--no-fail-on-unknown", "exit 0 when the result is UNKNOWN")
    .option("--now <timestamp>", "evaluate at this ISO-8601 instant instead of the current time")
    .action((file: string, opts: { format: "text" | "json"; failOnUnknown?: boolean; now?: string }) =>
      guard(() => {
        const style = styleFor(globals());
        const loaded = load(io, file, opts.now);
        const report = evaluateDocument(loaded.doc, loaded.now);
        const failOnUnknown = opts.failOnUnknown !== false;
        const ctx = { file: loaded.file, format: loaded.format, kind: loaded.doc.kind, failOnUnknown };
        io.stdout(
          opts.format === "json"
            ? `${JSON.stringify(jsonReport(report, ctx), null, 2)}\n`
            : textReport(report, ctx, style),
        );
        return exitCodeFor(report.verdict, failOnUnknown);
      }),
    );

  program
    .command("graph")
    .description("print the workflow's resource and operation graph")
    .argument("<file>", "YAML or JSON workflow configuration")
    .addOption(new Option("--format <format>", "output format").choices(["mermaid"]).default("mermaid"))
    .option("--now <timestamp>", "evaluate at this ISO-8601 instant instead of the current time")
    .action((file: string, opts: { now?: string }) =>
      guard(() => {
        styleFor(globals());
        const loaded = load(io, file, opts.now);
        if (loaded.doc.kind !== "workflow") {
          throw new ConfigError("graph supports workflow files; for a checkpoint file use check or simulate.");
        }
        const { model } = analyzeWorkflowDocument(loaded.doc, loaded.now);
        io.stdout(mermaidGraph(model, evaluateDocument(loaded.doc, loaded.now)));
        return EXIT.PASS;
      }),
    );

  program
    .command("explain")
    .description("describe a validation rule, e.g. EG003 or DEPENDENCY_EXPIRES_EARLIER")
    .argument("[rule]", "rule id or code; omit to list every rule")
    .addOption(new Option("--format <format>", "output format").choices(["text", "json"]).default("text"))
    .action((rule: string | undefined, opts: { format: "text" | "json" }) =>
      guard(() => {
        const style = styleFor(globals());
        if (rule === undefined) {
          if (opts.format === "json") {
            io.stdout(`${JSON.stringify({ schemaVersion: 1, rules: RULE_CATALOG }, null, 2)}\n`);
          } else {
            const rows = table(
              RULE_CATALOG.map((r) => [r.id, r.code, r.title]),
              "",
            );
            io.stdout(`${rows.join("\n")}\n`);
          }
          return EXIT.PASS;
        }
        const info = findRule(rule);
        if (!info) {
          throw new ConfigError(
            `Unknown rule "${rule.slice(0, 64)}". Known rules: ${RULE_CATALOG.map((r) => r.id).join(", ")}.`,
          );
        }
        if (opts.format === "json") {
          io.stdout(`${JSON.stringify({ schemaVersion: 1, rule: info }, null, 2)}\n`);
        } else {
          io.stdout(`${style.bold(`${info.id} ${info.code}`)}\n${info.title}\n\n${info.description}\n`);
        }
        return EXIT.PASS;
      }),
    );

  program
    .command("simulate")
    .description("show the modelled timeline: operation windows, resource expiries and requirements")
    .argument("<file>", "YAML or JSON configuration")
    .addOption(new Option("--format <format>", "output format").choices(["text", "json"]).default("text"))
    .option("--now <timestamp>", "evaluate at this ISO-8601 instant instead of the current time")
    .action((file: string, opts: { format: "text" | "json"; now?: string }) =>
      guard(() => {
        const style = styleFor(globals());
        const loaded = load(io, file, opts.now);
        const report = evaluateDocument(loaded.doc, loaded.now);
        const analyzed = loaded.doc.kind === "workflow" ? analyzeWorkflowDocument(loaded.doc, loaded.now) : undefined;
        const sim = buildSimulation(report, analyzed);
        io.stdout(
          opts.format === "json" ? `${JSON.stringify(simulationJson(sim), null, 2)}\n` : simulationText(sim, style),
        );
        return EXIT.PASS;
      }),
    );

  program
    .command("mcp")
    .description("serve the MCP tools over stdio for AI agents (needs @expirygraph/mcp-server)")
    .option("--now <timestamp>", "pin the server clock to this ISO-8601 instant (tests, reproducible examples)")
    .action(async (opts: { now?: string }) => {
      styleFor(globals());
      try {
        const now = opts.now !== undefined ? resolveNow(io, opts.now) : undefined;
        if (!io.startMcp) throw new McpUnavailableError();
        await io.startMcp(now !== undefined ? { now } : {});
        setCode(EXIT.PASS);
      } catch (error) {
        if (error instanceof McpUnavailableError) {
          io.stderr(
            "The MCP server is in the @expirygraph/mcp-server package. Install it next to the CLI, or run expirygraph-mcp.\n",
          );
          setCode(EXIT.ERROR);
          return;
        }
        setCode(reportError(io, styleRef.style, error));
      }
    });

  program
    .command("analyze")
    .description(
      "extract resource lifetimes from TypeScript/JavaScript sources (needs @expirygraph/analyzer-typescript)",
    )
    .argument("<paths...>", "files or directories to analyse")
    .addOption(new Option("--format <format>", "output format").choices(["text", "json", "yaml"]).default("text"))
    .option("--out <file>", "write the output to this file instead of stdout")
    .option("-f, --force", "overwrite the --out file if it exists")
    .action(async (paths: string[], opts: { format: "text" | "json" | "yaml"; out?: string; force?: boolean }) => {
      const style = styleFor(globals());
      try {
        if (!io.loadAnalyzer) throw new AnalyzerUnavailableError();
        const analyzer = await io.loadAnalyzer();
        const report = analyzer.analyzePaths(paths, { root: io.cwd });
        const text =
          opts.format === "json"
            ? analyzeJson(report)
            : opts.format === "yaml"
              ? analyzeYaml(report)
              : analyzeText(report, opts.out ? createStyle(false) : style);
        if (opts.out) {
          try {
            writeFileSync(resolve(io.cwd, opts.out), text, { flag: opts.force ? "w" : "wx", encoding: "utf8" });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") {
              throw new ConfigError(`${opts.out} already exists; use --force to overwrite it.`);
            }
            throw new ConfigError(`Cannot write ${opts.out}.`);
          }
          io.stdout(
            `Wrote ${opts.out}: ${report.facts.length} fact(s), ${report.limitations.length} not analysable (UNKNOWN).\n`,
          );
        } else {
          io.stdout(text);
        }
        setCode(EXIT.PASS);
      } catch (error) {
        if (error instanceof AnalyzerUnavailableError) {
          io.stderr(
            "The source analyzer is in the @expirygraph/analyzer-typescript package. Install it next to the CLI.\n",
          );
          setCode(EXIT.ERROR);
          return;
        }
        setCode(reportError(io, styleRef.style, error));
      }
    });

  return program;
}

/** Runs the CLI with `args` (without the node and script names) and returns the exit code. */
export async function main(args: readonly string[], io: CliIO = processIO()): Promise<number> {
  let code: number = EXIT.PASS;
  const styleRef = { style: createStyle(false) };
  const program = buildProgram(
    io,
    (c) => {
      code = c;
    },
    styleRef,
  );
  if (args.length === 0) {
    io.stdout(program.helpInformation());
    return EXIT.PASS;
  }
  try {
    await program.parseAsync([...args], { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? EXIT.PASS : EXIT.ERROR;
    }
    return reportError(io, styleRef.style, error);
  }
  return code;
}
