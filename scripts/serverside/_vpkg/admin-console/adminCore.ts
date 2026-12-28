// Admin Console — Root Script (server-side)
// Loaded at server startup. Owns the admin tables, game admin levels, and the
// slash-command registry; equips the admin script on login.

const { STAFF_BLOCK_LEVEL, decideStaffBlockGrab, resolveStaffBlockFile, decodeBase64Text, readVaniNames,
    chooseVaniPlayback, staffBlockAhead, pngSize } = await import("server/_vpkg/admin-console/staffblockrules");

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
    )`)).then(() => db.exec(`CREATE TABLE IF NOT EXISTS admin_file_types (
        username TEXT NOT NULL,
        extension TEXT NOT NULL,
        mode TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        granted_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (username, extension)
    )`)).then(() => db.exec(`CREATE TABLE IF NOT EXISTS join_whitelist (
        username TEXT PRIMARY KEY COLLATE NOCASE,
        added_by TEXT NOT NULL,
        added_at TEXT DEFAULT (datetime('now'))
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
    }).then(() => db.query("SELECT DISTINCT username FROM admin_file_types")).then((rows: DbRow[]) => {
        // The engine forgets file-type access on restart; this table remembers it.
        for (const row of rows) adminApplyFileTypes(String(row.username));
    }).then(() => db.query("SELECT username FROM join_whitelist")).then((rows: DbRow[]) => {
        // access.whitelist is empty after a restart too.
        for (const row of rows) access.whitelist.add(String(row.username));
    }).catch((error: unknown) => {
        // Nobody is added, so a closed game admits only its developers.
        console.warn("[AdminCore] The saved whitelist could not be loaded: " + error);
    }).then(() => {
        // Or somebody inherits the console once the last name leaves devAdmins. After
        // the rest, so that a locked database does not keep the whitelist from loading.
        if (dev.admins.listConfigured().length > 0)
            return db.run("INSERT OR IGNORE INTO admin_users (username, created_by) VALUES ('(nobody)', 'system')");
    }).catch((error: unknown) => {
        console.warn("[AdminCore] The console is not kept closed yet. Leave devAdmins as it is until a start without this line: " + error);
    });

    // Game scripts that loaded before this one answer by registering again.
    notifyServer("onAdminCommandsRequested");
}

// --- Levels ---
// A game admin has a level from 1 to 5; 5 is superadmin. Developers listed in
// the server's devAdmins configuration are always level 5. Developers added at
// runtime (dev.admins.add) get no level from that: only the table gives one.

// Rights go by name, and these names are nobody's own. A guest goes by "Player-" and
// six characters of their id (only "Player-" before they sign in), and another guest
// can have the same. "(nobody)" is the row that adminKeepClosed leaves behind.
const adminGuest = /^Player-([0-9a-f]{6})?$/i;
const adminNobody = /^\(nobody\)$/i;

function adminWithoutRights(username: string): boolean {
    return adminGuest.test(username) || adminNobody.test(username);
}

function isConfiguredAdmin(username: string): boolean {
    const wanted = username.toLowerCase();
    return dev.admins.listConfigured().some((name: string) => name.toLowerCase() === wanted);
}

function adminLevel(username: string): Promise<number> {
    if (adminWithoutRights(username)) return Promise.resolve(0);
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

interface AdminCommand { name: string; usage: string; description: string; level: number; aliases: string[]; details: string[]; }

const adminCommands: Record<string, AdminCommand> = {};
const adminAliases: Record<string, string> = {};
const adminCommandName = /^[a-z][a-z0-9_-]{0,31}$/;
const adminBuiltins = ["help", "level", "npc", "staffblock", "whitelist"];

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
        // Extra /help lines shown under the command: its sub-commands or arguments.
        details: (Array.isArray(def.details) ? def.details : []).filter((line: unknown): line is string => typeof line === "string")
            .slice(0, 12).map((line: string) => line.substring(0, 160)),
    };
    for (const alias of aliases) adminAliases[alias] = name;
}

function adminConsoleReply(username: string, text: string): void {
    const target = getServerPlayer(username);
    if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminConsoleLine", text);
}

