import { ChannelType } from "discord-api-types/v10";
import type { RawServer } from "../discord/reader.ts";
import type { LiveState, ServerState } from "../model/state.ts";
import { Matcher } from "../plan/match.ts";
import type {
  ChannelChangeKind,
  DeleteChannel,
  DeleteRole,
  ItemKind,
  Plan,
  Warning,
} from "../plan/types.ts";

/** A role, category or channel prune may delete. */
export interface PruneItem {
  item: ItemKind;
  id: string;
  /** Live key, as the reader assigned it. */
  key: string;
  name: string;
  /** Channels: the name of the live category the channel is in, or null. */
  parent: string | null;
  /** Channels: the ID of that category, or null. */
  parentId: string | null;
  channelKind?: ChannelChangeKind;
  /** What `--only` matches: `role:Name`, `category:Name`, `channel:Category/name` or `channel:name`. */
  ref: string;
  /** How the item is shown: `role Muted`, `category Text Channels`, `#general in Text Channels`. */
  label: string;
}

export interface PruneCategory extends PruneItem {
  /** Channels in this category that prune may delete; deleting the category deletes them too. */
  children: PruneItem[];
}

/** Something on the server that is not in the config but that prune never deletes. */
export interface KeptItem {
  label: string;
  name: string;
  reason: string;
}

export interface PruneCandidates {
  roles: PruneItem[];
  categories: PruneCategory[];
  /** Every channel prune may delete, including those inside candidate categories. */
  channels: PruneItem[];
  kept: KeptItem[];
  /** Number of unmanaged warnings the plan had (candidates plus kept, managed roles aside). */
  unmanaged: number;
}

export const ABOVE_BOT = "can't delete: above the bot's role";

const VOICE_KINDS = new Set<ChannelChangeKind>(["voice", "stage"]);
const THREAD_TYPES = new Set<number>([
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
]);

/** `#general in Text Channels`, `Lobby (voice)`. */
export function channelLabel(
  name: string,
  kind: ChannelChangeKind | undefined,
  parent: string | null,
): string {
  const base =
    kind && VOICE_KINDS.has(kind)
      ? `${name} (${kind})`
      : `#${name}${kind === "announcement" || kind === "forum" ? ` (${kind})` : ""}`;
  return parent ? `${base} in ${parent}` : base;
}

/**
 * Works out what prune may delete: the plan's unmanaged items, minus everything that
 * must stay. Protected and never offered: @everyone, managed roles (bots, boosters,
 * integrations), the bot's own roles, roles at or above the bot's highest role, the
 * server's system, rules, community updates, safety alerts and AFK channels, anything
 * the config matched, and categories that hold any of those channels.
 */
