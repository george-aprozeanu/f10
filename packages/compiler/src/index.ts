/**
 * f10 compiler — v0.
 *
 * A Babel plugin that rewrites component-shaped functions into compiled
 * descriptors the runtime understands:
 *
 *   function Foo(props, state) { return <jsx/> }
 *     ↓
 *   const Foo = {
 *     reads: [["items"]],                    // slice-relative state paths
 *     create(ctx, props, state) {
 *       ...build DOM, wire events...
 *       return { node, update(props, state) {...}, dispose() {...} };
 *     }
 *   };
 *
 * v0 scope: a single JSX return, host elements, static + dynamic attributes,
 * dynamic text, and `on…` handlers compiled to dispatches. Conditionals, lists,
 * child components, fragments, spreads, and local derived values are **bailed on**
 * with a diagnostic rather than miscompiled.
 */

import type { NodePath, PluginObj } from "@babel/core";
import * as t from "@babel/types";

const RUNTIME_MODULE = "@f10/runtime";

interface Diagnostic {
  name: string;
  reason: string;
}

interface Meta {
  components: string[];
  diagnostics: Diagnostic[];
  used: Set<string>;
}

class Bail extends Error {}

/** Collapse JSX text the way JSX does: single-line text is preserved verbatim,
 *  multi-line text has its whitespace runs collapsed and its edges trimmed. */
function jsxText(raw: string): string {
  if (!raw.includes("\n") && !raw.includes("\r")) return raw;
  return raw.replace(/\s+/g, " ").trim();
}

function isComponentShaped(fn: t.FunctionDeclaration): boolean {
  if (!fn.id || !t.isBlockStatement(fn.body)) return false;
  if (fn.body.body.length !== 1) return false;
  const statement = fn.body.body[0];
  if (!t.isReturnStatement(statement) || !statement.argument) return false;
  return t.isJSXElement(statement.argument);
}

function walk(node: t.Node, visit: (node: t.Node) => void): void {
  visit(node);
  const keys = (t.VISITOR_KEYS as Record<string, readonly string[]>)[node.type] ?? [];
  for (const key of keys) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child) if (item && (item as t.Node).type) walk(item as t.Node, visit);
    } else if (child && (child as t.Node).type) {
      walk(child as t.Node, visit);
    }
  }
}

function containsCall(node: t.Node): boolean {
  let found = false;
  walk(node, (n) => {
    if (t.isCallExpression(n)) found = true;
  });
  return found;
}

class Emitter {
  readonly decls: t.Statement[] = [];
  readonly updates: t.Statement[] = [];
  readonly reads = new Map<string, string[]>();
  private uid = 0;

  constructor(
    private readonly meta: Meta,
    private readonly ctx: t.Identifier,
    private readonly stateName: string | undefined,
  ) {}

  emitRoot(node: t.JSXElement): t.Identifier {
    return this.emitElement(node, null);
  }

  private next(prefix: string): t.Identifier {
    return t.identifier(`_${prefix}${this.uid++}`);
  }

  private call(name: string, args: (t.Expression | t.SpreadElement)[]): t.CallExpression {
    this.meta.used.add(name);
    return t.callExpression(t.identifier(name), args as t.Expression[]);
  }

  private doc(): t.Expression {
    return t.memberExpression(this.ctx, t.identifier("doc"));
  }

  private append(parent: t.Identifier, child: t.Expression): t.Statement {
    return t.expressionStatement(
      t.callExpression(t.memberExpression(parent, t.identifier("appendChild")), [child]),
    );
  }

