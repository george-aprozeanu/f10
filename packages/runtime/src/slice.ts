import type { Store } from "./types";

type Reducer = (state: any, action: any) => any;

export interface SliceDefinition {
  name: string;
  initialState: any;
  reducers: Record<string, Reducer>;
}

export interface ActionResult {
  type: string;
  payload?: any;
}

export interface Slice {
  name: string;
  initialState: any;
  reducer: Reducer;
  actions: Record<string, (payload?: any) => ActionResult>;
}

/**
 * A slice, in the shape Redux Toolkit's `createSlice` presents — but with no
 * Immer. The compiler rewrites reducer bodies into explicit immutable updates, so
 * there is nothing left for the runtime to interpret.
 */
export function createSlice(definition: SliceDefinition): Slice {
  const handlers: Record<string, Reducer> = {};
  const actions: Slice["actions"] = {};

  for (const key of Object.keys(definition.reducers)) {
    const type = `${definition.name}/${key}`;
    handlers[type] = definition.reducers[key];
    actions[key] = (payload?: any) => (payload === undefined ? { type } : { type, payload });
  }

  const reducer: Reducer = (state = definition.initialState, action) => {
    const handler = action ? handlers[action.type] : undefined;
    return handler ? handler(state, action) : state;
  };

  return { name: definition.name, initialState: definition.initialState, reducer, actions };
}

export interface StoreOptions {
  reducer: Record<string, Reducer>;
}

/**
 * A store over a map of slice reducers. A slice that returns its own state keeps
 * its identity, so the runtime's changed-path walk sees exactly what changed —
 * the same structural-sharing contract Immer and `combineReducers` provided.
 */
export function createStore(options: StoreOptions): Store<Record<string, any>> {
  const reducers = options.reducer;
  const keys = Object.keys(reducers);

  const initial: Record<string, any> = {};
  for (const key of keys) initial[key] = reducers[key](undefined, { type: "@@f10/init" });

  let state = initial;
  const listeners = new Set<() => void>();

  const rootReducer = (current: Record<string, any>, action: any) => {
    let next = current;
    for (const key of keys) {
      const slice = reducers[key](current[key], action);
      if (slice !== current[key]) {
        if (next === current) next = { ...current };
        next[key] = slice;
      }
    }
    return next;
  };

  return {
    getState: () => state,
    dispatch(action: any) {
      state = rootReducer(state, action);
      for (const listener of [...listeners]) listener();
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
