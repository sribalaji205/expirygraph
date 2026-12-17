/**
 * Deterministic topological analysis of a dependency graph.
 *
 * `predecessors(id)` lists the nodes `id` depends on. References to ids that
 * are not nodes are reported in `missing` and otherwise ignored. Ties are
 * broken by declaration order, so the output is stable for the same input.
 * All algorithms are iterative (no recursion), so deep graphs cannot overflow
 * the call stack. Time and memory are O(V + E).
 */
export interface TopoResult {
  /** Nodes in dependency order (every predecessor before its dependents). Excludes nodes on or behind a cycle. */
  readonly order: readonly string[];
  /** Nodes that could not be ordered: on a cycle or depending on one. */
  readonly blocked: ReadonlySet<string>;
  /** Each distinct cycle, as the ids along it (first id repeated at the end is omitted). */
  readonly cycles: readonly (readonly string[])[];
  /** References to unknown nodes: [from, missingId]. */
  readonly missing: readonly (readonly [string, string])[];
  /** Longest chain length in edges among ordered nodes. */
  readonly depth: number;
}

export function topoSort(nodes: readonly string[], predecessors: (id: string) => readonly string[]): TopoResult {
  const index = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) index.set(nodes[i] as string, i);
  const indegree = new Array<number>(nodes.length).fill(0);
  const successors: number[][] = nodes.map(() => []);
  const missing: [string, string][] = [];
  const preds: number[][] = nodes.map(() => []);

  nodes.forEach((id, i) => {
    const seen = new Set<number>();
    for (const p of predecessors(id)) {
      const pi = index.get(p);
      if (pi === undefined) {
        missing.push([id, p]);
        continue;
      }
      if (seen.has(pi)) continue;
      seen.add(pi);
      preds[i]?.push(pi);
      successors[pi]?.push(i);
      indegree[i] = (indegree[i] ?? 0) + 1;
    }
  });

  // Kahn's algorithm with a min-index ready set for deterministic order.
  // A binary heap keeps this O((V + E) log V) in the worst case.
  const heap: number[] = [];
  const push = (v: number) => {
    heap.push(v);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if ((heap[p] as number) <= v) break;
      heap[c] = heap[p] as number;
      c = p;
    }
    heap[c] = v;
  };
  const pop = (): number => {
    const top = heap[0] as number;
    const last = heap.pop() as number;
    if (heap.length > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        let mv = last;
        if (l < heap.length && (heap[l] as number) < mv) {
          m = l;
          mv = heap[l] as number;
        }
        if (r < heap.length && (heap[r] as number) < mv) {
          m = r;
          mv = heap[r] as number;
        }
        if (m === i) break;
        heap[i] = heap[m] as number;
        i = m;
      }
      heap[i] = last;
    }
    return top;
  };

  indegree.forEach((d, i) => {
    if (d === 0) push(i);
  });
  const order: string[] = [];
  const level = new Array<number>(nodes.length).fill(0);
  let depth = 0;
  while (heap.length > 0) {
    const v = pop();
    order.push(nodes[v] as string);
    for (const s of successors[v] ?? []) {
      const next = (level[v] ?? 0) + 1;
      if (next > (level[s] ?? 0)) level[s] = next;
      indegree[s] = (indegree[s] ?? 0) - 1;
      if (indegree[s] === 0) push(s);
    }
    if ((level[v] ?? 0) > depth) depth = level[v] ?? 0;
  }

  const blockedIdx = new Set<number>();
  indegree.forEach((d, i) => {
    if (d > 0) blockedIdx.add(i);
  });
  const cycles = blockedIdx.size > 0 ? findCycles(nodes.length, preds, blockedIdx) : [];

  return {
    order,
    blocked: new Set([...blockedIdx].map((i) => nodes[i] as string)),
    cycles: cycles.map((c) => c.map((i) => nodes[i] as string)),
    missing,
    depth,
  };
}

/**
 * Finds distinct elementary cycles among blocked nodes using strongly
 * connected components (iterative Tarjan). One representative cycle is
 * reported per non-trivial component, which is what a user needs to break it.
 */
function findCycles(n: number, preds: number[][], within: Set<number>): number[][] {
  const idx = new Array<number>(n).fill(-1);
  const low = new Array<number>(n).fill(0);
  const onStack = new Array<boolean>(n).fill(false);
  const stack: number[] = [];
  const components: number[][] = [];
  let counter = 0;
  const inner: number[][] = preds.map((list, v) => (within.has(v) ? list.filter((w) => within.has(w)) : []));

  for (const start of [...within].sort((a, b) => a - b)) {
    if (idx[start] !== -1) continue;
    const work: [number, number][] = [[start, 0]];
    idx[start] = low[start] = counter++;
    stack.push(start);
    onStack[start] = true;
    while (work.length > 0) {
      const frame = work[work.length - 1] as [number, number];
      const [v, ei] = frame;
      const edges = inner[v] ?? [];
      if (ei < edges.length) {
        frame[1] = ei + 1;
        const w = edges[ei] as number;
        if (idx[w] === -1) {
          idx[w] = low[w] = counter++;
          stack.push(w);
          onStack[w] = true;
          work.push([w, 0]);
        } else if (onStack[w]) {
          low[v] = Math.min(low[v] as number, idx[w] as number);
        }
      } else {
        work.pop();
        if (work.length > 0) {
          const parent = (work[work.length - 1] as [number, number])[0];
          low[parent] = Math.min(low[parent] as number, low[v] as number);
        }
        if (low[v] === idx[v]) {
          const comp: number[] = [];
          let w: number;
          do {
            w = stack.pop() as number;
            onStack[w] = false;
            comp.push(w);
          } while (w !== v);
          const selfLoop = comp.length === 1 && (preds[v] ?? []).includes(v);
          if (comp.length > 1 || selfLoop) components.push(comp);
        }
      }
    }
  }

  // Extract one concrete cycle per component by walking predecessor edges
  // inside the component from its lowest-index node until a node repeats.
  return components
    .map((comp) => {
      const inComp = new Set(comp);
      const first = Math.min(...comp);
      const path: number[] = [first];
      const pos = new Map<number, number>([[first, 0]]);
      let cur = first;
      for (;;) {
        const next = (preds[cur] ?? []).filter((w) => inComp.has(w)).sort((a, b) => a - b)[0] as number;
        const seenAt = pos.get(next);
        if (seenAt !== undefined) return path.slice(seenAt);
        pos.set(next, path.length);
        path.push(next);
        cur = next;
      }
    })
    .sort((a, b) => Math.min(...a) - Math.min(...b));
}
