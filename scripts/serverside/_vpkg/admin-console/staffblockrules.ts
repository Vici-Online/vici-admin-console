// Staff block rules: what an admin's words mean, and who may do what to a
// block. Pure functions, no engine calls, so they are tested on their own.

export const STAFF_BLOCK_LEVEL = 3;
// How long after placing a block its text can be set. Its image or animation has no limit.
export const STAFF_BLOCK_WINDOW_MS = 30000;
export const STAFF_BLOCK_TEXT_MAX = 120;

export type StaffBlockContent =
    | { kind: "text"; text: string }
    | { kind: "vani"; path: string; words: string[] }
    | { kind: "image"; path: string }
    | { kind: "delete" };

export interface StaffBlockState { placer: string; placedAt: number; textSet: boolean }

export type StaffBlockDecision =
    | { do: "nothing" }
    | { do: "delete" }
    | { do: "set"; content: StaffBlockContent }
    | { do: "refuse"; message: string };

const IMAGE = /\.(png|jpe?g|gif)$/i;
const VANI = /\.vani$/i;

function safePath(path: string): boolean {
    return path.length > 0 && path.length <= 300 && !path.startsWith("/") && !path.includes("\\") &&
        path.split("/").every((part: string) => part.length > 0 && part !== "." && part !== "..");
}

/** Turn what an admin said into block content. Unknown `:words` are plain text. */
export function parseStaffBlockContent(said: string): StaffBlockContent | { error: string } {
    const words = said.trim().split(/\s+/);
    if (words[0] === ":delete" && words.length === 1) return { kind: "delete" };
    if (words[0] === ":vani") {
        if (words.length < 2 || words.length > 4 || !VANI.test(words[1]) || !safePath(words[1]))
            return { error: "Use :vani <file.vani> [animation] [direction]." };
        return { kind: "vani", path: words[1], words: words.slice(2) };
    }
    if (words[0] === ":image") {
        if (words.length !== 2 || !IMAGE.test(words[1]) || !safePath(words[1]))
            return { error: "Use :image <file.png>. PNG, JPG and GIF files work." };
        return { kind: "image", path: words[1] };
    }
    return { kind: "text", text: said.trim().substring(0, STAFF_BLOCK_TEXT_MAX) };
}

/** Decide what a grab does. `said` is the grabber's current chat bubble, or "". */
export function decideStaffBlockGrab(
    state: StaffBlockState, grabber: string, grabberLevel: number, said: string, now: number,
): StaffBlockDecision {
    if (said.trim() === "") return { do: "nothing" };
    const content = parseStaffBlockContent(said);
    if ("kind" in content && content.kind === "delete") {
        return grabberLevel >= STAFF_BLOCK_LEVEL ? { do: "delete" }
            : { do: "refuse", message: "You need admin level " + STAFF_BLOCK_LEVEL + " to delete a staff block." };
    }
    if (grabber.toLowerCase() !== state.placer.toLowerCase()) return { do: "nothing" };
    if ("error" in content) return { do: "refuse", message: content.error };
    if (content.kind === "text") {
        if (state.textSet) return { do: "refuse", message: "This block's text is already set. Its image or animation can still be changed." };
        if (now - state.placedAt > STAFF_BLOCK_WINDOW_MS) {
            return { do: "refuse", message: "Text can only be set within " + STAFF_BLOCK_WINDOW_MS / 1000
                + " seconds of placing the block. Its image or animation can still be changed." };
        }
    }
    return { do: "set", content };
}

/**
 * Find a file by its full path from the assets root, or by its bare name
 * anywhere under it. `listDir` is the engine's `fs.listDir`.
 */
export function resolveStaffBlockFile(
    wanted: string, listDir: (path: string) => { name: string; isDirectory: boolean }[],
): { path: string } | { error: string } {
    const missing = { error: "That file could not be found." };
    const slash = wanted.lastIndexOf("/");
    if (slash >= 0) {
        const name = wanted.substring(slash + 1);
        return listDir("/" + wanted.substring(0, slash)).some(entry => !entry.isDirectory && entry.name === name)
            ? { path: wanted } : missing;
    }
    const found: string[] = [];
    // ponytail: walks the whole tree on each call; cache it if the assets grow past a few thousand files.
    const walk = (dir: string, depth: number): void => {
        for (const entry of listDir("/" + dir)) {
            const path = dir === "" ? entry.name : dir + "/" + entry.name;
            if (entry.isDirectory) { if (depth < 8) walk(path, depth + 1); }
            else if (entry.name.toLowerCase() === wanted.toLowerCase()) found.push(path);
        }
    };
    walk("", 0);
    if (found.length === 0) return missing;
    if (found.length > 1) return { error: "Several files have that name. Use one of: " + found.sort().join(", ") };
    return { path: found[0] };
}

