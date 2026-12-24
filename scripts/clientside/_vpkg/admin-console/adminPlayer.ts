// Admin Console — Client Script
// Equipped on admin players. Manages the admin console UI.

let adminDoc: RmlDocument | null = null;
let adminOpen: boolean = false;
let isAdmin: boolean = false;

// Drag state
let dragging: boolean = false;
let dragStartX: number = 0;
let dragStartY: number = 0;
let dragStartLeft: number = 0;
let dragStartTop: number = 0;

// Resize state
let resizing: boolean = false;
let resizeStartX: number = 0;
let resizeStartY: number = 0;
let resizeStartW: number = 0;
let resizeStartH: number = 0;

/** Where the finger holding a handle is, or null for the mouse. A finger never moves the
 * mouse or presses its button, so its position comes from the RML events instead. */
let finger: { x: number; y: number } | null = null;

/** The Admin button shown to admins on phones and tablets, which have no F12. */
let touchDoc: RmlDocument | null = null;
/** False once unloaded, for a button document that arrives late. */
let loaded: boolean = false;

const MIN_WIDTH: number = 200;
const MIN_HEIGHT: number = 150;

let pendingCenter: boolean = false;

// Tab system
let activeTab: string = "chat";

// Chat state (client-local, not persisted)
let chatMessages: { sender: string; text: string }[] = [];

// Autocomplete: the commands this admin's level allows, and what matches now.
interface CommandEntry { name: string; usage: string; description: string; aliases: string[]; }
let commandList: CommandEntry[] = [];
let suggestMatches: CommandEntry[] = [];
let suggestCanComplete: boolean = false;
const SUGGEST_MAX: number = 6;

// This admin's level (1-5), sent by the server with adminInit.
let myLevel: number = 0;

// Permissions tab state
interface PermsPerson {
    username: string;
    level: number;
    fixed: boolean;   // level 5 from the server configuration: shown, never editable
    folders: { path: string; mode: string }[];
    types: { extension: string; mode: string }[];
}
const PERMS_TYPES: string[] = [".vani", ".png", ".ts", ".rml", ".rcss", ".vmap", ".json"];
let permsPeople: PermsPerson[] = [];
let permsSelected: string = "";
let permsMode: string = "detail";   // "detail" | "folder" | "type"
let permsBrowsePath: string = "/";
let permsBrowseFolders: string[] = [];
let permsChosenType: string = PERMS_TYPES[0];
let permsStatusText: string = "";

// --- Lifecycle ---

function onLoad(): void {
    // The server sends adminInit when it attaches this script, but a hot
    // reload of this half starts from scratch, so ask again.
    loaded = true;
    triggerServer("adminHello");
}

function onUnload(): void {
    loaded = false;
    closeConsole();
    touchDoc?.close();
    touchDoc = null;
}

/** Whether to offer touch controls. A client older than the touch API counts as a desktop. */
function touchDevice(): boolean {
    return typeof getDeviceType === "function" && getDeviceType() !== "desktop";
}

/** Load the Admin button once, for an admin on a phone or tablet. */
function showTouchButton(): void {
    if (touchDoc || !touchDevice()) return;
    rml.loadDocument("_vpkg/admin-console/touch.rml").then((doc: RmlDocument) => {
        if (!loaded || touchDoc) { doc.close(); return; }
        touchDoc = doc;
        if (!adminOpen) doc.show();
    }).catch((error: unknown) => console.warn("[Admin] touch button: " + error));
}

/** Open the console from the Admin button.
 * @param touch Finger that landed outside every interactive document. */
function onTouchStart(touch: TouchPoint): void {
    const button: RmlElement | null = touchDoc && !adminOpen ? touchDoc.getElementById("adminTouch") : null;
    if (button && touch.x >= button.offsetLeft && touch.x < button.offsetLeft + button.offsetWidth
        && touch.y >= button.offsetTop && touch.y < button.offsetTop + button.offsetHeight) openConsole();
}

/** Follow whatever pressed a handle, until it lets go.
 * @param handle Element with `drag: drag` in admin.rcss.
 * @param start Records the starting geometry for a press at x, y. */
