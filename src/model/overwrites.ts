import type { OverwriteSpec, OverwriteTarget } from "./state.ts";

/** Identity of an overwrite target: the role key, or `user:<id>`. */
export function targetId(target: OverwriteTarget): string {
  return target.type === "role" ? target.key : `user:${target.id}`;
}

/** Overwrites keyed by target id; an overwrite that allows and denies nothing counts as absent. */
export function overwriteMap(overwrites: readonly OverwriteSpec[]): Map<string, OverwriteSpec> {
  const map = new Map<string, OverwriteSpec>();
  for (const o of overwrites) {
    if (o.allow === 0n && o.deny === 0n) continue;
    map.set(targetId(o.target), o);
  }
  return map;
}

/** True when both lists grant and deny the same bits to the same targets, in any order. */
export function sameOverwrites(a: readonly OverwriteSpec[], b: readonly OverwriteSpec[]): boolean {
  const left = overwriteMap(a);
  const right = overwriteMap(b);
  if (left.size !== right.size) return false;
  for (const [id, o] of left) {
    const other = right.get(id);
    if (!other || other.allow !== o.allow || other.deny !== o.deny) return false;
  }
  return true;
}
