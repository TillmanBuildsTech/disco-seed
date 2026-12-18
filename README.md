# Disco Seed

Configure a Discord server from one YAML file.

Setting up a server for friends, family or a gaming group means clicking through
the same roles, categories, channels and permissions every time. Disco Seed lets
you describe the whole server in a single file, start from a **starter pack**,
and tweak only what you want.

> **Status: milestone 1 (schema and validate).** Disco Seed can load, merge and
> validate configs. It does not talk to Discord yet; `plan` and `apply` come next.

## Requirements

- Node.js 24 LTS (the target; Node 22 also works for development)

## Quick start

```sh
npm install
npm run build

# check the bundled gaming pack
node dist/index.js validate starters/gaming.yaml
# ✓ starters/gaming.yaml is valid: 6 roles, 6 categories, 17 channels
```

Make your own server file (the `servers/` folder is git-ignored for this):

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

`validate` exits with code 0 when the config is valid, 2 when it has errors and 1
on unexpected failures.

## Commands

| Command | What it does |
| --- | --- |
| `disco-seed validate <file>` | Load the file and everything it extends, check it, print a summary or every error. |
| `disco-seed schema [-o path]` | Write the JSON Schema (default `schema/disco-seed.schema.json`, `-` for stdout). |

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

After changing `src/config/schema.ts`, regenerate the JSON Schema with
`npm run schema`; a test fails if the committed copy is out of date.

### Layout

```
src/cli/        commander entry point and commands
src/config/     YAML loading with positions, extends/merge, zod schema, presets, errors
src/model/      desired-state types, permission codec, normalizer
starters/       bundled starter packs and permission presets
schema/         generated JSON Schema
servers/        your own configs (git-ignored)
```

## License

MIT