function onHandle(handle: RmlElement, start: (x: number, y: number) => void): void {
    handle.addEventListener("mousedown", (ev: RmlEvent) => {
        finger = isMouseButtonDown("Left") ? null : { x: ev.mouseX, y: ev.mouseY };
        start(finger ? finger.x : getMouseX(), finger ? finger.y : getMouseY());
    });
    handle.addEventListener("drag", (ev: RmlEvent) => {
        if (finger) finger = { x: ev.mouseX, y: ev.mouseY };
    });
    for (const type of ["mouseup", "dragend"]) handle.addEventListener(type, () => {
        if (!finger) return;    // the mouse is released in onUpdate
        finger = null;
        dragging = false;
        resizing = false;
    });
}

// Edge-triggered lifecycle hook: the engine fires this once on the frame F12
// goes down, and never misses a fast press+release (it latches the edge until
// the frame's scripts have run). Replaces the old prevF12 hand-roll in
// onUpdate.
function onKeyPressed(key: string): void {
    if (key === "f12") {
        if (adminOpen) {
            closeConsole();
        } else {
            openConsole();
        }
    }
}

function onUpdate(): void {
    // Deferred centering — wait one frame for RmlUI layout
    if (pendingCenter && adminDoc) {
        const win = adminDoc.getElementById("adminWindow");
        if (win && win.offsetWidth > 0) {
            const docW: number = getScreenWidth();
            const docH: number = getScreenHeight();
            const centerX: number = (docW - win.offsetWidth) / 2;
            const centerY: number = (docH - win.offsetHeight) / 2;
            win.setProperty("left", (centerX > 0 ? centerX : 0) + "dp");
            win.setProperty("top", (centerY > 0 ? centerY : 0) + "dp");
            pendingCenter = false;
        }
    }

    // Poll mouse state for drag/resize (bypasses RmlUI hit-testing)
    const win: RmlElement | null = adminDoc ? adminDoc.getElementById("adminWindow") : null;
    if (win && (dragging || resizing)) {
        if (!finger && !isMouseButtonDown("Left")) {
            dragging = false;
            resizing = false;
            return;
        }
        const mx: number = finger ? finger.x : getMouseX();
        const my: number = finger ? finger.y : getMouseY();
        if (dragging) {
            const dx: number = mx - dragStartX;
            const dy: number = my - dragStartY;
            win.setProperty("left", (dragStartLeft + dx) + "dp");
            win.setProperty("top", (dragStartTop + dy) + "dp");
        }
        if (resizing) {
            const dx: number = mx - resizeStartX;
            const dy: number = my - resizeStartY;
            let newW: number = resizeStartW + dx;
            let newH: number = resizeStartH + dy;
            if (newW < MIN_WIDTH) newW = MIN_WIDTH;
            if (newH < MIN_HEIGHT) newH = MIN_HEIGHT;
            win.setProperty("width", newW + "dp");
            win.setProperty("height", newH + "dp");
        }
    }
}

// --- Console Management ---

function openConsole(): void {
    if (adminOpen || !isAdmin) return;
    adminOpen = true;
    touchDoc?.hide();

    rml.loadDocument("_vpkg/admin-console/shell.rml").then((doc: RmlDocument) => {
        adminDoc = doc;
        if (touchDevice()) doc.className = "touch";

        const win: RmlElement | null = doc.getElementById("adminWindow");

        // Defer centering to next onUpdate() so RmlUI has completed layout
        pendingCenter = true;

        // Close button
        const closeBtn: RmlElement | null = doc.getElementById("adminCloseBtn");
        if (closeBtn) {
            closeBtn.addEventListener("click", () => {
                closeConsole();
            });
        }

        // Drag handle (title text)
        const dragHandle: RmlElement | null = doc.getElementById("adminDragHandle");
        if (dragHandle && win) {
            onHandle(dragHandle, (x: number, y: number) => {
                dragging = true;
                dragStartX = x;
                dragStartY = y;
                dragStartLeft = win.offsetLeft;
                dragStartTop = win.offsetTop;
            });
        }

        // Resize handle
        const handle: RmlElement | null = doc.getElementById("resizeHandle");
        if (handle && win) {
            onHandle(handle, (x: number, y: number) => {
                resizing = true;
                resizeStartX = x;
                resizeStartY = y;
                resizeStartW = win.offsetWidth;
                resizeStartH = win.offsetHeight;
            });
        }

        // Tab buttons
        setupTabs(doc);

        // Chat UI
        setupChat(doc);
        triggerServer("adminCommandList");

        // Permissions UI
        setupPermissions(doc);

        // Render any existing messages
        renderChatMessages();
    });
}

