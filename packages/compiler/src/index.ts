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
  local: Map<string, { state: boolean }>;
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

/** A conditional branch is an element or an explicit "nothing". */
function asBranch(node: t.Node | null | undefined): t.JSXElement | null {
  if (node == null) return null;
  if (t.isJSXElement(node)) return node;
  if (t.isNullLiteral(node)) return null;
  if (t.isIdentifier(node) && node.name === "undefined") return null;
  if (t.isBooleanLiteral(node) && node.value === false) return null;
  throw new Bail("conditional branches must be elements or null");
}

function isConditionalWithJsx(expression: t.Expression): boolean {
  if (t.isConditionalExpression(expression)) {
    return t.isJSXElement(expression.consequent) || t.isJSXElement(expression.alternate);
  }
  if (t.isLogicalExpression(expression) && expression.operator === "&&") {
    return t.isJSXElement(expression.right);
  }
  return false;
}

function hasChildren(jsx: t.JSXElement): boolean {
  for (const child of jsx.children) {
    if (t.isJSXText(child)) {
      if (jsxText(child.value) !== "") return true;
    } else if (t.isJSXExpressionContainer(child)) {
      if (!t.isJSXEmptyExpression(child.expression)) return true;
    } else {
      return true;
    }
  }
  return false;
}

class Emitter {
  readonly decls: t.Statement[] = [];
  readonly updates: t.Statement[] = [];
  readonly disposers: t.Statement[] = [];
  readonly reads = new Map<string, string[]>();
  private uid = 0;

  constructor(
    private readonly meta: Meta,
    private readonly ctx: t.Identifier,
    private readonly stateName: string | undefined,
  ) {}

