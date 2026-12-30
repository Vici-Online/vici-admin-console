// Admin Console — Equipped Script (server-side)
// Attached to each admin player. Confirms admin status to client.

let gameSuperadmin = false;

function onLoad(pl: ServerPlayer): void {
    withLevel((level: number) => {
        gameSuperadmin = level >= 4;
        // Level 0 is not an admin at all: the console stays shut.
        if (level < 1) return console.log("[AdminPlayer] Not an admin: " + pl.username);
        console.log("[AdminPlayer] Admin confirmed: " + pl.username + " (level " + level + ")");
        pl.triggerClient("adminInit", level);
    });
}

function onUnload(pl: ServerPlayer): void {
}

// The client half loses its state whenever it is hot-reloaded, so it asks
// again from its own onLoad. Same check as onLoad above; never trusts the caller.
/** @trigger */
function adminHello(): void {
    onLoad(player);
}

// --- Levels ---

// Calls use with this player's game admin level, 0 for none. Same rule as the
// root script: guests have none, configured devAdmins are 5, otherwise only the
// table gives one.
//
// Not a promise on purpose. This script is shared by every admin and the
// engine swaps `player` and the script's variables in per call; it restores
// them for a database result, but not for a plain resolved promise. A
// configured admin's level is known at once, so use runs right here, while
// this player is still the current one.
function withLevel(use: (level: number) => void): void {
    if (/^Player-([0-9a-f]{6})?$/i.test(player.username)) return use(0);
    const wanted = player.username.toLowerCase();
    if (dev.admins.listConfigured().some((name: string) => name.toLowerCase() === wanted)) return use(5);
    db.query("SELECT level FROM admin_users WHERE username = ? COLLATE NOCASE", player.username)
        .then((rows: DbRow[]) => {
            if (rows.length === 0) return use(0);
            const level = Number(rows[0].level);
            use(Number.isInteger(level) && level >= 1 && level <= 5 ? level : 1);
        });
}

// --- Chat ---

/** @trigger */
function adminSendChat(text: string): void {
    if (typeof text !== "string" || text.trim().length === 0) return;
    const msg: string = text.trim().substring(0, 500);
    const nickname: any = player.clientR?.nickname;
    const sender: string = (nickname && typeof nickname === "string")
        ? nickname : player.username;
    const username: string = player.username;
    const me: ServerPlayer = player;
    withLevel((level: number) => {
        if (level >= 1) return notifyServer("adminDeliverGameChat", username, sender, msg);
        // Developers get the console for files without being game admins. Say
        // so, instead of swallowing what they typed.
        me.triggerClient("adminConsoleLine", "You don't have permission to chat here. Console chat is for game admins; ask a level 5 admin for a level.");
    });
}

// --- Permissions tab ---
// The root script owns people, levels and file rules, and checks that the
// caller is level 5. This only passes the request on under the verified name.
/** @trigger */
function adminPermsAction(action: string, a?: unknown, b?: unknown, c?: unknown): void {
    if (typeof action === "string") notifyServer("onAdminPermsAction", player.username, action, a, b, c);
}

// --- Console commands ---
// The commands this admin's level allows, for the console's autocomplete.
/** @trigger */
function adminCommandList(): void {
    notifyServer("onAdminCommandListRequest", player.username);
}

// Anything typed in the console that starts with "/" and is not /npc. The
// registry lives in the root script, so hand it over with the verified name.
let commandWindowStart = 0;
let commandsInWindow = 0;

/** @trigger */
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

/** @trigger */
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

/** @trigger */
function adminNpcList(arg?: string): void {
    if (npcSuperadminDenied()) return;
    const map: string = (typeof arg === "string") ? arg.trim() : "";
    const rows: NpcSummary[] = getNpcs(map.length > 0 ? { map: map } : undefined);
    // Sort by spawnedBy so a leaking script's NPCs cluster together.
    rows.sort((a, b) => a.spawnedBy < b.spawnedBy ? -1 : a.spawnedBy > b.spawnedBy ? 1 : 0);
    player.triggerClient("adminNpcListResult", JSON.stringify(rows));
}

/** @trigger */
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