function closeConsole(): void {
    if (adminDoc) {
        adminDoc.close();
        adminDoc = null;
    }
    adminOpen = false;
    dragging = false;
    resizing = false;
    finger = null;
    touchDoc?.show();
}

// --- Tab System ---

function setupTabs(doc: RmlDocument): void {
    const tabs: string[] = ["chat", "permissions"];
    for (let i: number = 0; i < tabs.length; i++) {
        const tabId: string = tabs[i];
        const btn: RmlElement | null = doc.getElementById("tab-" + tabId);
        if (btn) {
            btn.addEventListener("click", () => {
                switchTab(tabId);
            });
        }
    }
}

function switchTab(tabId: string): void {
    if (!adminDoc || tabId === activeTab) return;
    activeTab = tabId;

    // Update tab button styles
    const tabs: string[] = ["chat", "permissions"];
    for (let i: number = 0; i < tabs.length; i++) {
        const btn: RmlElement | null = adminDoc.getElementById("tab-" + tabs[i]);
        const content: RmlElement | null = adminDoc.getElementById("content-" + tabs[i]);
        if (btn) {
            btn.className = tabs[i] === tabId ? "admin-tab-active" : "admin-tab";
        }
        if (content) {
            content.setProperty("display", tabs[i] === tabId ? "flex" : "none");
        }
    }

    // Always ask again: someone else may have changed things.
    if (tabId === "permissions" && myLevel >= 5) triggerServer("adminPermsAction", "list");
}

// --- Chat ---

function setupChat(doc: RmlDocument): void {
    const sendBtn: RmlElement | null = doc.getElementById("chatSendBtn");
    const chatInput: RmlElement | null = doc.getElementById("chatInput");

    if (sendBtn) {
        sendBtn.addEventListener("click", () => {
            sendChatMessage();
        });
    }

    if (chatInput) {
        chatInput.addEventListener("keydown", (ev: RmlEvent) => {
            // RmlUI KI_RETURN = 72, KI_TAB = 70
            if (ev.keyIdentifier === 72) {
                sendChatMessage();
            } else if (ev.keyIdentifier === 70 && suggestCanComplete && suggestMatches.length > 0) {
                // Keep Tab from moving focus to the Send button.
                ev.stopPropagation();
                completeSuggestion(0);
            }
        });
        chatInput.addEventListener("change", (ev: RmlEvent) => {
            const value = ev.params ? ev.params.value : undefined;
            updateSuggestions(typeof value === "string" ? value : chatInput.getAttribute("value") || "");
        });
    }
}

// --- Command autocomplete ---
// Typing "/" lists the commands this admin's level allows, narrowing as they
// type. Tab or a click fills in the name. Once the name is complete the list
// becomes that one command's usage line, as a reminder of its arguments.

function updateSuggestions(text: string): void {
    suggestMatches = [];
    suggestCanComplete = false;
    if (text.charAt(0) === "/") {
        const space: number = text.search(/\s/);
        const word: string = (space < 0 ? text.substring(1) : text.substring(1, space)).toLowerCase();
        for (let i: number = 0; i < commandList.length; i++) {
            const entry: CommandEntry = commandList[i];
            const names: string[] = [entry.name].concat(entry.aliases || []);
            const hit: boolean = space < 0
                ? names.some((name: string) => name.indexOf(word) === 0)
                : names.indexOf(word) >= 0;
            if (hit && suggestMatches.length < SUGGEST_MAX) suggestMatches.push(entry);
        }
        suggestCanComplete = space < 0;
    }
    renderSuggestions();
}