  private emitElement(node: t.JSXElement, parent: t.Identifier | null): t.Identifier {
    const name = node.openingElement.name;
    if (!t.isJSXIdentifier(name)) throw new Bail("dynamic element names are not supported");
    const tag = name.name;
    if (/^[A-Z]/.test(tag)) throw new Bail("child components are not supported yet");

    const elId = this.next("el");
    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(elId, this.call("el", [this.doc(), t.stringLiteral(tag)])),
      ]),
    );

    for (const attr of node.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attr)) throw new Bail("spread attributes are not supported");
      const attrName = attr.name;
      if (!t.isJSXIdentifier(attrName)) throw new Bail("namespaced attributes are not supported");
      const key = attrName.name;
      if (key === "key") continue;
      if (/^on[A-Za-z]/.test(key)) this.emitHandler(elId, key, attr.value);
      else this.emitAttribute(elId, key, attr.value);
    }

    for (const child of node.children) {
      if (t.isJSXText(child)) {
        const value = jsxText(child.value);
        if (value === "") continue;
        const textId = this.next("t");
        this.decls.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(textId, this.call("textNode", [this.doc(), t.stringLiteral(value)])),
          ]),
        );
        this.decls.push(this.append(elId, textId));
      } else if (t.isJSXExpressionContainer(child)) {
        if (t.isJSXEmptyExpression(child.expression)) continue;
        const expr = child.expression as t.Expression;
        if (containsCall(expr)) throw new Bail("function calls in child values are not supported yet");
        const textId = this.next("t");
        this.decls.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(textId, this.call("textNode", [this.doc(), t.stringLiteral("")])),
          ]),
        );
        this.decls.push(t.expressionStatement(this.call("setText", [textId, expr])));
        this.decls.push(this.append(elId, textId));
        this.updates.push(
          t.expressionStatement(this.call("setText", [textId, t.cloneNode(expr, true)])),
        );
        this.collectReads(expr);
      } else if (t.isJSXElement(child)) {
        this.emitElement(child, elId);
      } else {
        throw new Bail("unsupported JSX child");
      }
    }

    if (parent) this.decls.push(this.append(parent, elId));
    return elId;
  }

  private emitAttribute(el: t.Identifier, key: string, value: t.JSXAttribute["value"]): void {
    const set = (v: t.Expression) =>
      t.expressionStatement(this.call("setProp", [el, t.stringLiteral(key), v]));
    const update = (v: t.Expression) =>
      this.updates.push(t.expressionStatement(this.call("setProp", [el, t.stringLiteral(key), v])));

    if (value == null) {
      this.decls.push(set(t.booleanLiteral(true)));
      return;
    }
    if (t.isStringLiteral(value)) {
      this.decls.push(set(t.stringLiteral(value.value)));
      return;
    }
    if (t.isJSXExpressionContainer(value)) {
      if (t.isJSXEmptyExpression(value.expression)) return;
      const expr = value.expression as t.Expression;
      if (containsCall(expr)) throw new Bail("function calls in attribute values are not supported yet");
      this.decls.push(set(expr));
      update(t.cloneNode(expr, true));
      this.collectReads(expr);
      return;
    }
    throw new Bail("unsupported attribute value");
  }

  private emitHandler(el: t.Identifier, key: string, value: t.JSXAttribute["value"]): void {
    if (!t.isJSXExpressionContainer(value) || t.isJSXEmptyExpression(value.expression)) {
      throw new Bail("event handlers must be expressions");
    }
    const action = value.expression as t.Expression;
    const event = key.slice(2).toLowerCase();
    const dispatch = t.memberExpression(this.ctx, t.identifier("dispatch"));
    const handler = t.arrowFunctionExpression([], t.callExpression(dispatch, [action]));
    this.decls.push(
      t.expressionStatement(this.call("listen", [el, t.stringLiteral(event), handler])),
    );
  }

  private addRead(segments: string[]): void {
    this.reads.set(segments.join("\u0000"), segments);
  }

  /** Record every prefix of a state-rooted member chain. Prefixes keep the
   *  subscription sound even when a chain passes through a derived property like
   *  `items.length`, which is not a state field a leaf change could match. */
  private collectReads(expr: t.Node): void {
    const stateName = this.stateName;
    if (!stateName) return;
    walk(expr, (node) => {
      if (!t.isMemberExpression(node)) return;
      const segments: string[] = [];
      let cursor: t.Node = node;
      let computed = false;
      while (t.isMemberExpression(cursor)) {
        if (cursor.computed) computed = true;
        if (t.isIdentifier(cursor.property)) segments.unshift(cursor.property.name);
        else segments.unshift("?");
        cursor = cursor.object as t.Node;
      }
      if (!t.isIdentifier(cursor) || cursor.name !== stateName) return;
      if (computed) throw new Bail("computed state access is not supported");
      for (let i = 1; i <= segments.length; i++) this.addRead(segments.slice(0, i));
    });
  }
}

