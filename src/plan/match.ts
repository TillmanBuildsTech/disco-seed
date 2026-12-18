import {
  type CategorySpec,
  type ChannelSpec,
  EVERYONE_KEY,
  type LiveState,
  type RoleSpec,
  type ServerState,
} from "../model/state.ts";
import type { Warning } from "./types.ts";

/** Channel kinds Discord can convert between in place (by editing `type`). */
const CONVERTIBLE = new Set(["text:announcement", "announcement:text"]);

export function canConvert(from: ChannelSpec["kind"], to: ChannelSpec["kind"]): boolean {
  return from === to || CONVERTIBLE.has(`${from}:${to}`);
}

/** Desired items paired with the live items they correspond to. */
export interface Matching {
  /** Desired role key -> live role. Includes `role:@everyone`. */
  roles: Map<string, RoleSpec>;
  /** Desired category key -> live category. */
  categories: Map<string, CategorySpec>;
  /** Desired channel key -> live channel. */
  channels: Map<string, ChannelSpec>;
  /** Live key -> desired key, for roles, categories and channels (key prefixes keep them apart). */
  desiredKeyOf: Map<string, string>;
  /** Live items no config item matched. */
  unmatched: { roles: RoleSpec[]; categories: CategorySpec[]; channels: ChannelSpec[] };
  warnings: Warning[];
}

interface Named {
  key: string;
  name: string;
  was?: string;
}

/**
 * Pairs desired items with live ones:
 * - roles by case-insensitive name (`@everyone` is the guild's everyone role);
 * - categories by name;
 * - channels by name within the matched parent category (or among uncategorized channels).
 * An item with `was:` matches the live item with the old name when none has the new one.
 * When several live items share a name in one scope, the first by position wins and a
 * warning is added.
 */
export class Matcher {
  match(desired: ServerState, live: LiveState): Matching {
    const warnings: Warning[] = [];
    const desiredKeyOf = new Map<string, string>();

    const roles = pair(desired.roles, live.roles, (dup) =>
      warnings.push({ kind: "duplicate", item: "role", name: dup.name, count: dup.count }),
    );
    roles.set(EVERYONE_KEY, live.everyone);

    const categories = pair(desired.categories, live.categories, (dup) =>
      warnings.push({ kind: "duplicate", item: "category", name: dup.name, count: dup.count }),
    );

    const channels = new Map<string, ChannelSpec>();
    const parentNames = new Map(desired.categories.map((c) => [c.key, c.name]));
    const scopes = new Map<string | null, ChannelSpec[]>();
    for (const channel of desired.channels) {
      const list = scopes.get(channel.parent) ?? [];
      list.push(channel);
      scopes.set(channel.parent, list);
    }
    for (const [parent, wanted] of scopes) {
      // The live parent this desired category matched; an unmatched category has no live channels.
      const liveParent = parent === null ? null : categories.get(parent)?.key;
      if (liveParent === undefined) continue;
      const pool = live.channels.filter((c) => c.parent === liveParent);
      const parentName = parent === null ? null : (parentNames.get(parent) ?? null);
      const taken = new Set<string>();
      for (const want of wanted) {
        const found = findChannel(want, pool, taken);
        if (found.mismatch) {
          warnings.push({
            kind: "typeMismatch",
            name: found.mismatch.name,
            parent: parentName,
            live: found.mismatch.kind,
            desired: want.kind,
          });
        }
        if (!found.match) continue;
        taken.add(found.match.key);
        channels.set(want.key, found.match);
        if (found.duplicates > 1) {
          warnings.push({
            kind: "duplicate",
            item: "channel",
            name: found.match.name,
            count: found.duplicates,
            parent: parentName,
          });
        }
      }
    }

    for (const map of [roles, categories, channels] as Map<string, Named>[]) {
      for (const [desiredKey, liveItem] of map) desiredKeyOf.set(liveItem.key, desiredKey);
    }
    const isMatched = (item: Named) => desiredKeyOf.has(item.key);
    return {
      roles,
      categories,
      channels,
      desiredKeyOf,
      unmatched: {
        roles: live.roles.filter((r) => !isMatched(r)),
        categories: live.categories.filter((c) => !isMatched(c)),
        channels: live.channels.filter((c) => !isMatched(c)),
      },
      warnings,
    };
  }
}

/** Pairs by name, then by `was`. `live` must be sorted by position (first = preferred). */
function pair<D extends Named, L extends Named>(
  desired: readonly D[],
  live: readonly L[],
  onDuplicate: (dup: { name: string; count: number }) => void,
): Map<string, L> {
  const result = new Map<string, L>();
  const taken = new Set<string>();
  const lookup = (name: string) =>
    live.filter((l) => !taken.has(l.key) && l.name.toLowerCase() === name.toLowerCase());
  for (const want of desired) {
    let candidates = lookup(want.name);
    if (candidates.length === 0 && want.was !== undefined) candidates = lookup(want.was);
    const first = candidates[0];
    if (!first) continue;
    if (candidates.length > 1) onDuplicate({ name: first.name, count: candidates.length });
    taken.add(first.key);
    result.set(want.key, first);
  }
  return result;
}

interface ChannelLookup {
  match: ChannelSpec | undefined;
  duplicates: number;
  /** A same-named live channel whose type cannot be converted. */
  mismatch: ChannelSpec | undefined;
}

function findChannel(
  want: ChannelSpec,
  pool: readonly ChannelSpec[],
  taken: ReadonlySet<string>,
): ChannelLookup {
  const byName = (name: string) =>
    pool.filter((c) => !taken.has(c.key) && c.name.toLowerCase() === name.toLowerCase());
  let named = byName(want.name);
  if (named.length === 0 && want.was !== undefined) named = byName(want.was);
  const sameKind = named.filter((c) => c.kind === want.kind);
  const usable =
    sameKind.length > 0 ? sameKind : named.filter((c) => canConvert(c.kind, want.kind));
  return {
    match: usable[0],
    duplicates: usable.length,
    mismatch: usable.length === 0 ? named[0] : undefined,
  };
}
