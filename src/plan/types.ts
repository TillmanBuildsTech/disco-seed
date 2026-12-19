import type {
  CategorySpec,
  ChannelKind,
  ChannelSpec,
  OverwriteSpec,
  RoleSpec,
} from "../model/state.ts";

/**
 * The order changes are applied in:
 * 1 roles (create/update), 2 role order, 3 categories, 4 channels,
 * 5 channel order, 6 server settings, 7 deletions (prune only).
 */
export type Phase = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A value shown in a field diff. Renderers format each field by name. */
export type FieldValue = string | number | boolean | bigint | null | OverwriteSpec[];

export interface FieldChange {
  /** Config field name as the user writes it, e.g. `color`, `permissions`, `system_channel`. */
  field: string;
  before: FieldValue;
  after: FieldValue;
}

/** A reference to an item in an ordered list. `id` is absent for items still to be created. */
export interface OrderItem {
  key: string;
  name: string;
  id?: string;
}

export interface CreateRole {
  kind: "createRole";
  phase: 1;
  key: string;
  role: RoleSpec;
}

export interface UpdateRole {
  kind: "updateRole";
  phase: 1;
  /** Desired key. */
  key: string;
  id: string;
  /** Current name on the server. */
  name: string;
  fields: FieldChange[];
}

export interface ReorderRoles {
  kind: "reorderRoles";
  phase: 2;
  /** Every config role (except @everyone), highest first. Unmanaged roles keep their place. */
  order: OrderItem[];
  /** The current order of the config roles that exist, highest first, for display. */
  before: OrderItem[];
}

export type ChannelChangeKind = "category" | ChannelKind;

export interface CreateCategory {
  kind: "createChannel";
  phase: 3;
  key: string;
  channelKind: "category";
  category: CategorySpec;
}

export interface CreateGuildChannel {
  kind: "createChannel";
  phase: 4;
  key: string;
  channelKind: ChannelKind;
  channel: ChannelSpec;
}

export type CreateChannel = CreateCategory | CreateGuildChannel;

export interface UpdateChannel {
  kind: "updateChannel";
  /** 3 for categories, 4 for channels. */
  phase: 3 | 4;
  key: string;
  id: string;
  /** Current name on the server. */
  name: string;
  channelKind: ChannelChangeKind;
  /** Key of the desired parent category, or null. Categories have no parent. */
  parent: string | null;
  fields: FieldChange[];
}

export type ReorderScope = { type: "categories" } | { type: "channels"; parent: string | null };

export interface ReorderChannels {
  kind: "reorderChannels";
  phase: 5;
  scope: ReorderScope;
  /** Desired order of the config items in this scope, top first. */
  order: OrderItem[];
  /** The current order of the config items that exist, for display. */
  before: OrderItem[];
}

export interface UpdateGuild {
  kind: "updateGuild";
  phase: 6;
  fields: FieldChange[];
}

export interface DeleteRole {
  kind: "deleteRole";
  phase: 7;
  key: string;
  id: string;
  name: string;
}

export interface DeleteChannel {
  kind: "deleteChannel";
  phase: 7;
  key: string;
  id: string;
  name: string;
  channelKind: ChannelChangeKind;
  /** Channels only: the name of the live category the channel is in, or null. For display. */
  parentName?: string | null;
}

export type Change =
  | CreateRole
  | UpdateRole
  | ReorderRoles
  | CreateChannel
  | UpdateChannel
  | ReorderChannels
  | UpdateGuild
  | DeleteRole
  | DeleteChannel;

export type ItemKind = "role" | "category" | "channel";

export type Warning =
  /** On the server but not in the config. Left alone. */
  | {
      kind: "unmanaged";
      item: ItemKind;
      name: string;
      id: string;
      /** Channels only: the live parent category's name, or null. */
      parent?: string | null;
      channelKind?: ChannelChangeKind;
    }
  /** Several live items share a name in one scope; the first by position is matched. */
  | { kind: "duplicate"; item: ItemKind; name: string; count: number; parent?: string | null }
  /** A channel with the config's name exists with a type that cannot be changed in place. */
  | {
      kind: "typeMismatch";
      name: string;
      parent: string | null;
      live: ChannelChangeKind;
      desired: ChannelChangeKind;
    }
  /** Anything else worth knowing, e.g. the bot lacks a permission, or a skipped channel. */
  | { kind: "note"; message: string };

export interface Blocked {
  /** Desired key of the item that cannot be changed. */
  key: string;
  message: string;
}

export interface Plan {
  changes: Change[];
  warnings: Warning[];
  blocked: Blocked[];
}
