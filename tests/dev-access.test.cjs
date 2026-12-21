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
        query: async sql => sql.includes('COUNT(*)') ? [{ cnt: 0 }] : [{ username: 'legacy', permission: 'files:rw:/' }],
        run: async (...args) => { calls.push(args); },
    };
    const context = { db, dev: { admins: { has: () => false }, permissions: { grantUser: (...args) => calls.push(args) } }, console, notifyServer: () => {} };
    vm.createContext(context);
    vm.runInContext(source, context);
    context.onLoad();
    await new Promise(resolve => setImmediate(resolve));
    const equipped = [];
    await context.onPlayerLogin({ username: 'first', addScript: script => equipped.push(script) });
    assert.deepEqual(equipped, ['_vpkg/admin-console/adminPlayer']);
    assert.equal(calls.length, 2);
    assert.match(calls[0][0], /INSERT OR IGNORE INTO admin_users/);
    assert.equal(calls[1][2], "game:npc");
});

const playerSource = execFileSync(esbuild, [path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console/adminPlayer.ts')], { encoding: 'utf8' });
function equipped() {
    const calls = [], messages = [];
    const state = { full: false, entries: [{ path: '/allowed', mode: 'rw' }], fail: false };
    const context = {
        console, player: { username: 'admin', triggerClient: (...args) => messages.push(args) },
        db: { query: async () => [], run: async () => { throw Error('unexpected legacy write'); } },
        dev: { admins: { has: () => state.full, list: () => [] }, permissions: {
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
    const dev = { admins: { has: () => true }, permissions: { listUser: () => [] } };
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

test('game NPC role does not grant development management', async () => {
    const { context, calls, messages } = equipped();
    context.db.query = async sql => sql.includes('SELECT permission') ? [{ permission: 'game:npc' }] : [{ username: 'game' }];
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
    const core = vm.createContext({ db, console, getServerPlayer: username => connected[username] || null });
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

test('registered commands are listed by /help and dispatched to their owner', () => {
    const lines = [], hooks = [];
    const core = vm.createContext({
        console,
        notifyServer: (...args) => hooks.push(args),
        getServerPlayer: username => username === 'ada' ? { triggerClient: (script, fn, text) => lines.push(text) } : null,
    });
    vm.runInContext(source, core);
    core.onAdminRegisterCommand({ name: 'Heal', usage: '/heal "username" 20', description: 'Restore HP', hook: 'onHeal', where: 'console' });
    core.onAdminRegisterCommand({ name: 'spawn', usage: '/spawn', description: 'Go to spawn', where: 'game' });
    core.onAdminRegisterCommand({ name: 'help', hook: 'onEvil' });          // reserved
    core.onAdminRegisterCommand({ name: 'bad', hook: 'triggerSomething' }); // hook must be an on* name
    core.onAdminRegisterCommand({ name: 'no spaces', hook: 'onX' });

    core.onAdminConsoleCommand('ada', '/help');
    assert.deepEqual(lines.filter(line => line.startsWith('/')).map(line => line.split(' ')[0]), ['/help', '/npc', '/heal', '/spawn']);
    assert.ok(lines.indexOf('In game chat:') > lines.findIndex(line => line.startsWith('/heal')));

    core.onAdminConsoleCommand('ada', '/HEAL "bob" 20');
    assert.deepEqual(hooks, [['onHeal', 'ada', 'heal', '"bob" 20']]);

    lines.length = 0;
    core.onAdminConsoleCommand('ada', '/spawn');
    core.onAdminConsoleCommand('ada', '/nope');
    core.onAdminCommandReply('ada', 'bob HP 80 -> 100');
    assert.equal(hooks.length, 1);
    assert.match(lines[0], /game chat/);
    assert.match(lines[1], /Unknown command \/nope/);
    assert.equal(lines[2], 'bob HP 80 -> 100');
});