function renderSuggestions(): void {
    if (!adminDoc) return;
    const box: RmlElement | null = adminDoc.getElementById("chatSuggest");
    if (!box) return;
    box.setProperty("display", suggestMatches.length > 0 ? "block" : "none");
    let rmlStr: string = "";
    for (let i: number = 0; i < suggestMatches.length; i++) {
        const entry: CommandEntry = suggestMatches[i];
        // The first row is what Tab picks.
        rmlStr += '<div id="suggest-' + i + '" class="' + (i === 0 && suggestCanComplete ? "admin-suggest-row-on" : "admin-suggest-row") + '">'
            + '<span class="admin-suggest-usage">' + escapeRml(entry.usage) + '</span>'
            + '<span class="admin-empty">' + escapeRml(entry.description) + '</span></div>';
    }
    box.innerRML = rmlStr;
    if (!suggestCanComplete) return;
    for (let i: number = 0; i < suggestMatches.length; i++) {
        const index: number = i;
        const row: RmlElement | null = adminDoc.getElementById("suggest-" + i);
        if (row) row.addEventListener("click", () => completeSuggestion(index));
    }
}

function completeSuggestion(index: number): void {
    if (!adminDoc || index >= suggestMatches.length) return;
    const chatInput: RmlElement | null = adminDoc.getElementById("chatInput");
    if (!chatInput) return;
    const text: string = "/" + suggestMatches[index].name + " ";
    chatInput.setAttribute("value", text);
    chatInput.focus();
    chatInput.setSelectionRange(text.length, text.length);
    updateSuggestions(text);
}

function sendChatMessage(): void {
    if (!adminDoc) return;
    const chatInput: RmlElement | null = adminDoc.getElementById("chatInput");
    if (!chatInput) return;
    const text: string = chatInput.getAttribute("value") || "";
    if (text.trim().length === 0) return;
    if (handleNpcCommand(text.trim())) {
        chatInput.setAttribute("value", "");
        updateSuggestions("");
        return;
    }
    if (text.trim().charAt(0) === "/") {
        appendLine(">", text.trim());
        triggerServer("adminRunCommand", text.trim());
        chatInput.setAttribute("value", "");
        updateSuggestions("");
        return;
    }
    triggerServer("adminSendChat", text);
    chatInput.setAttribute("value", "");
    updateSuggestions("");
}

// --- /npc Console Commands ---
// Intercepts `/npc count [map]`, `/npc list [map]`, `/npc despawn <id>`.
// Returns true if the text was a /npc command (handled); false otherwise so
// normal chat dispatch continues. Bad operator input never throws — it echoes
// a usage line into the console instead.

function appendLine(sender: string, text: string): void {
    chatMessages.push({ sender: sender, text: text });
    renderChatMessages();
}

function appendConsoleLine(text: string): void {
    appendLine("[npc]", text);
}

// A line of command output from the server (help, replies, errors).
/** @trigger */
function adminConsoleLine(text: string): void {
    if (typeof text === "string") appendLine("", text);
}

function npcUsage(): void {
    appendConsoleLine("usage: /npc count [map] | /npc list [map] | /npc despawn <id>");
}

function handleNpcCommand(text: string): boolean {
    if (text !== "/npc" && text.indexOf("/npc ") !== 0) return false;

    // Split on whitespace, dropping empty tokens from extra spaces.
    const rawParts: string[] = text.split(" ");
    const parts: string[] = [];
    for (let i: number = 0; i < rawParts.length; i++) {
        if (rawParts[i].length > 0) parts.push(rawParts[i]);
    }
    // parts[0] === "/npc"
    const sub: string = parts.length > 1 ? parts[1].toLowerCase() : "";
    const arg: string = parts.length > 2 ? parts[2] : "";

    if (sub === "count") {
        triggerServer("adminNpcCount", arg);
    } else if (sub === "list") {
        triggerServer("adminNpcList", arg);
    } else if (sub === "despawn") {
        if (arg.length === 0) {
            appendConsoleLine("usage: /npc despawn <id>");
        } else {
            triggerServer("adminNpcDespawn", arg);
        }
    } else {
        npcUsage();
    }
    return true;
}