// Every command this level may use, built-ins first. /help and the console's
// autocomplete both read from this, so they can never disagree.
interface AdminCommandEntry { name: string; usage: string; description: string; aliases: string[]; details?: string[]; }

function adminCommandEntries(level: number): AdminCommandEntry[] {
    const entries: AdminCommandEntry[] = [{ name: "help", usage: "/help", description: "Show this list", aliases: [] }];
    if (level >= 4) entries.push({ name: "npc", usage: "/npc count [map] | list [map] | despawn <id>",
        description: "Inspect and remove NPCs (console only)", aliases: [] });
    if (level >= STAFF_BLOCK_LEVEL) entries.push({ name: "staffblock", usage: "/staffblock",
        description: "Place a staff block in front of you", aliases: [], details: [
            "say text, then grab the block  -  Text above it (once, within 30 seconds of placing)",
            "say :image <file>, then grab  -  Show an image (any time)",
            "say :vani <file> [animation] [direction], then grab  -  Show a skeleton animation (any time)",
            "say :delete, then grab  -  Remove the block",
        ] });
    if (level >= 4) entries.push({ name: "whitelist", usage: "/whitelist add <username> | remove <username> | list",
        description: "Choose who can join while the game is closed", aliases: [] });
    if (level >= 5) entries.push({ name: "level", usage: "/level <username> <0-5>",
        description: "Set a game admin's level; 0 removes them", aliases: [] });
    for (const name of Object.keys(adminCommands).sort()) {
        const command = adminCommands[name];
        if (command.level <= level) entries.push({ name: name, usage: command.usage, description: command.description, aliases: command.aliases, details: command.details });
    }
    return entries;
}

function adminHelpLines(level: number): string[] {
    return [level > 0 ? "You are a level " + level + " admin. You can use:" : "You have no game admin level, so game commands are unavailable."]
        .concat(...adminCommandEntries(level).map((entry: AdminCommandEntry) =>
            [entry.usage + (entry.description ? "  -  " + entry.description : "")]
                .concat((entry.details || []).map((line: string) => "- " + line))));
}

// The console asks for this each time it opens, for its autocomplete.
/** @trigger */
function onAdminCommandListRequest(issuer: unknown): void {
    if (typeof issuer !== "string") return;
    adminLevel(issuer).then((level: number) => {
        const target = getServerPlayer(issuer);
        if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminCommandsState", JSON.stringify(adminCommandEntries(level)));
    });
}

function adminSetLevel(issuer: string, issuerLevel: number, args: string, say: (text: string) => void): void {
    if (issuerLevel < 5) return say("/level needs level 5.");
    const match = /^(\S{1,64})\s+([0-5])$/.exec(args.trim());
    if (!match) return say("Usage: /level <username> <0-5>");
    adminChangeLevel(issuer, match[1], Number(match[2])).then(say);
}

// Who a closed game admits besides its developers. join_whitelist is the saved
// copy of the engine's in-memory access.whitelist; the database is written first,
// so a failed save changes nobody's access.
function adminWhitelist(issuer: string, level: number, args: string, say: (text: string) => void): void {
    if (level < 4) return say("/whitelist needs level 4.");
    const match = /^(?:(list)|(add|remove)\s+(.+?))\s*$/.exec(args);
    if (!match) return say("Usage: /whitelist add <username> | remove <username> | list");
    const failed = (error: Error): void => say("That did not work: " + error.message);
    if (match[1]) {
        db.query("SELECT username FROM join_whitelist ORDER BY username").then((rows: DbRow[]) => {
            if (rows.length === 0) return say("The whitelist is empty.");
            for (const row of rows) say(String(row.username));
        }).catch(failed);
        return;
    }
    const adding = match[2] === "add", name = match[3];
    if (adding && adminGuest.test(name)) return say("That is a guest. Guests cannot join a closed game; they need an account.");
    if (!adminUsername.test(name)) return say("That is not a valid username.");
    db.query("SELECT username FROM join_whitelist WHERE username = ?", name).then((rows: DbRow[]) => {
        const saved = rows.length > 0;
        if (adding) {
            return db.run("INSERT OR IGNORE INTO join_whitelist (username, added_by) VALUES (?, ?)", name, issuer).then(() => {
                access.whitelist.add(name);
                say(saved ? name + " is already on the whitelist." : "Added " + name + " to the whitelist.");
            });
        }
        if (!saved) return say(name + " is not on the whitelist.");
        return db.run("DELETE FROM join_whitelist WHERE username = ?", name).then(() => {
            access.whitelist.remove(name);
            say("Removed " + name + " from the whitelist."
                + (getServerPlayer(name) ? " They are playing now and can stay until they leave." : ""));
        });
    }).catch(failed);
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
        if (typed === "staffblock") return adminPlaceStaffBlock(issuer, level, say);
        if (typed === "whitelist") return adminWhitelist(issuer, level, args, say);
        const command = adminCommands[adminAliases[typed] || typed];
        if (!command) return say("Unknown command /" + typed + ". Type /help in the admin console for the list.");
        if (level < command.level) {
            return say("/" + command.name + " needs level " + command.level
                + (level > 0 ? "; you are level " + level + "." : "; you have no game admin level."));
        }
        notifyServer("onAdminCommand", issuer, command.name, args);
    });
}

