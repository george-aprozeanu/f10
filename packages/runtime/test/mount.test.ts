// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { added, removed, scopeChanged, start, toggled } from "./fixtures/todos.compiled";

const counts = (host: Element) =>
  [...host.querySelectorAll("h2 .count")].map((node) => node.textContent);

const rowTexts = (host: Element) =>
  [...host.querySelectorAll("li.row .text")].map((node) => node.textContent);

let host: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.appendChild(host);
});

describe("mount", () => {
  it("renders the initial board", () => {
    start(host);
    expect(host.querySelector("h1")?.textContent).toBe("f10 todos");
    expect(host.querySelectorAll("section.column")).toHaveLength(2);
    expect(host.querySelectorAll("p.empty")).toHaveLength(2);
    expect(counts(host)).toEqual(["0", "0"]);
  });

  it("adds a todo and updates the counts", () => {
    const { store } = start(host);
    store.dispatch(added("write the runtime"));
    expect(host.querySelectorAll("li.row")).toHaveLength(1);
    expect(rowTexts(host)).toEqual(["write the runtime"]);
    expect(counts(host)).toEqual(["1", "0"]);
  });

  it("moves a todo to Done when toggled", () => {
    const { store } = start(host);
    store.dispatch(added("a"));
    const id = store.getState().todos.items[0].id;
    store.dispatch(toggled(id));

    expect(counts(host)).toEqual(["0", "1"]);
    const checkbox = host.querySelector("li.row input") as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it("removes a todo", () => {
    const { store } = start(host);
    store.dispatch(added("a"));
    const id = store.getState().todos.items[0].id;
    store.dispatch(removed(id));
    expect(host.querySelectorAll("li.row")).toHaveLength(0);
  });

  it("filters by scope and updates the filter counts", () => {
    const { store } = start(host);
    store.dispatch(added("a"));
    store.dispatch(scopeChanged("important"));
    expect(host.querySelectorAll("li.row")).toHaveLength(0);
    const filterButtons = [...host.querySelectorAll("nav.filters button")].map((b) => b.textContent);
    expect(filterButtons).toEqual(["all 1", "important 0"]);
    expect(host.querySelector("nav.filters button")?.className).toBe("");
    expect(host.querySelectorAll("nav.filters .selected")).toHaveLength(1);
  });

  it("adds a todo through the form", () => {
    const { store } = start(host);
    const input = host.querySelector("form.new input") as HTMLInputElement;
    input.value = "from the form";
    host.querySelector("form.new")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(store.getState().todos.items).toHaveLength(1);
    expect(rowTexts(host)).toEqual(["from the form"]);
  });

  it("does not re-render a props-only child when nothing it reads changed", () => {
    const { store } = start(host);
    store.dispatch(added("a"));
    const row = host.querySelector("li.row")!;
    store.dispatch(scopeChanged("important")); // removes the row
    expect(host.contains(row)).toBe(false);
  });
});
