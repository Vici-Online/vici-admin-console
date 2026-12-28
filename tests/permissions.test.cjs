const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const esbuild = process.env.ESBUILD_PATH || 'esbuild';
const build = file => execFileSync(esbuild, [path.resolve(__dirname, '..', file)], { encoding: 'utf8' });
const coreSource = require('./core-source.cjs');
const clientSource = build('scripts/clientside/_vpkg/admin-console/adminPlayer.ts');
// Objects made inside the vm have another realm's prototypes; compare their plain shape.
const plain = value => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

// The root script against an in-memory stand-in for its tables and the engine's
// permission store.
function world({ users = {}, configured = [] } = {}) {
    const types = [], folders = {}, runtime = {}, sent = [];
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const key = name => Object.keys(users).find(u => same(u, name));
    const db = {
        exec: async () => {},
        query: async (sql, name) => {
            if (sql.includes('pragma_table_info')) return [{ name: 'level' }];
            if (sql.startsWith('SELECT level FROM admin_users')) return key(name) ? [{ level: users[key(name)] }] : [];
            if (sql.startsWith('SELECT username FROM admin_users WHERE')) return key(name) ? [{ username: key(name) }] : [];
            if (sql.startsWith('SELECT username, level FROM admin_users')) return Object.keys(users).sort().map(u => ({ username: u, level: users[u] }));
            if (sql.startsWith('SELECT username, extension, mode FROM admin_file_types')) return types.slice();
            if (sql.startsWith('SELECT extension, mode FROM admin_file_types')) return types.filter(t => same(t.username, name));
            if (sql.startsWith('SELECT DISTINCT username FROM admin_file_types')) return [...new Set(types.map(t => t.username))].map(username => ({ username }));
            if (sql === 'SELECT username FROM join_whitelist') return [];
            throw Error('unexpected query: ' + sql);
        },
        run: async (sql, ...args) => {
            const drop = keep => { for (let i = types.length - 1; i >= 0; i--) if (!keep(types[i])) types.splice(i, 1); };
            if (sql.startsWith('DELETE FROM admin_file_types') && sql.includes('AND extension')) drop(t => !(same(t.username, args[0]) && t.extension === args[1]));
            else if (sql.startsWith('DELETE FROM admin_file_types')) drop(t => !same(t.username, args[0]));
            else if (sql.startsWith('DELETE FROM admin_users')) { if (key(args[0])) delete users[key(args[0])]; }
            else if (sql.startsWith("INSERT OR IGNORE INTO admin_users (username, created_by) SELECT '(nobody)'")) {} // see accounts.test.cjs
            else if (sql.startsWith('UPDATE admin_users SET level')) users[key(args[1])] = args[0];
            else if (sql.startsWith('INSERT INTO admin_users')) users[args[0]] = args[2];
            else if (sql.startsWith('INSERT INTO admin_file_types')) types.push({ username: args[0], extension: args[1], mode: args[2] });
            else throw Error('unexpected write: ' + sql);
        },
    };
    const dev = {
        admins: {
            listConfigured: () => configured,
            setRuntime: (name, grant) => { runtime[name] = grant; },
            clearRuntime: name => { delete runtime[name]; },
        },
        permissions: {
            listUser: name => (folders[name] || []).slice(),
            addEntry: (name, entry) => { (folders[name] = folders[name] || []).push(entry); },
            removeEntry: (name, entry) => { folders[name] = (folders[name] || []).filter(e => !(e.path === entry.path && e.mode === entry.mode)); },
            revokeUser: name => { delete folders[name]; },
        },
    };
    const fs = { listDir: p => p === '/' ? [{ name: 'scripts', isDirectory: true }, { name: 'notes.txt', isDirectory: false }, { name: 'art', isDirectory: true }] : [] };
    const core = vm.createContext({ console, db, dev, fs, notifyServer: () => {},
        getServerPlayer: username => ({ triggerClient: (script, fn, ...args) => sent.push([username, fn, ...args]) }) });
    vm.runInContext(coreSource, core);
    const act = async (issuer, ...args) => { sent.length = 0; core.onAdminPermsAction(issuer, ...args); await tick(); return sent.slice(); };
    const status = out => (out.find(m => m[1] === 'adminPermsStatus') || [])[2];
    const people = out => JSON.parse(out.findLast(m => m[1] === 'adminPermsState')[2]);
    return { core, users, types, folders, runtime, act, status, people, sent: () => sent.slice() };
}

