// Admin Console — command helper for game scripts (server-side module).
//
//   const { defineCommands } = await import("server/_vpkg/admin-console/commands");
//
//   defineCommands({
//       heal: { level: 3, usage: '/heal "username" 20', description: "Restore a player's HP",
//               run: (issuer, args) => "healed" },
//   });
//
// level is the lowest game admin level (1-5) allowed to run the command; leave
// it out and only level 5 can. The console has already checked the level when
// run is called. issuer is the verified username, args the text after the
// command name. Whatever run returns (a string, or a promise of one) is shown
// in the issuer's console.
//
// Call it from a root script. It installs two hooks on that script,
// onAdminCommandsRequested and onAdminCommand, so do not define those yourself.
// Keep this file's name lowercase: the test runner cannot import mixed case.

export interface AdminCommandDef {
    level?: number;
    usage?: string;
    description?: string;
    /** Extra `/help` lines shown under the command, such as its sub-commands. */
    details?: string[];
    aliases?: string[];
    run: (issuer: string, args: string) => unknown;
}

export function defineCommands(defs: Record<string, AdminCommandDef>): void {
    // On the importing script's globals, so a second call adds to the first.
    const g = globalThis as any;
    const all: Record<string, AdminCommandDef> = g.__adminCommandDefs || (g.__adminCommandDefs = {});
    for (const name of Object.keys(defs)) all[name.toLowerCase()] = defs[name];

    const announce = (): void => {
        for (const name of Object.keys(all)) {
            const def = all[name];
            notifyServer("onAdminRegisterCommand", {
                name: name, level: def.level, usage: def.usage, description: def.description, aliases: def.aliases, details: def.details,
            });
        }
    };
    const reply = (issuer: string, text: unknown): void => {
        if (typeof text === "string" && text.length > 0) notifyServer("onAdminCommandReply", issuer, text);
    };

    // The console asks again whenever it (re)loads, so load order does not matter.
    g.onAdminCommandsRequested = announce;
    // Every script that defines commands hears every command; each runs only its own.
    g.onAdminCommand = (issuer: string, name: string, args: string): void => {
        const def = all[name];
        if (!def) return;
        const failed = (error: unknown): void => reply(issuer, "/" + name + " failed: " + String((error as Error)?.message || error));
        try {
            Promise.resolve(def.run(issuer, args)).then((text: unknown) => reply(issuer, text), failed);
        } catch (error) {
            failed(error);
        }
    };
    announce();
}
