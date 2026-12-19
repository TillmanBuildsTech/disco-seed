import { createColors } from "picocolors";
import { type PermissionCodec, permissionCodec } from "../model/permissions.ts";
import type { ChannelKind, OverwriteSpec, ServerState } from "../model/state.ts";
import { overwriteDelta } from "./diff.ts";
import type {
  Change,
  ChannelChangeKind,
  FieldChange,
  FieldValue,
  OrderItem,
  Plan,
  Warning,
} from "./types.ts";

type Colors = ReturnType<typeof createColors>;

export interface RenderOptions {
  /** The desired state the plan came from; used for display names. */
  desired: ServerState;
  /** Config file shown in the summary, e.g. `servers/x.yaml`. */
  source: string;
  colors?: Colors;
  codec?: PermissionCodec;
  /** Show every permission name, however long the list. */
  verbose?: boolean;
}

/** Permission changes larger than this are summarized unless `verbose` is set. */
export const COMPACT_THRESHOLD = 8;
/** How many names a summarized permission change shows. */
const COMPACT_NAMES = 3;

/** Shown first when a long permission list is summarized: the ones people care about most. */
const NOTABLE = [
  "administrator",
  "manage_guild",
  "manage_roles",
  "manage_channels",
  "ban_members",
  "kick_members",
  "moderate_members",
  "manage_messages",
  "mention_everyone",
  "view_channel",
  "send_messages",
  "connect",
  "speak",
  "read_message_history",
  "add_reactions",
];

const SECTIONS: Array<{ title: string; phases: number[] }> = [
  { title: "Roles", phases: [1, 2] },
  { title: "Categories", phases: [3] },
  { title: "Channels", phases: [4, 5] },
  { title: "Server settings", phases: [6] },
  { title: "Deletions", phases: [7] },
];

export const UNMANAGED_HEADING =
  "Not in your config (left alone — review by hand, or remove with `disco-seed prune`)";

const VOICE_KINDS = new Set<ChannelChangeKind>(["voice", "stage"]);

/** Turns a Plan into the lines `disco-seed plan` prints. */
export class PlanRenderer {
  private readonly c: Colors;
  private readonly codec: PermissionCodec;
  private readonly desired: ServerState;
  private readonly source: string;
  private readonly verbose: boolean;
  private readonly names = new Map<string, string>();

  constructor(options: RenderOptions) {
    this.c = options.colors ?? createColors();
    this.codec = options.codec ?? permissionCodec;
    this.desired = options.desired;
    this.source = options.source;
    this.verbose = options.verbose ?? false;
    for (const cat of this.desired.categories) this.names.set(cat.key, cat.name);
  }

  render(plan: Plan): string[] {
    const lines: string[] = [];
    for (const section of SECTIONS) {
      const changes = plan.changes.filter((ch) => section.phases.includes(ch.phase));
      if (changes.length === 0) continue;
      if (lines.length > 0) lines.push("");
      lines.push(this.c.bold(section.title));
      for (const change of changes) lines.push(...this.change(change));
    }

    if (plan.blocked.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(this.c.bold(this.c.red("Blocked (the bot cannot make these changes)")));
      for (const b of plan.blocked) lines.push(this.c.red(`  ✗ ${b.message}`));
    }

    const other = plan.warnings.filter((w) => w.kind !== "unmanaged");
    if (other.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(this.c.bold(this.c.yellow("Warnings")));
      for (const w of other) lines.push(this.c.yellow(`  ! ${this.warning(w)}`));
    }

    const unmanaged = plan.warnings.filter((w) => w.kind === "unmanaged");
    if (unmanaged.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(this.c.bold(this.c.gray(UNMANAGED_HEADING)));
      for (const w of unmanaged) lines.push(this.c.gray(`  ! ${this.warning(w)}`));
    }

    if (lines.length > 0) lines.push("");
    lines.push(this.summary(plan, unmanaged.length));
    return lines;
  }

  /**
   * The last line of a plan, e.g.
   * `Plan: 28 to create, 2 to update (7 fields), 1 reorder, 0 to delete. 4 unmanaged items.`
   * "update" counts role, channel and server-settings updates; "(N fields)" counts their
   * changed fields (an overwrites change counts as one field, however many targets it
   * touches); reorders count role and channel order changes and are left out when 0.
   */
  summary(plan: Plan, unmanaged: number): string {
    const extra: string[] = [];
    if (plan.blocked.length > 0) extra.push(`${plan.blocked.length} blocked.`);
    if (unmanaged > 0) extra.push(`${plural(unmanaged, "unmanaged item")}.`);
    const tail = extra.length > 0 ? ` ${extra.join(" ")}` : "";
    if (plan.changes.length === 0) {
      if (plan.blocked.length > 0) return this.c.red(`No changes can be made.${tail}`);
      return this.c.green(`No changes. Server matches ${this.source}.`) + tail;
    }
    return `${this.c.bold("Plan:")} ${summarizeChanges(plan.changes)}.${tail}`;
  }

