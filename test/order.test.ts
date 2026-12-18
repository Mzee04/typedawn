import { describe, expect, it } from "vitest";
import { leavesFirstOrder } from "../src/surveyor/order.ts";

function graph(entries: Record<string, string[]>): Map<string, string[]> {
  return new Map(Object.entries(entries));
}

describe("leavesFirstOrder", () => {
  it("handles an empty graph", () => {
    expect(leavesFirstOrder(new Map())).toEqual({ order: [], cycles: [] });
  });

  it("puts imported files first and breaks ties by path", () => {
    const result = leavesFirstOrder(graph({ "d.js": ["b.js", "c.js"], "c.js": ["a.js"], "b.js": [], "a.js": [], "e.js": [] }));
    expect(result.order).toEqual(["a.js", "b.js", "c.js", "d.js", "e.js"]);
    expect(result.cycles).toEqual([]);
  });

  it("ignores unknown imports, self imports and duplicates", () => {
    const result = leavesFirstOrder(graph({ "b.js": ["a.js", "a.js", "b.js", "ext.js"], "a.js": [] }));
    expect(result.order).toEqual(["a.js", "b.js"]);
  });

  it("groups cycles, sorted by path, and records them", () => {
    const result = leavesFirstOrder(
      graph({ "top.js": ["z.js"], "z.js": ["y.js"], "y.js": ["z.js", "leaf.js"], "leaf.js": [], "x.js": ["x2.js"], "x2.js": ["x.js"] }),
    );
    expect(result.order).toEqual(["leaf.js", "x.js", "x2.js", "y.js", "z.js", "top.js"]);
    expect(result.cycles).toEqual([["x.js", "x2.js"], ["y.js", "z.js"]]);
  });

  it("is deterministic regardless of insertion order", () => {
    const entries: [string, string[]][] = [["c.js", ["a.js"]], ["b.js", ["a.js"]], ["a.js", []], ["d.js", ["c.js", "b.js"]]];
    const forward = leavesFirstOrder(new Map(entries));
    const backward = leavesFirstOrder(new Map([...entries].reverse()));
    expect(backward).toEqual(forward);
    expect(forward.order).toEqual(["a.js", "b.js", "c.js", "d.js"]);
  });

  it("copes with a long chain", () => {
    const entries: Record<string, string[]> = {};
    for (let i = 0; i < 2000; i += 1) {
      entries[`f${String(i).padStart(4, "0")}.js`] = i === 0 ? [] : [`f${String(i - 1).padStart(4, "0")}.js`];
    }
    expect(leavesFirstOrder(graph(entries)).order[0]).toBe("f0000.js");
  });
});