// --- Staff blocks ---
// A block an admin leaves in the world. It can carry a line of text and a
// picture (an image or a skeleton animation). Its placer sets each by saying
// something and grabbing the block: the text once, within thirty seconds of
// placing; the picture at any time, as often as they like. Any admin of
// STAFF_BLOCK_LEVEL deletes one by saying :delete and grabbing it.
// The rules are in staffblockrules.ts; this is the part that touches the engine.
// Blocks are kept in memory only, so a server restart clears them.

const STAFF_BLOCK_SKELETON = "_vpkg/admin-console/staffblock.vani";
// Mounted on whatever skeleton :vani swaps in, so the block keeps its 32x32
// touch area. The engine only warns that the host declares no such slot.
const STAFF_BLOCK_TOUCH = "_vpkg/admin-console/staffblock_touch.vani";

function adminPlaceStaffBlock(issuer: string, level: number, say: (text: string) => void): void {
    if (level < STAFF_BLOCK_LEVEL) return say("/staffblock needs level " + STAFF_BLOCK_LEVEL + ".");
    const who = getServerPlayer(issuer);
    if (!who || !who.map) return say("You need to be in the world to place a staff block.");
    const ahead = staffBlockAhead(who.skeleton?.direction || "s");
    try {
        spawnNpc({
            map: who.map, x: Math.round(who.x + ahead[0]), y: Math.round(who.y + ahead[1]),
            skeleton: STAFF_BLOCK_SKELETON, script: "_vpkg/admin-console/staffblock", unwatched: "run",
            serverOnly: { staffBlock: true, placer: issuer, placedAt: Date.now(), textSet: false },
        });
        say("Staff block placed. Say its text and grab it within 30 seconds. :image or :vani works at any time.");
    } catch (error) {
        say("The staff block could not be placed: " + error);
    }
}

// What each player last said in game chat, and when. A grab acts on a line
// said in the last STAFF_BLOCK_SAID_MS. The chat bubble is not used for this:
// the game clears it a few seconds after the speaker moves, which is too soon
// to say something and then walk to a block.
const STAFF_BLOCK_SAID_MS = 10000;
const staffBlockSaid: Record<string, { text: string; at: number }> = {};

// From the game's chat script: notifyServer("onPlayerChats", username, text).
/** @trigger */
function onPlayerChats(username: unknown, text: unknown): void {
    if (typeof username !== "string" || typeof text !== "string") return;
    const now = Date.now();
    for (const name of Object.keys(staffBlockSaid)) if (now - staffBlockSaid[name].at > STAFF_BLOCK_SAID_MS) delete staffBlockSaid[name];
    staffBlockSaid[username.toLowerCase()] = { text: text, at: now };
}

