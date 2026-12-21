// Staff block rules: what an admin's words mean, and who may do what to a
// block. Pure functions, no engine calls, so they are tested on their own.

export const STAFF_BLOCK_LEVEL = 3;
export const STAFF_BLOCK_WINDOW_MS = 10000;
export const STAFF_BLOCK_TEXT_MAX = 120;

export type StaffBlockContent =
    | { kind: "text"; text: string }
    | { kind: "vani"; path: string; animation: string }
    | { kind: "image"; path: string }
    | { kind: "delete" };

export interface StaffBlockState { placer: string; placedAt: number; locked: boolean }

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
        if (words.length < 2 || words.length > 3 || !VANI.test(words[1]) || !safePath(words[1]))
            return { error: "Use :vani <file.vani> [animation]." };
        return { kind: "vani", path: words[1], animation: words[2] || "" };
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
    const placer = grabber.toLowerCase() === state.placer.toLowerCase();
    if (!placer || state.locked || now - state.placedAt > STAFF_BLOCK_WINDOW_MS) return { do: "nothing" };
    if ("error" in content) return { do: "refuse", message: content.error };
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
