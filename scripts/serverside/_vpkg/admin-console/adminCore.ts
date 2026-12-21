// Admin Console — Root Script (server-side)
// Loaded at server startup. Creates DB tables and equips admin scripts on login.

function onLoad(): void {
    console.log("[AdminCore] Initializing admin console...");

    db.exec(`CREATE TABLE IF NOT EXISTS admin_users (
        username TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS admin_permissions (
        username TEXT NOT NULL,
        permission TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        granted_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (username, permission),
        FOREIGN KEY (username) REFERENCES admin_users(username) ON DELETE CASCADE
    )`).then(() => {
        console.log("[AdminCore] Admin tables ready.");
    });

    // Game scripts that loaded before this one answer by registering again.
    notifyServer("onAdminCommandsRequested");
}

// --- Command registry ---
// The console knows nothing about a game's systems. A game script registers
// each command it owns and keeps the logic:
//
//   notifyServer("onAdminRegisterCommand", {
//       name: "heal", usage: '/heal "username" 20', description: "Restore HP",
//       hook: "onMyHealCommand", where: "console" });
//
// Register from the script's onLoad AND from an onAdminCommandsRequested hook,
// so the order the scripts load in does not matter. When an admin runs the
// command in the console, the game script's hook is called with
// (issuer, name, args) and does its own authorization: `issuer` is a verified
// console user, which is not the same as being allowed to use that command.
// It answers with notifyServer("onAdminCommandReply", issuer, "text").
//
// where "game" lists a command that is typed in the game's own chat; /help
// shows it, but the console does not run it.

interface AdminCommand { name: string; usage: string; description: string; hook: string; where: string; }

const adminCommands: Record<string, AdminCommand> = {};

/** @trigger */
function onAdminRegisterCommand(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const def = value as Record<string, unknown>;
    const name = typeof def.name === "string" ? def.name.toLowerCase() : "";
    const where = def.where === "game" ? "game" : "console";
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || name === "help" || name === "npc") return;
    if (where === "console" && (typeof def.hook !== "string" || def.hook.indexOf("on") !== 0)) return;
    adminCommands[name] = {
        name: name,
        usage: typeof def.usage === "string" ? def.usage.substring(0, 120) : "/" + name,
        description: typeof def.description === "string" ? def.description.substring(0, 160) : "",
        hook: typeof def.hook === "string" ? def.hook : "",
        where: where,
    };
}

function adminConsoleReply(username: string, text: string): void {
    const target = getServerPlayer(username);
    if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminConsoleLine", text);
}

function adminHelpLines(): string[] {
    const line = (c: AdminCommand) => c.usage + (c.description ? "  -  " + c.description : "");
    const names = Object.keys(adminCommands).sort();
    const here = names.filter((n) => adminCommands[n].where === "console").map((n) => line(adminCommands[n]));
    const game = names.filter((n) => adminCommands[n].where === "game").map((n) => line(adminCommands[n]));
    const lines = ["In this console:", "/help  -  Show this list",
        "/npc count [map] | list [map] | despawn <id>  -  Inspect and remove NPCs"].concat(here);
    return game.length ? lines.concat(["In game chat:"], game) : lines;
}

// Sent only by this package's equipped script, after it has checked that the
// player may use the console.
/** @trigger */
function onAdminConsoleCommand(issuer: unknown, text: unknown): void {
    if (typeof issuer !== "string" || typeof text !== "string") return;
    const match = /^\/([A-Za-z][A-Za-z0-9_-]*)\s*(.*)$/.exec(text.trim());
    if (!match) return;
    const name = match[1].toLowerCase();
    if (name === "help") {
        for (const helpLine of adminHelpLines()) adminConsoleReply(issuer, helpLine);
        return;
    }
    const command = adminCommands[name];
    if (!command) return adminConsoleReply(issuer, "Unknown command /" + name + ". Type /help for the list.");
    if (command.where !== "console") return adminConsoleReply(issuer, "/" + name + " is typed in game chat, not here.");
    notifyServer(command.hook, issuer, name, match[2]);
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
    // Auto-promote first player as superadmin on fresh installs, then equip admin script.
    // addScript must happen after promotion so the admin player script sees the permissions.
    return db.query("SELECT COUNT(*) as cnt FROM admin_users").then((rows: DbRow[]) => {
        // Number() — cnt is typed string | number | null, and a driver that
        // hands back a string would make a strict `=== 0` silently skip promotion.
        if (rows.length > 0 && Number(rows[0].cnt) === 0) {
            console.log("[AdminCore] No admins exist — auto-promoting " + pl.username);
            return db.run("INSERT OR IGNORE INTO admin_users (username, created_by) VALUES (?, ?)", pl.username, "system")
                .then(() => db.run("INSERT OR IGNORE INTO admin_permissions (username, permission, granted_by) VALUES (?, ?, ?)", pl.username, "game:npc", "system"))
                .then(() => {
                    console.log("[AdminCore] Promotion complete, equipping admin script for " + pl.username);
                    pl.addScript("_vpkg/admin-console/adminPlayer");
                });
        }
        // Only equip the admin script for actual admins — otherwise it runs
        // (and ships) to every player for nothing.
        return db.query("SELECT username FROM admin_users WHERE username = ? COLLATE NOCASE", pl.username)
            .then((adminRows: DbRow[]) => {
                if (adminRows.length > 0 || dev.admins.has(pl.username)) pl.addScript("_vpkg/admin-console/adminPlayer");
            });
    });
}

// Send game chat only to currently connected game admins.
function adminDeliverGameChat(username: string, sender: string, message: string): void {
    db.query("SELECT username FROM admin_users").then((rows: DbRow[]) => {
        if (!rows.some((row: DbRow) => String(row.username).toLowerCase() === username.toLowerCase())) return;
        for (const row of rows) {
            const target = getServerPlayer(row.username as string);
            if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminChatReceive", sender, message);
        }
    });
}
