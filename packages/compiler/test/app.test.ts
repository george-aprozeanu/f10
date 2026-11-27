// @vitest-environment jsdom
import { transformSync } from "@babel/core";
import { mount, type Root } from "@f10/runtime";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import f10 from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const tmpDir = join(here, "tmp");

/** Compile the *real* example app and run it against the real runtime. */
const appPath = join(here, "..", "..", "..", "examples", "todos-app", "src", "app.tsx");

let app: any;

beforeAll(async () => {
  const output = transformSync(readFileSync(appPath, "utf8"), {
    filename: appPath,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [f10],
  });
  mkdirSync(tmpDir, { recursive: true });
  const file = join(tmpDir, `app-${Date.now()}.ts`);
  writeFileSync(file, output!.code!);
  app = await import(pathToFileURL(file).href);
});

const rows = (host: Element) => host.querySelectorAll("li.row").length;
const listCount = (host: Element) => host.querySelector(".list .count")?.textContent;
const scope = (host: Element) => host.querySelector(".scope")?.textContent;

describe("the example app, compiled and run", () => {
  it("renders, adds, filters, and empties", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);

    let root: Root | undefined;
    root = mount(app.App, app.store, host);

    expect(rows(host)).toBe(3);
    expect(scope(host)).toBe("scope: all");
    expect(listCount(host)).toBe("3");

    // Add through the form — a bare creator dispatched with the event's value.
    const input = host.querySelector("form.new input") as HTMLInputElement;
    input.value = "conquer the world";
    host.querySelector("form.new")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(rows(host)).toBe(4);
    expect(listCount(host)).toBe("4");

    // Toggle the second row's checkbox: item 1 is already done, item 2 is not,
    // so flipping it leaves exactly two done items (the first and the second).
    const checkboxes = [...host.querySelectorAll("li.row input")] as HTMLInputElement[];
    checkboxes[1].dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.store.getState().todos.items[1].done).toBe(true);

    // Filter to done.
    (host.querySelector("nav .done") as HTMLButtonElement).dispatchEvent(
      new Event("click", { bubbles: true }),
    );
    expect(scope(host)).toBe("scope: done");
    expect(rows(host)).toBe(2);

    // Remove every visible row and land on the empty branch.
    for (const button of [...host.querySelectorAll("li.row .remove")]) {
      (button as HTMLButtonElement).dispatchEvent(new Event("click", { bubbles: true }));
    }
    expect(rows(host)).toBe(0);
    expect(host.querySelector(".empty")?.textContent).toBe("nothing to show");

    root.dispose();
    expect(host.childNodes.length).toBe(0);
  });
});