// From ns/staffblock: a player's grab collider touched a block. This arrives a
// tick after the touch, so the block or the player may already be gone.
/** @trigger */
function onStaffBlockGrab(npcId: unknown, username: unknown): void {
    if (typeof npcId !== "number" || typeof username !== "string") return;
    const before = getNpc(npcId);
    if (!before || before.serverOnly.staffBlock !== true) return;
    const key = username.toLowerCase(), heard = staffBlockSaid[key];
    if (!heard || Date.now() - heard.at > STAFF_BLOCK_SAID_MS) return;
    const said = heard.text;
    adminLevel(username).then((level: number) => {
        const block = getNpc(npcId);
        if (!block || block.serverOnly.staffBlock !== true) return;
        const state = {
            placer: String(block.serverOnly.placer), placedAt: Number(block.serverOnly.placedAt),
            textSet: block.serverOnly.textSet === true,
        };
        const decision = decideStaffBlockGrab(state, username, level, said, Date.now());
        if (decision.do === "nothing") return;
        if (decision.do === "refuse") return adminConsoleReply(username, decision.message);
        if (decision.do === "delete") {
            // :delete stays armed, so several blocks can go one after another.
            // Each delete renews the window; saying anything else disarms it.
            heard.at = Date.now();
            despawnNpc(npcId);
            console.log("[AdminCore] Staff block " + npcId + " deleted by " + username);
            return;
        }
        const content = decision.content;
        const refuse = (message: string): void => adminConsoleReply(username, message);
        if (content.kind === "text") {
            block.clientR.text = content.text;
            block.serverOnly.textSet = true;
        } else if (content.kind === "image") {
            const file = resolveStaffBlockFile(content.path, (path: string) => fs.listDir(path));
            if ("error" in file) return refuse(file.error);
            // Back to the plain block under the image, if an animation was showing.
            if (block.serverOnly.showsVani === true) { block.setSkeleton(STAFF_BLOCK_SKELETON); block.serverOnly.showsVani = false; }
            // The client draws the image at its own size. Only a PNG's size is read; other types are drawn 32x32.
            const size = pngSize(fs.readFile(file.path)) || { width: 32, height: 32 };
            block.clientR.image = file.path;
            block.clientR.imageW = size.width;
            block.clientR.imageH = size.height;
        } else if (content.kind === "vani") {
            const file = resolveStaffBlockFile(content.path, (path: string) => fs.listDir(path));
            if ("error" in file) return refuse(file.error);
            const names = readVaniNames(decodeBase64Text(fs.readFile(file.path)));
            if (!names) return refuse("That file could not be loaded.");
            const playback = chooseVaniPlayback(names, content.words);
            if ("error" in playback) return refuse(playback.error);
            if (!block.setSkeleton(file.path)) return refuse("That file could not be loaded.");
            block.serverOnly.showsVani = true;
            delete block.clientR.image;
            delete block.clientR.imageW;
            delete block.clientR.imageH;
            const skeleton = block.skeleton;
            if (skeleton) {
                skeleton.direction = playback.direction;
                skeleton.addAttachment("staffblock", STAFF_BLOCK_TOUCH);
                if (playback.animation) skeleton.play({ animation: playback.animation, repeat: true });
            }
        } else return;
        delete staffBlockSaid[key];
        console.log("[AdminCore] Staff block " + npcId + " set by " + username + ": " + content.kind);
    }).catch((error: unknown) => console.warn("[AdminCore] Staff block grab failed: " + error));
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

// --- People, levels and file access ---
// Someone is an admin when they are in admin_users (level 1-5) or listed in
// the server's devAdmins configuration. Level 0 means not there at all:
// removing a person also takes away every file rule they had.
//
// File rules decide what a person can open through the VS Code extension.
// Folder rules live in the engine's own permission store. File-type rules
// live in admin_file_types, because the engine only holds those until the
// next restart; this script is the only thing that should call
// dev.admins.setRuntime, since each call replaces that person's whole set.

const adminUsername = /^(?!\(nobody\)$)[^\s"'<>&]{1,64}$/i;
const ADMIN_GUEST_REFUSED = "That is a guest. Guests cannot be admins; they need an account.";
const adminExtension = /^\.[a-z0-9]{1,12}$/;

function adminValidPath(path: unknown): path is string {
    if (typeof path !== "string" || !path.startsWith("/") || path.includes("\\") || path.length > 300) return false;
    if (path === "/") return true;
    return path.substring(1).split("/").every((part: string, i: number, parts: string[]) =>
        (part.length > 0 || i === parts.length - 1) && part !== "." && part !== ".." && !part.startsWith("."));
}

function adminApplyFileTypes(username: string): Promise<void> {
    return db.query("SELECT extension, mode FROM admin_file_types WHERE username = ? COLLATE NOCASE", username)
        .then((rows: DbRow[]) => {
            if (rows.length === 0) return dev.admins.clearRuntime(username);
            dev.admins.setRuntime(username, { access: "files", rules: rows.map((row: DbRow) =>
                ({ extension: String(row.extension), mode: row.mode === "rw" ? "rw" as const : "read" as const })) });
        });
}

// On a server that never had an admin, the first player to log in becomes one. So
// that nobody inherits the console, a row that is nobody stays when an admin goes. It
// is there before the admin's own row goes, and it does not ask who else is an admin:
// they may be about to go as well. Where devAdmins are configured, onLoad writes it.
function adminKeepClosed(username: string): Promise<unknown> {
    return db.run("INSERT OR IGNORE INTO admin_users (username, created_by) SELECT '(nobody)', 'system' " +
        "WHERE EXISTS (SELECT 1 FROM admin_users WHERE username = ? COLLATE NOCASE)", username);
}

async function adminRemovePerson(username: string): Promise<void> {
    const takeFileAccess = async (): Promise<void> => {
        await db.run("DELETE FROM admin_file_types WHERE username = ? COLLATE NOCASE", username);
        dev.admins.clearRuntime(username);
        dev.permissions.revokeUser(username);
    };
    // Nobody sees the access of somebody who is not in the list. So it goes before
    // they do, in case that fails, and once more after them: another admin may have
    // given them some in between.
    await takeFileAccess();
    await adminKeepClosed(username);
    await db.run("DELETE FROM admin_users WHERE username = ? COLLATE NOCASE", username);
    await takeFileAccess();
}

// The server calls this when a player has deleted their account; what is kept about
// them goes by name. It may call it twice, and for several players at the same time.
// What was waiting for the database can still write in between, so the rows go
// first, and then what is kept in memory. Staff blocks stay, without the name.
async function onPlayerDeleted(playerId: string, username: string): Promise<void> {
    await adminKeepClosed(username);
    for (const [table, by] of [["admin_users", "created_by"], ["admin_permissions", "granted_by"],
        ["admin_file_types", "granted_by"], ["join_whitelist", "added_by"]]) {
        await db.run("DELETE FROM " + table + " WHERE username = ? COLLATE NOCASE", username);
        await db.run("UPDATE " + table + " SET " + by + " = '(nobody)' WHERE " + by + " = ? COLLATE NOCASE", username);
    }
    const key = username.toLowerCase();
    access.whitelist.remove(username);
    dev.admins.clearRuntime(username);
    delete staffBlockSaid[key];
    for (const { id } of getNpcs()) {
        const block = getNpc(id);
        if (block && block.serverOnly.staffBlock === true && String(block.serverOnly.placer).toLowerCase() === key) block.serverOnly.placer = "(nobody)";
    }
    // Last, because it throws while the database is locked.
    dev.permissions.revokeUser(username);
}

// Shared by /level and the Permissions tab. Resolves to the line to show.
function adminChangeLevel(issuer: string, target: string, level: number): Promise<string> {
    if (!adminUsername.test(target)) return Promise.resolve("That is not a valid username.");
    if (!Number.isInteger(level) || level < 0 || level > 5) return Promise.resolve("A level is a number from 0 to 5.");
    if (isConfiguredAdmin(target)) return Promise.resolve(target + " is level 5 from the server configuration and cannot be changed here.");
    if (target.toLowerCase() === issuer.toLowerCase()) return Promise.resolve("You cannot change your own level.");
    if (level > 0 && adminGuest.test(target)) return Promise.resolve(ADMIN_GUEST_REFUSED);
    if (level === 0) return adminRemovePerson(target).then(() => target + " was removed and has no access.");
    return db.query("SELECT username FROM admin_users WHERE username = ? COLLATE NOCASE", target).then((rows: DbRow[]) => {
        const write = rows.length > 0
            ? db.run("UPDATE admin_users SET level = ? WHERE username = ? COLLATE NOCASE", level, target)
            : db.run("INSERT INTO admin_users (username, created_by, level) VALUES (?, ?, ?)", target, issuer, level);
        return write.then(() => target + " is now a level " + level + " admin. It applies from their next login.");
    });
}

function adminPeople(): Promise<object[]> {
    return db.query("SELECT username, level FROM admin_users ORDER BY username COLLATE NOCASE").then((users: DbRow[]) =>
        db.query("SELECT username, extension, mode FROM admin_file_types ORDER BY extension").then((types: DbRow[]) => {
            const people: object[] = dev.admins.listConfigured().map((name: string) =>
                ({ username: name, level: 5, fixed: true, folders: [], types: [] }));
            for (const user of users) {
                const name = String(user.username);
                if (isConfiguredAdmin(name) || adminNobody.test(name)) continue;
                const level = Number(user.level);
                people.push({
                    username: name, level: Number.isInteger(level) && level >= 1 && level <= 5 ? level : 1, fixed: false,
                    folders: dev.permissions.listUser(name).map((entry: DevPermEntry) => ({ path: entry.path, mode: entry.mode })),
                    types: types.filter((row: DbRow) => String(row.username).toLowerCase() === name.toLowerCase())
                        .map((row: DbRow) => ({ extension: String(row.extension), mode: String(row.mode) })),
                });
            }
            return people;
        }));
}

// Every action in the Permissions tab arrives here from the equipped script.
// Only a level 5 admin gets anything other than a refusal.
/** @trigger */
function onAdminPermsAction(issuer: unknown, action: unknown, a: unknown, b: unknown, c: unknown): void {
    if (typeof issuer !== "string" || typeof action !== "string") return;
    const client = (fn: string, ...args: unknown[]): void => {
        const target = getServerPlayer(issuer);
        if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", fn, ...args);
    };
    const refresh = (): Promise<void> => adminPeople().then((people: object[]) => client("adminPermsState", JSON.stringify(people)));
    const done = (line: string): Promise<void> => { client("adminPermsStatus", line); return refresh(); };
    // A person must exist (level 1 or more) before they can hold file rules.
    const withPerson = (name: unknown, then: (name: string) => Promise<string> | string): Promise<void> => {
        if (typeof name !== "string" || !adminUsername.test(name)) return done("That is not a valid username.");
        if (isConfiguredAdmin(name)) return done(name + " already has full access from the server configuration.");
        return db.query("SELECT username FROM admin_users WHERE username = ? COLLATE NOCASE", name)
            .then((rows: DbRow[]) => rows.length > 0 ? then(String(rows[0].username)) : name + " is not an admin. Add them first.")
            .then(done);
    };
    const modeOf = (value: unknown): "read" | "rw" | null => value === "read" || value === "rw" ? value : null;
    const words = (mode: string): string => mode === "rw" ? "read and write" : "read";

    adminLevel(issuer).then((level: number): unknown => {
        if (level < 5) return client("adminPermsDenied");
        if (action === "list") return refresh();
        if (action === "browse") {
            const path = adminValidPath(a) ? a : "/";
            const folders = fs.listDir(path).filter((entry: FileEntry) => entry.isDirectory)
                .map((entry: FileEntry) => entry.name).sort();
            return client("adminPermsBrowseResult", path, JSON.stringify(folders));
        }
        if (action === "add") {
            if (typeof a !== "string" || !adminUsername.test(a)) return done("That is not a valid username.");
            if (adminGuest.test(a)) return done(ADMIN_GUEST_REFUSED);
            return db.query("SELECT username FROM admin_users WHERE username = ? COLLATE NOCASE", a).then((rows: DbRow[]) =>
                rows.length > 0 || isConfiguredAdmin(a) ? a + " is already an admin."
                    : adminChangeLevel(issuer, a, 1).then(() => "Added " + a + " at level 1 with no file access.")).then(done);
        }
        if (action === "level") return adminChangeLevel(issuer, String(a), Number(b)).then(done);
        if (action === "remove") return adminChangeLevel(issuer, String(a), 0).then(done);
        const mode = modeOf(c);
        if (action === "addFolder") {
            if (!adminValidPath(b) || !mode) return done("That folder cannot be granted.");
            const path = b.endsWith("/") ? b : b + "/";
            return withPerson(a, (name: string) => {
                // One rule per folder: granting read and write replaces a read rule, and the reverse.
                for (const entry of dev.permissions.listUser(name)) if (entry.path === path) dev.permissions.removeEntry(name, entry);
                dev.permissions.addEntry(name, { path: path, mode: mode });
                return name + " can now " + words(mode) + " " + path;
            });
        }
        if (action === "removeFolder") {
            if (!adminValidPath(b) || !mode) return done("That rule was not found.");
            return withPerson(a, (name: string) => {
                dev.permissions.removeEntry(name, { path: b, mode: mode });
                return name + " lost access to " + b;
            });
        }
        if (action === "addType") {
            const extension = typeof b === "string" ? b.trim().toLowerCase() : "";
            if (!adminExtension.test(extension) || !mode) return done("A file type looks like .vani");
            return withPerson(a, (name: string) =>
                db.run("DELETE FROM admin_file_types WHERE username = ? COLLATE NOCASE AND extension = ?", name, extension)
                    // Not if they have been removed, or deleted their account, since we looked.
                    .then(() => db.run("INSERT INTO admin_file_types (username, extension, mode, granted_by) SELECT ?, ?, ?, ? " +
                        "WHERE EXISTS (SELECT 1 FROM admin_users WHERE username = ? COLLATE NOCASE)", name, extension, mode, issuer, name))
                    .then(() => adminApplyFileTypes(name))
                    .then(() => name + " can now " + words(mode) + " " + extension + " files."));
        }
        if (action === "removeType") {
            return withPerson(a, (name: string) =>
                db.run("DELETE FROM admin_file_types WHERE username = ? COLLATE NOCASE AND extension = ?", name, String(b))
                    .then(() => adminApplyFileTypes(name))
                    .then(() => name + " lost access to " + String(b) + " files."));
        }
    }).catch((error: Error) => client("adminPermsStatus", "That did not work: " + error.message));
}

/** @trigger */
function onAdminCommandReply(issuer: unknown, text: unknown): void {
    if (typeof issuer === "string" && typeof text === "string") adminConsoleReply(issuer, text.substring(0, 300));
}

// MUST return the promise chain. The server holds the player's initial-state
// packet until onPlayerLogin settles; a fire-and-forget `db.query(...).then(...)`
// returns void, the packet ships immediately, and any addScript that lands
// afterwards never reaches the client — the admin script silently never loads.
//
// While it waits, it also runs for others who log in, so the statement itself decides
// who is first. The speed is -1 once the player has left.
async function onPlayerLogin(pl: ServerPlayer): Promise<void> {
    const rows = await db.query("SELECT COUNT(*) as cnt FROM admin_users");
    // Number() — cnt is typed string | number | null, and a driver that
    // hands back a string would make a strict `=== 0` silently skip promotion.
    // A server with configured devAdmins already has its superadmins, so
    // the first-login promotion is only for servers with nobody at all.
    if (rows.length > 0 && Number(rows[0].cnt) === 0 && dev.admins.listConfigured().length === 0
        && !adminWithoutRights(pl.username) && pl.speed !== -1) {
        console.log("[AdminCore] No admins exist, so the first player to log in becomes one");
        await db.run("INSERT OR IGNORE INTO admin_users (username, created_by, level) SELECT ?, ?, ? " +
            "WHERE NOT EXISTS (SELECT 1 FROM admin_users)", pl.username, "system", 5);
    }
    // Only admins (level 1 and up) get the console — otherwise it runs
    // (and ships) to every player for nothing.
    if (await adminLevel(pl.username) > 0) pl.addScript("_vpkg/admin-console/adminPlayer");
}

// Console chat: only game admins may send, and only connected game admins receive.
function adminDeliverGameChat(username: string, sender: string, message: string): void {
    adminLevel(username).then((level: number) => {
        if (level < 1) return;
        db.query("SELECT username FROM admin_users").then((rows: DbRow[]) => {
            const seen: Record<string, boolean> = {};
            const names = rows.map((row: DbRow) => String(row.username)).concat(dev.admins.listConfigured());
            for (const name of names) {
                if (seen[name.toLowerCase()] || adminWithoutRights(name)) continue;
                seen[name.toLowerCase()] = true;
                const target = getServerPlayer(name);
                if (target) target.triggerClient("_vpkg/admin-console/adminPlayer", "adminChatReceive", sender, message);
            }
        });
    });
}
