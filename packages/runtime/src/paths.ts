/** A location in the state tree: string keys for objects, numbers for arrays. */
export type Path = readonly (string | number)[];

/** A stable string form of a path, for use as a Map key. */
export function pathKey(path: Path): string {
  let key = "";
  for (const segment of path) {
    key += typeof segment === "number" ? `[${segment}]` : `.${segment}`;
  }
  return key;
}

/** Whether `ancestor` is `of` itself, or an ancestor of it. */
export function isAncestorOrSelf(ancestor: Path, of: Path): boolean {
  if (ancestor.length > of.length) return false;
  for (let i = 0; i < ancestor.length; i++) {
    if (ancestor[i] !== of[i]) return false;
  }
  return true;
}

/** Read the value at `path` from a state tree. */
export function getAt(state: unknown, path: Path): unknown {
  let cursor: any = state;
  for (const segment of path) cursor = cursor == null ? undefined : cursor[segment];
  return cursor;
}
