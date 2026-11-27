# f10 — Architecture

The system's components, their responsibilities, and the contracts between them.
The *user-facing* component model lives in [DESIGN.md](./DESIGN.md) and
[examples/todos.tsx](./examples/todos.tsx); this document is about the machinery.

## Packages

| Package | Responsibility | Depends on |
| --- | --- | --- |
| `f10` | Public entry. Re-exports `mount` and types; subpath exports `./jsx-runtime` and `./jsx-dev-runtime` so `tsc`'s JSX check resolves and untransformed code still runs. | `runtime`, `jsx-runtime` |
| `runtime` | The engine: mount, store binding, changed-path walk, graph, patch loop, regions, islands, DOM ops. | `f10/jsx-runtime` (types only) |
| `compiler` | The TS transformer: schema extraction, read analysis, codegen, diagnostics. | `typescript` |
| `build` | Bundler plugins wiring the transformer into a build (Vite first). | `compiler` |
| `examples` | Spec fixtures the compiler and runtime are both built against. | `f10` |

Not yet a package: `testing` helpers (see v0 non-goals).

## Runtime internals

| Module | Responsibility | Interface |
| --- | --- | --- |
| `mount` | Public entry. Creates the root instance, runs the first render, subscribes to the store. | `mount(App, store) => Root` |
| `store` | Binds to the RTK store; captures `(prev, next)` per dispatch. | `subscribe(store, onChange)` |
| `walk` | Diffs two structurally-shared states into **changed paths** (slice → field → key). | `diff(prev, next) => Path[]` |
| `graph` | The path → hole registrations. Holes are added on mount, removed on unmount. | `index(path, hole) / unindex(path, hole)` |
| `patch` | Drains changed paths, looked up in the graph, into affected hole writers. | `flush(paths)` |
| `dom` | The op primitives compiled code is allowed to call. | `create, text, attr, prop, class, listen, insert, remove, move` |
| `region` | Conditional regions (mount/unmount a branch) and keyed list regions (mount/update/move/remove items). | `region(anchor, ...)` |
| `instance` | Per-instance record: DOM roots, slot cells, child instances, anchors. | `Instance` |
| `islands` | The impure boundary: mount/update/unmount hooks for declared effects. | `island(spec)` |
| `schedule` | Batching. v0: one dispatch = one synchronous pass; hooks here for later coalescing. | `enqueue(fn)` |

The runtime is small and has no knowledge of the *shape* of any app — it knows
paths, holes, and DOM. All shape lives in compiled code.

## Compiler passes

| Pass | Responsibility |
| --- | --- |
| `schema` | Read the slice registry; derive the **path space** and the **action set**. |
| `analyze` | Per view: collect reads (paths), props, derived nodes, structural constructs, handlers → an IR. |
| `emit` | Lower the IR → `create`/`update` + hole registrations tagged with their source paths. |
| `transform` | The TS transformer entry (`before` on the JSX AST); plugin glue; source maps. |
| `diagnostics` | Errors and bail-outs: what the compiler refuses, and what it degrades. |

## Contracts

### 1. Op API — what compiled code may call

Compiled code never touches the DOM directly; it calls `runtime.dom` ops, which
gives the runtime one place to instrument, batch, and (later) hydrate. This is
the boundary that keeps emitted code small and verifiable.

### 2. Component descriptor — what a compiled component exports

```
create(ctx, props, state) => Instance
update(ctx, inst, props, state) => void
reads: Path[]
```

`reads` is the derived read set — the paths this component's holes subscribe to.
It is metadata the runtime consumes, not something the author writes.

### 3. Hole registration

Every hole is emitted with the path(s) it reads. The runtime indexes holes by
path as instances mount, so a changed path maps directly to the writers to run —
no search, no tracking.

### 4. Call-site binding

A parent's markup site resolves, at compile time: the child component, its props
(values, action creators — assigned directly), and its state projection (bound to
root paths via the slice registry). This is where the "flatten the binding"
behavior lives.

## Data flow

**Build time**

```
TS AST ──schema──▶ path space + action set
       ──analyze──▶ per-view IR (reads, props, derived nodes, regions, handlers)
       ──emit─────▶ create/update + hole registrations + reads metadata
       ──transform▶ JS (+ source map)
```

**Run time**

```
dispatch ──▶ store reduces ──▶ walk(prev, next) ──▶ changed paths
                                                   │
                                          graph lookup
                                                   │
                                    affected holes ──▶ writers ──▶ dom ops
```

## v0 non-goals (not components yet)

SSR / hydration, devtools, HMR, source maps beyond trivial, transitions,
async islands, and any keyed-read granularity finer than `(container, key)`.
Each is a later component, not a redesign.
