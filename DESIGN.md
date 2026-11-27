# f10

A compiled, immediate-mode UI framework for TypeScript.

## Summary

f10 keeps the two things people like about React — **colocation** (markup, behavior, and styles in one place, in one language) and **immediate mode** ("say what should be on screen, every update") — and replaces React's engine with a compiler.

A view is a pure function from a single, immutable, slice-based store to markup. The compiler turns each markup site into direct DOM `create`/`update` code, plus a statically-derived map from state paths to the holes that read them. There is no virtual DOM, no tree diff, and no runtime dependency tracking. An update is a single dispatch: reduce, walk the structurally-shared state for changed paths, patch the holes subscribed to them.

The design collapses to one thesis:

> **Structure is selected, never computed. State is declared, never inferred.**

## Goals and non-goals

### Goals

1. **Immediate-mode authoring.** A view is a function of state; there is no imperative reconciliation to write by hand.
2. **Colocation.** Markup, behavior, and styles live together, in TypeScript, without leaving the language.
3. **Compiled DOM.** No VDOM, no element-tree allocation, no diff. Per-site `create`/`update`.
4. **Static reactivity.** The path→hole dependency graph is derived at build time from declared reads. No signals, no proxies, no inferred memoization.
5. **Observable state.** All state is one immutable, serializable store (Redux/RTK-flavored, slice-based), so DevTools, time travel, HMR, and SSR keep working.
6. **A small runtime.** The shipped runtime does three things: store subscription, the changed-path walk, and the patch loop.

### Non-goals (deliberate trade-offs)

- **No concurrency.** No time-slicing, no priorities, no lanes. Rendering is synchronous. This deletes the entire scheduler.
- **No runtime dependency tracking.** No signals or proxies; reactivity is a build-time product.
- **No React compatibility.** This is a different engine with a different state model, not a drop-in.
- **No proof of purity.** Purity is obtained structurally (by scope), not proven; the compiler bails out where it cannot see.

## The model

### State: slices are the single source of truth

- State is one immutable tree composed from **slices** (RTK flavor): `createSlice({ initialState, reducers })`.
- Slices are **statically registered**. The registry is the app's schema; the path space is recovered *syntactically* from each slice's `initialState` — no type checker.
- Updates happen only through **actions**. Each reducer is pure; the compiler rewrites Immer-style bodies into explicit immutable updates, so there is no Immer at runtime.
- Consequences: the state shape is knowable to the compiler; the action set is a closed union; a change is a new tree that differs from the old in O(changed).

### Views: pure functions of state

- A view is `(state) => Markup`, compiled.
- **Reads are paths.** Every read of state in a view is a static path, or a call whose arguments are paths. That read set is the query set.
- **Structure is selected, never computed.** Variation is confined to conditionals over discriminated unions and keyed lists. Each branch/region compiles to a template.
- **Markup is not an inspectable value.** A markup site compiles to a `create`/`update` pair; markup does not flow as an opaque tree.

### Effects: the impure boundary

- Anything impure — DOM interop, focus, animation, timers, network — lives in an explicitly declared **island**, outside the pure view graph.
- The view is a **capability-free module**: no ambient `document`/`fetch`/`Date.now`, and imports only from a declared-pure graph. Impurity is *unrepresentable*, not merely prohibited.

## What the compiler sees

Three anchors in otherwise-normal TypeScript:

1. the **slice registry** → schema + action union
2. **view functions** → markup sites + reads
3. **islands** → the impure boundary

Everything else is plain TS, passed through and treated as pure-but-opaque.

**The compiler needs no type checker.** All three anchors are recoverable from
syntax alone:

