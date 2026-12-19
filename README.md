# Disco Seed

**Set up a Discord server from one YAML file.**

Setting up a server for friends, family or a gaming group means clicking through
the same roles, categories, channels and permissions every time. With Disco Seed
you start from a **starter pack**, tweak one file, and run one command. Disco Seed
shows you exactly what it will change, asks first, and saves a snapshot so you
can undo it.

![A Discord server set up by Disco Seed with the gaming starter pack: Info, Chat, LFG, Games and Voice categories](docs/images/test-server.png)

*A brand-new server after one `disco-seed apply` with the gaming pack.*

## Contents

- [What you need](#what-you-need)
- [Install](#install)
- [Create your bot](#create-your-bot-one-time-5-minutes)
- [Seed your first server](#seed-your-first-server)
- [Change your server later](#change-your-server-later)
- [Clean up what isn't in your file](#clean-up-what-isnt-in-your-file)
- [Undo a change](#undo-a-change)
- [Copy a server you already have](#copy-a-server-you-already-have)
- [Make your own pack](#make-your-own-pack)
- [Starter packs](#starter-packs)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)
- [Reference](#reference): commands, config format, exit codes, details
- [Development](#development)

## What you need

- **Node.js 24 LTS** ([download](https://nodejs.org)). Node 22 also works.
- **Your own Discord bot.** It's free and takes about 5 minutes; the steps are
  below. Disco Seed runs on your computer and talks to Discord through that bot.
  Nobody else's bot or server is involved, and the bot only acts while you run a
  command.

## Install

```sh
git clone https://github.com/TillmanBuildsTech/disco-seed.git
cd disco-seed
npm install
npm run build
npm link            # makes the `disco-seed` command available everywhere
```

Skip `npm link` if you prefer; then type `node dist/index.js` wherever this guide
says `disco-seed`.

## Create your bot (one time, ~5 minutes)

1. Open the [Discord Developer Portal](https://discord.com/developers/applications)
   and sign in. Click **New Application**, name it (for example "Disco Seed"),
   accept the terms and click **Create**.
2. Open the **Bot** tab and click **Reset Token**, then **Copy**. This token is the
   bot's password.
3. In the Disco Seed folder, copy `.env.example` to `.env` (`cp .env.example .env`
   on macOS/Linux, `copy .env.example .env` on Windows) and paste the token after
   `DISCORD_BOT_TOKEN=`.

   **Never commit or share `.env`.** Anyone with the token controls your bot. It is
   already in `.gitignore`. If it leaks, click **Reset Token** again.
4. You do not need any of the "Privileged Gateway Intents" on the Bot tab; leave
   them off.
5. Run `disco-seed invite` (or `node dist/index.js invite`). It prints a link; open
   it, pick your server and click **Authorize**. You need the Manage Server
   permission on that server. The link asks for Administrator so the bot can
   create and edit roles, channels and permissions.
6. In Discord, open **Server Settings → Roles** and drag the bot's role (named after
   your application) to the **top** of the list. A bot can only manage roles below
   its own highest role; `plan` lists anything it cannot reach as blocked.
7. Tell Disco Seed which server to use. If the bot is in exactly one server, it
   picks that one automatically. Otherwise pass `--server <id>` or set
   `DISCORD_GUILD_ID` in `.env`. To get the ID, turn on **User Settings → Advanced →
   Developer Mode**, then right-click the server icon and choose **Copy Server ID**.

## Seed your first server

1. **Pick a starter pack** and copy it into `servers/` (that folder is yours and
   is never committed):

   ```sh
   # macOS / Linux
   cp starters/gaming.yaml servers/my-server.yaml
   ```

   ```bat
   :: Windows
   copy starters\gaming.yaml servers\my-server.yaml
   ```

2. **Edit it.** At least set `server.name`. Rename channels, add a game, drop a
   role: the file is the whole server. Then check it:

   ```sh
   disco-seed validate servers/my-server.yaml
   # ✓ servers/my-server.yaml is valid: 6 roles, 6 categories, 17 channels
   ```

3. **Preview the changes.** `plan` only reads from Discord; nothing changes yet:

   ```sh
   disco-seed plan servers/my-server.yaml
   ```

   It lists everything it would create (`+`) or change (`~`) and ends with the
   exact command to run next. See [Reading a plan](#reading-a-plan).

4. **Apply it.** `apply` shows the same plan, asks before it changes anything,
   and saves a snapshot of your server first:

   ```sh
   disco-seed apply servers/my-server.yaml
   ```

5. **Tidy up (optional).** A new Discord server comes with "Text Channels" and
   "Voice Channels" categories. `apply` never deletes anything, so they stay
   until you remove them with `prune`, which lets you pick what to delete:

   ```sh
   disco-seed prune servers/my-server.yaml
   ```

6. **Done.** You can kick the bot from the server now if you like (right-click it
   → Kick) and invite it again the next time you want to change something.

## Change your server later

Edit your file, then run `plan` and `apply` again. Disco Seed compares the file
with the live server and only changes what's different. Things the file doesn't
mention are left alone:

- Roles, categories and channels that aren't in your file are listed as
  "Not in your config" and never touched by `apply`.
- Settings you leave out of the file are never changed.
- On channels you do list, permissions for roles that aren't in your file are kept.

To rename something without losing its messages, give its old name with `was:`
(otherwise a new name means a new channel):

```yaml
- name: lobby-chat
  was: general
```

## Clean up what isn't in your file

`disco-seed prune <file>` deletes the roles, categories and channels that are on
your server but not in your file, and only the ones you pick. Nothing is picked
to start with, and it asks once more before deleting. It never offers
`@everyone`, bot roles, roles above the bot, or the server's system and AFK
channels.

Messages in a deleted channel are gone for good, even with a snapshot. Run
`apply` first, then `prune`. More in [Prune in detail](#prune-in-detail).

## Undo a change

Every `apply` and `prune` first saves your server to
`.disco-seed/snapshots/<server id>/<time>.yaml` and prints the path. A snapshot is
a normal Disco Seed file, so undoing is just applying it:

```sh
disco-seed plan  .disco-seed/snapshots/123456789012345678/2026-12-19T01-42-25Z.yaml --server 123456789012345678
disco-seed apply .disco-seed/snapshots/123456789012345678/2026-12-19T01-42-25Z.yaml --server 123456789012345678
```

That puts back settings, roles, permissions and order, and recreates deleted
roles, categories and channels (empty: messages can't be restored, and members
need their roles given back). More in [Snapshots in detail](#snapshots-in-detail).

## Copy a server you already have

```sh
disco-seed export -o servers/my-server.yaml
disco-seed plan servers/my-server.yaml      # No changes. Server matches servers/my-server.yaml.
```

Use it to start from a server you set up by hand, to keep a copy, or to turn a
server you like into your own pack. More in [Export in detail](#export-in-detail).

## Make your own pack

Instead of copying a whole pack you can extend it and change only what you want:

```yaml
# servers/hangout.yaml
version: 1
extends: starters/gaming.yaml

server:
  name: The Hangout

roles:
  - name: LFG
    remove: true             # drop a role from the pack
  - name: VIP                # add a new one
    color: "#9b59b6"
    permissions: [preset:member, priority_speaker]

categories:
  - name: Games
    channels:
      - name: fortnite
        remove: true
      - name: rocket-league  # appended to the Games category
```

```sh
node dist/index.js validate servers/hangout.yaml
```

Errors point at the exact file, line and column, including files you extend:

```
servers/hangout.yaml:13:34 unknown permission "priority_speeker" (did you mean "priority_speaker"?)
✗ servers/hangout.yaml has 1 error
```

## Starter packs

| Pack | For |
| --- | --- |
| [`starters/gaming.yaml`](starters/gaming.yaml) | A gaming group: Info, Chat, LFG, per-game channels, voice squads and a private Staff area. |

The gaming pack is open: `@everyone` has the normal member permissions
(`preset:member`), so anyone who joins can chat, react, start threads and use voice
straight away, and nobody has to hand out a role first. Info is read-only except
for Mods and Admins, and Staff is visible only to Mods and Admins. Give someone
**Muted** to take away talking, reacting, threads and speaking in voice everywhere.
**Regular** is optional: a colour for your regulars plus two small perks (external
stickers, creating invites). **LFG** is a role people can @mention to find a group.

Muted works through overwrites on each category that deny those permissions to the
Muted role. If you add your own role overwrites to those categories, do not *allow*
any of the muted permissions there: Discord applies all role denies first and then
all role allows, so an allow for a role a muted person also has cancels the mute.

## Troubleshooting

| You see | What to do |
| --- | --- |
| `DISCORD_BOT_TOKEN is not set` | Copy `.env.example` to `.env` and paste your bot token after `DISCORD_BOT_TOKEN=`. Run commands from the Disco Seed folder. |
| `token rejected` | The token was reset or mistyped. In the Developer Portal, Bot tab → Reset Token, and paste the new one into `.env`. |
| `the bot is not in any server yet` / `not in that server` | Run `disco-seed invite`, open the link and add the bot to your server. |
| `the bot is in N servers` | Pass `--server <id>` or set `DISCORD_GUILD_ID` in `.env`. |
| `✗` blocked: role is above the bot's role | Server Settings → Roles: drag the bot's role to the top, then run `plan` again. |
| `Missing Permissions (Discord error 50013)` | Re-invite the bot with `disco-seed invite` (it asks for Administrator) and move its role to the top. Run `apply` again; it only does what's left. |
| A validation error with `file:line:col` | Open the file at that line. Unknown names come with a "did you mean". |
| `prune` keeps `#general` | It's the server's system messages channel. `apply` your config first (it moves system messages to `#welcome`), then `prune`. |

## Roadmap

- ~~**Milestone 4: prune.**~~ Done: `disco-seed prune` deletes the unmanaged
  items a plan lists, after you pick and confirm them.
- **Community features.** Rules channel, welcome screen and onboarding.
- **More starter packs.** Friends and family.
- **After v1: seed other bots.** Discord requires a person to authorize every
  bot install, so Disco Seed can't add bots by itself. Instead, a `bots:` list
  in the config would name each bot (for example a moderation or music bot)
  with its invite link. `apply` would print or open each invite with your
  server already selected, so it's one click per bot, and once a bot has joined,
  the same file would give it roles and channel permissions.

## Reference

### Reading a plan

An excerpt of `plan` for the gaming pack against a server that already has a #general in Chat:

```
Roles
  + Admin  #e74c3c, hoisted, administrator
  ~ @everyone
      permissions: +use_application_commands +create_public_threads +send_messages_in_threads -create_instant_invite
  ~ role order: Admin, Mod, Regular, LFG, Muted

Channels
  + #welcome in Info
  ~ #general in Chat
      topic: (none) → "Anything goes (within the rules)."

Not in your config (left alone — review by hand, or remove with `disco-seed prune`)
  ! category Text Channels
  ! channel #general in Text Channels

Plan: 28 to create, 2 to update (7 fields), 1 reorder, 0 to delete. 4 unmanaged items.

Looks good? Apply it with:
  disco-seed apply servers/my-server.yaml --server 123456789012345678
```

The plan ends with the command to run next: `apply` when there are changes,
or `prune` when the only differences are items not in your config.

- `+` creates, `~` updates (with `field: before → after`; permissions are shown
  as names added `+` or removed `-`), `✗` is something the bot cannot do (fix it
  and run `plan` again), `!` is a warning.
- A permission change of more than 8 permissions is summarized, for example
  `permissions: +1 -14 (adds manage_events; removes send_messages, connect, speak, … 11 more)`.
  Add `--verbose` to `plan` or `apply` to see every name.
- The last line counts items to create; items to update (roles, channels and
  server settings), with the number of changed fields in brackets (a changed
  overwrites list counts as one field); role and channel order changes
  (left out when there are none); and deletions. `apply` asks about the total
  number of changes it will send to Discord, so `Apply 31 changes` matches the
  plan above (28 + 2 + 1).
- Items are matched by name (case-insensitive); channels within their category.
  Use `was: <old name>` to rename instead of creating a new item.
- Fields you leave out of the config are never changed. On the categories and
  channels you list, overwrites are managed for `@everyone`, the roles in your
  config and any user you name; overwrites for other roles or users are kept as
  they are.
- Roles, categories and channels on the server that are not in your config are
  left alone and listed at the end (set `options.warn_unmanaged: false` to hide
  them). Positions of those items are ignored. `plan` and `apply` never delete
  them; [`prune`](#prune-in-detail) does, but only when you ask.

### Commands

| Command | What it does |
| --- | --- |
| `disco-seed validate <file>` | Load the file and everything it extends, check it, print a summary or every error. |
| `disco-seed plan <file> [--server <id>] [--detailed-exitcode] [--verbose]` | Read your server and show what `apply` would change. Read-only. |
| `disco-seed apply <file> [--server <id>] [--yes] [--no-snapshot] [--verbose]` | Show the plan, ask, save a snapshot and make the changes. |
| `disco-seed prune <file> [--server <id>] [--yes] [--all] [--only <name>]... [--no-snapshot] [--verbose]` | List what's on your server but not in the config, pick what to delete, confirm, save a snapshot and delete it. `--verbose` also shows the changes your config has pending. |
| `disco-seed export [--server <id>] [-o file]` | Write your server as a config (stdout by default). Read-only. |
| `disco-seed invite` | Print the link that adds your bot to a server. |
| `disco-seed schema [-o path]` | Write the JSON Schema (default `schema/disco-seed.schema.json`, `-` for stdout). |

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success (for `apply`: everything applied, or nothing to do; for `prune`: deleted what you picked, or nothing to delete) |
| 1 | Unexpected failure, or apply could not save its snapshot (nothing was changed) |
| 2 | Invalid config |
| 3 | Discord could not be reached: missing or rejected token, or the bot is not in the server |
| 4 | `apply` or `prune` stopped at a failed change; the ones before it were made. Fix it and run the command again |
| 5 | Not confirmed: you answered No, there was no terminal and no `--yes`, or `prune --yes` had no `--all`/`--only` (or an `--only` name didn't match exactly one item) |
| 10 | `plan --detailed-exitcode`: the plan has changes |

### Apply in detail

`disco-seed apply <file>` reads your server, prints the plan and asks
`Apply 31 changes to My Server?` (default No). Then it saves a snapshot and makes
the changes in this order: roles, role order, categories, channels (with their
permissions), channel order, server settings. It shows progress per step and ends
with `✓ Applied 31 changes`.

- **If something fails** (for example Discord answers "Missing Permissions"), apply
  stops at that change and tells you what was done and what failed:
  `✗ Stopped after 12 of 31 changes: create category Staff failed: Missing Permissions (Discord error 50013, HTTP 403)`.
  Nothing is rolled back. Fix the problem and run the same `apply` again: it plans
  from scratch, so it only does what is left.
- **Blocked items** (for example a role above the bot's role) are skipped and
  listed; everything else is applied.
- **Roles** end up in your config's order, right below the bot's role. Roles that
  are not in your config keep their place between them.
- After applying, Disco Seed reads the server once more and warns if anything still
  differs from your config.
- `--yes` applies without asking. Without a terminal to ask in (scripts, CI), apply
  refuses unless you pass `--yes` (exit code 5).
- `--server <id>` picks the server, the same way as for `plan`.

### Prune in detail

`disco-seed prune <file>` deletes roles, categories and channels that are on your
server but not in your config: the items `plan` lists under "Not in your config".
It is a separate command on purpose: `plan` and `apply` never delete anything.

Run `apply` first. If your config still has changes pending, prune says so: it
matches channels by name within their category, so a channel your config puts in
a different category counts as not in your config until `apply` has created it
there.

#### In a terminal

Prune lists what it could delete, and what it keeps and why, then lets you pick:

```
Pruning servers/my-server.yaml against "My Server" (123456789012345678)

Roles
  - Old Role

Categories
  - Text Channels
      └ #general
  - Voice Channels
      └ General (voice)

Kept (prune never deletes these)
  role Disco Seed: the bot's own role

Deleting a category also deletes its channels.
A channel can also be deleted on its own.

◆  Pick what to delete (space to select, enter to continue)
│  ◻ role Old Role
│  ◻ category Text Channels (and its 1 channel)
│  ◻ #general in Text Channels
│  ◻ category Voice Channels (and its 1 channel)
│  ◻ General (voice) in Voice Channels
```

Nothing is selected to start with. Picking nothing deletes nothing. Then it
shows what you picked and asks once more (default No):
`Delete 2 items from My Server? Messages in deleted channels can't be recovered, even from a snapshot.`

#### In scripts

Without a terminal, prune refuses unless you pass `--yes`, and `--yes` needs to
know what to delete:

- `--all` deletes everything prune lists.
- `--only <name>` deletes one item; repeat it for more. `<name>` is
  `role:Name`, `category:Name`, `channel:Category/name` (`channel:name` for a
  channel outside any category), or just the name if only one item has it.
  Names are case-insensitive and a leading `#` is fine. A name that matches
  several items is refused and the matches are listed. `--only` on a category
  also deletes its channels.

```sh
disco-seed prune servers/my-server.yaml --yes --all
disco-seed prune servers/my-server.yaml --yes --only "category:Text Channels" --only "role:Old Role"
```

`--yes` without `--all` or `--only` is refused (exit code 5), in a terminal too.
`--only` or `--all` without `--yes` skips the picker but still asks to confirm.

#### What prune never deletes

- `@everyone`, roles managed by bots and integrations (such as the bot's own role
  and Server Booster), and any other role the bot has.
- Roles at or above the bot's highest role ("can't delete: above the bot's role").
- The server's system messages, rules, community updates, safety alerts and AFK
  channels, and the categories that hold them.
- Anything in your config.

These are listed under "Kept" with the reason.

#### Safety

- Before the first delete, prune saves a [snapshot](#snapshots-in-detail)
  (`--no-snapshot` skips it). Applying the snapshot creates the deleted roles,
  categories and channels again with their settings and permissions, but
  **messages in deleted channels are gone for good**, and members lose the
  deleted roles (applying the snapshot recreates a role, not who had it).
- Channels are deleted first, then categories, then roles. If a delete fails,
  prune stops there with exit code 4 and tells you what was deleted; run it again
  to finish.
- Afterwards it reads the server once more and warns if anything it deleted is
  still there.

### Snapshots in detail

Before its first change, `apply` (and `prune`) saves your server to
`.disco-seed/snapshots/<server id>/<UTC time>.yaml` (and a `.json` file next to it
with the raw data Discord returned). The folder is relative to where you run the
command and is git-ignored. The YAML file is a normal Disco Seed config that
describes the server as it was, and its first lines say how to put it back:

```yaml
# Disco Seed snapshot of "My Server" (123456789012345678)
# Taken 2026-12-18T23:25:09Z, before applying servers/my-server.yaml.
# Restore with: disco-seed apply .disco-seed/snapshots/123456789012345678/2026-12-18T23-25-09Z.yaml --server 123456789012345678
# Raw API data: 2026-12-18T23-25-09Z.json next to this file.
```

Applying a snapshot sets every role, category, channel and server setting it lists
back to how it was, including permissions, and creates the ones that were deleted
since (without their messages). It does not delete things that were created after
it was taken (`apply` never deletes); run `disco-seed prune` with the snapshot to
remove those.

- No snapshot is saved when there is nothing to change, or by `plan`.
- The newest 20 snapshots per server are kept; older ones are deleted.
- `--no-snapshot` skips it. If the snapshot cannot be saved, apply stops before it
  changes anything.

### Export in detail

`disco-seed export` writes your server as a config, to the screen or to a file:

```sh
disco-seed export -o servers/my-server.yaml
disco-seed plan servers/my-server.yaml      # No changes. Server matches servers/my-server.yaml.
```

Use it to start from a server you set up by hand, or to keep a copy. Defaults are
left out to keep the file short. Roles managed by bots and integrations are left out
(Disco Seed cannot edit them; their channel permissions are kept as they are).
If something cannot be written as config, such as two channels with the same name in
one category, it is left out and noted at the top of the file. If Discord accepted a
name the config rules reject, export still writes it and tells you what to fix.

### Config format

```yaml
version: 1
extends: starters/gaming.yaml      # optional; relative to this file, or a bundled starter

server:
  name: The Hangout
  icon: ./assets/hangout.png       # path relative to this file
  verification_level: low          # none | low | medium | high | very_high
  default_notifications: mentions  # all | mentions
  explicit_content_filter: all_members  # disabled | members_without_roles | all_members
  system_channel: welcome          # a text channel name
  afk_channel: AFK                 # a voice channel name
  afk_timeout: 300                 # 60 | 300 | 900 | 1800 | 3600

roles:                             # highest first
  - name: Admin
    color: "#e74c3c"
    hoist: true
    mentionable: false
    permissions: [administrator]
  - name: Regular
    permissions: preset:member     # a preset, a permission, or a list mixing both
  - name: "@everyone"              # only permissions can be set on @everyone
    permissions: [view_channel, read_message_history]

categories:
  - name: Info
    private: false                 # true = deny @everyone view_channel
    overwrites:                    # keyed by role name, "@everyone" or "user:<id>"
      "@everyone": { deny: [send_messages] }
      Admin: { allow: [send_messages] }
    channels:
      - name: welcome
        type: text                 # text | voice | announcement | stage | forum
        topic: Start here
        nsfw: false
        slowmode: 0                # seconds, 0-21600
        sync: true                 # default; inherit the category's overwrites
        was: old-name              # previous name, so a rename is not delete + create
      - name: Lounge
        type: voice
        user_limit: 10             # 0-99 (voice/stage only)
        bitrate: 64000             # voice/stage only

channels: []                       # channels outside any category

options:
  warn_unmanaged: true
```

#### Rules

- Unknown keys are errors, with a "did you mean" suggestion.
- Role and category names are unique (case-insensitive); channel names are unique
  within their category.
- Text, announcement and forum channel names must be lowercase with no spaces
  (Discord would rename them otherwise). Emoji, accents and other scripts are fine
  (`📢-news`, `café`).
- Overwrite targets must be a role defined under `roles`, `@everyone`, or
  `user:<snowflake>`. A target may not both allow and deny the same permission.
- A synced channel (the default) cannot have its own overwrites; set `sync: false`
  to use channel overwrites (they then replace the category's, not add to them).
- `system_channel` must name a text channel and `afk_channel` a voice channel.
- `user_limit` and `bitrate` only apply to voice and stage channels; `topic` only
  to text, announcement and forum channels.
- Announcement and stage channels produce a warning: they need the server's
  Community feature.

Validation runs in two passes: shape (unknown keys, types, ranges) and then
cross-references (names, permissions, targets). If the first pass finds errors,
fix those and run again to see the second pass.

#### Permissions

Permission names are Discord's permission flags in snake_case, such as
`view_channel`, `send_messages`, `manage_messages`, `use_vad`,
`send_tts_messages`. Presets from [`starters/presets.yaml`](starters/presets.yaml)
are referenced as `preset:member`, `preset:mod` and `preset:muted`.

#### Extending a pack

`extends` loads another config first and lays yours on top:

- `server` and `options` are merged key by key; your values win.
- `roles`, `categories`, `channels` and each category's `channels` are matched by
  name (case-insensitive). Matching items are merged (your values win; lists like
  `permissions` are replaced, `overwrites` are merged by target). New items are
  appended in your order.
- `remove: true` on an item drops it from the pack. Removing something that does
  not exist is an error.
- `was: <old name>` on an item renames the pack's item instead of adding a new one.
- Packs can extend other packs. Cycles are reported.

`extends` is resolved relative to the file that contains it; if nothing is found
there, `starters/<name>.yaml` falls back to the starter packs bundled with Disco
Seed.

### Editor autocompletion

Add this first line to a config to get completion and inline errors in VS Code
(with the YAML extension) and other editors using yaml-language-server:

```yaml
# yaml-language-server: $schema=../schema/disco-seed.schema.json
```

## Development

Contributions go through feature branches and pull requests; `main` is only
changed by merging a PR with green CI, and releases are cut by merging a release
PR. The full workflow is in [CONTRIBUTING.md](CONTRIBUTING.md).

```sh
npm install
npm run check         # lint + format check (npm run format to fix)
npm run typecheck
npm test
npm run build         # dist/index.js
node src/cli/index.ts validate starters/gaming.yaml   # run from source (Node 22.18+)
```

Tests never call Discord: they run against an in-memory fake (`test/fake-discord.ts`)
that implements the same `DiscordPort` interface as the real adapter.

After changing `src/config/schema.ts`, regenerate the JSON Schema with
`npm run schema`; a test fails if the committed copy is out of date.

### Layout

```
src/cli/        commander entry point and commands
src/config/     YAML loading with positions, extends/merge, zod schema, presets, errors
src/model/      server-state types, permission codec, normalizer
src/discord/    DiscordPort interface, REST adapter, live-state reader
src/plan/       matcher, differ (desired vs live) and plan renderer
src/apply/      executor (runs a plan through the DiscordPort) and snapshots
src/prune/      what prune may delete, protections, --only matching
src/export/     exporter (live server → config YAML)
starters/       bundled starter packs and permission presets
schema/         generated JSON Schema
servers/        your own configs (git-ignored)
```

## License

MIT
