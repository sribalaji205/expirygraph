import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateWorkflow } from "../src/engine/validate.js";
import type { ConsumptionSemantics } from "../src/model/types.js";
import { formatDuration, parseDuration } from "../src/time/duration.js";
import { clock } from "./helpers.js";

const SEMANTICS: ConsumptionSemantics[] = ["START_ONLY", "ENTIRE_EXECUTION"];
const minutes = fc.integer({ min: 0, max: 24 * 60 });

function single(
  ttlMin: number,
  startMin: number,
  durMin: number,
  semantics: ConsumptionSemantics,
  extra: Record<string, unknown> = {},
) {
  return validateWorkflow(
    {
      resources: [{ id: "r", type: "x", ttl: `${ttlMin}m` }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "op",
            earliestStart: `${startMin}m`,
            latestStart: `${startMin}m`,
            maxDuration: `${durMin}m`,
            requiredResources: [{ id: "r", semantics }],
            ...extra,
          },
        ],
      },
    },
    { clock },
  );
}

describe("temporal invariants (property-based)", () => {
  it("formatDuration and parseDuration round-trip", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 * 365 * 24 * 3_600_000 }), (ms) => {
        expect(parseDuration(formatDuration(ms))).toBe(ms);
      }),
    );
  });

  it("verdict matches the closed-form rule: valid iff needed instant < expiry", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 24 * 60 }),
        minutes,
        minutes,
        fc.constantFrom(...SEMANTICS),
        (ttl, start, dur, sem) => {
          const needed = sem === "START_ONLY" ? start : start + dur;
          const expected = needed < ttl ? "VALID" : "VIOLATION";
          expect(single(ttl, start, dur, sem).verdict).toBe(expected);
        },
      ),
    );
  });

  it("monotonic in lifetime: a longer TTL never turns VALID into VIOLATION", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 0, max: 1000 }),
        minutes,
        minutes,
        (ttl, more, start, dur) => {
          const a = single(ttl, start, dur, "ENTIRE_EXECUTION").verdict;
          const b = single(ttl + more, start, dur, "ENTIRE_EXECUTION").verdict;
          if (a === "VALID") expect(b).toBe("VALID");
        },
      ),
    );
  });

  it("monotonic in delay: more queue delay never turns VIOLATION into VALID", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        minutes,
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (ttl, dur, q, more) => {
          const a = single(ttl, 0, dur, "ENTIRE_EXECUTION", { queueDelay: `${q}m` }).verdict;
          const b = single(ttl, 0, dur, "ENTIRE_EXECUTION", { queueDelay: `${q + more}m` }).verdict;
          if (a === "VIOLATION") expect(b).toBe("VIOLATION");
        },
      ),
    );
  });

  it("START_ONLY is never stricter than ENTIRE_EXECUTION", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1000 }), minutes, minutes, (ttl, start, dur) => {
        const entire = single(ttl, start, dur, "ENTIRE_EXECUTION").verdict;
        const startOnly = single(ttl, start, dur, "START_ONLY").verdict;
        if (entire === "VALID") expect(startOnly).toBe("VALID");
      }),
    );
  });

  it("a BOUNDED_BY dependency never extends the effective lifetime", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000 }), fc.integer({ min: 1, max: 10_000 }), (own, dep) => {
        const report = validateWorkflow(
          {
            resources: [
              { id: "d", type: "x", ttl: `${dep}m` },
              { id: "r", type: "x", ttl: `${own}m`, dependencies: ["d"] },
            ],
            workflow: { id: "w", operations: [] },
          },
          { clock },
        );
        const r = report.resources.find((x) => x.id === "r");
        expect(Date.parse(r?.effectiveExpiresAt as string)).toBe(
          Date.parse(report.evaluatedAt) + Math.min(own, dep) * 60_000,
        );
      }),
    );
  });

  it("deficit is zero or positive on every violation, and absent on VALID", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        minutes,
        minutes,
        fc.constantFrom(...SEMANTICS),
        (ttl, start, dur, sem) => {
          const report = single(ttl, start, dur, sem);
          for (const f of report.findings) {
            if (f.verdict === "VIOLATION") expect(f.evidence.deficitMs).toBeGreaterThanOrEqual(0);
          }
          if (report.verdict === "VALID") expect(report.findings).toEqual([]);
        },
      ),
    );
  });
});
