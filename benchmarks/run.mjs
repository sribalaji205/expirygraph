// Benchmarks core validateWorkflow and SDK validation (uncached and cached) on
// generated models with 100, 1,000 and 10,000 resources. Run after
// `bun run build`:  node benchmarks/run.mjs [--json]
import { cpus, freemem, platform, release, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { fixedClock, ManualClock, validateWorkflow } from "../packages/core/dist/index.js";
import { ExpiryGraph } from "../packages/sdk/dist/index.js";
import { generateModel, START } from "./generate.mjs";

const SIZES = [
  { n: 100, runs: 30 },
  { n: 1_000, runs: 20 },
  { n: 10_000, runs: 10 },
];
const WARMUP = 2;

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return {
    runs: s.length,
    medianMs: round(q(0.5)),
    p95Ms: round(q(0.95)),
    minMs: round(s[0]),
    maxMs: round(s[s.length - 1]),
  };
}
const round = (x) => Math.round(x * 100) / 100;

function time(fn) {
  const t0 = performance.now();
  const value = fn();
  return { ms: performance.now() - t0, value };
}

function sdkGraph(model) {
  const graph = new ExpiryGraph({ clock: new ManualClock(START) });
  for (const r of model.resources) graph.registerResource(r);
  return graph;
}

const results = [];
let peakHeap = 0;
for (const { n, runs } of SIZES) {
  const model = generateModel(n);
  const ops = model.workflow.operations.length;
  const core = [];
  const register = [];
  const uncached = [];
  const cached = [];
  let verdict = "";
  let findings = 0;
  for (let i = 0; i < WARMUP + runs; i += 1) {
    const c = time(() => validateWorkflow(model, { clock: fixedClock(START) }));
    const reg = time(() => sdkGraph(model));
    const graph = reg.value;
    const first = time(() => graph.validateWorkflow(model.workflow));
    const second = time(() => graph.validateWorkflow(model.workflow));
    if (!second.value.cached) throw new Error("second SDK validation was expected to be served from the cache");
    if (first.value.cached) throw new Error("first SDK validation was expected to be uncached");
    if (c.value.verdict !== first.value.report.verdict) throw new Error("core and SDK verdicts differ");
    verdict = c.value.verdict;
    findings = c.value.findings.length;
    if (i >= WARMUP) {
      core.push(c.ms);
      register.push(reg.ms);
      uncached.push(first.ms);
      cached.push(second.ms);
    }
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  results.push({
    resources: n,
    operations: ops,
    verdict,
    findings,
    coreValidateWorkflow: stats(core),
    sdkRegisterAll: stats(register),
    sdkValidateUncached: stats(uncached),
    sdkValidateCached: stats(cached),
  });
}

const cpu = cpus();
const environment = {
  node: process.version,
  platform: `${platform()} ${release()} ${process.arch}`,
  cpuModel: cpu[0]?.model ?? "unknown",
  logicalCores: cpu.length,
  totalMemoryGiB: round(totalmem() / 2 ** 30),
  freeMemoryGiBAtEnd: round(freemem() / 2 ** 30),
  peakHeapMiB: round(peakHeap / 2 ** 20),
  seed: 1,
  warmupRuns: WARMUP,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ environment, results }, null, 2));
} else {
  console.log(environment);
  for (const r of results) {
    console.log(
      `${r.resources} resources / ${r.operations} operations (${r.verdict}, ${r.findings} findings): ` +
        `core ${r.coreValidateWorkflow.medianMs} ms (p95 ${r.coreValidateWorkflow.p95Ms}) · ` +
        `SDK register ${r.sdkRegisterAll.medianMs} ms · uncached ${r.sdkValidateUncached.medianMs} ms · ` +
        `cached ${r.sdkValidateCached.medianMs} ms`,
    );
  }
}
