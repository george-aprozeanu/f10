/**
 * f10 — canonical spec fixture.
 *
 * This is the program the compiler and runtime are both designed against. It is
 * written in the target surface, not in today's TS: it will not typecheck until
 * `f10/jsx-runtime` (the JSX namespace) and `f10` (the runtime entry) exist.
 *
 * Conventions it pins down:
 *
 *   - A component is `(props, state)`:
 *       props = interface  — what callers control (passed at the call site)
 *       state = context    — a slice the compiler binds to `state.<slice>`
 *     A component may declare either, both, or neither.
 *   - Handlers are actions, never closures:
 *       on...={creator(payload)}  → dispatch with a *static* payload
 *       on...={creator}           → dispatch with an *event-derived* payload
 *   - Markup is selected, never computed: conditionals and keyed lists only.
 *   - Lists are keyed by a visible projection (`key={t.id}`).
 */

import { createSlice, configureStore, type PayloadAction, type ActionCreatorWithPayload } from "@reduxjs/toolkit";
import { mount } from "f10";

// ---------------------------------------------------------------------------
// state (the schema)
// ---------------------------------------------------------------------------

export type Todo = {
  id: number;
  text: string;
  done: boolean;
  important: boolean;
};

/** The FilterBar's filter. A closed union → an exhaustively-known shape set. */
export type Scope = "all" | "important";

/** Which board column a list shows. A prop, not stored state. */
export type Column = "active" | "done";

const todosSlice = createSlice({
  name: "todos",
  initialState: {
    items: [] as Todo[],
    scope: "all" as Scope,
    nextId: 1,
  },
  reducers: {
    added(state, a: PayloadAction<string>) {
      state.items.push({ id: state.nextId++, text: a.payload, done: false, important: false });
    },
    toggled(state, a: PayloadAction<number>) {
      const t = state.items.find((t) => t.id === a.payload);
      if (t) t.done = !t.done;
    },
    removed(state, a: PayloadAction<number>) {
      state.items = state.items.filter((t) => t.id !== a.payload);
    },
    scopeChanged(state, a: PayloadAction<Scope>) {
      state.scope = a.payload;
    },
  },
});

export const { added, toggled, removed, scopeChanged } = todosSlice.actions;

/** The slice's state type, written so the compiler can resolve it
 *  *syntactically*: the annotation bottoms out in `todosSlice`, a registered
 *  slice. Binding a state param needs no type inference (see DESIGN.md). */
export type TodoSlice = ReturnType<typeof todosSlice.reducer>;

export const store = configureStore({ reducer: { todos: todosSlice.reducer } });
export type AppState = ReturnType<typeof store.getState>;

// ---------------------------------------------------------------------------
// components
// ---------------------------------------------------------------------------

/** props-only child: reusable, testable, no store awareness. */
type TodoRowProps = {
  todo: Todo;
  ontoggle: ActionCreatorWithPayload<number>;
  onremove: ActionCreatorWithPayload<number>;
};

export function TodoRow({ todo, ontoggle, onremove }: TodoRowProps) {
  return (
    <li class="row">
      <input type="checkbox" checked={todo.done} onchange={ontoggle(todo.id)} />
      <span class="text">{todo.text}</span>
      <button class="remove" onclick={onremove(todo.id)} aria-label="remove">×</button>
    </li>
  );
}

/** props (interface) + state (context): one component, two columns, one dataset. */
type TodoListProps = {
  heading: string;
  column: Column;
  ontoggle: ActionCreatorWithPayload<number>;
  onremove: ActionCreatorWithPayload<number>;
};

export function TodoList(
  { heading, column, ontoggle, onremove }: TodoListProps,
  todos: TodoSlice
) {
  // derived node — keyed on (items, scope, column); `column` is static per call site
  const shown = todos.items.filter(
    (t) => (column === "done") === t.done && (todos.scope === "all" || t.important)
  );

  return (
    <section class="column">
      <h2>{heading} <span class="count">{shown.length}</span></h2>
      {shown.length === 0 ? (
        <p class="empty">Nothing here.</p>
      ) : (
        <ul>
          {shown.map((t) => (
            <TodoRow key={t.id} todo={t} ontoggle={ontoggle} onremove={onremove} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** props (which action) + state (the current scope, for highlighting + counts). */
type FilterBarProps = {
  onselect: ActionCreatorWithPayload<Scope>;
};

export function FilterBar({ onselect }: FilterBarProps, todos: TodoSlice) {
  const counts = {
    all: todos.items.length,
    important: todos.items.filter((t) => t.important).length,
  };

  return (
    <nav class="filters">
      {(["all", "important"] as const).map((s) => (
        <button
          key={s}
          class={s === todos.scope ? "selected" : ""}
          onclick={onselect(s)}
        >
          {s} <span class="count">{counts[s]}</span>
        </button>
      ))}
    </nav>
  );
}

/** props-only; the one place a value must come out of a DOM event. */
type NewTodoProps = {
  onadd: ActionCreatorWithPayload<string>;
};

export function NewTodo({ onadd }: NewTodoProps) {
  // TODO(event-payload): a bare creator means "dispatch with the event's value".
  // What the compiler extracts (form field vs target.value vs a decoder) is
  // undecided — see DESIGN.md open questions.
  return (
    <form class="new" onsubmit={onadd}>
      <input name="text" placeholder="What needs doing?" />
      <button type="submit">Add</button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// root
// ---------------------------------------------------------------------------

/** No props, no state: children resolve their own context against the registry,
 *  so the root never threads data. */
export function App() {
  return (
    <main class="app">
      <h1>f10 todos</h1>
      <NewTodo onadd={added} />
      <FilterBar onselect={scopeChanged} />
      <div class="board">
        <TodoList heading="Active" column="active" ontoggle={toggled} onremove={removed} />
        <TodoList heading="Done" column="done" ontoggle={toggled} onremove={removed} />
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------

mount(App, store);
