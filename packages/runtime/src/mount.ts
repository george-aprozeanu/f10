import { diff } from "./diff";
import { Graph } from "./graph";
import { getAt, type Path } from "./paths";
import type { Component, ComponentContext, Instance, Store } from "./types";

export interface Child<P = unknown> {
  readonly node: Node;
  update(props: P): void;
  dispose(): void;
}

export function createContext(doc: Document, graph: Graph, store: Store): ComponentContext {
  return {
    doc,
    graph,
    getState: () => store.getState(),
    dispatch: (action) => {
      store.dispatch(action);
    },
  };
}

/**
 * Mount a child component whose state is a **projection** of the root state.
 *
 * `slicePath` is where the child's slice lives in the root tree (e.g.
 * `["todos"]`); the child's own `reads` are relative to that slice, and the
 * runtime prefixes them to subscribe against root paths. This is the runtime
 * half of "flatten the binding": the compiler resolves which slice a component
 * reads, and this turns a slice-relative read into a root-path subscription.
 */
export function mountChild<P, S>(
  ctx: ComponentContext,
  component: Component<P, S>,
  props: P,
  slicePath: Path = [],
): Child<P> {
  let current = props;
  const readState = () => getAt(ctx.getState(), slicePath) as S;

  const inner = component.create(ctx, current, readState());

  const dispose = ctx.graph.register(
    component.reads.map((read) => [...slicePath, ...read]),
    () => inner.update(current, readState()),
  );

  return {
    node: inner.node,
    update(nextProps: P) {
      current = nextProps;
      inner.update(current, readState());
    },
    dispose() {
      dispose();
      inner.dispose();
    },
  };
}

export interface Root {
  dispose(): void;
}

/** Mount a root component against a store into `host`. */
export function mount<P, S>(
  component: Component<P, S>,
  store: Store<S>,
  host: Element,
  props?: P,
): Root {
  const doc = host.ownerDocument;
  const graph = new Graph();
  const ctx = createContext(doc, graph, store as Store);

  const rootProps = (props ?? {}) as P;
  const inner: Instance<P, S> = component.create(ctx, rootProps, store.getState());
  host.appendChild(inner.node);

  const disposeReads = graph.register(component.reads, () => {
    inner.update(rootProps, store.getState());
  });

  let state = store.getState();
  const unsubscribe = store.subscribe(() => {
    const next = store.getState();
    const leaves = diff(state, next);
    state = next;
    graph.changed(leaves);
  });

  return {
    dispose() {
      unsubscribe();
      disposeReads();
      inner.dispose();
    },
  };
}
