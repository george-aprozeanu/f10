import { mount } from "@f10/runtime";
import { configureStore } from "@reduxjs/toolkit";
import { App, todosReducer } from "./app";

const store = configureStore({ reducer: { todos: todosReducer } });
const host = document.getElementById("app");
if (!host) throw new Error("missing #app");

mount(App, store, host);