test('only level 5 gets past the Permissions tab', async () => {
    const w = world({ users: { mid: 4 } });
    for (const action of ['list', 'browse', 'add', 'level', 'remove', 'addFolder', 'addType']) {
        const out = await w.act('mid', action, 'victim', '/', 'rw');
        assert.deepEqual(out.map(m => m[1]), ['adminPermsDenied'], action);
    }
    assert.deepEqual(w.users, { mid: 4 });
    assert.deepEqual(w.folders, {});
});

test('a person starts at level 1 with nothing, and rules need a person', async () => {
    const w = world({ users: { boss: 5 }, configured: ['Owner'] });
    assert.match(w.status(await w.act('boss', 'addFolder', 'ghost', '/art/', 'rw')), /not an admin/);
    assert.match(w.status(await w.act('boss', 'addType', 'ghost', '.vani', 'rw')), /not an admin/);
    assert.deepEqual(plain([w.folders, w.types, w.runtime]), [{}, [], {}]);

    const out = await w.act('boss', 'add', 'anim');
    assert.match(w.status(out), /level 1 with no file access/);
    assert.deepEqual(w.people(out), [
        { username: 'Owner', level: 5, fixed: true, folders: [], types: [] },
        { username: 'anim', level: 1, fixed: false, folders: [], types: [] },
        { username: 'boss', level: 5, fixed: false, folders: [], types: [] },
    ]);
    assert.match(w.status(await w.act('boss', 'add', 'ANIM')), /already an admin/);
    assert.match(w.status(await w.act('boss', 'add', 'bad name')), /not a valid username/);
});

test('folder and file-type rules are granted, replaced and removed', async () => {
    const w = world({ users: { boss: 5, anim: 1 } });
    await w.act('boss', 'addFolder', 'anim', '/art', 'read');
    await w.act('boss', 'addFolder', 'anim', '/art/', 'rw');           // same folder: replaces
    assert.deepEqual(plain(w.folders.anim), [{ path: '/art/', mode: 'rw' }]);
    for (const bad of ['/art/../secret', 'art', '/.git/', '/a//b']) {
        assert.match(w.status(await w.act('boss', 'addFolder', 'anim', bad, 'rw')), /cannot be granted/);
    }
    assert.match(w.status(await w.act('boss', 'addFolder', 'anim', '/art/', 'admin')), /cannot be granted/);

    await w.act('boss', 'addType', 'anim', '.VANI', 'read');
    const out = await w.act('boss', 'addType', 'anim', '.vani', 'rw'); // same type: replaces
    assert.deepEqual(plain(w.types), [{ username: 'anim', extension: '.vani', mode: 'rw' }]);
    assert.deepEqual(plain(w.runtime.anim), { access: 'files', rules: [{ extension: '.vani', mode: 'rw' }] });
    assert.deepEqual(w.people(out)[0].types, [{ extension: '.vani', mode: 'rw' }]);
    for (const bad of ['vani', '.', '.a/b', '*', '.vani ; x']) {
        assert.match(w.status(await w.act('boss', 'addType', 'anim', bad, 'rw')), /looks like/);
    }

    await w.act('boss', 'removeType', 'anim', '.vani');
    await w.act('boss', 'removeFolder', 'anim', '/art/', 'rw');
    assert.deepEqual(plain([w.folders.anim, w.types, w.runtime]), [[], [], {}]);
});

test('level 0 means gone: removing a person takes every rule with them', async () => {
    const w = world({ users: { boss: 5, anim: 2 }, configured: ['Owner'] });
    await w.act('boss', 'addFolder', 'anim', '/art/', 'rw');
    await w.act('boss', 'addType', 'anim', '.vani', 'rw');
    assert.match(w.status(await w.act('boss', 'level', 'anim', 3)), /level 3/);
    assert.equal(w.users.anim, 3);

    assert.match(w.status(await w.act('boss', 'remove', 'owner')), /server configuration/);
    assert.match(w.status(await w.act('boss', 'level', 'boss', 1)), /own level/);
    assert.match(w.status(await w.act('boss', 'level', 'anim', 9)), /from 0 to 5/);

    const out = await w.act('boss', 'remove', 'anim');
    assert.match(w.status(out), /removed and has no access/);
    assert.deepEqual(plain([w.users, w.folders, w.types, w.runtime]), [{ boss: 5 }, {}, [], {}]);
    assert.deepEqual(w.people(out).map(p => p.username), ['Owner', 'boss']);
});

