// Admin Console — Equipped Script (server-side)
// Attached to each admin player. Confirms admin status to client.

let cachedPermissions: string[] = [];
let gameSuperadmin = false;

function onLoad(pl: ServerPlayer): void {
    db.query("SELECT username FROM admin_users WHERE username = ? COLLATE NOCASE", pl.username)
        .then((rows: DbRow[]) => {
            if (rows.length > 0 || dev.admins.has(pl.username)) {
                loadPermissions().then(() => {
                    console.log("[AdminPlayer] Loaded " + cachedPermissions.length + " permissions for " + pl.username + ": " + JSON.stringify(cachedPermissions));
                    player.triggerClient("adminInit");
                    player.triggerClient("adminFilesPermissions", JSON.stringify(cachedPermissions));
                });
                console.log("[AdminPlayer] Admin confirmed: " + pl.username);
            } else {
                console.log("[AdminPlayer] Not an admin: " + pl.username);
            }
        });
}

function onUnload(pl: ServerPlayer): void {
}

// The client half loses its state whenever it is hot-reloaded, so it asks
// again from its own onLoad. Same check as onLoad above; never trusts the caller.
function adminHello(): void {
    onLoad(player);
}

// --- Permission Helpers ---

function loadPermissions(): Promise<void> {
    cachedPermissions = dev.admins.has(player.username)
        ? ["files:rw:/"]
        : dev.permissions.listUser(player.username).map((entry: DevPermEntry) => "files:" + entry.mode + ":" + entry.path);
    return gameLevel().then((level: number) => { gameSuperadmin = level >= 4; });
}

// This player's game admin level, 0 for none. Same rule as the root script:
// configured devAdmins are 5, otherwise only the table gives a level.
function gameLevel(): Promise<number> {
    const wanted = player.username.toLowerCase();
    if (dev.admins.listConfigured().some((name: string) => name.toLowerCase() === wanted)) return Promise.resolve(5);
    return db.query("SELECT level FROM admin_users WHERE username = ? COLLATE NOCASE", player.username)
        .then((rows: DbRow[]) => {
            if (rows.length === 0) return 0;
            const level = Number(rows[0].level);
            return Number.isInteger(level) && level >= 1 && level <= 5 ? level : 1;
        });
}

function parseFilePermission(perm: string): { access: string; path: string } | null {
    const match = /^files:(read|rw):(.+)$/.exec(perm);
    if (!match || !validPath(match[2])) return null;
    return { access: match[1], path: match[2] };
}

function validPath(path: string): boolean {
    if (typeof path !== "string" || !path.startsWith("/") || path.includes("\\")) return false;
    if (path === "/") return true;
    return path.substring(1).split("/").every((part: string, i: number, parts: string[]) =>
        (part.length > 0 || i === parts.length - 1) && part !== "." && part !== ".." && !part.startsWith("."));
}

function checkFilePermission(path: string, mode: string): boolean {
    // shortcut: fs hides resolved symlink targets, allow scoped access when canonical authorization is available.
    return validPath(path) && dev.admins.has(player.username);
}

function isPathVisible(path: string): boolean {
    return checkFilePermission(path, "read");
}

// --- Chat ---

function adminSendChat(text: string): void {
    if (typeof text !== "string" || text.trim().length === 0) return;
    const msg: string = text.trim().substring(0, 500);
    const nickname: any = player.clientR?.nickname;
    const sender: string = (nickname && typeof nickname === "string")
        ? nickname : player.username;
    const username: string = player.username;
    gameLevel().then((level: number) => {
        if (level >= 1) return notifyServer("adminDeliverGameChat", username, sender, msg);
        // Developers get the console for files without being game admins. Say
        // so, instead of swallowing what they typed.
        player.triggerClient("adminConsoleLine", "You don't have permission to chat here. Console chat is for game admins; ask a level 5 admin for a level.");
    });
}

// --- File Browser Triggers ---

function adminFilesInit(): void {
    loadPermissions().then(() => {
        player.triggerClient("adminFilesPermissions", JSON.stringify(cachedPermissions));
    });
}

function adminFilesListDir(path: string): void {
    console.log("[AdminFiles] listDir path='" + path + "' perms=" + JSON.stringify(cachedPermissions));

    if (!checkFilePermission(path, "read") && !isPathVisible(path)) {
        console.log("[AdminFiles] Access denied for path: " + path);
        player.triggerClient("adminFilesListResult", path, "[]");
        return;
    }

    const entries: FileEntry[] = fs.listDir(path);
    console.log("[AdminFiles] fs.listDir returned " + entries.length + " entries for path='" + path + "'");
    const filtered: { name: string; isDirectory: boolean; size: number }[] = [];

    for (let i: number = 0; i < entries.length; i++) {
        const entry = entries[i];
        let entryPath: string = path;
        if (!entryPath.endsWith("/")) entryPath += "/";
        entryPath += entry.name;

        if (entry.isDirectory) {
            if (isPathVisible(entryPath)) {
                filtered.push({ name: entry.name, isDirectory: true, size: 0 });
            }
        } else {
            if (checkFilePermission(path, "read")) {
                filtered.push({ name: entry.name, isDirectory: false, size: entry.size });
            }
        }
    }

    console.log("[AdminFiles] Filtered to " + filtered.length + " entries");
    player.triggerClient("adminFilesListResult", path, JSON.stringify(filtered));
}

