// Admin Console — Root Script (server-side)
// Loaded at server startup. Owns the admin tables, game admin levels, and the
// slash-command registry; equips the admin script on login.

function onLoad(): void {
    console.log("[AdminCore] Initializing admin console...");

    db.exec(`CREATE TABLE IF NOT EXISTS admin_users (
        username TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        level INTEGER NOT NULL DEFAULT 1
    )`).then(() => db.exec(`CREATE TABLE IF NOT EXISTS admin_permissions (
        username TEXT NOT NULL,
        permission TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        granted_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (username, permission),
        FOREIGN KEY (username) REFERENCES admin_users(username) ON DELETE CASCADE
    )`)).then(() => {
        console.log("[AdminCore] Admin tables ready.");
        // Tables from before levels existed have no level column. Add it once:
        // admins who held the old game role start at 5, everyone else at 1.
        return db.query("SELECT name FROM pragma_table_info('admin_users') WHERE name = 'level'");
    }).then((columns: DbRow[]) => {
        if (columns.length > 0) return;
        return db.exec("ALTER TABLE admin_users ADD COLUMN level INTEGER NOT NULL DEFAULT 1")
            .then(() => db.exec(`UPDATE admin_users SET level = 5 WHERE username IN
                (SELECT username FROM admin_permissions WHERE permission IN ('game:npc', 'files:rw:/'))`))
            .then(() => console.log("[AdminCore] Added admin levels to an existing table."));
    });

    // Game scripts that loaded before this one answer by registering again.
    notifyServer("onAdminCommandsRequested");
}

// --- Levels ---
// A game admin has a level from 1 to 5; 5 is superadmin. Developers listed in
// the server's devAdmins configuration are always level 5. Developers added at
// runtime (dev.admins.add) get no level from that: only the table gives one.

function isConfiguredAdmin(username: string): boolean {
    const wanted = username.toLowerCase();
    return dev.admins.listConfigured().some((name: string) => name.toLowerCase() === wanted);
}

function adminLevel(username: string): Promise<number> {
    if (isConfiguredAdmin(username)) return Promise.resolve(5);
    return db.query("SELECT level FROM admin_users WHERE username = ? COLLATE NOCASE", username)
        .then((rows: DbRow[]) => {
            if (rows.length === 0) return 0;
            const level = Number(rows[0].level);
            return Number.isInteger(level) && level >= 1 && level <= 5 ? level : 1;
        });
}

// --- Command registry ---
// The console knows nothing about a game's systems. A game script registers
// the commands it owns through the helper and keeps the logic:
//
//   const { defineCommands } = await import("server/_vpkg/admin-console/commands");
//   defineCommands({ heal: { level: 3, usage: '/heal "username" 20',
//       description: "Restore HP", run: (issuer, args) => "done" } });
//
// A registered command can be typed in the console or in game chat. This
// script checks the issuer's level, then fans the command out as
// onAdminCommand(issuer, name, args); the helper in the owning script runs it.

interface AdminCommand { name: string; usage: string; description: string; level: number; aliases: string[]; }

const adminCommands: Record<string, AdminCommand> = {};
const adminAliases: Record<string, string> = {};
const adminCommandName = /^[a-z][a-z0-9_-]{0,31}$/;
const adminBuiltins = ["help", "level", "npc"];

/** @trigger */
function onAdminRegisterCommand(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const def = value as Record<string, unknown>;
    const name = typeof def.name === "string" ? def.name.toLowerCase() : "";
    if (!adminCommandName.test(name) || adminBuiltins.indexOf(name) >= 0) return;
    const level = Number(def.level);
    const aliases = (Array.isArray(def.aliases) ? def.aliases : [])
        .filter((alias: unknown): alias is string => typeof alias === "string")
        .map((alias: string) => alias.toLowerCase())
        .filter((alias: string) => adminCommandName.test(alias) && adminBuiltins.indexOf(alias) < 0 && !adminCommands[alias]);
    for (const alias of Object.keys(adminAliases)) if (adminAliases[alias] === name) delete adminAliases[alias];
    if (!adminCommands[name]) console.log("[AdminCore] Command registered: /" + name);
    adminCommands[name] = {
        name: name,
        usage: typeof def.usage === "string" ? def.usage.substring(0, 120) : "/" + name,
        description: typeof def.description === "string" ? def.description.substring(0, 160) : "",
        // No level, or a bad one, means superadmin only: forgetting fails safe.
        level: Number.isInteger(level) && level >= 1 && level <= 5 ? level : 5,
        aliases: aliases,
    };
    for (const alias of aliases) adminAliases[alias] = name;
}

function adminConsoleReply(username: string, text: string): void {
    const target = getServerPlayer(username);
    if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminConsoleLine", text);
}

function adminHelpLines(level: number): string[] {
    const lines = [level > 0 ? "You are a level " + level + " admin. You can use:" : "You have no game admin level, so game commands are unavailable.",
        "/help  -  Show this list"];
    if (level >= 4) lines.push("/npc count [map] | list [map] | despawn <id>  -  Inspect and remove NPCs (console only)");
    if (level >= 5) lines.push("/level <username> <0-5>  -  Set a game admin's level; 0 removes them");
    for (const name of Object.keys(adminCommands).sort()) {
        const command = adminCommands[name];
        if (command.level <= level) lines.push(command.usage + (command.description ? "  -  " + command.description : ""));
    }
    return lines;
}