// Braces and "[" too: RmlUi reads {{...}} as a data binding and [[key]] as a
// translation, and an unpaired {{ or }} drops the whole innerRML string.
function escapeRml(text: string): string {
    let result: string = "";
    for (let i: number = 0; i < text.length; i++) {
        const ch: string = text.charAt(i);
        if (ch === "<") result += "&lt;";
        else if (ch === ">") result += "&gt;";
        else if (ch === "&") result += "&amp;";
        else if (ch === "{") result += "&#123;";
        else if (ch === "}") result += "&#125;";
        else if (ch === "[") result += "&#91;";
        else result += ch;
    }
    return result;
}

function renderChatMessages(): void {
    if (!adminDoc) return;
    const container: RmlElement | null = adminDoc.getElementById("chatMessages");
    if (!container) return;

    let rmlStr: string = "";
    for (let i: number = 0; i < chatMessages.length; i++) {
        const msg = chatMessages[i];
        const label: string = msg.sender === "" ? "" : msg.sender === ">" ? ">" : msg.sender + ":";
        rmlStr += '<div><span class="admin-chat-sender">'
            + escapeRml(label) + '</span> <span class="admin-chat-text">'
            + escapeRml(msg.text) + '</span></div>';
    }
    container.innerRML = rmlStr;

    // Auto-scroll to bottom
    container.scrollTop = container.scrollHeight;
}

// --- Permissions tab ---
// Level 5 only. People on the left, the selected person on the right. The
// right side has three modes: the person's details, a folder browser for
// "Add a folder", and a type picker for "Add a file type". Every change goes
// to the server, which answers with the fresh list and a line for the footer.

function permsEl(id: string): RmlElement | null {
    return adminDoc ? adminDoc.getElementById(id) : null;
}

function permsClick(id: string, handler: () => void): void {
    const el: RmlElement | null = permsEl(id);
    if (el) el.addEventListener("click", handler);
}

function permsAct(action: string, a?: string, b?: string | number, c?: string): void {
    triggerServer("adminPermsAction", action, a, b, c);
}

function permsWords(mode: string): string {
    return mode === "rw" ? "read + write" : "read";
}

function permsPerson(): PermsPerson | null {
    for (let i: number = 0; i < permsPeople.length; i++) {
        if (permsPeople[i].username === permsSelected) return permsPeople[i];
    }
    return null;
}

function setupPermissions(doc: RmlDocument): void {
    const allowed: boolean = myLevel >= 5;
    const denied: RmlElement | null = doc.getElementById("permsDenied");
    const main: RmlElement | null = doc.getElementById("permsMain");
    if (denied) denied.setProperty("display", allowed ? "none" : "flex");
    if (main) main.setProperty("display", allowed ? "flex" : "none");
    if (!allowed) return;

    permsClick("permsAddBtn", () => {
        const input: RmlElement | null = permsEl("permsUserInput");
        if (!input) return;
        const username: string = (input.getAttribute("value") || "").trim();
        if (username.length === 0) return;
        permsSelected = username;
        permsMode = "detail";
        permsAct("add", username);
        input.setAttribute("value", "");
    });
    renderPerms();
}

function renderPerms(): void {
    renderPermsPeople();
    renderPermsDetail();
    const status: RmlElement | null = permsEl("permsStatus");
    if (status) status.innerRML = escapeRml(permsStatusText);
}

function renderPermsPeople(): void {
    const container: RmlElement | null = permsEl("permsPeople");
    if (!container) return;
    let rmlStr: string = "";
    for (let i: number = 0; i < permsPeople.length; i++) {
        const person: PermsPerson = permsPeople[i];
        rmlStr += '<div id="perms-person-' + i + '" class="' + (person.username === permsSelected ? "admin-perms-person-on" : "admin-perms-person") + '">'
            + '<span class="admin-perms-name">' + escapeRml(person.username) + '</span>'
            + '<span class="admin-empty">' + person.level + '</span></div>';
    }
    if (permsPeople.length === 0) rmlStr = '<div class="admin-perms-row"><span class="admin-empty">Nobody yet.</span></div>';
    container.innerRML = rmlStr;
    for (let i: number = 0; i < permsPeople.length; i++) {
        const username: string = permsPeople[i].username;
        permsClick("perms-person-" + i, () => {
            permsSelected = username;
            permsMode = "detail";
            renderPerms();
        });
    }
}

