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

## Admin levels

Every game admin has a level from 1 to 5; 5 is superadmin. Levels live in the
`level` column of `admin_users`.

- Developers listed in the server's `devAdmins` configuration are always level 5.
- Developers added at runtime (`dev.admins.add`) get the console and their file
  access, but no level: only the table gives one. Without a level they cannot
  use console chat or game commands, and the console tells them so.
- A level 5 admin sets levels with `/level <username> <0-5>` (0 removes).
- On a server with no admins and no configured `devAdmins`, the first player to
  log in becomes level 5.

## Commands

Type `/help` in the console's chat tab to list the commands your level allows.
Registered commands work from the console and from game chat.

The console ships `/help`, `/level` (level 5) and `/npc` (level 4). A game adds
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

## Requirements

- The host game ships `ViciDefaults/rml/utilities.rcss` and
  `ViciDefaults/fonts/{VT323,SourceCodePro}-Regular.ttf` (every game made from
  ViciDefaultAssets does).
- Tables `admin_users` and `admin_permissions` in the server db are owned by
  this package. Existing rows from a pre-package admin console are reused as-is.

## Migrating from the in-tree admin console

Remove `admin/adminCore.ts` from `rootScripts` in `serverOptions.json` (otherwise
admins get two consoles), then delete `scripts/serverside/admin/`, `scripts/clientside/admin/` and
`ViciDefaults/rml/admin/`. Chat commands that lived in the old `adminCore.ts`
are not part of this package; keep them in a game script that handles
`onPlayerChatsCommand`.