function adminSetLevel(issuer: string, issuerLevel: number, args: string, say: (text: string) => void): void {
    if (issuerLevel < 5) return say("/level needs level 5.");
    const match = /^(\S{1,64})\s+([0-5])$/.exec(args.trim());
    if (!match) return say("Usage: /level <username> <0-5>");
    const target = match[1], level = Number(match[2]);
    if (isConfiguredAdmin(target)) return say(target + " is level 5 from the server configuration and cannot be changed here.");
    if (target.toLowerCase() === issuer.toLowerCase()) return say("You cannot change your own level.");
    const removed = db.run("DELETE FROM admin_users WHERE username = ? COLLATE NOCASE", target);
    if (level === 0) {
        removed.then(() => say(target + " is no longer a game admin."));
        return;
    }
    removed.then(() => db.run("INSERT INTO admin_users (username, created_by, level) VALUES (?, ?, ?)", target, issuer, level))
        .then(() => say(target + " is now a level " + level + " admin. It applies from their next login."));
}

function adminRunCommand(issuer: string, text: string, fromConsole: boolean): void {
    const match = /^\/([A-Za-z][A-Za-z0-9_-]*)\s*(.*)$/.exec(text.trim());
    if (!match) return;
    const typed = match[1].toLowerCase(), args = match[2];
    adminLevel(issuer).then((level: number) => {
        // A player with no level typing in game chat learns nothing about commands.
        const say = (line: string) => { if (fromConsole || level > 0) adminConsoleReply(issuer, line); };
        if (typed === "help") {
            for (const line of adminHelpLines(level)) say(line);
            return;
        }
        if (typed === "level") return adminSetLevel(issuer, level, args, say);
        const command = adminCommands[adminAliases[typed] || typed];
        if (!command) return say("Unknown command /" + typed + ". Type /help in the admin console for the list.");
        if (level < command.level) {
            return say("/" + command.name + " needs level " + command.level
                + (level > 0 ? "; you are level " + level + "." : "; you have no game admin level."));
        }
        notifyServer("onAdminCommand", issuer, command.name, args);
    });
}

// From this package's equipped script: a line typed in the console.
/** @trigger */
function onAdminConsoleCommand(issuer: unknown, text: unknown): void {
    if (typeof issuer === "string" && typeof text === "string") adminRunCommand(issuer, text, true);
}

// From the game's chat script: a slash command typed in game chat. The game
// fires notifyServer("onPlayerChatsCommand", username, { name, args, raw }).
/** @trigger */
function onPlayerChatsCommand(username: unknown, value: unknown): void {
    if (typeof username !== "string" || !value || typeof value !== "object") return;
    const raw = (value as Record<string, unknown>).raw;
    if (typeof raw === "string") adminRunCommand(username, raw, false);
}

/** @trigger */
function onAdminCommandReply(issuer: unknown, text: unknown): void {
    if (typeof issuer === "string" && typeof text === "string") adminConsoleReply(issuer, text.substring(0, 300));
}

// MUST return the promise chain. The server holds the player's initial-state
// packet until onPlayerLogin settles; a fire-and-forget `db.query(...).then(...)`
// returns void, the packet ships immediately, and any addScript that lands
// afterwards never reaches the client — the admin script silently never loads.
function onPlayerLogin(pl: ServerPlayer): Promise<void> {
    return db.query("SELECT COUNT(*) as cnt FROM admin_users").then((rows: DbRow[]) => {
        // Number() — cnt is typed string | number | null, and a driver that
        // hands back a string would make a strict `=== 0` silently skip promotion.
        // A server with configured devAdmins already has its superadmins, so
        // the first-login promotion is only for servers with nobody at all.
        if (rows.length > 0 && Number(rows[0].cnt) === 0 && dev.admins.listConfigured().length === 0) {
            console.log("[AdminCore] No admins exist — auto-promoting " + pl.username);
            return db.run("INSERT OR IGNORE INTO admin_users (username, created_by, level) VALUES (?, ?, ?)", pl.username, "system", 5)
                .then(() => {
                    console.log("[AdminCore] Promotion complete, equipping admin script for " + pl.username);
                    pl.addScript("_vpkg/admin-console/adminPlayer");
                });
        }
        // Only equip the admin script for game admins and developers —
        // otherwise it runs (and ships) to every player for nothing.
        return adminLevel(pl.username).then((level: number) => {
            if (level > 0 || dev.admins.has(pl.username)) pl.addScript("_vpkg/admin-console/adminPlayer");
        });
    });
}

// Console chat: only game admins may send, and only connected game admins receive.
function adminDeliverGameChat(username: string, sender: string, message: string): void {
    adminLevel(username).then((level: number) => {
        if (level < 1) return;
        db.query("SELECT username FROM admin_users").then((rows: DbRow[]) => {
            const seen: Record<string, boolean> = {};
            const names = rows.map((row: DbRow) => String(row.username)).concat(dev.admins.listConfigured());
            for (const name of names) {
                if (seen[name.toLowerCase()]) continue;
                seen[name.toLowerCase()] = true;
                const target = getServerPlayer(name);
                if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminChatReceive", sender, message);
            }
        });
    });
}