function compileComponent(fn: t.FunctionDeclaration, meta: Meta): t.ObjectExpression {
  const propsParam = fn.params[0];
  if (!propsParam || (!t.isIdentifier(propsParam) && !t.isObjectPattern(propsParam))) {
    throw new Bail("props parameter must be an identifier or an object pattern");
  }
  const stateParam = fn.params[1];
  if (stateParam && !t.isIdentifier(stateParam)) {
    throw new Bail("state parameter must be a plain identifier");
  }
  const stateName = stateParam ? stateParam.name : undefined;

  const statement = (fn.body as t.BlockStatement).body[0] as t.ReturnStatement;
  const jsx = statement.argument as t.JSXElement;

  const ctx = t.identifier("ctx");
  const emitter = new Emitter(meta, ctx, stateName);
  const root = emitter.emitRoot(jsx);

  const props0 = t.identifier("_props0");
  const state0 = t.identifier("_state0");
  const pattern = t.cloneNode(propsParam, true) as t.LVal;

  const createBody: t.Statement[] = [
    t.variableDeclaration("let", [t.variableDeclarator(pattern, props0)]),
  ];
  if (stateName) {
    createBody.push(
      t.variableDeclaration("let", [
        t.variableDeclarator(t.identifier(stateName), state0),
      ]),
    );
  }
  createBody.push(...emitter.decls);

  const updateBody: t.Statement[] = [
    t.expressionStatement(
      t.assignmentExpression("=", t.cloneNode(propsParam, true) as t.LVal, t.identifier("_props")),
    ),
  ];
  if (stateName) {
    updateBody.push(
      t.expressionStatement(
        t.assignmentExpression("=", t.identifier(stateName), t.identifier("_state")),
      ),
    );
  }
  updateBody.push(...emitter.updates);

  const createParams: t.Identifier[] = [ctx, props0];
  if (stateName) createParams.push(state0);
  const updateParams: t.Identifier[] = stateName
    ? [t.identifier("_props"), t.identifier("_state")]
    : [t.identifier("_props")];

  createBody.push(
    t.returnStatement(
      t.objectExpression([
        t.objectProperty(t.identifier("node"), root),
        t.objectProperty(
          t.identifier("update"),
          t.functionExpression(null, updateParams, t.blockStatement(updateBody)),
        ),
        t.objectProperty(
          t.identifier("dispose"),
          t.functionExpression(
            null,
            [],
            t.blockStatement([
              t.expressionStatement(
                t.callExpression(t.memberExpression(root, t.identifier("remove")), []),
              ),
            ]),
          ),
        ),
      ]),
    ),
  );

  const reads = t.arrayExpression(
    [...emitter.reads.values()].map((segments) =>
      t.arrayExpression(segments.map((segment) => t.stringLiteral(segment))),
    ),
  );

  return t.objectExpression([
    t.objectProperty(t.identifier("reads"), reads),
    t.objectProperty(t.identifier("create"), t.functionExpression(null, createParams, t.blockStatement(createBody))),
  ]);
}

export default function f10(): PluginObj {
  return {
    name: "f10",
    visitor: {
      Program: {
        enter(_path: NodePath<t.Program>, state: any) {
          state.f10 = { components: [], diagnostics: [], used: new Set<string>() } as Meta;
        },
        exit(path: NodePath<t.Program>, state: any) {
          const meta = state.f10 as Meta;
          const names = [...meta.used].sort();
          if (meta.components.length > 0 && names.length > 0) {
            path.unshiftContainer(
              "body",
              t.importDeclaration(
                names.map((name) => t.importSpecifier(t.identifier(name), t.identifier(name))),
                t.stringLiteral(RUNTIME_MODULE),
              ),
            );
          }
          state.file.metadata.f10 = {
            components: meta.components,
            diagnostics: meta.diagnostics,
            runtimeImports: names,
          };
        },
      },
      FunctionDeclaration(path: NodePath<t.FunctionDeclaration>, state: any) {
        if (path.parentPath?.isExportDefaultDeclaration()) return;
        if (!isComponentShaped(path.node)) return;

        const meta = state.f10 as Meta;
        const name = path.node.id!.name;
        try {
          const compiled = compileComponent(path.node, meta);
          path.replaceWith(
            t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), compiled)]),
          );
          meta.components.push(name);
        } catch (error) {
          if (!(error instanceof Bail)) throw error;
          meta.diagnostics.push({ name, reason: error.message });
        }
      },
    },
  };
}
