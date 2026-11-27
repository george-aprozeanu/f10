import type { Store } from "./types";

type Reducer = (state: any, action: any) => any;

/**
 * An action carries the reducer function it invokes, not a string type. The
 * compiler knows every creator and handler statically, so there is nothing to
 * look up by name — the creator binds to its handler and the store routes the
 * action straight to the slice that owns it.
 */
export interface Action {
  type: Reducer;
  payload?: any;
}

export interface SliceDefinition {
  initialState: any;
  reducers: Record<string, Reducer>;
}

/** A slice reducer also exposes the set of handlers it owns, so a store can
 *  index them without scanning every slice on every dispatch. */
export interface SliceReducer {
  (state: any, action: any): any;
  readonly handlers: ReadonlySet<Reducer>;
}

export interface Slice {
  initialState: any;
  reducer: SliceReducer;
  actions: Record<string, (payload?: any) => Action>;
}

/**
 * A slice, in the shape Redux Toolkit's `createSlice` presents — but with no
 * strings and no Immer. The compiler rewrites reducer bodies into explicit
 * immutable updates, and each action creator closes over its own handler.
 */
export function createSlice(definition: SliceDefinition): Slice {
  const handlers = new Set<Reducer>();
  const actions: Slice["actions"] = {};

  for (const key of Object.keys(definition.reducers)) {
    const handler = definition.reducers[key];
    handlers.add(handler);
    actions[key] = (payload?: any) =>
      payload === undefined ? { type: handler } : { type: handler, payload };
  }

  const reducer = ((state = definition.initialState, action: any) => {
    const handler = action ? action.type : undefined;
    return handlers.has(handler) ? handler(state, action) : state;
  }) as SliceReducer;

  (reducer as { handlers: ReadonlySet<Reducer> }).handlers = handlers;

  return { initialState: definition.initialState, reducer, actions };
}

export interface StoreOptions {
  reducer: Record<string, SliceReducer>;
}

/**
 * A store over a map of slice reducers. Dispatch routes by handler identity to
 * exactly one slice — no string scan across slices. A slice that returns its
 * own state keeps its identity, so the runtime's changed-path walk sees exactly
 * what changed: the same structural-sharing contract Immer and `combineReducers`
 * provided.
 */
export function createStore(options: StoreOptions): Store<Record<string, any>> {
  const reducers = options.reducer;
  const keys = Object.keys(reducers);

  // handler -> the root-state key of the slice that owns it.
  const owner = new Map<Reducer, string>();
  const initial: Record<string, any> = {};
  for (const key of keys) {
    initial[key] = reducers[key](undefined, null);
    for (const handler of reducers[key].handlers) owner.set(handler, key);
  }

  let state = initial;
  const listeners = new Set<() => void>();

  return {
    getState: () => state,
    dispatch(action: any) {
      const key = action ? owner.get(action.type) : undefined;
      if (key === undefined) return action;

      const previous = state[key];
      const next = reducers[key](previous, action);
      if (next !== previous) {
        state = { ...state, [key]: next };
        for (const listener of [...listeners]) listener();
      }
      return action;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
