import { createSlice } from "@reduxjs/toolkit";

export type Todo = { id: number; text: string; done: boolean };
export type Scope = "all" | "done";

const todos = createSlice({
  name: "todos",
  initialState: {
    items: [
      { id: 1, text: "design the runtime", done: true },
      { id: 2, text: "write the compiler", done: false },
      { id: 3, text: "ship it", done: false },
    ] as Todo[],
    scope: "all" as Scope,
  },
  reducers: {
    scopeChanged(state, action: { payload: Scope }) {
      state.scope = action.payload;
    },
  },
});

export const { scopeChanged } = todos.actions;
export const todosReducer = todos.reducer;

export type AppState = { todos: { items: Todo[]; scope: Scope } };

/**
 * The root reads the whole app state (mount hands it the root state). Reaching
 * a *slice* from a component is what the compiler's slice-resolution pass will
 * do; until then, a root may address `state.<slice>` directly.
 */
export function Label({ text }: { text: string }) {
  return <span class="label">{text}</span>;
}

export function App(props: Record<string, never>, state: AppState) {
  return (
    <div class="app">
      <h1>f10 todos</h1>
      <p class="scope">scope: <Label text={state.todos.scope} /></p>
      <p class="count">count: {state.todos.items.length}</p>
      {state.todos.scope === "done" ? (
        <p class="mode">showing done</p>
      ) : (
        <p class="mode">showing all</p>
      )}
      <button class="all" onclick={scopeChanged("all")}>All</button>
      <button class="done" onclick={scopeChanged("done")}>Done</button>
    </div>
  );
}
