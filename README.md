# admin-console

v1.0.0 is broken (manifest lacks `formatVersion`; install refuses it). Use v1.0.1+.

The Vici in-game admin console (F12, or the Admin button on phones and tablets): admin chat, admin levels and permissions, slash commands, NPC tools.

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
- On a server that never had an admin, neither here nor in `devAdmins`, the first
  player with an account to log in becomes level 5.
- Guests (`Player-...`) are never admins, because two guests can have the same
  name. If an older version made one an admin, that row gives them nothing, but it
  still counts: nobody else becomes the first admin. Remove it in the Permissions
  tab. If no other admin is left to do that, add yourself to `devAdmins` and
  restart the server.

Folder rules are stored by the engine. File-type rules are stored in this
package's `admin_file_types` table and re-applied when the server starts,
because the engine only keeps them until a restart. Nothing else should call
`dev.admins.setRuntime`: each call replaces that person's whole set.

`/level <username> <0-5>` does the same as the level buttons (0 removes).

### When a player deletes their account

The server then calls `onPlayerDeleted`, on engines that have it, and the console
removes the player's name from everything it keeps: level, file rules, whitelist,
and who gave a level or a rule to somebody else. Staff blocks they placed stay, without
the name.

If that was the last admin, nobody inherits the console. The same holds when an
admin is removed, and when the last name leaves `devAdmins`. To name a new one, add
them to `devAdmins` in `serverOptions.json` and restart the server. `devAdmins` is
yours to edit: if the name of a deleted account is there, take it out by hand.

In the database, a row `(nobody)` in `admin_users` keeps the console closed.
Leave it there: without any row, the next player to log in would become level 5.

## Commands

Type `/help` in the console's chat tab to list the commands your level allows.
Typing `/` in the chat box also suggests them as you type; Tab or a click fills
in the name.
Registered commands work from the console and from game chat.

The console ships `/help`, `/level` (level 5), `/npc` (level 4),
`/whitelist` (level 4) and `/staffblock` (level 3). A game adds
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

## Whitelist

Who can join while the game is closed (the server's `whitelistEnabled` option),
besides its developers, who are always admitted. Needs level 4.

| Command | Effect |
| --- | --- |
| `/whitelist add <username>` | Saves the name and lets them in. |
| `/whitelist remove <username>` | Deletes it. Someone already playing stays until they leave. |
| `/whitelist list` | Shows the saved names. |

Names ignore case. Guests (`Player-...`) have no account, so a closed game never
admits them. With `whitelistEnabled` off, the list is saved but keeps nobody out.

Names are stored in the `join_whitelist` table and added back to
`access.whitelist` when the server starts, because the engine only keeps them
until a restart. A listed player who joins in the moment before that is refused
and can retry. Names a game script adds with `access.whitelist.add` are not
saved here: `/whitelist list` does not show them and `/whitelist remove` does
not remove them, so such a player can still join.

## Staff blocks

A staff block is something an admin leaves in the world. It can carry a line
of text and a picture: an image or a skeleton animation. Placing and deleting
need level 3.

1. Type `/staffblock`. A block appears in front of you.
2. Say what it should show in game chat, then grab the block. A grab acts on
   what you said in the last 10 seconds, whether or not the chat bubble is
   still showing. Only the admin who placed a block can set it.

| You say | The block shows | When |
| --- | --- | --- |
| any text | that text, above the block | once, within 30 seconds of placing |
| `:image notice.png` | that image, centred on the block. A PNG is drawn at its own size; a JPG or GIF at 32×32 | any time; replaces the picture |
| `:vani fists.vani` | that skeleton, animated | any time; replaces the picture |

`:vani` takes two optional words after the file, in either order: an animation
and a direction, for example `:vani fists.vani idle w`. Each must be exactly a
name the file defines; a file that calls its directions `west` and `east`
takes those. Without them the block plays `idle` (or the file's first
animation) facing `s` (or `south`, `down`, or the file's first direction). A
word that fits neither is refused with the file's names listed.

Give a file by its full path from the assets root, or by name alone and it is
searched for. If several files share the name you are told the paths to choose
from. A file that is missing or will not load is refused.

To delete a block, say `:delete` and grab it. `:delete` stays armed: keep
grabbing to remove more blocks. Each delete renews the 10 seconds, and saying
anything else disarms it.

`/help` lists these under `/staffblock`. A command a game registers can do the
same by passing `details: ["..."]`, one line per sub-command or argument.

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
- Tables `admin_users`, `admin_permissions`, `admin_file_types` and
  `join_whitelist` in the server db are owned by this package. Existing rows from a pre-package admin console are reused as-is.

## Migrating from the in-tree admin console

Remove `admin/adminCore.ts` from `rootScripts` in `serverOptions.json` (otherwise
admins get two consoles), then delete `scripts/serverside/admin/`, `scripts/clientside/admin/` and
`ViciDefaults/rml/admin/`. Chat commands that lived in the old `adminCore.ts`
are not part of this package; keep them in a game script that handles
`onPlayerChatsCommand`.

## Releasing

Releases are cut by CI, not by hand. Every commit, and every pull request
title, starts with one of these prefixes; a pull request fails its check
otherwise.

| Prefix | Release |
| --- | --- |
| `major:` | 1.2.3 becomes 2.0.0 |
| `minor:` or `feat:` | 1.2.3 becomes 1.3.0 |
| `patch:` or `fix:` | 1.2.3 becomes 1.2.4 |
| `docs:` `chore:` `test:` `refactor:` `ci:` | none |

On each push to `main`, after the tests pass, CI takes the largest bump asked
for by any commit since the last tag, writes that version into
`vici-package.json`, and pushes the tag. A game then picks it up with
`packages.update`.