export function findCandidates(input: {
  plan: Plan;
  live: LiveState;
  raw: RawServer;
  desired: ServerState;
}): PruneCandidates {
  const { plan, live, raw, desired } = input;
  const m = new Matcher().match(desired, live);
  const inConfig = new Set<string>();
  for (const map of [m.roles, m.categories, m.channels]) {
    for (const item of map.values()) if (item.id) inConfig.add(item.id);
  }
  const keyOf = new Map<string, string>();
  for (const r of live.roles) if (r.id) keyOf.set(r.id, r.key);
  for (const c of live.categories) if (c.id) keyOf.set(c.id, c.key);
  for (const c of live.channels) if (c.id) keyOf.set(c.id, c.key);
  const categoryId = new Map(live.categories.map((c) => [c.key, c.id ?? null]));
  const channelParent = new Map(
    live.channels.map((c) => [c.id, c.parent === null ? null : (categoryId.get(c.parent) ?? null)]),
  );

  const g = raw.guild;
  const special = new Map<string, string>();
  const mark = (id: string | null | undefined, reason: string) => {
    if (id && !special.has(id)) special.set(id, reason);
  };
  mark(g.system_channel_id, "the server's system messages channel");
  mark(g.rules_channel_id, "the server's rules channel");
  mark(g.public_updates_channel_id, "the server's community updates channel");
  mark(g.safety_alerts_channel_id, "the server's safety alerts channel");
  mark(g.afk_channel_id, "the server's AFK channel");

  const bot = live.botReach;
  const roles: PruneItem[] = [];
  const categories: PruneCategory[] = [];
  const channels: PruneItem[] = [];
  const kept: KeptItem[] = [];

  // Managed roles never show up as unmanaged warnings; list them so nobody wonders.
  for (const role of live.roles) {
    if (!role.managed || !role.id || inConfig.has(role.id)) continue;
    kept.push({
      label: `role ${role.name}`,
      name: role.name,
      reason: bot.roleIds.includes(role.id)
        ? "the bot's own role"
        : "managed by a bot or integration",
    });
  }

  const unmanaged = plan.warnings.filter(
    (w): w is Extract<Warning, { kind: "unmanaged" }> => w.kind === "unmanaged",
  );
  const categoryWarnings: Array<Extract<Warning, { kind: "unmanaged" }>> = [];
  for (const w of unmanaged) {
    if (inConfig.has(w.id)) continue;
    const key = keyOf.get(w.id) ?? w.id;
    if (w.item === "role") {
      const role = live.roles.find((r) => r.id === w.id);
      const label = `role ${w.name}`;
      if (w.id === live.guildId) continue;
      if (bot.roleIds.includes(w.id))
        kept.push({ label, name: w.name, reason: "the bot's own role" });
      else if (role?.managed)
        kept.push({ label, name: w.name, reason: "managed by a bot or integration" });
      else if ((role?.position ?? 0) >= bot.highestPosition) {
        kept.push({ label, name: w.name, reason: ABOVE_BOT });
      } else {
        roles.push(item("role", w.id, key, w.name, null, null, undefined));
      }
    } else if (w.item === "channel") {
      const parent = w.parent ?? null;
      const label = channelLabel(w.name, w.channelKind, parent);
      const reason = special.get(w.id);
      if (reason) kept.push({ label, name: w.name, reason });
      else {
        const parentId = channelParent.get(w.id) ?? null;
        channels.push(item("channel", w.id, key, w.name, parent, parentId, w.channelKind));
      }
    } else {
      categoryWarnings.push(w);
    }
  }

  for (const w of categoryWarnings) {
    const label = `category ${w.name}`;
    const inside = raw.channels.filter((c) => c.parent_id === w.id && !THREAD_TYPES.has(c.type));
    const configChannel = inside.find((c) => inConfig.has(c.id));
    const specialChannel = inside.find((c) => special.has(c.id));
    const children = channels.filter((c) => c.parentId === w.id);
    const unknown = inside.filter((c) => !children.some((ch) => ch.id === c.id));
    if (configChannel) {
      kept.push({
        label,
        name: w.name,
        reason: `it holds #${configChannel.name}, which is in your config`,
      });
    } else if (specialChannel) {
      const ch = live.channels.find((c) => c.id === specialChannel.id);
      kept.push({
        label,
        name: w.name,
        reason: `it holds ${channelLabel(specialChannel.name, ch?.kind, null)}, ${special.get(specialChannel.id)}`,
      });
    } else if (unknown.length > 0) {
      kept.push({
        label,
        name: w.name,
        reason: `it holds "${unknown[0]?.name}", a channel type Disco Seed doesn't manage`,
      });
    } else {
      const key = keyOf.get(w.id) ?? w.id;
      categories.push({ ...item("category", w.id, key, w.name, null, null, "category"), children });
    }
  }

  return {
    roles,
    categories,
    channels,
    kept,
    unmanaged: unmanaged.length,
  };
}

function item(
  kind: ItemKind,
  id: string,
  key: string,
  name: string,
  parent: string | null,
  parentId: string | null,
  channelKind: ChannelChangeKind | undefined,
): PruneItem {
  const ref =
    kind === "channel"
      ? `channel:${parent ? `${parent}/` : ""}${name}`
      : `${kind === "role" ? "role" : "category"}:${name}`;
  const label = kind === "channel" ? channelLabel(name, channelKind, parent) : `${kind} ${name}`;
  return {
    item: kind,
    id,
    key,
    name,
    parent,
    parentId,
    ref,
    label,
    ...(channelKind ? { channelKind } : {}),
  };
}

/** Total number of items prune may delete. */
export function candidateCount(c: PruneCandidates): number {
  return c.roles.length + c.categories.length + c.channels.length;
}

