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

interface ComponentInfo {
  state: boolean;
  slicePath: string[] | null;
}

interface Meta {
  components: string[];
  diagnostics: Diagnostic[];
  used: Set<string>;
  local: Map<string, ComponentInfo>;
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
  const body = fn.body.body;
  if (body.length === 0) return false;
  const last = body[body.length - 1];
  if (!t.isReturnStatement(last) || !t.isJSXElement(last.argument)) return false;
  for (let i = 0; i < body.length - 1; i++) {
    const statement = body[i];
    if (!t.isVariableDeclaration(statement)) return false;
    if (statement.kind !== "const" && statement.kind !== "let") return false;
  }
  return true;
}

function unwrapExport(statement: t.Statement): t.Statement {
  if (t.isExportNamedDeclaration(statement) && statement.declaration) return statement.declaration;
  return statement;
}

/** `todosSlice.reducer` (a value position) -> `todosSlice`. */
function sliceIdentFromReducerMember(node: t.Node): string | null {
  if (!t.isMemberExpression(node)) return null;
  if (t.isIdentifier(node.object) && t.isIdentifier(node.property) && node.property.name === "reducer") {
    return node.object.name;
  }
  return null;
}

/** `typeof todosSlice.reducer` (a type position) -> `todosSlice`. */
function sliceIdentFromQuery(exprName: t.Node): string | null {
  if (t.isIdentifier(exprName)) return exprName.name;
  if (t.isTSQualifiedName(exprName) && t.isIdentifier(exprName.left)) return exprName.left.name;
  return null;
}

/** Resolve a state parameter's type annotation to the slice identifier it names,
 *  following simple `type X = ReturnType<typeof slice.reducer>` aliases. */
function sliceIdentFromType(node: t.Node | null | undefined, aliases: Map<string, string>): string | null {
  if (!node || !t.isTSTypeReference(node)) return null;
  if (t.isIdentifier(node.typeName) && node.typeName.name === "ReturnType") {
    const param = node.typeParameters?.params[0];
    if (param && t.isTSTypeQuery(param)) return sliceIdentFromQuery(param.exprName);
    return null;
  }
  if (t.isIdentifier(node.typeName)) return aliases.get(node.typeName.name) ?? null;
  return null;
}

function resolveSlicePath(
  param: t.Node,
  aliases: Map<string, string>,
  reducerMap: Map<string, string>,
): string[] | null {
  if (!t.isIdentifier(param) || !param.typeAnnotation) return null;
  const annotation = param.typeAnnotation;
  if (!t.isTSTypeAnnotation(annotation)) return null;
  const ident = sliceIdentFromType(annotation.typeAnnotation, aliases);
  if (!ident) return null;
  const key = reducerMap.get(ident);
  return key ? [key] : null;
}

/** Find `configureStore({ reducer: { key: <slice>.reducer } })` and map each
 *  slice identifier to its key in the root state. */
function collectReducerMap(
  program: t.Node,
  into: Map<string, string>,
  reducerAlias: Map<string, string>,
): void {
  walk(program, (node) => {
    if (!t.isCallExpression(node)) return;
    if (!t.isIdentifier(node.callee)) return;
    if (node.callee.name !== "configureStore" && node.callee.name !== "createStore") return;
    const arg = node.arguments[0];
    if (!arg || !t.isObjectExpression(arg)) return;
    let reducer: t.Node | null = null;
    for (const property of arg.properties) {
      if (t.isObjectProperty(property) && t.isIdentifier(property.key) && property.key.name === "reducer") {
        reducer = property.value;
      }
    }
    if (!reducer || !t.isObjectExpression(reducer)) return;
    for (const entry of reducer.properties) {
      if (!t.isObjectProperty(entry)) continue;
      const key = t.isIdentifier(entry.key)
        ? entry.key.name
        : t.isStringLiteral(entry.key)
          ? entry.key.value
          : null;
      if (!key) continue;
      let ident = sliceIdentFromReducerMember(entry.value);
      if (!ident && t.isIdentifier(entry.value)) ident = reducerAlias.get(entry.value.name) ?? null;
      if (ident) into.set(ident, key);
    }
  });
}

function extractKey(jsx: t.JSXElement): t.Expression | null {
  for (const attr of jsx.openingElement.attributes) {
    if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === "key") {
      const value = attr.value;
      if (value && t.isJSXExpressionContainer(value) && !t.isJSXEmptyExpression(value.expression)) {
        return value.expression as t.Expression;
      }
      return null;
    }
  }
  return null;
}