function renderPermsDetail(): void {
    const container: RmlElement | null = permsEl("permsDetail");
    if (!container) return;
    const person: PermsPerson | null = permsPerson();
    if (!person) {
        container.innerRML = '<div class="admin-perms-row"><span class="admin-empty">Select a person, or add one on the left.</span></div>';
        return;
    }
    if (permsMode === "folder") return renderPermsFolderPicker(container, person);
    if (permsMode === "type") return renderPermsTypePicker(container, person);

    const name: string = escapeRml(person.username);
    if (person.fixed) {
        container.innerRML = '<div class="admin-perms-row"><span class="admin-perms-title">' + name + '</span></div>'
            + '<div class="admin-perms-row"><span>Level 5, with access to every file.</span></div>'
            + '<div class="admin-perms-row"><span class="admin-empty">Set in the server configuration, so it cannot be changed here.</span></div>';
        return;
    }

    let rmlStr: string = '<div class="admin-perms-row"><span class="admin-perms-title">' + name + '</span>'
        + '<button id="perms-remove" class="admin-btn-danger">Remove person</button></div>'
        + '<div class="admin-perms-row"><span class="admin-perms-grow">Admin level</span>'
        + '<button id="perms-level-down" class="' + (person.level > 1 ? "admin-btn" : "admin-btn-off") + '">-</button>'
        + '<span class="admin-perms-level">' + person.level + '</span>'
        + '<button id="perms-level-up" class="' + (person.level < 5 ? "admin-btn" : "admin-btn-off") + '">+</button></div>'
        + '<div class="admin-perms-heading">File access (through the VS Code extension)</div>';
    for (let i: number = 0; i < person.types.length; i++) {
        rmlStr += '<div class="admin-perms-row"><span class="admin-perms-grow">' + escapeRml(person.types[i].extension) + ' files, anywhere</span>'
            + '<span class="admin-empty admin-perms-gap">' + permsWords(person.types[i].mode) + '</span>'
            + '<button id="perms-type-x-' + i + '" class="admin-btn-danger">X</button></div>';
    }
    for (let i: number = 0; i < person.folders.length; i++) {
        rmlStr += '<div class="admin-perms-row"><span class="admin-perms-grow">' + escapeRml(person.folders[i].path) + '</span>'
            + '<span class="admin-empty admin-perms-gap">' + permsWords(person.folders[i].mode) + '</span>'
            + '<button id="perms-folder-x-' + i + '" class="admin-btn-danger">X</button></div>';
    }
    if (person.types.length + person.folders.length === 0) {
        rmlStr += '<div class="admin-perms-row"><span class="admin-empty">No file access.</span></div>';
    }
    rmlStr += '<div class="admin-perms-row"><button id="perms-add-folder" class="admin-btn admin-perms-gap">Add a folder</button>'
        + '<button id="perms-add-type" class="admin-btn">Add a file type</button></div>';
    container.innerRML = rmlStr;

    const username: string = person.username;
    const level: number = person.level;
    permsClick("perms-remove", () => permsAct("remove", username));
    if (level > 1) permsClick("perms-level-down", () => permsAct("level", username, level - 1));
    if (level < 5) permsClick("perms-level-up", () => permsAct("level", username, level + 1));
    for (let i: number = 0; i < person.types.length; i++) {
        const extension: string = person.types[i].extension;
        permsClick("perms-type-x-" + i, () => permsAct("removeType", username, extension));
    }
    for (let i: number = 0; i < person.folders.length; i++) {
        const folder = person.folders[i];
        permsClick("perms-folder-x-" + i, () => permsAct("removeFolder", username, folder.path, folder.mode));
    }
    permsClick("perms-add-folder", () => {
        permsMode = "folder";
        permsBrowsePath = "/";
        permsBrowseFolders = [];
        permsAct("browse", "/");
        renderPerms();
    });
    permsClick("perms-add-type", () => {
        permsMode = "type";
        renderPerms();
    });
}

