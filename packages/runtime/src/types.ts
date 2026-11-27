import type { Graph } from "./graph";
import type { Path } from "./paths";

/** The minimal store shape the runtime needs. RTK satisfies it. */
export interface Store<S = unknown> {
  getState(): S;
  dispatch(action: any): any;
  subscribe(listener: () => void): () => void;
}

/** Passed to every compiled component. */
export interface ComponentContext {
  readonly doc: Document;
  readonly graph: Graph;
  getState(): unknown;
  dispatch(action: any): void;
}

/** What a compiled component's `create` returns. */
export interface Instance<P = unknown, S = unknown> {
  readonly node: Node;
  update(props: P, state: S): void;
  dispose(): void;
}

/** A compiled component. `reads` is emitted metadata: the state paths the
 *  component's output depends on. */
export interface Component<P = unknown, S = unknown> {
  readonly reads: readonly Path[];
  create(ctx: ComponentContext, props: P, state: S): Instance<P, S>;
}
