/** The op primitives compiled code is allowed to call. */

export function el(doc: Document, tag: string): Element {
  return doc.createElement(tag);
}

export function textNode(doc: Document, value: string): Text {
  return doc.createTextNode(value);
}

export function anchor(doc: Document): Comment {
  return doc.createComment("f10");
}

export function setText(node: Text, value: unknown): void {
  const next = value == null ? "" : String(value);
  if (node.data !== next) node.data = next;
}

export function setAttr(node: Element, name: string, value: unknown): void {
  if (value == null || value === false) {
    if (node.hasAttribute(name)) node.removeAttribute(name);
    return;
  }
  const next = value === true ? "" : String(value);
  if (node.getAttribute(name) !== next) node.setAttribute(name, next);
}

/** Set a DOM *property* when one exists (`checked`, `value`, `disabled`), else an
 *  attribute (`class`, `data-*`). This is what compiled attribute holes use. */
export function setProp(node: Element, name: string, value: unknown): void {
  if (name in node) {
    const next = value == null ? "" : value;
    if ((node as any)[name] !== next) (node as any)[name] = next;
    return;
  }
  setAttr(node, name, value);
}

export function setClass(node: Element, value: string): void {
  if (node.className !== value) node.className = value;
}

export function setHidden(node: Element, hidden: boolean): void {
  if (hidden) {
    node.setAttribute("hidden", "");
  } else if (node.hasAttribute("hidden")) {
    node.removeAttribute("hidden");
  }
}

/** The payload a bare event creator is dispatched with: an event target's
 *  `value`, or a form's first field's value for a submit. */
export function eventValue(target: EventTarget | null): string {
  const element = target as (HTMLFormElement & HTMLInputElement) | null;
  if (!element) return "";
  if (element.tagName === "FORM") {
    const field = element.querySelector("input, textarea, select") as HTMLInputElement | null;
    return field ? field.value : "";
  }
  return element.value ?? "";
}

export function listen(node: EventTarget, type: string, handler: EventListener): void {
  node.addEventListener(type, handler);
}
