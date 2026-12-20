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