  emitRoot(node: t.JSXElement): t.Identifier {
    const name = node.openingElement.name;
    if (t.isJSXIdentifier(name) && /^[A-Z]/.test(name.name)) {
      throw new Bail("a component's root must be an element");
    }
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
        if (isConditionalWithJsx(expr)) {
          this.emitConditional(elId, expr);
          continue;
        }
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
        const childName = child.openingElement.name;
        if (t.isJSXIdentifier(childName) && /^[A-Z]/.test(childName.name)) {
          this.emitChild(elId, child);
          continue;
        }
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

  /** Compile one JSX branch into an inline component descriptor. It closes over
   *  the parent's `props`/`state` bindings, so it declares no reads of its own —
   *  the parent's read set includes the branch's and drives it. */
  private emitBranch(jsx: t.JSXElement): t.ObjectExpression {
    const branch = new Emitter(this.meta, this.ctx, this.stateName);
    const root = branch.emitRoot(jsx);
    for (const segments of branch.reads.values()) this.addRead(segments);

    const create = t.functionExpression(
      null,
      [t.identifier("_ctx"), t.identifier("_props"), t.identifier("_state")],
      t.blockStatement([
        ...branch.decls,
        t.returnStatement(
          t.objectExpression([
            t.objectProperty(t.identifier("node"), root),
            t.objectProperty(
              t.identifier("update"),
              t.functionExpression(
                null,
                [t.identifier("_props"), t.identifier("_state")],
                t.blockStatement(branch.updates),
              ),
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
      ]),
    );

    return t.objectExpression([
      t.objectProperty(t.identifier("reads"), t.arrayExpression([])),
      t.objectProperty(t.identifier("create"), create),
    ]);
  }

  private emitConditional(container: t.Identifier, expression: t.Expression): void {
    let condition: t.Expression;
    let whenTrue: t.JSXElement | null;
    let whenFalse: t.JSXElement | null;

    if (t.isConditionalExpression(expression)) {
      condition = expression.test;
      whenTrue = asBranch(expression.consequent);
      whenFalse = asBranch(expression.alternate);
    } else if (t.isLogicalExpression(expression) && expression.operator === "&&") {
      condition = expression.left;
      whenTrue = asBranch(expression.right);
      whenFalse = null;
    } else {
      throw new Bail("unsupported conditional form");
    }
    if (!whenTrue && !whenFalse) throw new Bail("conditional has no element branch");

    const anchorId = this.next("anchor");
    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(anchorId, this.call("anchor", [this.doc()])),
      ]),
    );
    this.decls.push(this.append(container, anchorId));

    this.meta.used.add("Condition");
    const conditionId = this.next("cond");
    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          conditionId,
          t.newExpression(t.identifier("Condition"), [container, anchorId]),
        ),
      ]),
    );

    const trueId = whenTrue ? this.next("branch") : null;
    if (whenTrue && trueId) {
      this.decls.push(
        t.variableDeclaration("const", [t.variableDeclarator(trueId, this.emitBranch(whenTrue))]),
      );
    }
    const falseId = whenFalse ? this.next("branch") : null;
    if (whenFalse && falseId) {
      this.decls.push(
        t.variableDeclaration("const", [t.variableDeclarator(falseId, this.emitBranch(whenFalse))]),
      );
    }

    const setStatement = (cond: t.Expression) =>
      t.expressionStatement(
        t.callExpression(t.memberExpression(conditionId, t.identifier("set")), [
          cond,
          trueId
            ? t.arrowFunctionExpression([], this.call("mountChild", [this.ctx, trueId, t.identifier("undefined")]))
            : t.nullLiteral(),
          falseId
            ? t.arrowFunctionExpression([], this.call("mountChild", [this.ctx, falseId, t.identifier("undefined")]))
            : t.nullLiteral(),
        ]),
      );

    this.decls.push(setStatement(condition));
    this.updates.push(setStatement(t.cloneNode(condition, true)));
    this.disposers.push(
      t.expressionStatement(
        t.callExpression(t.memberExpression(conditionId, t.identifier("dispose")), []),
      ),
    );
    this.collectReads(condition);
  }

  /** Emit a props-only child component: `mountChild` once, `update` its props,
   *  and dispose it with the parent. */
  private emitChild(parent: t.Identifier, jsx: t.JSXElement): void {
    const nameNode = jsx.openingElement.name;
    if (!t.isJSXIdentifier(nameNode)) throw new Bail("unsupported component reference");
    const name = nameNode.name;

    const info = this.meta.local.get(name);
    if (!info) throw new Bail(`child component ${name} is not declared in this module`);
    if (info.state) throw new Bail(`child component ${name} reads a slice; only props-only children are supported yet`);
    if (hasChildren(jsx)) throw new Bail("children passed to components are not supported yet");

    const props = this.buildProps(jsx);
    const childId = this.next("child");
    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          childId,
          this.call("mountChild", [this.ctx, t.identifier(name), t.cloneNode(props, true)]),
        ),
      ]),
    );
    this.decls.push(this.append(parent, t.memberExpression(childId, t.identifier("node"))));
    this.updates.push(
      t.expressionStatement(
        t.callExpression(t.memberExpression(childId, t.identifier("update")), [
          t.cloneNode(props, true),
        ]),
      ),
    );
    this.disposers.push(
      t.expressionStatement(
        t.callExpression(t.memberExpression(childId, t.identifier("dispose")), []),
      ),
    );
  }

  private buildProps(jsx: t.JSXElement): t.ObjectExpression {
    const properties: t.ObjectProperty[] = [];
    for (const attr of jsx.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attr)) throw new Bail("spread props are not supported yet");
      const nameNode = attr.name;
      if (!t.isJSXIdentifier(nameNode)) throw new Bail("namespaced props are not supported");
      const key = nameNode.name;
      if (key === "key") continue;

      let value: t.Expression;
      if (attr.value == null) {
        value = t.booleanLiteral(true);
      } else if (t.isStringLiteral(attr.value)) {
        value = t.stringLiteral(attr.value.value);
      } else if (t.isJSXExpressionContainer(attr.value)) {
        if (t.isJSXEmptyExpression(attr.value.expression)) continue;
        value = attr.value.expression as t.Expression;
        this.collectReads(value);
      } else {
        throw new Bail("unsupported prop value");
      }

      properties.push(
        t.objectProperty(
          t.isValidIdentifier(key) ? t.identifier(key) : t.stringLiteral(key),
          value,
        ),
      );
    }
    return t.objectExpression(properties);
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
  const hasProps = propsParam != null;
  if (hasProps && !t.isIdentifier(propsParam) && !t.isObjectPattern(propsParam)) {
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

  const createBody: t.Statement[] = [];
  if (hasProps) {
    createBody.push(
      t.variableDeclaration("let", [
        t.variableDeclarator(t.cloneNode(propsParam, true) as t.LVal, props0),
      ]),
    );
  }
  if (stateName) {
    createBody.push(
      t.variableDeclaration("let", [
        t.variableDeclarator(t.identifier(stateName), state0),
      ]),
    );
  }
  createBody.push(...emitter.decls);

  const updateBody: t.Statement[] = [];
  if (hasProps) {
    updateBody.push(
      t.expressionStatement(
        t.assignmentExpression("=", t.cloneNode(propsParam, true) as t.LVal, t.identifier("_props")),
      ),
    );
  }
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
              ...emitter.disposers,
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
        enter(path: NodePath<t.Program>, state: any) {
          const local = new Map<string, { state: boolean }>();
          for (const statement of path.node.body) {
            const declaration =
              t.isExportNamedDeclaration(statement) && statement.declaration
                ? statement.declaration
                : statement;
            if (t.isFunctionDeclaration(declaration) && declaration.id && isComponentShaped(declaration)) {
              local.set(declaration.id.name, { state: declaration.params.length > 1 });
            }
          }
          state.f10 = { components: [], diagnostics: [], used: new Set<string>(), local } as Meta;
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
