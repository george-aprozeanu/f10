# f10

A compiled, immediate-mode UI framework for TypeScript.

React's authoring model — colocated markup/behavior/styles, and immediate-mode
rendering — with a compiler instead of an engine: no virtual DOM, no tree diff,
no runtime dependency tracking. State is one slice-based store; views are pure
functions of it; the compiler emits direct DOM `create`/`update` plus a static
map from state paths to the holes that read them.

Start with **[DESIGN.md](./DESIGN.md)**.

Status: design phase.