  private change(ch: Change): string[] {
    const c = this.c;
    const add = (label: string, detail = "") => [
      c.green(`  + ${label}`) + (detail ? c.dim(`  ${detail}`) : ""),
    ];
    switch (ch.kind) {
      case "createRole":
        return add(ch.role.name, this.roleDetail(ch.role));
      case "createChannel":
        return ch.channelKind === "category"
          ? add(ch.category.name, overwriteCount(ch.category.overwrites))
          : add(
              this.channelLabel(ch.channel.name, ch.channelKind, ch.channel.parent),
              this.channelDetail(ch.channel),
            );
      case "updateRole":
        return this.update(ch.name, ch.fields);
      case "updateChannel":
        return this.update(
          ch.channelKind === "category"
            ? ch.name
            : this.channelLabel(ch.name, ch.channelKind, ch.parent),
          ch.fields,
        );
      case "updateGuild":
        return this.update("server", ch.fields);
      case "reorderRoles":
        return this.order("role order", ch.before, ch.order);
      case "reorderChannels": {
        const label =
          ch.scope.type === "categories"
            ? "category order"
            : ch.scope.parent === null
              ? "channel order outside categories"
              : `channel order in ${this.names.get(ch.scope.parent) ?? ch.scope.parent}`;
        return this.order(label, ch.before, ch.order);
      }
      case "deleteRole":
        return [c.red(`  - ${ch.name}`)];
      case "deleteChannel":
        return [
          c.red(
            `  - ${ch.channelKind === "category" ? ch.name : `${this.channelLabel(ch.name, ch.channelKind, null)}${ch.parentName ? ` in ${ch.parentName}` : ""}`}`,
          ),
        ];
    }
  }

  private update(label: string, fields: FieldChange[]): string[] {
    const lines = [this.c.yellow(`  ~ ${label}`)];
    for (const f of fields) lines.push(...this.field(f));
    return lines;
  }

  private order(label: string, before: OrderItem[], after: OrderItem[]): string[] {
    const names = (items: OrderItem[]) => items.map((i) => i.name).join(", ");
    const lines = [this.c.yellow(`  ~ ${label}: ${names(after)}`)];
    if (before.length > 1) lines.push(this.c.dim(`      currently: ${names(before)}`));
    return lines;
  }

  private field(f: FieldChange): string[] {
    const c = this.c;
    const pad = "      ";
    if (f.field === "permissions") {
      return [`${pad}permissions: ${this.permissionDelta(f.before as bigint, f.after as bigint)}`];
    }
    if (f.field === "sync") return [`${pad}permissions: sync with category`];
    if (f.field === "overwrites") {
      const lines = [`${pad}overwrites:`];
      for (const d of overwriteDelta(f.before as OverwriteSpec[], f.after as OverwriteSpec[])) {
        if (!d.before && d.after) {
          lines.push(c.green(`${pad}  + ${d.name}: ${this.overwriteText(d.after)}`));
        } else if (d.before && !d.after) {
          lines.push(c.red(`${pad}  - ${d.name}: ${this.overwriteText(d.before)}`));
        } else if (d.before && d.after) {
          const parts: string[] = [];
          if (d.before.allow !== d.after.allow) {
            parts.push(`allow ${this.permissionDelta(d.before.allow, d.after.allow)}`);
          }
          if (d.before.deny !== d.after.deny) {
            parts.push(`deny ${this.permissionDelta(d.before.deny, d.after.deny)}`);
          }
          lines.push(`${pad}  ~ ${d.name}: ${parts.join("; ")}`);
        }
      }
      return lines;
    }
    return [`${pad}${f.field}: ${this.value(f.field, f.before)} → ${this.value(f.field, f.after)}`];
  }

  private value(field: string, v: FieldValue): string {
    if (v === null || v === "") return this.c.dim("(none)");
    if (field === "color" && typeof v === "number") {
      return v === 0 ? this.c.dim("(none)") : `#${v.toString(16).padStart(6, "0")}`;
    }
    if (typeof v === "string" && (field === "topic" || field === "name")) return JSON.stringify(v);
    return String(v);
  }

  private permissionDelta(before: bigint, after: bigint): string {
    const c = this.c;
    const added = this.codec.decode(after & ~before);
    const removed = this.codec.decode(before & ~after);
    if (added.length + removed.length === 0) return c.dim("(unknown bits only)");
    if (this.verbose || added.length + removed.length <= COMPACT_THRESHOLD) {
      return [...added.map((n) => c.green(`+${n}`)), ...removed.map((n) => c.red(`-${n}`))].join(
        " ",
      );
    }
    const counts = [
      ...(added.length > 0 ? [c.green(`+${added.length}`)] : []),
      ...(removed.length > 0 ? [c.red(`-${removed.length}`)] : []),
    ].join(" ");
    const parts: string[] = [];
    if (added.length > 0) parts.push(`adds ${this.someNames(added)}`);
    if (removed.length > 0) parts.push(`removes ${this.someNames(removed)}`);
    return `${counts} ${c.dim(`(${parts.join("; ")})`)}`;
  }

