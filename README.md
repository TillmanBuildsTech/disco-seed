# Disco Seed

Configure a Discord server from one YAML file.

Setting up a server for friends, family or a gaming group means clicking through
the same roles, categories, channels and permissions every time. Disco Seed lets
you describe the whole server in a single file, start from a **starter pack**,
and tweak only what you want.

> **Status: milestone 2 (plan).** Disco Seed can validate a config and show
> exactly what it would change on your server (`plan`). It never writes to
> Discord yet; `apply` comes in milestone 3.

## Requirements

- Node.js 24 LTS (the target; Node 22 also works for development)
- Your own Discord bot (free, about 5 minutes; see [Create your bot](#create-your-bot-one-time-5-minutes))

## How it works

Disco Seed runs on your computer and talks to Discord through **your own bot**.
You create a bot once in the Discord Developer Portal, put its token in a `.env`
file next to Disco Seed, and invite the bot to the server you want to set up.
Nobody else's bot or server is involved, and you can kick the bot when you are done.

## Quick start

```sh
npm install
npm run build
npm link            # optional: makes the `disco-seed` command available everywhere
```

Without `npm link`, run `node dist/index.js` wherever this README says `disco-seed`.

1. [Create your bot](#create-your-bot-one-time-5-minutes) and invite it to your server.
2. Copy a starter pack into `servers/` (git-ignored, for your own configs):

   ```sh
   # macOS / Linux
   cp starters/gaming.yaml servers/my-server.yaml
   ```

   ```bat
   :: Windows
   copy starters\gaming.yaml servers\my-server.yaml
   ```

3. Edit `servers/my-server.yaml` (at least `server.name`), then check it:

   ```sh
   disco-seed validate servers/my-server.yaml
   # ✓ servers/my-server.yaml is valid: 6 roles, 6 categories, 17 channels
   ```

4. See what would change on your server. This only reads from Discord:

   ```sh
   disco-seed plan servers/my-server.yaml
   ```

5. `disco-seed apply` makes the changes. **Coming in milestone 3.**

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

## Reading a plan

An excerpt of `plan` for the gaming pack against a server that already has a #general in Chat:

```
Roles
  + Admin  #e74c3c, hoisted, administrator
  ~ @everyone
      permissions: -create_instant_invite -send_messages
  ~ role order: Admin, Mod, Member, LFG, Muted

Channels
  + #welcome in Info
  ~ #general in Chat
      topic: (none) → "Anything goes (within the rules)."

Not in your config (left alone — review by hand; `disco-seed prune` comes later)
  ! category Text Channels
  ! channel #general in Text Channels

Plan: 28 to create, 3 to update, 0 to delete. 4 unmanaged items.
```

- `+` creates, `~` updates (with `field: before → after`; permissions are shown
  as names added `+` or removed `-`), `✗` is something the bot cannot do (fix it
  and run `plan` again), `!` is a warning.
- Items are matched by name (case-insensitive); channels within their category.
  Use `was: <old name>` to rename instead of creating a new item.
- Fields you leave out of the config are never changed. On the categories and
  channels you list, overwrites are managed for `@everyone`, the roles in your
  config and any user you name; overwrites for other roles or users are kept as
  they are.
- Roles, categories and channels on the server that are not in your config are
  left alone and listed at the end (set `options.warn_unmanaged: false` to hide
  them). Positions of those items are ignored.

## Extending a starter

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

Exit codes: 0 success, 1 unexpected failure, 2 invalid config, 3 Discord could
not be reached (missing or rejected token, or the bot is not in the server).
`plan --detailed-exitcode` exits 10 when there are changes.

## Commands

| Command | What it does |
| --- | --- |
| `disco-seed validate <file>` | Load the file and everything it extends, check it, print a summary or every error. |
| `disco-seed plan <file> [--server <id>] [--detailed-exitcode]` | Read your server and show what `apply` would change. Read-only. |
| `disco-seed invite` | Print the link that adds your bot to a server. |
| `disco-seed schema [-o path]` | Write the JSON Schema (default `schema/disco-seed.schema.json`, `-` for stdout). |
| `disco-seed apply <file>` | Make the changes. **Coming in milestone 3.** |

## Editor autocompletion

Add this first line to a config to get completion and inline errors in VS Code
(with the YAML extension) and other editors using yaml-language-server:

```yaml
# yaml-language-server: $schema=../schema/disco-seed.schema.json
```

## Config format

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
  - name: Member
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

### Rules

- Unknown keys are errors, with a "did you mean" suggestion.
- Role and category names are unique (case-insensitive); channel names are unique
  within their category.
- Text, announcement and forum channel names must be lowercase with no spaces
  (Discord would rename them otherwise).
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

### Permissions

Permission names are Discord's permission flags in snake_case, such as
`view_channel`, `send_messages`, `manage_messages`, `use_vad`,
`send_tts_messages`. Presets from [`starters/presets.yaml`](starters/presets.yaml)
are referenced as `preset:member`, `preset:mod` and `preset:muted`.

### Extending a pack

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

## Starter packs

| Pack | For |
| --- | --- |
| [`starters/gaming.yaml`](starters/gaming.yaml) | A gaming group: Info, Chat, LFG, per-game channels, voice squads and a private Staff area. New joiners can only read Info until given Member. |

## Development

```sh
npm install
npx biome check .     # lint + format check (npm run format to fix)
npx tsc --noEmit      # typecheck
npx vitest run        # tests
npx tsdown            # build dist/index.js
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
starters/       bundled starter packs and permission presets
schema/         generated JSON Schema
servers/        your own configs (git-ignored)
```

## License

MIT
