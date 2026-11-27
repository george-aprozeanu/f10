import type { Path } from "./paths";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Return the **leaf** paths at which `next` differs from `prev`, relying on
 * structural sharing: unchanged subtrees are reference-identical, so the walk
 * stops as soon as two references match.
 *
 * Only leaves are returned. That is what makes invalidation a single ancestor
 * walk: a registration at `p` is affected by a changed leaf `q` iff `p` is `q`
 * or an ancestor of `q`.
 */
export function diff(
  prev: unknown,
  next: unknown,
  base: Path = [],
  out: Path[] = [],
): Path[] {
  if (prev === next) return out;

  const prevIsArray = Array.isArray(prev);
  const nextIsArray = Array.isArray(next);

  if (prevIsArray && nextIsArray) {
    const length = Math.max(prev.length, next.length);
    for (let i = 0; i < length; i++) diff(prev[i], next[i], [...base, i], out);
    return out;
  }

  if (!prevIsArray && !nextIsArray && isPlainObject(prev) && isPlainObject(next)) {
    const keys = new Set<string>();
    for (const key of Object.keys(prev)) keys.add(key);
    for (const key of Object.keys(next)) keys.add(key);
    for (const key of keys) diff(prev[key], next[key], [...base, key], out);
    return out;
  }

  // A primitive, or a type change (object <-> array, plain <-> class instance,
  // null <-> object): record the shallowest point we can.
  out.push(base);
  return out;
}