  /** A few names, the notable ones first, then "… N more". */
  private someNames(names: string[]): string {
    if (names.length <= COMPACT_NAMES) return names.join(", ");
    const rank = (n: string) => {
      const i = NOTABLE.indexOf(n);
      return i === -1 ? NOTABLE.length : i;
    };
    const shown = names
      .map((n, i) => ({ n, i }))
      .sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i)
      .slice(0, COMPACT_NAMES)
      .map((x) => x.n);
    return `${shown.join(", ")}, … ${names.length - shown.length} more`;
  }

  private permissionList(bits: bigint): string {
    const names = this.codec.decode(bits);
    if (this.verbose || names.length <= COMPACT_THRESHOLD) return names.join(", ");
    return `${names.length} permissions (${this.someNames(names)})`;
  }

  private overwriteText(o: OverwriteSpec): string {
    const parts: string[] = [];
    if (o.allow) parts.push(`allow ${this.permissionList(o.allow)}`);
    if (o.deny) parts.push(`deny ${this.permissionList(o.deny)}`);
    return parts.join("; ");
  }

  private roleDetail(role: ServerState["roles"][number]): string {
    const parts: string[] = [];
    if (role.color) parts.push(`#${role.color.toString(16).padStart(6, "0")}`);
    if (role.hoist) parts.push("hoisted");
    if (role.mentionable) parts.push("mentionable");
    if (role.permissions !== undefined) {
      const names = this.codec.decode(role.permissions);
      parts.push(
        names.length === 0
          ? "no permissions"
          : names.length <= 3
            ? names.join(", ")
            : plural(names.length, "permission"),
      );
    }
    return parts.join(", ");
  }

  private channelDetail(ch: ServerState["channels"][number]): string {
    const parts: string[] = [];
    if (ch.userLimit) parts.push(`limit ${ch.userLimit}`);
    if (ch.slowmode) parts.push(`slowmode ${ch.slowmode}s`);
    if (!ch.synced && ch.parent !== null) parts.push("own permissions");
    return parts.join(", ");
  }

  private channelLabel(name: string, kind: ChannelChangeKind, parent: string | null): string {
    const label = VOICE_KINDS.has(kind) ? `${name} (${kind})` : `#${name}${kindSuffix(kind)}`;
    if (parent === null) return label;
    return `${label} in ${this.names.get(parent) ?? parent}`;
  }

  private warning(w: Warning): string {
    switch (w.kind) {
      case "unmanaged":
        if (w.item === "channel") {
          return `channel ${this.channelLabel(w.name, w.channelKind ?? "text", null)}${w.parent ? ` in ${w.parent}` : ""}`;
        }
        return `${w.item} ${w.name}`;
      case "duplicate":
        return `${w.count} ${w.item === "category" ? "categories" : `${w.item}s`} are named "${w.name}"${w.parent ? ` in ${w.parent}` : ""}; using the first by position`;
      case "typeMismatch":
        return `"${w.name}"${w.parent ? ` in ${w.parent}` : ""} is a ${w.live} channel on the server but ${w.desired} in your config; Discord cannot change that in place, so a new channel is planned and the old one is left alone`;
      case "note":
        return w.message;
    }
  }
}

/**
 * Counts for a plan summary: `28 to create, 2 to update (7 fields), 1 reorder, 0 to delete`.
 * See PlanRenderer.summary for what each number counts.
 */
export function summarizeChanges(changes: readonly Change[]): string {
  let creates = 0;
  let updates = 0;
  let fields = 0;
  let reorders = 0;
  let deletes = 0;
  for (const ch of changes) {
    switch (ch.kind) {
      case "createRole":
      case "createChannel":
        creates++;
        break;
      case "updateRole":
      case "updateChannel":
      case "updateGuild":
        updates++;
        fields += ch.fields.length;
        break;
      case "reorderRoles":
      case "reorderChannels":
        reorders++;
        break;
      case "deleteRole":
      case "deleteChannel":
        deletes++;
        break;
    }
  }
  const parts = [`${creates} to create`];
  parts.push(updates > 0 ? `${updates} to update (${plural(fields, "field")})` : "0 to update");
  if (reorders > 0) parts.push(plural(reorders, "reorder"));
  parts.push(`${deletes} to delete`);
  return parts.join(", ");
}

function kindSuffix(kind: ChannelChangeKind): string {
  const suffixes: Partial<Record<ChannelKind | "category", string>> = {
    announcement: " (announcement)",
    forum: " (forum)",
  };
  return suffixes[kind] ?? "";
}

function overwriteCount(overwrites: readonly OverwriteSpec[]): string {
  return overwrites.length === 0 ? "" : plural(overwrites.length, "overwrite");
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
