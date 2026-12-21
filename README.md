# admin-console

v1.0.0 is broken (manifest lacks `formatVersion`; install refuses it). Use v1.0.1+.

The Vici in-game admin console (F12): admin chat, admin levels and permissions, slash commands, NPC tools.

## Install

From the VS Code extension (dev channel), as a devAdmin:

    packages.install {name: "admin-console", source: "https://github.com/Vici-Online/vici-admin-console", tag: "v1.0.3"}

The package registers its own root script (`_vpkg/admin-console/adminCore.ts`);
do not add it to `serverOptions.json`. The install loads it on the running
server, so no restart is needed; admins already online get the console at their
next login.

## Admins, levels and file access

An admin is anyone in the `admin_users` table (level 1 to 5) or listed in the
server's `devAdmins` configuration (always level 5). Level 0 means not an admin
at all: not in the table, no console, no access.

- **The console** opens for level 1 and up.
- **Commands** each need a minimum level (see below).
- **The Permissions tab** is for level 5 only; everyone else sees a refusal.
  It lists people, sets levels, and grants file access.
- **File access** is per person and starts at nothing. It controls what that
  person can open through the VS Code extension; the console has no file
  browser. A rule is either a folder (picked by browsing) or a file type such
  as `.vani` (everywhere on the server), each as read only or read + write.
- **Removing a person** deletes their level and every file rule.
- Developers added at runtime with `dev.admins.add` get no level from that.
- On a server with no admins and no configured `devAdmins`, the first player to
  log in becomes level 5.

Folder rules are stored by the engine. File-type rules are stored in this
package's `admin_file_types` table and re-applied when the server starts,
because the engine only keeps them until a restart. Nothing else should call
`dev.admins.setRuntime`: each call replaces that person's whole set.

`/level <username> <0-5>` does the same as the level buttons (0 removes).

## Commands

Type `/help` in the console's chat tab to list the commands your level allows.
Typing `/` in the chat box also suggests them as you type; Tab or a click fills
in the name.
Registered commands work from the console and from game chat.

The console ships `/help`, `/level` (level 5), `/npc` (level 4) and `/staffblock` (level 3). A game adds
its own from a root script and keeps the logic:

```ts
const { defineCommands } = await import("server/_vpkg/admin-console/commands");

defineCommands({
    heal: {
        level: 3, aliases: ["mend"],
        usage: '/heal "username" 20', description: "Restore a player's HP",
        run: (issuer, args) => "healed", // shown in the issuer's console
    },
});
```

`level` is the lowest level allowed to run the command; leave it out and only
level 5 can. The console checks it before `run` is called. `issuer` is the
verified username and `args` is the text after the command name.

For game chat, the game's chat script must forward slash commands with
`notifyServer("onPlayerChatsCommand", username, { raw })`, where `raw` is the
full line (`/heal "bob" 20`). A player with no level gets no response.

The helper installs `onAdminCommandsRequested` and `onAdminCommand` on the
calling script, so load order between your script and the console does not
matter. A script that imports the helper will not load if this package is not
installed.

## Staff blocks

A staff block is something an admin leaves in the world: a line of text, an
animation or an image. Placing and deleting need level 3.

1. Type `/staffblock`. A block appears in front of you.
2. Within 10 seconds, say what it should show in game chat, then grab the
   block. Only the admin who placed it can do this, and only once.

A grab acts on what you said in the last 10 seconds, whether or not the chat
bubble is still showing.

| You say | The block shows |
| --- | --- |
| any text | that text, above the block |
| `:vani fists.vani idle` | that skeleton, playing the named animation (the name is optional) |
| `:image notice.png` | that image (PNG, JPG or GIF), drawn at the block's size |

Give a file by its full path from the assets root, or by name alone and it is
searched for. If several files share the name you are told the paths to choose
from. A file that is missing or will not load is refused, and you can try
again while the 10 seconds last.

To delete a block, say `:delete` and grab it.

**The game must report chat.** Its chat script calls
`notifyServer("onPlayerChats", username, text)` for each line said in game chat.

**The game must provide the grab.** A block is set when a collider tagged
`grab` on the player touches it. This package does not add that collider or
the key that switches it on; the game does. Without it blocks can be placed
but not set or deleted, other than with `/npc despawn`.

Limits today: blocks are kept in memory, so a server restart clears them. The
block carries a `solid` collider, but the engine does not yet stop players
walking through NPCs.

## Requirements

- The host game ships `ViciDefaults/rml/utilities.rcss` and
  `ViciDefaults/fonts/{VT323,SourceCodePro}-Regular.ttf` (every game made from
  ViciDefaultAssets does).
- Tables `admin_users`, `admin_permissions` and `admin_file_types` in the server
  db are owned by this package. Existing rows from a pre-package admin console are reused as-is.

## Migrating from the in-tree admin console

Remove `admin/adminCore.ts` from `rootScripts` in `serverOptions.json` (otherwise
admins get two consoles), then delete `scripts/serverside/admin/`, `scripts/clientside/admin/` and
`ViciDefaults/rml/admin/`. Chat commands that lived in the old `adminCore.ts`
are not part of this package; keep them in a game script that handles
`onPlayerChatsCommand`.