/** A multiselect option: `value` is the item's Discord ID. */
export interface PruneOption {
  value: string;
  label: string;
  hint?: string;
}

/**
 * The options of the interactive picker: roles, then each category followed by its
 * channels (indented), then the channels outside candidate categories.
 */
export function pruneOptions(c: PruneCandidates): PruneOption[] {
  const options: PruneOption[] = [];
  for (const r of c.roles) options.push({ value: r.id, label: r.label });
  const nested = new Set<string>();
  for (const cat of c.categories) {
    const names = cat.children.map((ch) => channelLabel(ch.name, ch.channelKind, null));
    options.push({
      value: cat.id,
      label: cat.label,
      ...(names.length > 0 ? { hint: `also deletes ${someNames(names)}` } : {}),
    });
    for (const ch of cat.children) {
      nested.add(ch.id);
      options.push({ value: ch.id, label: `  └ ${channelLabel(ch.name, ch.channelKind, null)}` });
    }
  }
  for (const ch of c.channels) {
    if (!nested.has(ch.id)) options.push({ value: ch.id, label: ch.label });
  }
  return options;
}

function someNames(names: string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

/**
 * The items to delete for a set of selected IDs, in the order they are deleted:
 * channels, then categories, then roles. A selected category brings its channels along.
 */
export function expandSelection(c: PruneCandidates, ids: Iterable<string>): PruneItem[] {
  const selected = new Set(ids);
  for (const cat of c.categories) {
    if (selected.has(cat.id)) for (const ch of cat.children) selected.add(ch.id);
  }
  return [...c.channels, ...c.categories, ...c.roles].filter((i) => selected.has(i.id));
}

/** Resolves `--only` names to candidate IDs, or explains which names do not work. */
export function resolveOnly(
  c: PruneCandidates,
  names: readonly string[],
): { ids: string[]; errors: string[] } {
  const all = [...c.roles, ...c.categories, ...c.channels];
  const ids: string[] = [];
  const errors: string[] = [];
  const norm = (s: string) => s.trim().toLowerCase();
  const bare = (s: string) => norm(s).replace(/^#/, "");
  for (const raw of names) {
    // A leading # on a channel name is allowed: `channel:Chat/#general`, `#general`.
    const wanted = norm(raw)
      .replace(/^channel:#/, "channel:")
      .replace(/^(channel:.*\/)#/, "$1");
    let found = all.filter((i) => norm(i.ref) === wanted);
    if (found.length === 0) {
      if (wanted.startsWith("channel:")) {
        const name = bare(wanted.slice("channel:".length));
        found = c.channels.filter((i) => norm(i.name) === name);
      } else if (!wanted.startsWith("role:") && !wanted.startsWith("category:")) {
        found = all.filter((i) => norm(i.name) === bare(wanted));
      }
    }
    if (found.length === 1 && found[0]) {
      ids.push(found[0].id);
      continue;
    }
    if (found.length === 0) {
      const name =
        bare(wanted.replace(/^(role|category|channel):/, ""))
          .split("/")
          .at(-1) ?? "";
      const kept = c.kept.find((k) => norm(k.name) === name);
      errors.push(
        kept
          ? `--only "${raw}": ${kept.label} can't be pruned (${kept.reason})`
          : `--only "${raw}" does not match anything prune can delete`,
      );
      continue;
    }
    const refs = [...new Set(found.map((i) => i.ref))];
    errors.push(
      refs.length === found.length
        ? `--only "${raw}" matches ${found.length} items; use one of: ${refs.join(", ")}`
        : `--only "${raw}" matches ${found.length} items with the same name; pick them in a terminal, or use --all`,
    );
  }
  return { ids, errors };
}

/** Executor changes for the selected items (already in delete order). */
export function deleteChanges(items: readonly PruneItem[]): Array<DeleteRole | DeleteChannel> {
  return items.map((i) =>
    i.item === "role"
      ? { kind: "deleteRole", phase: 7, key: i.key, id: i.id, name: i.name }
      : {
          kind: "deleteChannel",
          phase: 7,
          key: i.key,
          id: i.id,
          name: i.name,
          channelKind: i.item === "category" ? "category" : (i.channelKind ?? "text"),
          ...(i.item === "channel" ? { parentName: i.parent } : {}),
        },
  );
}
