// @vitest-environment jsdom
import { transformSync } from "@babel/core";
import { connect, createContext, createSlice, createStore, Graph, mountChild } from "@f10/runtime";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import f10 from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const tmpDir = join(here, "tmp");

/** Source in the f10 surface, exercising props-only and state-reading leaves. */
const SOURCE = `
type Todo = { id: number; text: string; done: boolean };

export function TodoRow({ todo, ontoggle, onremove }: {
  todo: Todo;
  ontoggle: (id: number) => unknown;
  onremove: (id: number) => unknown;
}) {
  return (
    <li class="row">
      <input type="checkbox" checked={todo.done} onchange={ontoggle(todo.id)} />
      <span class="text">{todo.text}</span>
      <button class="remove" onclick={onremove(todo.id)}>x</button>
    </li>
  );
}

export function ScopeBadge({ label }: { label: string }, todos: { scope: string }) {
  return <span class="badge">{todos.scope}: {label}</span>;
}

export function ScopeFlag(props: Record<string, never>, todos: { scope: string }) {
  return (
    <div class="flag">
      {todos.scope === "done" ? <strong class="yes">done</strong> : <em class="no">not done</em>}
    </div>
  );
}

export function Label({ text }: { text: string }) {
  return <span class="label">{text}</span>;
}

export function Counter(props: Record<string, never>, todos: { scope: string }) {
  return <div class="counter"><Label text={todos.scope} /></div>;
}

export function TodoList(
  { heading, ontoggle, onremove }: {
    heading: string;
    ontoggle: (id: number) => unknown;
    onremove: (id: number) => unknown;
  },
  todos: { items: Todo[]; scope: string }
) {
  const shown = todos.items.filter((t) => t.text !== "");
  return (
    <section class="list">
      <h2>{heading}</h2>
      {shown.length === 0 ? (
        <p class="empty">nothing</p>
      ) : (
        <ul>{shown.map((t) => <TodoRow key={t.id} todo={t} ontoggle={ontoggle} onremove={onremove} />)}</ul>
      )}
    </section>
  );
}
`;

function compile(source: string): string {
  const output = transformSync(source, {
    filename: "compiled.tsx",
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [f10],
  });
  return output!.code!;
}

type Todo = { id: number; text: string; done: boolean };

// The runtime's own slice/store — the same surface the example app uses. The
// reducers return new state here; inside a compiled module the compiler rewrites
// Immer-style bodies into exactly this shape (and appends the `return`).
const todos = createSlice({
  initialState: { items: [] as Todo[], scope: "all" as string },
  reducers: {
    added(state, action: { payload: string }) {
      const id = state.items.reduce((max: number, t: Todo) => Math.max(max, t.id), 0) + 1;
      return { ...state, items: [...state.items, { id, text: action.payload, done: false }] };
    },
    toggled(state, action: { payload: number }) {
      return {
        ...state,
        items: state.items.map((t: Todo) =>
          t.id === action.payload ? { ...t, done: !t.done } : t,
        ),
      };
    },
    removed(state, action: { payload: number }) {
      return { ...state, items: state.items.filter((t: Todo) => t.id !== action.payload) };
    },
    scopeChanged(state, action: { payload: string }) {
      return { ...state, scope: action.payload };
    },
  },
});

/** A store seeded by adding one item per text. */
function makeStore(texts: string[] = []) {
  const store = createStore({ reducer: { todos: todos.reducer } });
  for (const text of texts) store.dispatch(todos.actions.added(text));
  return store;
}

let mod: any;

beforeAll(async () => {
  mkdirSync(tmpDir, { recursive: true });
  const file = join(tmpDir, `compiled-${Date.now()}.ts`);
  writeFileSync(file, compile(SOURCE));
  mod = await import(pathToFileURL(file).href);
});

