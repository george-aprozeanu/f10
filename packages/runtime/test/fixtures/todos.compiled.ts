/**
 * Hand-written *compiled* output in the spirit of `examples/todos-app`.
 *
 * This is what the f10 compiler will eventually emit: per component, a `create`
 * that builds the DOM, a `reads` list of the state paths its output depends on,
 * and an `update` that rewrites the holes. It stands in for compiler output until
 * the compiler exists, and drives the runtime's development.
 */
import { configureStore, createSlice, type ActionCreatorWithPayload, type PayloadAction } from "@reduxjs/toolkit";
import {
  ListRegion,
  anchor,
  el,
  listen,
  mount,
  mountChild,
  setClass,
  setHidden,
  setText,
  textNode,
  type Child,
  type Component,
} from "../../src/index";

export type Todo = { id: number; text: string; done: boolean; important: boolean };
export type Scope = "all" | "important";
export type Column = "active" | "done";

// --- the slice --------------------------------------------------------------

const todosSlice = createSlice({
  name: "todos",
  initialState: { items: [] as Todo[], scope: "all" as Scope, nextId: 1 },
  reducers: {
    added(state, action: PayloadAction<string>) {
      state.items.push({ id: state.nextId++, text: action.payload, done: false, important: false });
    },
    toggled(state, action: PayloadAction<number>) {
      const todo = state.items.find((t) => t.id === action.payload);
      if (todo) todo.done = !todo.done;
    },
    removed(state, action: PayloadAction<number>) {
      state.items = state.items.filter((t) => t.id !== action.payload);
    },
    scopeChanged(state, action: PayloadAction<Scope>) {
      state.scope = action.payload;
    },
  },
});

export const { added, toggled, removed, scopeChanged } = todosSlice.actions;

export type TodoSlice = ReturnType<typeof todosSlice.reducer>;
export type AppState = { todos: TodoSlice };

export function createStore() {
  return configureStore({ reducer: { todos: todosSlice.reducer } });
}

// --- components (compiled) --------------------------------------------------

type TodoRowProps = {
  todo: Todo;
  ontoggle: ActionCreatorWithPayload<number>;
  onremove: ActionCreatorWithPayload<number>;
};

/** props-only: no reads, driven entirely by its parent. */
export const TodoRow: Component<TodoRowProps, Record<string, never>> = {
  reads: [],
  create(ctx, props) {
    const doc = ctx.doc;
    const li = el(doc, "li");
    li.className = "row";

    const checkbox = el(doc, "input") as HTMLInputElement;
    checkbox.setAttribute("type", "checkbox");

    const text = el(doc, "span");
    text.className = "text";
    const textContent = textNode(doc, "");
    text.appendChild(textContent);

    const remove = el(doc, "button");
    remove.className = "remove";
    remove.textContent = "×";

    li.append(checkbox, text, remove);

    const { id } = props.todo;
    listen(checkbox, "change", () => ctx.dispatch(props.ontoggle(id)));
    listen(remove, "click", () => ctx.dispatch(props.onremove(id)));

    const write = (todo: Todo) => {
      checkbox.checked = todo.done;
      setText(textContent, todo.text);
    };
    write(props.todo);

    return {
      node: li,
      update(next) {
        write(next.todo);
      },
      dispose() {
        li.remove();
      },
    };
  },
};

type TodoListProps = {
  heading: string;
  column: Column;
  ontoggle: ActionCreatorWithPayload<number>;
  onremove: ActionCreatorWithPayload<number>;
};

