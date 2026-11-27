import { createSlice, createStore } from "@f10/runtime";

export type Todo = { id: number; text: string; done: boolean };
export type Scope = "all" | "done";

const todosSlice = createSlice({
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
    added(state: { items: Todo[] }, action: { payload: string }) {
      state.items = [
        ...state.items,
        {
          id: state.items.reduce((max: number, t: Todo) => Math.max(max, t.id), 0) + 1,
          text: action.payload,
          done: false,
        },
      ];
    },
    toggled(state: { items: Todo[] }, action: { payload: number }) {
      state.items = state.items.map((t: Todo) =>
        t.id === action.payload ? { ...t, done: !t.done } : t,
      );
    },
    removed(state: { items: Todo[] }, action: { payload: number }) {
      state.items = state.items.filter((t: Todo) => t.id !== action.payload);
    },
    scopeChanged(state: { scope: Scope }, action: { payload: Scope }) {
      state.scope = action.payload;
    },
  },
});

export const { added, toggled, removed, scopeChanged } = todosSlice.actions;

/** Declared statically so the compiler can read the reducer map and resolve
 *  which slice each state-reading component reads. */
export const store = createStore({ reducer: { todos: todosSlice.reducer } });

export type TodosState = ReturnType<typeof todosSlice.reducer>;

// --- components -------------------------------------------------------------

export function TodoRow({
  todo,
  ontoggle,
  onremove,
}: {
  todo: Todo;
  ontoggle: (id: number) => unknown;
  onremove: (id: number) => unknown;
}) {
  return (
    <li class="row">
      <input type="checkbox" checked={todo.done} onchange={ontoggle(todo.id)} />
      <span class="text">{todo.text}</span>
      <button class="remove" onclick={onremove(todo.id)}>×</button>
    </li>
  );
}

export function TodoList(
  {
    heading,
    ontoggle,
    onremove,
  }: {
    heading: string;
    ontoggle: (id: number) => unknown;
    onremove: (id: number) => unknown;
  },
  todos: TodosState,
) {
  const shown = todos.items.filter((t: Todo) => todos.scope === "all" || t.done);
  return (
    <section class="list">
      <h2>{heading} <span class="count">{shown.length}</span></h2>
      {shown.length === 0 ? (
        <p class="empty">nothing to show</p>
      ) : (
        <ul>
          {shown.map((t: Todo) => (
            <TodoRow key={t.id} todo={t} ontoggle={ontoggle} onremove={onremove} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function FilterBar({ onselect }: { onselect: (scope: Scope) => unknown }, todos: TodosState) {
  const total = todos.items.length;
  return (
    <nav class="filters">
      <span class="scope">scope: {todos.scope}</span>
      <span class="count">{total}</span>
      <button class="all" onclick={onselect("all")}>All</button>
      <button class="done" onclick={onselect("done")}>Done</button>
    </nav>
  );
}

export function NewTodo({ onadd }: { onadd: (text: string) => unknown }) {
  return (
    <form class="new" onsubmit={onadd}>
      <input name="text" placeholder="What needs doing?" />
      <button type="submit">Add</button>
    </form>
  );
}

/** No state: children resolve their own context against the slice registry. */
export function App(props: Record<string, never>) {
  return (
    <div class="app">
      <h1>f10 todos</h1>
      <NewTodo onadd={added} />
      <FilterBar onselect={scopeChanged} />
      <TodoList heading="Todos" ontoggle={toggled} onremove={removed} />
    </div>
  );
}
