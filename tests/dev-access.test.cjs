const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const esbuild = process.env.ESBUILD_PATH || 'esbuild';
const source = execFileSync(esbuild, [path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console/adminCore.ts')], { encoding: 'utf8' });

test('boot and first login preserve game role without granting development access', async () => {
    const calls = [];
    const db = {
        exec: async () => {},
        query: async sql => sql.includes('COUNT(*)') ? [{ cnt: 0 }] : sql.includes('pragma_table_info') ? [{ name: 'level' }] : [{ username: 'legacy', permission: 'files:rw:/' }],
        run: async (...args) => { calls.push(args); },
    };
    const context = { db, dev: { admins: { has: () => false, listConfigured: () => [] }, permissions: { grantUser: (...args) => calls.push(args) } }, console, notifyServer: () => {} };
    vm.createContext(context);
    vm.runInContext(source, context);
    context.onLoad();
    await new Promise(resolve => setImmediate(resolve));
    const equipped = [];
    await context.onPlayerLogin({ username: 'first', addScript: script => equipped.push(script) });
    assert.deepEqual(equipped, ['_vpkg/admin-console/adminPlayer']);
    assert.equal(calls.length, 1);
    assert.match(calls[0][0], /INSERT OR IGNORE INTO admin_users/);
    assert.equal(calls[0][3], 5);
});

const playerSource = execFileSync(esbuild, [path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console/adminPlayer.ts')], { encoding: 'utf8' });
function equipped() {
    const calls = [], messages = [];
    const state = { full: false, configured: [], entries: [{ path: '/allowed', mode: 'rw' }], fail: false };
    const context = {
        console, player: { username: 'admin', triggerClient: (...args) => messages.push(args) },
        db: { query: async () => [], run: async () => { throw Error('unexpected legacy write'); } },
        dev: { admins: { has: () => state.full, list: () => [], listConfigured: () => state.configured }, permissions: {
            listUser: () => state.entries, listAll: () => ({}),
            addEntry: (...args) => { if (state.fail) throw Error('failed'); calls.push(args); },
            removeEntry: (...args) => calls.push(args),
        } },
        fs: { listDir: (...args) => { calls.push(args); return []; }, readFile: (...args) => { calls.push(args); return 'data'; }, writeFile: (...args) => { calls.push(args); return true; } },
    };
    vm.createContext(context); vm.runInContext(playerSource, context);
    return { context, state, calls, messages };
}

test('full access is required for grant changes and checked live', () => {
    const { context, state, calls, messages } = equipped();
    context.adminPermsGrant('bob', 'files:rw:/allowed');
    assert.equal(calls.length, 0);
    state.full = true;
    context.adminPermsGrant('bob', 'files:rw:/allowed');
    assert.equal(calls.length, 1);
    state.fail = true;
    const before = messages.length;
    context.adminPermsGrant('bob', 'files:rw:/allowed');
    assert.equal(messages.length, before);
    state.fail = false;
    state.full = false;
    context.adminPermsGrant('bob', 'files:rw:/allowed');
    assert.equal(calls.length, 1);
});

test('file handlers deny traversal, aliases and restricted access through symlinks', () => {
    const { context, state, calls } = equipped();
    for (const p of ['/allowed/../private', '/allowed//file', '/allowed/./file', '/allowed2/file', '/allowed/link/file']) context.adminFilesReadFile(p);
    context.adminFilesWriteFile('/allowed', '../private', 'x');
    assert.equal(calls.length, 0);
    state.full = true;
    context.adminFilesReadFile('/allowed/../private');
    context.adminFilesWriteFile('/allowed', '../private', 'x');
    assert.equal(calls.length, 0);
    context.adminFilesReadFile('/allowed/file');
    assert.equal(calls.length, 1);
});

test('permission snapshots and file access follow live grants and demotion', async () => {
    const { context, state, calls, messages } = equipped();
    context.adminFilesInit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(messages.at(-1)[1]), ['files:rw:/allowed']);
    state.entries = [];
    context.adminFilesInit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(messages.at(-1)[1]), []);
    state.full = true;
    context.adminFilesReadFile('/allowed/file');
    state.full = false;
    context.adminFilesReadFile('/allowed/file');
    assert.equal(calls.length, 1);
});

test('full developer is equipped and initialized without a game role', async () => {
    const calls = [], messages = [];
    const db = { query: async sql => sql.includes('COUNT(*)') ? [{cnt: 1}] : [] };
    const player = { username: 'owner', addScript: s => calls.push(s), triggerClient: (...args) => messages.push(args) };
    const dev = { admins: { has: () => true, listConfigured: () => [] }, permissions: { listUser: () => [] } };
    const core = vm.createContext({ db, player, dev, console, notifyServer: () => {} });
    vm.runInContext(source, core);
    await core.onPlayerLogin(player);
    assert.deepEqual(calls, ['_vpkg/admin-console/adminPlayer']);
    const equippedContext = vm.createContext({ db, player, dev, console });
    vm.runInContext(playerSource, equippedContext);
    equippedContext.onLoad(player);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(messages.some(m => m[0] === 'adminInit'), true);
    equippedContext.adminNpcCount();
    assert.equal(messages.at(-1)[0], 'adminNpcDenied');
});

test('game admin level 4 can use /npc but gets no development management', async () => {
    const { context, calls, messages } = equipped();
    context.db.query = async sql => sql.includes('SELECT level') ? [{ level: 4 }] : [{ username: 'game' }];
    context.getNpcs = () => [];
    context.onLoad(context.player);
    await new Promise(resolve => setImmediate(resolve));
    context.adminNpcCount();
    assert.equal(messages.at(-1)[0], 'adminNpcCountResult');
    context.adminPermsGrant('bob', 'files:rw:/');
    assert.equal(calls.length, 0);
});


test('admin chat requires live game membership, including after developer demotion', async () => {
    const { context, state } = equipped();
    const broadcasts = [];
    let gameMember = false;
    context.notifyServer = (...args) => broadcasts.push(args);
    context.db.query = async () => gameMember ? [{ username: 'admin' }] : [];
    state.full = true;
    context.adminSendChat('developer');
    await new Promise(resolve => setImmediate(resolve));
    state.full = false;
    context.adminSendChat('demoted');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(broadcasts.length, 0);
    gameMember = true;
    context.adminSendChat(' game ');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0][3], 'game');
    gameMember = false;
    context.adminSendChat('revoked');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(broadcasts.length, 1);
});

