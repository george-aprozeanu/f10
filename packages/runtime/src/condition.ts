import type { Child } from "./mount";

/**
 * A conditional region. Mounts at most one branch, placed immediately before the
 * anchor, and remounts only when the selected branch *changes* — so a branch's
 * DOM survives unrelated updates.
 */
export class Condition {
  private readonly parent: Node;
  private readonly anchor: Comment;
  private which: boolean | null = null;
  private current: Child | null = null;

  constructor(parent: Node, anchor: Comment) {
    this.parent = parent;
    this.anchor = anchor;
  }

  /** Show `mountTrue` when `which` is truthy, else `mountFalse` (either may be
   *  null for "nothing"). Re-runs the mounted branch's `update` when unchanged. */
  set(which: unknown, mountTrue: (() => Child) | null, mountFalse: (() => Child) | null): void {
    const next = Boolean(which);

    if (this.which === next) {
      if (this.current) this.current.update(undefined);
      return;
    }

    this.clear();
    this.which = next;

    const mount = next ? mountTrue : mountFalse;
    if (!mount) return;

    const child = mount();
    this.parent.insertBefore(child.node, this.anchor);
    this.current = child;
  }

  private clear(): void {
    if (this.current) {
      this.current.dispose();
      this.current = null;
    }
  }

  dispose(): void {
    this.clear();
  }
}
