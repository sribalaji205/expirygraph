import { describe, expect, it } from "vitest";
import { topoSort } from "../src/graph/topo.js";

const g = (edges: Record<string, string[]>) => (id: string) => edges[id] ?? [];

describe("topoSort", () => {
  it("orders predecessors first and breaks ties by declaration order", () => {
    const r = topoSort(["c", "a", "b"], g({ c: ["a", "b"] }));
    expect(r.order).toEqual(["a", "b", "c"]);
    expect(r.depth).toBe(1);
    expect(r.cycles).toEqual([]);
  });

  it("reports missing references without failing", () => {
    const r = topoSort(["a"], g({ a: ["ghost"] }));
    expect(r.missing).toEqual([["a", "ghost"]]);
    expect(r.order).toEqual(["a"]);
  });

  it("detects a self-loop", () => {
    const r = topoSort(["a"], g({ a: ["a"] }));
    expect(r.cycles).toEqual([["a"]]);
    expect([...r.blocked]).toEqual(["a"]);
  });

  it("detects a cycle and blocks nodes behind it", () => {
    const r = topoSort(["a", "b", "c", "d"], g({ a: ["b"], b: ["a"], c: ["a"], d: [] }));
    expect(r.cycles).toHaveLength(1);
    expect([...(r.cycles[0] ?? [])].sort()).toEqual(["a", "b"]);
    expect([...r.blocked].sort()).toEqual(["a", "b", "c"]);
    expect(r.order).toEqual(["d"]);
  });

  it("reports separate cycles separately", () => {
    const r = topoSort(["a", "b", "x", "y"], g({ a: ["b"], b: ["a"], x: ["y"], y: ["x"] }));
    expect(r.cycles).toHaveLength(2);
  });

  it("handles a 20 000-node chain without recursion overflow", () => {
    const n = 20_000;
    const nodes = Array.from({ length: n }, (_, i) => `n${i}`);
    const r = topoSort(nodes, (id) => {
      const i = Number(id.slice(1));
      return i === 0 ? [] : [`n${i - 1}`];
    });
    expect(r.order).toHaveLength(n);
    expect(r.depth).toBe(n - 1);
  });

  it("finds a cycle in a 20 000-node ring without recursion overflow", () => {
    const n = 20_000;
    const nodes = Array.from({ length: n }, (_, i) => `n${i}`);
    const r = topoSort(nodes, (id) => [`n${(Number(id.slice(1)) + 1) % n}`]);
    expect(r.cycles).toHaveLength(1);
    expect(r.cycles[0]).toHaveLength(n);
  });
});
