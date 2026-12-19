const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');

const esbuild = process.env.ESBUILD_PATH || path.resolve(__dirname, '../../ViciOnlineSDL2-wt-admin-access/third_party/esbuild/esbuild');
const source = execFileSync(esbuild, [path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console/adminCore.ts')], { encoding: 'utf8' });

test('boot and first login preserve game role without granting development access', async () => {
    const calls = [];
    const db = {
        exec: async () => {},
        query: async sql => sql.includes('COUNT(*)') ? [{ cnt: 0 }] : [{ username: 'legacy', permission: 'files:rw:/' }],
        run: async (...args) => { calls.push(args); },
    };
    const context = { db, dev: { admins: { has: () => false }, permissions: { grantUser: (...args) => calls.push(args) } }, console };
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
    const core = vm.createContext({ db, player, dev, console });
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
