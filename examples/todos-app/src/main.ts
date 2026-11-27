import { mount } from "@f10/runtime";
import { App, store } from "./app";

const host = document.getElementById("app");
if (!host) throw new Error("missing #app");

mount(App, store, host);