- the **schema** comes from the store's reducer map (`createStore({ reducer:
  { todos: todosSlice.reducer } })`), each slice's `initialState` object literal
  (field names → the path space), and each slice's `reducers` keys (→ actions);
- a component's **state parameter** must *syntactically name* a registered slice —
  its type must bottom out, through simple aliases, in an expression naming the
  slice constant (`Slice<typeof todosSlice>`, `ReturnType<typeof
  todosSlice.reducer>`). General type inference is never required;
- a **read** is a property access on the state parameter, and a hole's
  **destination** (child vs attribute) is its JSX position.

Types are therefore for *authoring* (the editor checks the body) and for
diagnostics — never for code generation. That keeps the compiler **host-agnostic**
(Babel, Oxc, SWC, or tsc) and independent of TypeScript's transform API, which
TypeScript 7 removes.

## What the compiler emits

| Source | Output |
| --- | --- |
| markup site | `create(host)` + `update(instance, values)` writing DOM directly |
| view reads | entries in the **path → hole map** |
| conditional (union `switch`) | a region selected by discriminant tag |
| keyed list | a region with a keyed reconcile |
| event handler | a dispatch of an action creator |
| island | lifecycle hooks on the boundary |

Plus the runtime: store subscription, changed-path walk, patch loop.

## Update cycle

1. A DOM event dispatches an **action**.
2. The store reduces → a new, structurally-shared state tree.
3. The runtime walks the tree for reference-inequality, collecting **changed paths** (O(changed)).
4. Each changed path is looked up in the **path → hole map**.
5. Only the holes that read those paths re-evaluate; only those DOM nodes/attributes are written.
6. If a changed path feeds a *structural* hole (a discriminant or a list), that region re-selects or reconciles; otherwise it is a value write.

## Guarantees and their mechanisms

| Guarantee | How f10 gets it | Why not types alone |
| --- | --- | --- |
| Closed shape set | discriminated unions + `never` default, one module per union | TS unions are open and structural |
| Visible reads | compiled AST of the view | dynamic access hides reads |
| Slice binding | the state param's type names a registered slice | resolved without the type checker |
| Purity | capability-free view module + pure-import rule | TS has no effect system |
| Immutability | compiler rewrites Immer-style reducer bodies + `readonly` | `readonly` is shallow and erased |
| Serializable state | the store *is* a data structure | — |
| Runtime enforcement | islands + dev-time invariants | types are erased |

## The restriction set (the grammar)

**Shape**

- All markup at literal sites.
- Structural variation confined to: fragment, conditional, keyed list, component invocation.
- Element identity statically known; no runtime-computed tags.
- Recursion only through components.
- Markup is not an inspectable value.

**Values**

- Holes read only declared state paths, or pure helpers whose arguments are paths.
- Hole destinations are syntactically obvious.

**Purity boundary**

- View modules are capability-free and import only from a pure graph.
- Impurity is unrepresentable, not merely prohibited.

**Identity**

- Component identity is lexical.
- Lists are keyed by a visible projection.

## Compilation model

- **Toolchain:** a type-aware transformer — `ts.Program` for the schema, the AST for reads and codegen (the shape React Compiler uses).
- **Per site:** emit `create` (build the skeleton, mark the holes) and `update` (write the holes).
- **Regions:** each branch of a union `switch` is its own template; a keyed list is a region with a reconcile.
- **Granularity:** invalidation starts at the slice boundary and refines by structural sharing to fields; keyed-entry reads subscribe to `(container, key)` so only the changed entry invalidates.
- **Bail-outs:** code the compiler cannot see through is either rejected (preferred) or falls back to a slower path. The bail-out surface is the price of staying close to TypeScript.

## Open questions

1. **Anchor syntax.** JSX with a custom `jsxImportSource`, or tagged template literals (`html\`...\``)? JSX is more TS-native; template literals carry template identity for free.
2. **How much new syntax.** Pure pattern recognition (max compatibility, heuristic) vs. one controlled anchor (unambiguous, still TS).
3. **Ephemeral state.** Component-local state as a scoped slice, or a separate mechanism?
4. **Islands.** How small can the escape hatch be, and what is its surface?
5. **SSR / hydration.** Compiled `create` code can hydrate by claiming existing nodes; what must the store serialize?
6. **Dynamic keyed reads.** Confirm the `(container, key)` subscription in practice.

## Prior art

| System | What it contributes | What f10 changes |
| --- | --- | --- |
| React | colocation, immediate mode | keeps both; replaces the engine |
| Preact | proof the model is cheap | — |
| Lit | templates as identity-bearing values; positional holes | compiles them instead of dispatching at runtime |
| Svelte 5 | compiled DOM + runtime runes | replaces runes with a declared store graph |
| Solid | fine-grained updates | gets granularity from the store, not signals |
| Vue | compiler-guided patch flags | removes the runtime diff entirely |
| Angular Ivy / ivi | compiled create/update + re-run | adds declared, store-derived invalidation |
| Million | per-site codegen inside React | makes it the whole framework |
| Crank | coroutine-per-component state | rejects it: state lives in the store |
| Elm | model/update/view, static guarantees | keeps the architecture; borrows TS instead of a new language |

## Status

Design phase. Nothing implemented.
