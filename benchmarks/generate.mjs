// Seeded, reproducible generator for benchmark models: N resources (20 %
// credentials, 80 % resources bounded by a credential or by another resource,
// chains up to 4 deep) and a workflow of N/5 operations forming a DAG.

/** mulberry32: a small deterministic PRNG. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEMANTICS = ["START_ONLY", "ENTIRE_EXECUTION", "AT_CONSUMPTION", "REPEATED_ACCESS"];
export const START = Date.parse("2026-01-01T00:00:00Z");

/** Builds a model with `n` resources; the same (n, seed) always gives the same model. */
export function generateModel(n, seed = 1) {
  const rnd = prng(seed + n);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const resources = [];
  const depth = [];
  const credentials = Math.max(1, Math.floor(n * 0.2));
  for (let i = 0; i < n; i += 1) {
    const id = `r${i}`;
    if (i < credentials) {
      resources.push({ id, type: "aws-sts", ttl: `${int(30, 360)}m` });
      depth.push(0);
      continue;
    }
    // Bounded by a credential, or (40 %) by an earlier dependent resource if the chain stays <= 4.
    let parent = int(0, credentials - 1);
    if (rnd() < 0.4) {
      const candidate = int(credentials, i - 1);
      if (candidate >= credentials && depth[candidate] < 4) parent = candidate;
    }
    resources.push({
      id,
      type: "s3-presigned-url",
      ttl: `${int(5, 720)}m`,
      dependencies: [{ id: `r${parent}`, relation: "BOUNDED_BY" }],
    });
    depth.push(depth[parent] + 1);
  }
  const opCount = Math.max(10, Math.floor(n / 5));
  const operations = [];
  for (let i = 0; i < opCount; i += 1) {
    const dependsOn = [];
    if (i > 0) {
      dependsOn.push(`op${int(Math.max(0, i - 20), i - 1)}`);
      if (i > 1 && rnd() < 0.3) dependsOn.push(`op${int(Math.max(0, i - 20), i - 1)}`);
    }
    const requiredResources = [];
    const reqCount = int(1, 3);
    for (let k = 0; k < reqCount; k += 1) {
      const semantics = pick(SEMANTICS);
      const req = { id: `r${int(0, n - 1)}`, semantics };
      if (semantics === "AT_CONSUMPTION") req.consumptionAt = `${int(0, 4)}m`;
      if (semantics === "REPEATED_ACCESS") req.accessInterval = `${int(1, 3)}m`;
      requiredResources.push(req);
    }
    const op = {
      id: `op${i}`,
      maxDuration: `${int(1, 20)}m`,
      requiredResources: requiredResources.filter((r, idx, all) => all.findIndex((x) => x.id === r.id) === idx),
    };
    if (dependsOn.length > 0) op.dependsOn = [...new Set(dependsOn)];
    if (rnd() < 0.2) op.queueDelay = { min: "0m", max: `${int(1, 30)}m` };
    if (rnd() < 0.1) op.retry = { maxAttempts: int(2, 4), backoff: `${int(10, 60)}s` };
    operations.push(op);
  }
  return {
    version: 1,
    resources,
    workflow: { id: `bench-${n}`, startAt: START, operations },
  };
}
