export interface ListRenderer {
  create(key: string | number): Node;
  update?(key: string | number, node: Node): void;
  remove?(key: string | number, node: Node): void;
}

/**
 * A keyed list region. Owns the DOM nodes for one list and reconciles them by
 * key: existing keys are updated in place, new keys created, missing keys
 * removed, and moved keys repositioned. Content is placed immediately before the
 * anchor comment.
 */
export class ListRegion {
  private readonly parent: Node;
  private readonly anchor: Comment;
  private readonly renderer: ListRenderer;
  private readonly nodes = new Map<string | number, Node>();
  private order: (string | number)[] = [];

  constructor(parent: Node, anchor: Comment, renderer: ListRenderer) {
    this.parent = parent;
    this.anchor = anchor;
    this.renderer = renderer;
  }

  reconcile(keys: readonly (string | number)[]): void {
    const wanted = new Set(keys);

    for (const key of this.order) {
      if (wanted.has(key)) continue;
      const node = this.nodes.get(key)!;
      node.parentNode?.removeChild(node);
      this.renderer.remove?.(key, node);
      this.nodes.delete(key);
    }

    // Walk backwards, inserting each node before the one already placed, so the
    // final order is keys[0..n] immediately before the anchor.
    let ref: Node = this.anchor;
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i];
      let node = this.nodes.get(key);
      if (node) {
        this.renderer.update?.(key, node);
      } else {
        node = this.renderer.create(key);
        this.nodes.set(key, node);
      }
      if (node.parentNode !== this.parent || node.nextSibling !== ref) {
        this.parent.insertBefore(node, ref);
      }
      ref = node;
    }

    this.order = keys.slice();
  }

  dispose(): void {
    for (const key of this.order) {
      const node = this.nodes.get(key);
      if (!node) continue;
      node.parentNode?.removeChild(node);
      this.renderer.remove?.(key, node);
    }
    this.nodes.clear();
    this.order = [];
  }
}
