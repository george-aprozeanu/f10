import { describe, expect, it, vi } from "vitest";
import { Graph } from "../src/graph";

describe("Graph", () => {
  it("fires on a descendant change", () => {
    const graph = new Graph();
    const run = vi.fn();
    graph.register([["a", "b"]], run);
    graph.changed([["a", "b", "c"]]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fires on the exact path", () => {
    const graph = new Graph();
    const run = vi.fn();
    graph.register([["a", "b"]], run);
    graph.changed([["a", "b"]]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not fire on a sibling change", () => {
    const graph = new Graph();
    const run = vi.fn();
    graph.register([["a", "b"]], run);
    graph.changed([["a", "c"]]);
    expect(run).not.toHaveBeenCalled();
  });

  it("fires once for multiple matching leaves", () => {
    const graph = new Graph();
    const run = vi.fn();
    graph.register([["a"]], run);
    graph.changed([
      ["a", "x"],
      ["a", "y"],
    ]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("stops after dispose", () => {
    const graph = new Graph();
    const run = vi.fn();
    const dispose = graph.register([["a"]], run);
    dispose();
    graph.changed([["a", "b"]]);
    expect(run).not.toHaveBeenCalled();
  });

  it("skips a registration disposed during the same flush", () => {
    const graph = new Graph();
    const later = vi.fn();
    let disposeLater: () => void = () => {};
    graph.register([["a"]], () => disposeLater());
    disposeLater = graph.register([["a"]], later);
    graph.changed([["a"]]);
    expect(later).not.toHaveBeenCalled();
  });
});