/** props (interface) + state (context): one component, two columns, one dataset. */
export const TodoList: Component<TodoListProps, TodoSlice> = {
  reads: [["items"], ["scope"]],
  create(ctx, props, state) {
    const doc = ctx.doc;

    const section = el(doc, "section");
    section.className = "column";

    const heading = el(doc, "h2");
    const count = el(doc, "span");
    count.className = "count";
    const countText = textNode(doc, "");
    count.appendChild(countText);
    heading.append(props.heading + " ", count);

    const list = el(doc, "ul");
    const listAnchor = anchor(doc);
    list.appendChild(listAnchor);

    const empty = el(doc, "p");
    empty.className = "empty";
    const emptyText = textNode(doc, "");
    empty.appendChild(emptyText);
    setText(emptyText, "Nothing here.");

    section.append(heading, empty, list);

    let currentProps = props;
    let currentState = state;
    const rows = new Map<number, Child<TodoRowProps>>();

    const region = new ListRegion(list, listAnchor, {
      create(key) {
        const todo = currentState.items.find((t) => t.id === key)!;
        const child = mountChild(ctx, TodoRow, {
          todo,
          ontoggle: currentProps.ontoggle,
          onremove: currentProps.onremove,
        });
        rows.set(key as number, child);
        return child.node;
      },
      update(key) {
        const todo = currentState.items.find((t) => t.id === key)!;
        rows.get(key as number)!.update({
          todo,
          ontoggle: currentProps.ontoggle,
          onremove: currentProps.onremove,
        });
      },
      remove(key) {
        const child = rows.get(key as number);
        if (child) {
          child.dispose();
          rows.delete(key as number);
        }
      },
    });

    const shown = () =>
      currentState.items.filter(
        (t) =>
          (currentProps.column === "done") === t.done &&
          (currentState.scope === "all" || t.important),
      );

    const write = () => {
      const visible = shown();
      setText(countText, String(visible.length));
      const isEmpty = visible.length === 0;
      setHidden(empty, !isEmpty);
      setHidden(list, isEmpty);
      region.reconcile(visible.map((t) => t.id));
    };
    write();

    return {
      node: section,
      update(nextProps, nextState) {
        currentProps = nextProps;
        currentState = nextState;
        write();
      },
      dispose() {
        for (const child of rows.values()) child.dispose();
        rows.clear();
        region.dispose();
        section.remove();
      },
    };
  },
};

type FilterBarProps = { onselect: ActionCreatorWithPayload<Scope> };

const SCOPES = ["all", "important"] as const;

/** props (which action) + state (the current scope, for highlighting + counts). */
export const FilterBar: Component<FilterBarProps, TodoSlice> = {
  reads: [["items"], ["scope"]],
  create(ctx, props, state) {
    const doc = ctx.doc;
    const nav = el(doc, "nav");
    nav.className = "filters";

    let currentState = state;
    const buttons: { scope: Scope; element: Element; count: Text }[] = [];

    for (const scope of SCOPES) {
      const button = el(doc, "button");
      const label = textNode(doc, scope + " ");
      const count = textNode(doc, "0");
      button.append(label, count);
      listen(button, "click", () => ctx.dispatch(props.onselect(scope)));
      buttons.push({ scope, element: button, count });
      nav.appendChild(button);
    }

    const write = () => {
      const total = currentState.items.length;
      const important = currentState.items.filter((t) => t.important).length;
      for (const button of buttons) {
        setText(button.count, String(button.scope === "all" ? total : important));
        setClass(button.element, button.scope === currentState.scope ? "selected" : "");
      }
    };
    write();

    return {
      node: nav,
      update(_nextProps, nextState) {
        currentState = nextState;
        write();
      },
      dispose() {
        nav.remove();
      },
    };
  },
};

type NewTodoProps = { onadd: ActionCreatorWithPayload<string> };

export const NewTodo: Component<NewTodoProps, Record<string, never>> = {
  reads: [],
  create(ctx, props) {
    const doc = ctx.doc;
    const form = el(doc, "form");
    form.className = "new";

    const input = el(doc, "input") as HTMLInputElement;
    input.name = "text";
    input.placeholder = "What needs doing?";

    const submit = el(doc, "button");
    submit.setAttribute("type", "submit");
    submit.textContent = "Add";

    form.append(input, submit);
    listen(form, "submit", (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (value === "") return;
      ctx.dispatch(props.onadd(value));
      input.value = "";
    });

    return {
      node: form,
      update() {},
      dispose() {
        form.remove();
      },
    };
  },
};

/** No props, no state: children resolve their own context against the registry. */
export const App: Component<Record<string, never>, AppState> = {
  reads: [],
  create(ctx) {
    const doc = ctx.doc;
    const main = el(doc, "main");
    main.className = "app";

    const title = el(doc, "h1");
    title.textContent = "f10 todos";
    main.appendChild(title);

    main.appendChild(mountChild(ctx, NewTodo, { onadd: added }).node);
    main.appendChild(mountChild(ctx, FilterBar, { onselect: scopeChanged }, ["todos"]).node);

    const board = el(doc, "div");
    board.className = "board";
    board.appendChild(
      mountChild(
        ctx,
        TodoList,
        { heading: "Active", column: "active", ontoggle: toggled, onremove: removed },
        ["todos"],
      ).node,
    );
    board.appendChild(
      mountChild(
        ctx,
        TodoList,
        { heading: "Done", column: "done", ontoggle: toggled, onremove: removed },
        ["todos"],
      ).node,
    );
    main.appendChild(board);

    return {
      node: main,
      update() {},
      dispose() {
        main.remove();
      },
    };
  },
};

export function start(host: Element) {
  const store = createStore();
  return { store, root: mount(App, store, host) };
}
