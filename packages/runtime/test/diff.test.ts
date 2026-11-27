import { describe, expect, it } from "vitest";
import { diff } from "../src/diff";
import { pathKey, type Path } from "../src/paths";

const keys = (leaves: readonly Path[]) => leaves.map(pathKey).sort();

describe("diff", () => {
  it("returns nothing when references are identical", () => {
    const value = { x: 1 };
    expect(diff(value, value)).toEqual([]);
  });

  it("records a changed primitive at the root", () => {
    expect(keys(diff(1, 2))).toEqual([""]);
  });

  it("records the leaf of a nested change", () => {
    const prev = { todos: { items: [{ id: 1, text: "a", done: false }], scope: "all" } };
    const next = { todos: { items: [{ id: 1, text: "a", done: true }], scope: "all" } };
    expect(keys(diff(prev, next))).toEqual([".todos.items[0].done"]);
  });

  it("stops at shared subtrees", () => {
    const item = { id: 1, done: false };
    const other = { id: 2, done: false };
    const prev = { items: [item, other] };
    const next = { items: [item, { ...other, done: true }] };
    expect(keys(diff(prev, next))).toEqual([".items[1].done"]);
  });

  it("records added array elements", () => {
    expect(keys(diff({ items: [] as number[] }, { items: [7] }))).toEqual([".items[0]"]);
  });

  it("records removed object keys", () => {
    expect(keys(diff({ a: 1, b: 2 }, { a: 1 }))).toEqual([".b"]);
  });

  it("ignores a rebuilt-but-equal array", () => {
    expect(diff({ items: [1, 2] }, { items: [1, 2] })).toEqual([]);
  });

  it("records a type change at the shallowest point", () => {
    expect(keys(diff({ items: [1] }, { items: { 0: 1 } }))).toEqual([".items"]);
  });
});