function isListExpression(expression: t.Expression): expression is t.CallExpression {
  if (!t.isCallExpression(expression)) return false;
  const callee = expression.callee;
  if (!t.isMemberExpression(callee)) return false;
  if (!t.isIdentifier(callee.property) || callee.property.name !== "map") return false;
  const fn = expression.arguments[0];
  return (
    (t.isArrowFunctionExpression(fn) || t.isFunctionExpression(fn)) &&
    fn.params.length === 1 &&
    t.isIdentifier(fn.params[0])
  );
}

// --- reducer rewriting (the Immer-shaped subset) ----------------------------

function unsupported(what: string): never {
  throw new Error(
    `f10: unsupported reducer statement (${what}). Reducers must be simple ` +
      `immutable updates: assign to a \`state.field\`, or call push/unshift/pop/shift on one.`,
  );
}

function isStateField(node: t.Node): node is t.MemberExpression {
  return (
    t.isMemberExpression(node) &&
    !node.computed &&
    t.isIdentifier(node.object) &&
    node.object.name === "state" &&
    t.isIdentifier(node.property)
  );
}

function stateField(name: string): t.MemberExpression {
  return t.memberExpression(t.identifier("state"), t.identifier(name));
}

/** `state.f = v`  ->  `state = { ...state, f: v }` */
function assignField(field: string, value: t.Expression): t.Statement {
  return t.expressionStatement(
    t.assignmentExpression(
      "=",
      t.identifier("state"),
      t.objectExpression([
        t.spreadElement(t.identifier("state")),
        t.objectProperty(
          t.isValidIdentifier(field) ? t.identifier(field) : t.stringLiteral(field),
          value,
        ),
      ]),
    ),
  );
}

function transformReducerStatement(statement: t.Statement): t.Statement {
  if (!t.isExpressionStatement(statement)) return unsupported(statement.type);
  const expression = statement.expression;

  if (t.isAssignmentExpression(expression) && expression.operator === "=") {
    if (!isStateField(expression.left)) unsupported("assignment target must be state.field");
    return assignField((expression.left.property as t.Identifier).name, expression.right);
  }

  if (t.isCallExpression(expression) && t.isMemberExpression(expression.callee)) {
    const method = expression.callee.property;
    const target = expression.callee.object;
    if (t.isIdentifier(method) && isStateField(target)) {
      const field = (target.property as t.Identifier).name;
      const args = expression.arguments.filter(
        (argument): argument is t.Expression | t.SpreadElement => !t.isArgumentPlaceholder(argument),
      );
      const sliceOf = (from: t.Expression, to?: t.Expression) =>
        t.callExpression(t.memberExpression(stateField(field), t.identifier("slice")), [
          from,
          ...(to ? [to] : []),
        ]);

      switch (method.name) {
        case "push":
          return assignField(field, t.arrayExpression([t.spreadElement(stateField(field)), ...args]));
        case "unshift":
          return assignField(field, t.arrayExpression([...args, t.spreadElement(stateField(field))]));
        case "pop":
          return assignField(field, sliceOf(t.numericLiteral(0), t.unaryExpression("-", t.numericLiteral(1))));
        case "shift":
          return assignField(field, sliceOf(t.numericLiteral(1)));
      }
    }
  }

  return unsupported(expression.type);
}

function rewriteReducerBody(body: t.BlockStatement): t.BlockStatement {
  const statements = body.body.map(transformReducerStatement);
  statements.push(t.returnStatement(t.identifier("state")));
  return t.blockStatement(statements);
}

function requireStateParam(params: readonly t.Node[], label: string): void {
  const first = params[0];
  if (!first || !t.isIdentifier(first) || first.name !== "state") {
    unsupported(`${label}: the first reducer parameter must be named \`state\``);
  }
}