test('the folder picker lists folders only', async () => {
    const w = world({ users: { boss: 5 } });
    const out = await w.act('boss', 'browse', '/');
    assert.deepEqual(out, [['boss', 'adminPermsBrowseResult', '/', '["art","scripts"]']]);
    assert.equal((await w.act('boss', 'browse', '/../etc'))[0][2], '/');
});

test('file-type rules are re-applied when the server starts', async () => {
    const w = world({ users: { boss: 5, anim: 1 } });
    w.types.push({ username: 'anim', extension: '.vani', mode: 'rw' });
    w.core.onLoad();
    await tick();
    assert.deepEqual(plain(w.runtime), { anim: { access: 'files', rules: [{ extension: '.vani', mode: 'rw' }] } });
});

// The client half, driven through a stand-in document: enough to prove every
// screen of the Permissions tab renders and its buttons send the right request.
function client(level) {
    const elements = {}, sent = [];
    const element = id => elements[id] || (elements[id] = {
        id, innerRML: '', className: '', value: '', listeners: {}, style: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        getAttribute(name) { return name === 'value' ? this.value : null; },
        setAttribute(name, v) { if (name === 'value') this.value = v; },
        setProperty(name, v) { this.style[name] = v; },
        click() { this.listeners.click(); },
        focus() {}, setSelectionRange(start, end) { this.caret = [start, end]; },
        fire(type, event = {}) { this.listeners[type]({ params: {}, stopPropagation() { event.stopped = true; }, ...event }); return event; },
    });
    const doc = { getElementById: id => element(id) };
    const context = vm.createContext({ console, triggerServer: (...args) => sent.push(args),
        rml: { loadDocument: async () => doc }, getMouseX: () => 0, getMouseY: () => 0 });
    vm.runInContext(clientSource, context);
    context.adminInit(level);
    const rendered = id => { const el = element(id); for (const m of el.innerRML.matchAll(/id="([^"]+)"/g)) element(m[1]); return el.innerRML; };
    return { context, element, sent, rendered };
}

test('below level 5 the Permissions tab shows only the refusal', async () => {
    const c = client(3);
    c.context.onKeyPressed('f12');
    await tick();
    assert.equal(c.element('permsDenied').style.display, 'flex');
    assert.equal(c.element('permsMain').style.display, 'none');
    c.element('tab-permissions').click();
    assert.deepEqual(c.sent.filter(m => m[0] === 'adminPermsAction'), []);
});

test('a level 5 can walk through every Permissions screen', async () => {
    const c = client(5);
    c.context.onKeyPressed('f12');
    await tick();
    assert.equal(c.element('permsMain').style.display, 'flex');
    c.element('tab-permissions').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'list']);

    c.context.adminPermsState(JSON.stringify([
        { username: 'Owner', level: 5, fixed: true, folders: [], types: [] },
        { username: 'anim', level: 1, fixed: false, folders: [{ path: '/art/', mode: 'read' }], types: [{ extension: '.vani', mode: 'rw' }] },
    ]));
    assert.match(c.rendered('permsPeople'), /Owner[\s\S]*anim/);
    c.element('perms-person-0').click();
    assert.match(c.rendered('permsDetail'), /server configuration/);
    assert.doesNotMatch(c.rendered('permsDetail'), /perms-remove/);

    c.element('perms-person-1').click();
    assert.match(c.rendered('permsDetail'), /\.vani files, anywhere[\s\S]*read \+ write[\s\S]*\/art\/[\s\S]*read/);
    c.element('perms-level-up').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'level', 'anim', 2, undefined]);
    assert.equal(c.element('perms-level-down').listeners.click, undefined); // already at 1
    c.element('perms-folder-x-0').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'removeFolder', 'anim', '/art/', 'read']);
    c.element('perms-type-x-0').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'removeType', 'anim', '.vani', undefined]);

    c.element('perms-add-folder').click();
    assert.deepEqual(c.sent.at(-1).slice(0, 3), ['adminPermsAction', 'browse', '/']);
    c.context.adminPermsBrowseResult('/', '["art","scripts"]');
    c.rendered('permsDetail');
    c.element('perms-folder-0').click();
    assert.deepEqual(c.sent.at(-1).slice(0, 3), ['adminPermsAction', 'browse', '/art/']);
    c.context.adminPermsBrowseResult('/art/', '[]');
    assert.match(c.rendered('permsDetail'), /Grant \/art\/ and everything inside it/);
    c.element('perms-grant-rw').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'addFolder', 'anim', '/art/', 'rw']);

    c.rendered('permsDetail');
    c.element('perms-add-type').click();
    c.rendered('permsDetail');
    c.element('perms-chip-1').click();
    c.rendered('permsDetail');
    c.element('perms-grant-read').click();
    assert.deepEqual(c.sent.at(-1), ['adminPermsAction', 'addType', 'anim', '.png', 'read']);

    c.context.adminPermsStatus('anim can now read .png files.');
    assert.equal(c.element('permsStatus').innerRML, 'anim can now read .png files.');
    c.rendered('permsDetail');
    c.element('perms-remove').click();
    assert.deepEqual(c.sent.at(-1).slice(0, 3), ['adminPermsAction', 'remove', 'anim']);
});