// The two buttons that finish a grant, shared by both pickers.
function permsGrantButtons(question: string): string {
    return '<div class="admin-perms-row"><span class="admin-empty">' + escapeRml(question) + '</span></div>'
        + '<div class="admin-perms-row"><button id="perms-grant-read" class="admin-btn-go admin-perms-gap">Read only</button>'
        + '<button id="perms-grant-rw" class="admin-btn-go">Read + write</button></div>';
}

function renderPermsFolderPicker(container: RmlElement, person: PermsPerson): void {
    let rmlStr: string = '<div class="admin-perms-row"><span class="admin-perms-grow">Choose a folder for ' + escapeRml(person.username) + '</span>'
        + '<button id="perms-cancel" class="admin-btn">Cancel</button></div>'
        + '<div class="admin-perms-row admin-perms-pathbar">'
        + '<button id="perms-browse-up" class="' + (permsBrowsePath === "/" ? "admin-btn-off" : "admin-btn") + ' admin-perms-gap">&lt;</button>'
        + '<span>' + escapeRml(permsBrowsePath) + '</span></div>';
    for (let i: number = 0; i < permsBrowseFolders.length; i++) {
        rmlStr += '<div id="perms-folder-' + i + '" class="admin-perms-row admin-perms-folder">'
            + '<img class="admin-perms-gap" width="16" height="16" src="icons/admin-icon-folder.png" />'
            + '<span class="admin-perms-name">' + escapeRml(permsBrowseFolders[i]) + '</span></div>';
    }
    if (permsBrowseFolders.length === 0) rmlStr += '<div class="admin-perms-row"><span class="admin-empty">No folders inside this one.</span></div>';
    rmlStr += permsGrantButtons("Grant " + permsBrowsePath + " and everything inside it:");
    container.innerRML = rmlStr;

    const username: string = person.username;
    permsClick("perms-cancel", () => { permsMode = "detail"; renderPerms(); });
    if (permsBrowsePath !== "/") {
        permsClick("perms-browse-up", () => {
            const trimmed: string = permsBrowsePath.substring(0, permsBrowsePath.length - 1);
            permsAct("browse", trimmed.substring(0, trimmed.lastIndexOf("/") + 1));
        });
    }
    for (let i: number = 0; i < permsBrowseFolders.length; i++) {
        const next: string = permsBrowsePath + permsBrowseFolders[i] + "/";
        permsClick("perms-folder-" + i, () => permsAct("browse", next));
    }
    const grant = (mode: string): void => {
        permsMode = "detail";
        permsAct("addFolder", username, permsBrowsePath, mode);
    };
    permsClick("perms-grant-read", () => grant("read"));
    permsClick("perms-grant-rw", () => grant("rw"));
}

function renderPermsTypePicker(container: RmlElement, person: PermsPerson): void {
    let rmlStr: string = '<div class="admin-perms-row"><span class="admin-perms-grow">Choose a file type for ' + escapeRml(person.username) + '</span>'
        + '<button id="perms-cancel" class="admin-btn">Cancel</button></div>'
        + '<div class="admin-perms-row admin-perms-wrap">';
    for (let i: number = 0; i < PERMS_TYPES.length; i++) {
        rmlStr += '<button id="perms-chip-' + i + '" class="' + (PERMS_TYPES[i] === permsChosenType ? "admin-chip-on" : "admin-chip") + '">' + PERMS_TYPES[i] + '</button>';
    }
    rmlStr += '</div><div class="admin-perms-row"><span class="admin-empty admin-perms-gap">Or another:</span>'
        + '<input id="permsTypeOther" type="text" class="admin-chat-input" style="width: 90dp;" placeholder=".ext" /></div>'
        + permsGrantButtons("Grant every file of that type, anywhere on the server:");
    container.innerRML = rmlStr;

    const username: string = person.username;
    permsClick("perms-cancel", () => { permsMode = "detail"; renderPerms(); });
    for (let i: number = 0; i < PERMS_TYPES.length; i++) {
        const type: string = PERMS_TYPES[i];
        permsClick("perms-chip-" + i, () => { permsChosenType = type; renderPerms(); });
    }
    const grant = (mode: string): void => {
        const other: RmlElement | null = permsEl("permsTypeOther");
        const typed: string = other ? (other.getAttribute("value") || "").trim() : "";
        permsMode = "detail";
        permsAct("addType", username, typed.length > 0 ? typed : permsChosenType, mode);
    };
    permsClick("perms-grant-read", () => grant("read"));
    permsClick("perms-grant-rw", () => grant("rw"));
}

