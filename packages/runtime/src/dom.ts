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

export function listen(node: EventTarget, type: string, handler: EventListener): void {
  node.addEventListener(type, handler);
}