test('the command list a console gets matches its level', async () => {
    const w = world({ users: { low: 1, top: 5 } });
    w.core.onAdminRegisterCommand({ name: 'goto', level: 1, usage: '/goto <username>', description: 'Warp to a player', aliases: ['tp'] });
    w.core.onAdminRegisterCommand({ name: 'heal', level: 3, usage: '/heal "username" 20' });
    const names = async who => { const out = await w.act(who, 'list'); w.core.onAdminCommandListRequest(who); await tick(); return JSON.parse(w.sent().at(-1)[2]).map(e => e.name); };
    assert.deepEqual(await names('low'), ['help', 'goto']);
    assert.deepEqual(await names('top'), ['help', 'npc', 'staffblock', 'whitelist', 'level', 'goto', 'heal']);
});

test('typing a slash suggests commands; Tab or a click completes the name', async () => {
    const c = client(3);
    c.context.onKeyPressed('f12');
    await tick();
    assert.deepEqual(c.sent.at(-1), ['adminCommandList']);
    c.context.adminCommandsState(JSON.stringify([
        { name: 'help', usage: '/help', description: 'Show this list', aliases: [] },
        { name: 'goto', usage: '/goto <username>', description: 'Warp yourself to a player', aliases: ['tp', 'warp'] },
        { name: 'heal', usage: '/heal "username" 20', description: "Restore a player's HP", aliases: [] },
    ]));
    const input = c.element('chatInput'), box = c.element('chatSuggest');
    const type = text => { input.value = text; input.fire('change', { params: { value: text } }); return c.rendered('chatSuggest'); };

    assert.equal(type('hello'), '');
    assert.equal(box.style.display, 'none');
    assert.match(type('/'), /\/help[\s\S]*\/goto[\s\S]*\/heal/);
    assert.equal(box.style.display, 'block');
    assert.doesNotMatch(type('/he'), /goto/);
    assert.match(type('/t'), /\/goto &lt;username&gt;/);          // found through its alias

    type('/he');
    assert.equal(input.fire('keydown', { keyIdentifier: 70 }).stopped, true); // Tab stays in the box
    assert.equal(input.value, '/help ');
    assert.deepEqual(input.caret, [6, 6]);

    type('/h');
    c.element('suggest-1').click();
    assert.equal(input.value, '/heal ');
    assert.match(c.rendered('chatSuggest'), /Restore a player/);      // now a usage reminder
    assert.equal(input.fire('keydown', { keyIdentifier: 70 }).stopped, undefined); // nothing left to complete
    assert.equal(input.value, '/heal ');

    type('/nosuch');
    assert.equal(box.style.display, 'none');
    type('/heal "bob" 20');
    input.fire('keydown', { keyIdentifier: 72 });
    assert.deepEqual(c.sent.at(-1), ['adminRunCommand', '/heal "bob" 20']);
    assert.equal(box.style.display, 'none');
});