describe("compiled output runs", () => {
  it("builds DOM and dispatches on interaction (props-only leaf)", () => {
    const store = makeStore(["write the compiler"]);
    const ctx = createContext(document, new Graph(), store);

    const row = mountChild(ctx, mod.TodoRow, {
      todo: store.getState().todos.items[0],
      ontoggle: todos.actions.toggled,
      onremove: todos.actions.removed,
    });
    const host = document.createElement("div");
    host.appendChild(row.node);

    expect(host.querySelector("li.row .text")?.textContent).toBe("write the compiler");
    const checkbox = host.querySelector("input") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(store.getState().todos.items[0].done).toBe(true);
  });

  it("re-reads state on change (state-reading leaf)", () => {
    const store = makeStore();
    const graph = new Graph();
    const ctx = createContext(document, graph, store);
    connect(store, graph);

    expect(mod.ScopeBadge.reads).toEqual([["scope"]]);

    const badge = mountChild(ctx, mod.ScopeBadge, { label: "now" }, ["todos"]);
    const host = document.createElement("div");
    host.appendChild(badge.node);

    expect(host.querySelector(".badge")?.textContent).toBe("all: now");

    store.dispatch(todos.actions.scopeChanged("important"));
    expect(host.querySelector(".badge")?.textContent).toBe("important: now");
  });

  it("swaps a conditional branch when the predicate changes", () => {
    const store = makeStore();
    const graph = new Graph();
    const ctx = createContext(document, graph, store);
    connect(store, graph);

    const flag = mountChild(ctx, mod.ScopeFlag, undefined, ["todos"]);
    const host = document.createElement("div");
    host.appendChild(flag.node);

    expect(host.querySelector("em.no")?.textContent).toBe("not done");
    expect(host.querySelector("strong.yes")).toBeNull();

    store.dispatch(todos.actions.scopeChanged("done"));

    expect(host.querySelector("em.no")).toBeNull();
    expect(host.querySelector("strong.yes")?.textContent).toBe("done");
  });

  it("renders a props-only child and pushes prop updates", () => {
    const store = makeStore();
    const graph = new Graph();
    const ctx = createContext(document, graph, store);
    connect(store, graph);

    const counter = mountChild(ctx, mod.Counter, undefined, ["todos"]);
    const host = document.createElement("div");
    host.appendChild(counter.node);

    expect(host.querySelector(".label")?.textContent).toBe("all");
    store.dispatch(todos.actions.scopeChanged("done"));
    expect(host.querySelector(".label")?.textContent).toBe("done");
  });

  it("renders a derived keyed list, dispatches from a row, and swaps to the empty branch", () => {
    const store = makeStore(["a", "b"]);
    const graph = new Graph();
    const ctx = createContext(document, graph, store);
    connect(store, graph);

    const list = mountChild(
      ctx,
      mod.TodoList,
      { heading: "Todos", ontoggle: todos.actions.toggled, onremove: todos.actions.removed },
      ["todos"],
    );
    const host = document.createElement("div");
    host.appendChild(list.node);

    expect(host.querySelectorAll("li.row")).toHaveLength(2);
    expect(host.querySelector(".empty")).toBeNull();

    (host.querySelector("li.row input") as HTMLInputElement).dispatchEvent(
      new Event("change", { bubbles: true }),
    );
    expect(store.getState().todos.items[0].done).toBe(true);

    (host.querySelector("li.row .remove") as HTMLButtonElement).dispatchEvent(
      new Event("click", { bubbles: true }),
    );
    expect(host.querySelectorAll("li.row")).toHaveLength(1);

    store.dispatch(todos.actions.removed(2));
    expect(host.querySelectorAll("li.row")).toHaveLength(0);
    expect(host.querySelector(".empty")).toBeTruthy();
  });

  it("reuses list item nodes for keys that persist across an update", () => {
    const store = makeStore(["a", "b"]);
    const graph = new Graph();
    const ctx = createContext(document, graph, store);
    connect(store, graph);

    const list = mountChild(
      ctx,
      mod.TodoList,
      { heading: "Todos", ontoggle: todos.actions.toggled, onremove: todos.actions.removed },
      ["todos"],
    );
    const host = document.createElement("div");
    host.appendChild(list.node);

    const first = host.querySelectorAll("li.row")[0];
    const second = host.querySelectorAll("li.row")[1];

    // Toggling the second item changes its data but keeps the key set, so the
    // region must reuse both nodes rather than rebuild them.
    (host.querySelectorAll("li.row input")[1] as HTMLInputElement).dispatchEvent(
      new Event("change", { bubbles: true }),
    );

    expect(host.querySelectorAll("li.row")[0]).toBe(first);
    expect(host.querySelectorAll("li.row")[1]).toBe(second);
    expect((host.querySelectorAll("li.row input")[1] as HTMLInputElement).checked).toBe(true);
  });
});