// --- Server Trigger Handlers ---

/** @trigger */
function adminInit(level: number): void {
    isAdmin = true;
    myLevel = typeof level === "number" ? level : 0;
    console.log("[Admin] Console ready. Press F12 to toggle.");
    showTouchButton();
}

/** @trigger */
function adminCommandsState(json: string): void {
    commandList = JSON.parse(json);
}

/** @trigger */
function adminChatReceive(sender: string, text: string): void {
    chatMessages.push({ sender: sender, text: text });
    renderChatMessages();
}

/** @trigger */
function adminPermsState(json: string): void {
    permsPeople = JSON.parse(json);
    if (!permsPerson()) { permsSelected = ""; permsMode = "detail"; }
    renderPerms();
}

/** @trigger */
function adminPermsStatus(text: string): void {
    permsStatusText = typeof text === "string" ? text : "";
    renderPerms();
}

/** @trigger */
function adminPermsBrowseResult(path: string, json: string): void {
    permsBrowsePath = path;
    permsBrowseFolders = JSON.parse(json);
    renderPerms();
}

// The server refused: this admin is no longer level 5.
/** @trigger */
function adminPermsDenied(): void {
    myLevel = Math.min(myLevel, 4);
    if (adminDoc) setupPermissions(adminDoc);
}

// --- NPC Console Result Handlers ---

/** @trigger */
function adminNpcDenied(msg: string): void {
    appendConsoleLine(msg);
}

/** @trigger */
function adminNpcCountResult(json: string): void {
    const data: { total: number; byMap: Record<string, number> } = JSON.parse(json);
    const maps: string[] = Object.keys(data.byMap);
    let detail: string = "";
    for (let i: number = 0; i < maps.length; i++) {
        if (detail.length > 0) detail += ", ";
        detail += maps[i] + ": " + data.byMap[maps[i]];
    }
    let line: string = data.total + " NPCs";
    if (detail.length > 0) line += " (" + detail + ")";
    appendConsoleLine(line);
}

// Client-side shape of a serialized server NpcSummary row (the `NpcSummary`
// interface itself is server-only; we re-declare the fields we render).
interface NpcListRow {
    id: number;
    map: string;
    x: number;
    y: number;
    scripts: string[];
    hibernated: boolean;
    ageTicks: number;
    unwatched: "pause" | "despawn" | "run";
    persist: boolean;
    spawnedBy: string;
}

/** @trigger */
function adminNpcListResult(json: string): void {
    const rows: NpcListRow[] = JSON.parse(json);
    if (rows.length === 0) {
        appendConsoleLine("no NPCs");
        return;
    }
    for (let i: number = 0; i < rows.length; i++) {
        const r = rows[i];
        appendConsoleLine(
            r.id + "  " + r.map + " (" + r.x + "," + r.y + ")"
            + " scripts=[" + r.scripts.join(",") + "]"
            + " hib=" + r.hibernated
            + " by=" + r.spawnedBy);
    }
}

/** @trigger */
function adminNpcDespawnResult(json: string): void {
    const data: { ok: boolean; id: number | string } = JSON.parse(json);
    if (data.ok) {
        appendConsoleLine("despawned " + data.id);
    } else {
        appendConsoleLine("despawn: invalid id '" + data.id + "'");
    }
}