/** Rewrite a `createSlice({ reducers })` argument so each reducer returns state. */
function rewriteCreateSlice(call: t.CallExpression): void {
  const arg = call.arguments[0];
  if (!arg || !t.isObjectExpression(arg)) return;

  let reducers: t.ObjectExpression | null = null;
  for (const property of arg.properties) {
    if (
      t.isObjectProperty(property) &&
      t.isIdentifier(property.key) &&
      property.key.name === "reducers" &&
      t.isObjectExpression(property.value)
    ) {
      reducers = property.value;
    }
  }
  if (!reducers) return;

  reducers.properties = reducers.properties.map((property) => {
    if (t.isObjectMethod(property)) {
      requireStateParam(property.params, "reducer");
      return t.objectMethod("method", property.key, property.params, rewriteReducerBody(property.body));
    }
    if (t.isObjectProperty(property) && t.isFunctionExpression(property.value)) {
      requireStateParam(property.value.params, "reducer");
      return t.objectProperty(
        property.key,
        t.functionExpression(null, property.value.params, rewriteReducerBody(property.value.body)),
      );
    }
    return unsupported("reducers must be methods");
  });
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

  emitRoot(node: t.JSXElement): t.Expression {
    const name = node.openingElement.name;
    if (t.isJSXIdentifier(name) && /^[A-Z]/.test(name.name)) {
      const childId = this.emitChild(null, node);
      return t.memberExpression(childId, t.identifier("node"));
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
        if (isListExpression(expr)) {
          this.emitList(elId, expr);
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
    if (t.isArrowFunctionExpression(action) || t.isFunctionExpression(action)) {
      throw new Bail("handlers must be actions, not closures");
    }
    const event = key.slice(2).toLowerCase();
    const dispatch = t.memberExpression(this.ctx, t.identifier("dispatch"));
    const eventParam = t.identifier("_event");

    // A *called* creator carries a static payload; a *bare* creator is dispatched
    // with the event's value. Either way the handler stays closure-free.
    const payload: t.Expression = t.isCallExpression(action)
      ? action
      : t.callExpression(action, [
          this.call("eventValue", [t.memberExpression(eventParam, t.identifier("target"))]),
        ]);

    const body: t.Statement[] = [];
    if (event === "submit") {
      // Subscribing to a form's submit means taking it over.
      body.push(
        t.expressionStatement(
          t.callExpression(t.memberExpression(eventParam, t.identifier("preventDefault")), []),
        ),
      );
    }
    body.push(t.expressionStatement(t.callExpression(dispatch, [payload])));
    const handler = t.arrowFunctionExpression([eventParam], t.blockStatement(body));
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
                  ...branch.disposers,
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

  /** Emit a child component: `mountChild` once, `update` its props, dispose it
   *  with the parent. A child that reads a slice gets its resolved `slicePath`. */
  private emitChild(parent: t.Identifier | null, jsx: t.JSXElement): t.Identifier {
    const nameNode = jsx.openingElement.name;
    if (!t.isJSXIdentifier(nameNode)) throw new Bail("unsupported component reference");
    const name = nameNode.name;

    const info = this.meta.local.get(name);
    if (!info) throw new Bail(`child component ${name} is not declared in this module`);
    if (hasChildren(jsx)) throw new Bail("children passed to components are not supported yet");

    let slice: t.ArrayExpression | null = null;
    if (info.state) {
      if (!info.slicePath) {
        throw new Bail(`child component ${name}: could not resolve which slice it reads`);
      }
      slice = t.arrayExpression(info.slicePath.map((key) => t.stringLiteral(key)));
    }

    const props = this.buildProps(jsx);
    const childId = this.next("child");
    const args: t.Expression[] = [this.ctx, t.identifier(name), t.cloneNode(props, true)];
    if (slice) args.push(t.cloneNode(slice, true));

    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(childId, this.call("mountChild", args)),
      ]),
    );
    if (parent) {
      this.decls.push(this.append(parent, t.memberExpression(childId, t.identifier("node"))));
    }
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
    return childId;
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

  /** Emit a keyed list region from `array.map(item => <element key={…} />)`. */
  private emitList(parent: t.Identifier, expression: t.CallExpression): void {
    const callee = expression.callee as t.MemberExpression;
    const array = callee.object as t.Expression;
    const fn = expression.arguments[0] as t.ArrowFunctionExpression | t.FunctionExpression;
    const paramName = (fn.params[0] as t.Identifier).name;

    let jsx: t.JSXElement | null = null;
    if (t.isJSXElement(fn.body)) {
      jsx = fn.body;
    } else if (t.isBlockStatement(fn.body)) {
      const statements = fn.body.body;
      if (
        statements.length === 1 &&
        t.isReturnStatement(statements[0]) &&
        t.isJSXElement(statements[0].argument)
      ) {
        jsx = statements[0].argument;
      }
    }
    if (!jsx) throw new Bail("list items must return a single element");

    const keyExpression = extractKey(jsx);
    if (!keyExpression) throw new Bail("list items need a key");

    const item = new Emitter(this.meta, this.ctx, this.stateName);
    const itemRoot = item.emitRoot(jsx);
    for (const segments of item.reads.values()) this.addRead(segments);

    const renderer = t.arrowFunctionExpression(
      [t.identifier(paramName)],
      t.blockStatement([
        ...item.decls,
        t.returnStatement(
          t.objectExpression([
            t.objectProperty(t.identifier("node"), itemRoot),
            t.objectProperty(
              t.identifier("update"),
              t.functionExpression(
                null,
                [t.identifier("_item")],
                t.blockStatement([
                  t.expressionStatement(
                    t.assignmentExpression("=", t.identifier(paramName), t.identifier("_item")),
                  ),
                  ...item.updates,
                ]),
              ),
            ),
            t.objectProperty(
              t.identifier("dispose"),
              t.functionExpression(
                null,
                [],
                t.blockStatement([
                  ...item.disposers,
                  t.expressionStatement(
                    t.callExpression(t.memberExpression(itemRoot, t.identifier("remove")), []),
                  ),
                ]),
              ),
            ),
          ]),
        ),
      ]),
    );

    const itemsId = this.next("items");
    const instancesId = this.next("instances");
    const anchorId = this.next("anchor");
    const regionId = this.next("region");
    const syncId = this.next("sync");

    const get = (id: t.Identifier, key: t.Identifier) =>
      t.callExpression(t.memberExpression(id, t.identifier("get")), [key]);

    this.decls.push(
      t.variableDeclaration("let", [
        t.variableDeclarator(itemsId, t.newExpression(t.identifier("Map"), [])),
      ]),
      t.variableDeclaration("const", [
        t.variableDeclarator(instancesId, t.newExpression(t.identifier("Map"), [])),
      ]),
      t.variableDeclaration("const", [t.variableDeclarator(anchorId, this.call("anchor", [this.doc()]))]),
      this.append(parent, anchorId),
    );

    this.meta.used.add("ListRegion");
    this.decls.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          regionId,
          t.newExpression(t.identifier("ListRegion"), [
            parent,
            anchorId,
            t.objectExpression([
              t.objectProperty(
                t.identifier("create"),
                t.functionExpression(
                  null,
                  [t.identifier("key")],
                  t.blockStatement([
                    t.variableDeclaration("const", [
                      t.variableDeclarator(
                        t.identifier("_item"),
                        t.callExpression(renderer, [get(itemsId, t.identifier("key"))]),
                      ),
                    ]),
                    t.expressionStatement(
                      t.callExpression(t.memberExpression(instancesId, t.identifier("set")), [
                        t.identifier("key"),
                        t.identifier("_item"),
                      ]),
                    ),
                    t.returnStatement(
                      t.memberExpression(t.identifier("_item"), t.identifier("node")),
                    ),
                  ]),
                ),
              ),
              t.objectProperty(
                t.identifier("update"),
                t.functionExpression(
                  null,
                  [t.identifier("key")],
                  t.blockStatement([
                    t.expressionStatement(
                      t.callExpression(
                        t.memberExpression(get(instancesId, t.identifier("key")), t.identifier("update")),
                        [get(itemsId, t.identifier("key"))],
                      ),
                    ),
                  ]),
                ),
              ),
              t.objectProperty(
                t.identifier("remove"),
                t.functionExpression(
                  null,
                  [t.identifier("key")],
                  t.blockStatement([
                    t.variableDeclaration("const", [
                      t.variableDeclarator(
                        t.identifier("_item"),
                        get(instancesId, t.identifier("key")),
                      ),
                    ]),
                    t.ifStatement(
                      t.identifier("_item"),
                      t.expressionStatement(
                        t.callExpression(
                          t.memberExpression(t.identifier("_item"), t.identifier("dispose")),
                          [],
                        ),
                      ),
                    ),
                    t.expressionStatement(
                      t.callExpression(t.memberExpression(instancesId, t.identifier("delete")), [
                        t.identifier("key"),
                      ]),
                    ),
                  ]),
                ),
              ),
            ]),
          ]),
        ),
      ]),
    );

    this.decls.push(
      t.functionDeclaration(
        t.identifier(syncId.name),
        [],
        t.blockStatement([
          t.expressionStatement(
            t.assignmentExpression(
              "=",
              itemsId,
              t.newExpression(t.identifier("Map"), [
                t.callExpression(
                  t.memberExpression(t.cloneNode(array, true), t.identifier("map")),
                  [
                    t.arrowFunctionExpression(
                      [t.identifier(paramName)],
                      t.arrayExpression([t.cloneNode(keyExpression, true), t.identifier(paramName)]),
                    ),
                  ],
                ),
              ]),
            ),
          ),
          t.expressionStatement(
            t.callExpression(t.memberExpression(regionId, t.identifier("reconcile")), [
              t.arrayExpression([
                t.spreadElement(
                  t.callExpression(t.memberExpression(itemsId, t.identifier("keys")), []),
                ),
              ]),
            ]),
          ),
        ]),
      ),
    );
    this.decls.push(t.expressionStatement(t.callExpression(t.identifier(syncId.name), [])));
    this.updates.push(t.expressionStatement(t.callExpression(t.identifier(syncId.name), [])));
    this.disposers.push(
      t.expressionStatement(
        t.callExpression(t.memberExpression(regionId, t.identifier("dispose")), []),
      ),
    );
    this.collectReads(array);
  }

  /** Public wrapper so the body compiler can contribute reads. */
  collect(node: t.Node): void {
    this.collectReads(node);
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

  const statements = (fn.body as t.BlockStatement).body;
  const jsx = (statements[statements.length - 1] as t.ReturnStatement).argument as t.JSXElement;
  const leading = statements
    .slice(0, -1)
    .filter((statement): statement is t.VariableDeclaration => t.isVariableDeclaration(statement));

  const ctx = t.identifier("ctx");
  const emitter = new Emitter(meta, ctx, stateName);
  const root = emitter.emitRoot(jsx);

  const derivedNames: string[] = [];
  const derivedAssignments: t.Statement[] = [];
  for (const declaration of leading) {
    for (const declarator of declaration.declarations) {
      if (!t.isIdentifier(declarator.id) || !declarator.init) {
        throw new Bail("derived values must be simple `const name = expression` declarations");
      }
      derivedNames.push(declarator.id.name);
      derivedAssignments.push(
        t.expressionStatement(
          t.assignmentExpression("=", t.identifier(declarator.id.name), declarator.init),
        ),
      );
      emitter.collect(declarator.init);
    }
  }

  const props0 = t.identifier("_props0");
  const state0 = t.identifier("_state0");

  const computePrelude: t.Statement[] = [];
  let computeCall: t.Statement | null = null;
  if (derivedNames.length > 0) {
    computePrelude.push(
      t.variableDeclaration(
        "let",
        derivedNames.map((name) => t.variableDeclarator(t.identifier(name))),
      ),
      t.functionDeclaration(t.identifier("_compute"), [], t.blockStatement(derivedAssignments)),
    );
    computeCall = t.expressionStatement(t.callExpression(t.identifier("_compute"), []));
  }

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
  createBody.push(...computePrelude);
  if (computeCall) createBody.push(computeCall);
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
  if (computeCall) updateBody.push(t.cloneNode(computeCall, true));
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
          const aliases = new Map<string, string>();
          const reducerAlias = new Map<string, string>();
          const reducerMap = new Map<string, string>();
          const body = path.node.body;

          for (const statement of body) {
            const declaration = unwrapExport(statement);
            if (t.isTSTypeAliasDeclaration(declaration)) {
              const ident = sliceIdentFromType(declaration.typeAnnotation, aliases);
              if (ident) aliases.set(declaration.id.name, ident);
              continue;
            }
            if (t.isVariableDeclaration(declaration)) {
              for (const declarator of declaration.declarations) {
                if (t.isIdentifier(declarator.id) && declarator.init) {
                  const ident = sliceIdentFromReducerMember(declarator.init);
                  if (ident) reducerAlias.set(declarator.id.name, ident);
                }
              }
            }
          }

          collectReducerMap(path.node, reducerMap, reducerAlias);

          const local = new Map<string, ComponentInfo>();
          for (const statement of body) {
            const declaration = unwrapExport(statement);
            if (t.isFunctionDeclaration(declaration) && declaration.id && isComponentShaped(declaration)) {
              const stateParam = declaration.params[1];
              local.set(declaration.id.name, {
                state: stateParam != null,
                slicePath: stateParam ? resolveSlicePath(stateParam, aliases, reducerMap) : null,
              });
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
      CallExpression(path: NodePath<t.CallExpression>) {
        const callee = path.node.callee;
        if (t.isIdentifier(callee) && callee.name === "createSlice") rewriteCreateSlice(path.node);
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
