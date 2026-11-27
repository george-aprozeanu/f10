import { pathKey, type Path } from "./paths";

export type Run = () => void;

interface Registration {
  run: Run;
  active: boolean;
}

/**
 * Maps state paths to the work that must re-run when they — or anything under
 * them — change.
 *
 * Invalidation is exact. For each changed *leaf* produced by the walk, every
 * registration whose path is that leaf or one of its ancestors fires, once.
 *
 * A registration's path is the source path it *reads*, and the ancestor walk
 * then does the right thing for both kinds of registration:
 *
 * - a **value read** at `p`: an ancestor of the changed leaf was rebuilt, so the
 *   value at `p` may differ;
 * - a **region** at `p`: something inside it changed, so it must reconcile.
 */
export class Graph {
  private readonly byPath = new Map<string, Set<Registration>>();

  /** Register `run` under each of `paths`. Returns a disposer. */
  register(paths: readonly Path[], run: Run): () => void {
    const registration: Registration = { run, active: true };
    const keys = new Set(paths.map(pathKey));

    for (const key of keys) {
      let set = this.byPath.get(key);
      if (!set) this.byPath.set(key, (set = new Set()));
      set.add(registration);
    }

    return () => {
      if (!registration.active) return;
      registration.active = false;
      for (const key of keys) {
        const set = this.byPath.get(key);
        if (!set) continue;
        set.delete(registration);
        if (set.size === 0) this.byPath.delete(key);
      }
    };
  }

  /** Fire everything affected by `leaves`, each registration at most once. */
  changed(leaves: readonly Path[]): void {
    if (leaves.length === 0) return;

    const due = new Set<Registration>();
    for (const leaf of leaves) {
      if (leaf.length === 0) {
        // The whole tree changed by type: everything is affected.
        for (const set of this.byPath.values()) for (const reg of set) due.add(reg);
        continue;
      }
      for (let i = 1; i <= leaf.length; i++) {
        const set = this.byPath.get(pathKey(leaf.slice(0, i)));
        if (set) for (const reg of set) due.add(reg);
      }
    }

    for (const registration of due) {
      if (registration.active) registration.run();
    }
  }
}
