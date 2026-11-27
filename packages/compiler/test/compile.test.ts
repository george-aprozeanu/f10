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
