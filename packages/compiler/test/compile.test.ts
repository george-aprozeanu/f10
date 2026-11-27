import { transformSync } from "@babel/core";
import { describe, expect, it } from "vitest";
import f10 from "../src/index";

interface Result {
  code: string;
  components: string[];
  diagnostics: { name: string; reason: string }[];
  runtimeImports: string[];
}

function compile(source: string): Result {
  const output = transformSync(source, {
    filename: "component.tsx",
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [f10],
  });
  const meta = ((output?.metadata as Record<string, unknown> | undefined)?.f10 as
    | { components: string[]; diagnostics: { name: string; reason: string }[]; runtimeImports: string[] }
    | undefined) ?? { components: [], diagnostics: [], runtimeImports: [] };
  return { code: output?.code ?? "", ...meta };
}

describe("compiler", () => {
  it("compiles a props-only component with no reads", () => {
    const { code, components, diagnostics, runtimeImports } = compile(`
      type Props = { text: string };
      export function Label({ text }: Props) {
        return <span class="label">{text}</span>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(components).toEqual(["Label"]);
    expect(code).toContain("reads: []");
    expect(code).toContain("create: function");
    expect(code).toContain('from "@f10/runtime"');
    expect(runtimeImports).toContain("setText");
    expect(runtimeImports).toContain("el");
  });

  it("derives slice-relative reads from state access", () => {
    const { code, diagnostics } = compile(`
      export function Badge(props: {}, todos: { scope: string }) {
        return <span>{todos.scope}</span>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(code).toContain('"scope"');
    expect(code).not.toContain('"todos"');
  });

  it("compiles event handlers to dispatches", () => {
    const { code } = compile(`
      export function Btn(props: { onpress: (n: number) => unknown }) {
        return <button onclick={props.onpress(1)}>go</button>;
      }
    `);
    expect(code).toContain("listen");
    expect(code).toContain("dispatch");
  });

  it("bails on a list instead of miscompiling it", () => {
    const { code, components, diagnostics } = compile(`
      export function List(props: { items: string[] }) {
        return <ul>{props.items.map((i) => <li>{i}</li>)}</ul>;
      }
    `);
    expect(components).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].name).toBe("List");
    expect(code).toContain("function List");
  });

  it("compiles a conditional into a Condition region", () => {
    const { code, components, diagnostics, runtimeImports } = compile(`
      export function Flag(props: {}, todos: { scope: string }) {
        return <div>{todos.scope === "done" ? <strong class="yes">done</strong> : <em class="no">not done</em>}</div>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(components).toEqual(["Flag"]);
    expect(code).toContain("new Condition(");
    expect(code).toContain("mountChild");
    expect(code).toContain('"scope"');
    expect(runtimeImports).toContain("Condition");
  });

  it("compiles a props-only child usage", () => {
    const { code, components, diagnostics, runtimeImports } = compile(`
      export function Label({ text }: { text: string }) {
        return <span class="label">{text}</span>;
      }
      export function Wrap(props: Record<string, never>) {
        return <div><Label text="hi" /></div>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(components).toEqual(["Label", "Wrap"]);
    expect(code).toContain("mountChild(ctx, Label");
    expect(runtimeImports).toContain("mountChild");
  });

  it("compiles a list into a keyed region", () => {
    const { code, diagnostics, runtimeImports } = compile(`
      export function Row({ text }: { text: string }) {
        return <li>{text}</li>;
      }
      export function List(props: Record<string, never>, todos: { items: { id: number; text: string }[] }) {
        return <ul>{todos.items.map((t) => <Row key={t.id} text={t.text} />)}</ul>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("new ListRegion(");
    expect(code).toContain("reconcile");
    expect(runtimeImports).toContain("ListRegion");
    expect(runtimeImports).toContain("mountChild");
  });

  it("bails on a list item without a key", () => {
    const { diagnostics } = compile(`
      export function List(props: Record<string, never>, todos: { items: { id: number }[] }) {
        return <ul>{todos.items.map((t) => <li>{t.id}</li>)}</ul>;
      }
    `);
    expect(diagnostics[0].reason).toContain("key");
  });

  it("compiles derived locals", () => {
    const { code, diagnostics } = compile(`
      export function Filtered(props: Record<string, never>, todos: { items: string[] }) {
        const shown = todos.items.filter((x) => x !== "");
        return <p>{shown.length}</p>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("_compute");
  });

  it("resolves a state-reading child's slice from the store's reducer map", () => {
    const { code, diagnostics } = compile(`
      import { configureStore, createSlice } from "@reduxjs/toolkit";
      const todosSlice = createSlice({ name: "todos", initialState: { items: [] as string[] }, reducers: {} });
      configureStore({ reducer: { todos: todosSlice.reducer } });
      type TodosState = ReturnType<typeof todosSlice.reducer>;
      export function Row(props: Record<string, never>, todos: TodosState) {
        return <li>{todos.items.length}</li>;
      }
      export function List(props: Record<string, never>) {
        return <ul><Row /></ul>;
      }
    `);
    expect(diagnostics).toEqual([]);
    expect(code).toContain('mountChild(ctx, Row, {}, ["todos"])');
  });

  it("bails when a state-reading child's slice cannot be resolved", () => {
    const { diagnostics } = compile(`
      export function Row(props: Record<string, never>, todos: { items: string[] }) {
        return <li>{todos.items.length}</li>;
      }
      export function List(props: Record<string, never>) {
        return <ul><Row /></ul>;
      }
    `);
    expect(diagnostics.some((d) => d.name === "List")).toBe(true);
  });

  it("compiles a bare creator to an event-value dispatch", () => {
    const { code, runtimeImports } = compile(`
      export function Form(props: { onadd: (text: string) => unknown }) {
        return <form onsubmit={props.onadd}><input /></form>;
      }
    `);
    expect(code).toContain("eventValue");
    expect(runtimeImports).toContain("eventValue");
  });

  it("bails on a closure handler", () => {
    const { diagnostics } = compile(`
      export function Btn(props: { go: () => void }) {
        return <button onclick={() => props.go()}>go</button>;
      }
    `);
    expect(diagnostics[0].reason).toContain("closures");
  });

  it("rewrites reducer bodies into immutable updates", () => {
    const { code, diagnostics } = compile(`
      import { createSlice } from "@f10/runtime";
      export const todos = createSlice({
        name: "todos",
        initialState: { items: [] },
        reducers: {
          added(state, action) { state.items.push(action.payload); },
          removed(state, action) { state.items = state.items.filter((x) => x !== action.payload); },
        },
      });
    `);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("...state");
    expect(code).toContain("return state");
    expect(code).not.toContain("state.items.push");
  });

  it("rejects reducer bodies outside the immutable subset", () => {
    expect(() =>
      compile(`
        import { createSlice } from "@f10/runtime";
        const s = createSlice({
          name: "x",
          initialState: { items: [] },
          reducers: {
            bad(state, action) {
              const t = state.items.find((x) => x.id === action.payload);
              if (t) t.done = true;
            },
          },
        });
      `),
    ).toThrow();
  });

  it("bails on a child that reads a slice", () => {
    const { diagnostics } = compile(`
      export function Child(props: Record<string, never>, todos: { x: number }) {
        return <span>{todos.x}</span>;
      }
      export function Parent(props: Record<string, never>) {
        return <div><Child /></div>;
      }
    `);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].name).toBe("Parent");
  });

  it("bails on a child component that is not declared in the module", () => {
    const { code, components, diagnostics } = compile(`
      export function Wrapper() {
        return <div><Child /></div>;
      }
    `);
    expect(components).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(code).toContain("function Wrapper");
  });

  it("ignores functions that are not component-shaped", () => {
    const { components, diagnostics } = compile(`
      export function helper(n: number) { return n * 2; }
    `);
    expect(components).toEqual([]);
    expect(diagnostics).toEqual([]);
  });
});