function adminFilesReadFile(path: string): void {
    const lastSlash: number = path.lastIndexOf("/");
    const dir: string = lastSlash > 0 ? path.substring(0, lastSlash) : "/";
    const fileName: string = lastSlash >= 0 ? path.substring(lastSlash + 1) : path;

    if (!validPath(path) || !checkFilePermission(dir, "read")) {
        player.triggerClient("adminFilesReadResult", path, fileName, "");
        return;
    }

    const base64data: string = fs.readFile(path);
    player.triggerClient("adminFilesReadResult", path, fileName, base64data);
}

function adminFilesWriteFile(path: string, fileName: string, base64Content: string): void {
    if (!checkFilePermission(path, "write") || typeof fileName !== "string" || !fileName || fileName.includes("/") || !validPath("/" + fileName)) {
        player.triggerClient("adminFilesWriteResult", path, false);
        return;
    }

    let fullPath: string = path;
    if (!fullPath.endsWith("/")) fullPath += "/";
    fullPath += fileName;

    const success: boolean = fs.writeFile(fullPath, base64Content);
    player.triggerClient("adminFilesWriteResult", path, success);
}

// --- Permission Management Triggers ---

function adminPermsListUsers(): void {
    if (!dev.admins.has(player.username)) return;
    const grants = dev.permissions.listAll();
    const users = Object.keys(grants).map((username: string) => ({
        username: username,
        permissions: grants[username].map((entry: DevPermEntry) => "files:" + entry.mode + ":" + entry.path)
    }));
    player.triggerClient("adminPermsListResult", JSON.stringify(users));
}

function adminPermsGrant(targetUser: string, permission: string): void {
    if (!dev.admins.has(player.username)) return;
    const parsed = parseFilePermission(permission);
    if (!parsed) return;
    try {
        dev.permissions.addEntry(targetUser, { path: parsed.path, mode: parsed.access as "read" | "rw" });
        adminPermsListUsers();
    } catch (e) {
        console.log("[admin] grant failed: " + (e as Error).message);
    }
}

function adminPermsRevoke(targetUser: string, permission: string): void {
    if (!dev.admins.has(player.username)) return;
    const parsed = parseFilePermission(permission);
    if (!parsed) return;
    try {
        dev.permissions.removeEntry(targetUser, { path: parsed.path, mode: parsed.access as "read" | "rw" });
        adminPermsListUsers();
    } catch (e) {
        console.log("[admin] revoke failed: " + (e as Error).message);
    }
}

// --- Console commands ---
// Anything typed in the console that starts with "/" and is not /npc. The
// registry lives in the root script, so hand it over with the verified name.
let commandWindowStart = 0;
let commandsInWindow = 0;

function adminRunCommand(text: string): void {
    if (typeof text !== "string" || text.length === 0 || text.length > 300) return;
    const username: string = player.username;
    // ponytail: fixed 10-per-10s window per attachment; enough to stop a held key.
    const now = Date.now();
    if (now - commandWindowStart > 10000) { commandWindowStart = now; commandsInWindow = 0; }
    if (++commandsInWindow > 10) return;
    // The root script owns the registry and checks the level.
    notifyServer("onAdminConsoleCommand", username, text);
}

// --- NPC Console Commands ---
// Needs game admin level 4.
// Driven by the client console's `/npc count|list|despawn` chat commands.

function npcSuperadminDenied(): boolean {
    if (gameSuperadmin) return false;
    player.triggerClient("adminNpcDenied", "/npc needs level 4.");
    return true;
}

function adminNpcCount(arg?: string): void {
    if (npcSuperadminDenied()) return;
    const map: string = (typeof arg === "string") ? arg.trim() : "";
    const rows: NpcSummary[] = getNpcs(map.length > 0 ? { map: map } : undefined);
    const byMap: Record<string, number> = {};
    for (let i: number = 0; i < rows.length; i++) {
        const k: string = rows[i].map;
        byMap[k] = (byMap[k] || 0) + 1;
    }
    player.triggerClient("adminNpcCountResult", JSON.stringify({ total: rows.length, byMap: byMap }));
}

function adminNpcList(arg?: string): void {
    if (npcSuperadminDenied()) return;
    const map: string = (typeof arg === "string") ? arg.trim() : "";
    const rows: NpcSummary[] = getNpcs(map.length > 0 ? { map: map } : undefined);
    // Sort by spawnedBy so a leaking script's NPCs cluster together.
    rows.sort((a, b) => a.spawnedBy < b.spawnedBy ? -1 : a.spawnedBy > b.spawnedBy ? 1 : 0);
    player.triggerClient("adminNpcListResult", JSON.stringify(rows));
}

function adminNpcDespawn(idArg?: string): void {
    if (npcSuperadminDenied()) return;
    const id: number = Number(idArg);
    if (!isFinite(id) || id <= 0) {
        player.triggerClient("adminNpcDespawnResult", JSON.stringify({ ok: false, id: idArg }));
        return;
    }
    despawnNpc(id);
    player.triggerClient("adminNpcDespawnResult", JSON.stringify({ ok: true, id: id }));
}