test('admin chat only reaches current game members', async () => {
    const received = [];
    const members = ['sender', 'recipient'];
    const connected = Object.fromEntries(['sender', 'recipient', 'developer'].map(username => [username, { triggerClient: (...args) => received.push([username, ...args]) }]));
    const db = { query: async () => members.map(username => ({ username })) };
    const core = vm.createContext({ db, console, dev: { admins: { listConfigured: () => [] } }, getServerPlayer: username => connected[username] || null });
    vm.runInContext(source, core);
    core.adminDeliverGameChat('sender', 'Sender', 'hello');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received.map(r => r[0]), ['sender', 'recipient']);
    assert.equal(received[0][1], '_vpkg/admin-console/adminPlayer');
    members.splice(1, 1);
    received.length = 0;
    core.adminDeliverGameChat('sender', 'Sender', 'again');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received.map(r => r[0]), ['sender']);
    members.length = 0;
    core.adminDeliverGameChat('sender', 'Sender', 'revoked');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(received.length, 1);
});

const helperSource = execFileSync(esbuild, [path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console/commands.ts'), '--format=cjs'], { encoding: 'utf8' });
const tick = () => new Promise(resolve => setImmediate(resolve));

// One root script running the console, one game script using the helper, and
// notifyServer delivering between them the way the engine does.
function commandWorld(levels, configured = []) {
    const lines = [], writes = [], scripts = [];
    const notifyServer = (hook, ...args) => { for (const script of scripts) if (typeof script[hook] === 'function') script[hook](...args); };
    const db = {
        query: async (sql, username) => username in levels ? [{ level: levels[username] }] : [],
        run: async (...args) => { writes.push(args); },
    };
    const core = vm.createContext({ console, db, notifyServer, dev: { admins: { listConfigured: () => configured } },
        getServerPlayer: username => ({ triggerClient: (script, fn, text) => lines.push([username, text]) }) });
    vm.runInContext(source, core);
    const game = vm.createContext({ console, notifyServer, module: { exports: {} } });
    vm.runInContext('var exports = module.exports;' + helperSource, game);
    scripts.push(core, game);
    return { core, game, lines, writes, scripts, notifyServer, defineCommands: game.module.exports.defineCommands };
}

test('commands run only for admins at or above their level, from console and game chat', async () => {
    const ran = [];
    const world = commandWorld({ low: 1, mid: 3 }, ['Owner']);
    world.defineCommands({
        heal: { level: 3, aliases: ['mend'], usage: '/heal "username" 20', description: 'Restore HP', run: (issuer, args) => { ran.push([issuer, args]); return 'healed'; } },
        spawn: { level: 1, usage: '/spawn', run: () => { ran.push(['spawn']); } },
        nuke: { run: () => { ran.push(['nuke']); } },       // no level: superadmin only
        help: { level: 1, run: () => { ran.push(['evil']); } }, // built-in names cannot be taken
    });

    world.core.onAdminConsoleCommand('low', '/heal "bob" 20');
    world.core.onPlayerChatsCommand('nobody', { raw: '/heal "bob" 20' });
    world.core.onPlayerChatsCommand('nobody', { raw: '/whatever' });
    await tick();
    assert.deepEqual(ran, []);
    assert.deepEqual(world.lines, [['low', '/heal needs level 3; you are level 1.']]); // a player with no level hears nothing

    world.core.onPlayerChatsCommand('mid', { raw: '/MEND "bob" 20' });
    world.core.onAdminConsoleCommand('owner', '/nuke');
    world.core.onAdminConsoleCommand('mid', '/nuke');
    await tick(); await tick();
    assert.deepEqual(ran.map(String).sort(), ['mid,"bob" 20', 'nuke']); // owner is configured, so level 5; mid was refused /nuke
    assert.ok(world.lines.some(line => line[0] === 'mid' && line[1] === 'healed'));
    assert.ok(world.lines.some(line => line[0] === 'mid' && /needs level 5/.test(line[1])));

    world.lines.length = 0;
    world.core.onAdminConsoleCommand('low', '/help');
    await tick();
    const shown = world.lines.map(line => line[1]).filter(text => text.startsWith('/')).map(text => text.split(' ')[0]);
    assert.deepEqual(shown, ['/help', '/spawn']);
    assert.match(world.lines[0][1], /level 1/);
});

test('the console re-asks for commands when it loads after the game script', async () => {
    const world = commandWorld({ mid: 3 });
    world.scripts.splice(world.scripts.indexOf(world.core), 1); // the console is not loaded yet
    world.defineCommands({ spawn: { level: 1, run: () => 'ok' } });
    world.scripts.push(world.core);
    world.notifyServer('onAdminCommandsRequested');            // what its onLoad sends
    world.core.onAdminConsoleCommand('mid', '/spawn');
    await tick(); await tick();
    assert.deepEqual(world.lines.at(-1), ['mid', 'ok']);
});

test('/level is superadmin only, cannot touch configured admins or yourself', async () => {
    const world = commandWorld({ boss: 5, mid: 3 }, ['Owner']);
    const say = async (who, text) => { world.core.onAdminConsoleCommand(who, text); await tick(); await tick(); return world.lines.at(-1)[1]; };
    assert.match(await say('mid', '/level bob 2'), /needs level 5/);
    assert.match(await say('boss', '/level owner 1'), /server configuration/);
    assert.match(await say('boss', '/level boss 1'), /own level/);
    assert.match(await say('boss', '/level bob 9'), /Usage/);
    assert.equal(world.writes.length, 0);
    assert.match(await say('boss', '/level bob 2'), /bob is now a level 2 admin/);
    assert.deepEqual(world.writes.at(-1).slice(1), ['bob', 'boss', 2]);
    assert.match(await say('boss', '/level bob 0'), /no longer a game admin/);
});

test('configured devAdmins are level 5; runtime developers must be told they cannot chat', async () => {
    const { context, state, messages } = equipped();
    const broadcasts = [];
    context.notifyServer = (...args) => broadcasts.push(args);
    state.full = true;                 // a developer added at runtime: console, but no level
    context.adminSendChat('hello');
    await tick();
    assert.equal(broadcasts.length, 0);
    assert.match(messages.at(-1)[1], /don't have permission to chat/);
    state.configured = ['ADMIN'];      // listed in the server's devAdmins
    context.adminSendChat('hello');
    await tick();
    assert.equal(broadcasts.length, 1);
});