/** Decode base64 holding UTF-8 text, which is how the engine's `fs.readFile` returns a file. */
export function decodeBase64Text(base64: string): string {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bits = 0, held = 0, encoded = "";
    for (let i = 0; i < base64.length; i++) {
        const value = alphabet.indexOf(base64.charAt(i));
        if (value < 0) continue;
        held = (held << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            const byte = (held >> bits) & 255;
            encoded += "%" + (byte < 16 ? "0" : "") + byte.toString(16);
        }
    }
    try { return decodeURIComponent(encoded); } catch (error) { return ""; }
}

export interface VaniNames { animations: string[]; directions: string[] }

/** The animation and direction names a skeleton file defines, or null if it is not one. */
export function readVaniNames(json: string): VaniNames | null {
    try {
        const rig = JSON.parse(json);
        const animations = (Array.isArray(rig.animations_arr) ? rig.animations_arr : [])
            .map((entry: { name?: unknown }) => entry && entry.name).filter((name: unknown) => typeof name === "string" && name !== "");
        const map = rig.bones_per_direction_map;
        const directions = map && typeof map === "object" ? Object.keys(map) : [];
        return directions.length > 0 ? { animations, directions } : null;
    } catch (error) {
        return null;
    }
}

/**
 * Pick the animation and direction for a block from the optional words after
 * the file. A word must be exactly one of the file's own names; directions are
 * whatever strings the file uses, so there are no aliases. With no animation
 * word: "idle", else the file's first. With no direction word: "s", "south" or "down" if the file has
 * one, else its first.
 */
export function chooseVaniPlayback(names: VaniNames, words: string[]): { animation: string; direction: string } | { error: string } {
    let animation = "", direction = "";
    const choices = "Animations: " + (names.animations.join(", ") || "none") + ". Directions: " + names.directions.join(", ") + ".";
    for (const word of words) {
        const isAnimation = names.animations.indexOf(word) >= 0, isDirection = names.directions.indexOf(word) >= 0;
        if (isAnimation && !animation) animation = word;
        else if (isDirection && !direction) direction = word;
        else return { error: "\"" + word + "\" does not fit that file. " + choices };
    }
    const first = (wanted: string[], all: string[]): string => {
        for (const name of wanted) if (all.indexOf(name) >= 0) return name;
        return all[0] || "";
    };
    return {
        animation: animation || first(["idle"], names.animations),
        direction: direction || first(["s", "south", "down"], names.directions),
    };
}

/** Where to put a block: 28 px ahead of a player facing `direction` (n, s, e, w or a diagonal such as ne). */
export function staffBlockAhead(direction: string): [number, number] {
    const known = /^[nsew]{1,2}$/.test(direction);
    const dx = !known ? 0 : direction.indexOf("e") >= 0 ? 1 : direction.indexOf("w") >= 0 ? -1 : 0;
    const dy = !known ? 1 : direction.indexOf("s") >= 0 ? 1 : direction.indexOf("n") >= 0 ? -1 : 0;
    const reach = dx !== 0 && dy !== 0 ? 20 : 28;
    return [dx * reach, dy * reach];
}

/** The pixel size of a PNG from the start of its base64 content, or null if it is not a PNG. */
export function pngSize(base64: string): { width: number; height: number } | null {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const bytes: number[] = [];
    // 32 base64 characters are the first 24 bytes: the signature, then IHDR with width and height.
    for (let i = 0; i + 3 < 32 && i + 3 < base64.length; i += 4) {
        const n = (alphabet.indexOf(base64.charAt(i)) << 18) | (alphabet.indexOf(base64.charAt(i + 1)) << 12)
            | (alphabet.indexOf(base64.charAt(i + 2)) << 6) | alphabet.indexOf(base64.charAt(i + 3));
        bytes.push((n >> 16) & 255, (n >> 8) & 255, n & 255);
    }
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length < 24 || signature.some((byte, i) => bytes[i] !== byte)) return null;
    const read = (at: number): number => bytes[at] * 16777216 + bytes[at + 1] * 65536 + bytes[at + 2] * 256 + bytes[at + 3];
    const width = read(16), height = read(20);
    return width > 0 && height > 0 ? { width, height } : null;
}
