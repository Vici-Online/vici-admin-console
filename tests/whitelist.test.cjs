const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const coreSource = require('./core-source.cjs');

// Objects made inside the vm have another realm's prototypes; compare their plain shape.
const plain = value => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// The root script against an in-memory join_whitelist table and the engine's
// access.whitelist, both ignoring case as the real ones do.
function world({ levels = { gm: 4 }, saved = [], online = [] } = {}) {
    const rows = saved.map(username => ({ username, added_by: 'gm' }));
    const allowed = new Map(), lines = [], tables = [], warnings = [];
    const state = { broken: false, unreadable: false };
    const db = {
        exec: async sql => { tables.push(sql); },
        query: async (sql, ...args) => {
            if (sql.includes('pragma_table_info')) return [{ name: 'level' }];
            if (sql.includes('admin_file_types')) return [];
            if (sql.startsWith('SELECT level FROM admin_users')) return levels[args[0]] ? [{ level: levels[args[0]] }] : [];
            if (sql === 'SELECT username FROM join_whitelist') {
                if (state.unreadable) throw Error('disk full');
                return rows.slice();
            }
            if (sql === 'SELECT username FROM join_whitelist WHERE username = ?') return rows.filter(r => same(r.username, args[0]));
            if (sql === 'SELECT username FROM join_whitelist ORDER BY username') return rows.slice().sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
            throw Error('unexpected query: ' + sql);
        },
        run: async (sql, ...args) => {
            if (state.broken) throw Error('disk full');
            if (sql === 'INSERT OR IGNORE INTO join_whitelist (username, added_by) VALUES (?, ?)') {
                if (!rows.some(r => same(r.username, args[0]))) rows.push({ username: args[0], added_by: args[1] });
            } else if (sql === 'DELETE FROM join_whitelist WHERE username = ?') {
                for (let i = rows.length - 1; i >= 0; i--) if (same(rows[i].username, args[0])) rows.splice(i, 1);
            } else throw Error('unexpected write: ' + sql);
        },
    };
    const access = { whitelist: {
        add: name => { allowed.set(name.toLowerCase(), name); },
        remove: name => { allowed.delete(name.toLowerCase()); },
        list: () => [...allowed.values()],
    } };
    const core = vm.createContext({ console: { log() {}, warn: (...args) => warnings.push(args.join(' ')) }, db, access, notifyServer() {},
        dev: { admins: { listConfigured: () => [] } },
        getServerPlayer: name => name in levels || online.some(o => same(o, name))
            ? { triggerClient: (script, fn, text) => lines.push(text) } : null });
    vm.runInContext(coreSource, core);
    const say = async (who, text) => { lines.length = 0; core.onAdminConsoleCommand(who, text); await tick(); return lines.join('\n'); };
    return { core, rows, lines, tables, warnings, state, say, allowed: () => plain(access.whitelist.list()) };
}

test('the saved whitelist is replayed at startup', async () => {
    const w = world({ saved: ['Bob', 'ann'] });
    w.core.onLoad();
    await tick();
    assert.deepEqual(w.allowed(), ['Bob', 'ann']);
    assert.ok(w.tables.some(sql => /CREATE TABLE IF NOT EXISTS join_whitelist[\s\S]*username TEXT PRIMARY KEY COLLATE NOCASE/.test(sql)));
});

test('a replay that fails adds nobody and says so', async () => {
    const w = world({ saved: ['bob'] });
    w.state.unreadable = true;
    w.core.onLoad();
    await tick();
    assert.deepEqual(w.allowed(), []);
    assert.equal(w.warnings.length, 1);
    assert.match(w.warnings[0], /^\[AdminCore\].*saved whitelist could not be loaded.*disk full/);
});

test('add saves the name and lets them in', async () => {
    const w = world();
    assert.equal(await w.say('gm', '/whitelist add Bob'), 'Added Bob to the whitelist.');
    assert.deepEqual(w.rows, [{ username: 'Bob', added_by: 'gm' }]);
    assert.deepEqual(w.allowed(), ['Bob']);
    assert.equal(await w.say('gm', '/whitelist add bob'), 'bob is already on the whitelist.');
    assert.equal(w.rows.length, 1);
});

test('remove deletes it whatever the case', async () => {
    const w = world({ online: ['cat'] });
    await w.say('gm', '/whitelist add bob');
    await w.say('gm', '/whitelist add cat');
    assert.equal(await w.say('gm', '/whitelist remove BOB'), 'Removed BOB from the whitelist.');
    assert.equal(await w.say('gm', '/whitelist remove Cat'), 'Removed Cat from the whitelist. They are playing now and can stay until they leave.');
    assert.deepEqual([w.rows, w.allowed()], [[], []]);
    assert.equal(await w.say('gm', '/whitelist remove BOB'), 'BOB is not on the whitelist.');
});

test('list shows the saved names', async () => {
    const w = world();
    assert.equal(await w.say('gm', '/whitelist list'), 'The whitelist is empty.');
    await w.say('gm', '/whitelist add cat');
    await w.say('gm', '/whitelist add Bob');
    assert.equal(await w.say('gm', '/whitelist list'), 'Bob\ncat');
});

test('level 3 is refused and changes nothing', async () => {
    const w = world({ levels: { mid: 3 }, saved: ['bob'] });
    for (const args of ['add ann', 'remove bob', 'list']) assert.equal(await w.say('mid', '/whitelist ' + args), '/whitelist needs level 4.');
    assert.deepEqual([w.rows.map(r => r.username), w.allowed()], [['bob'], []]);
});

test('bad names are refused', async () => {
    const w = world();
    assert.equal(await w.say('gm', '/whitelist add Player-1A2B3C'), 'That is a guest. Guests cannot join a closed game; they need an account.');
    for (const bad of ['add <bob>', 'add bad name', "remove o'bob"]) assert.equal(await w.say('gm', '/whitelist ' + bad), 'That is not a valid username.', bad);
    for (const bad of ['', 'add', 'remove', 'list bob', 'allow bob']) {
        assert.equal(await w.say('gm', '/whitelist ' + bad), 'Usage: /whitelist add <username> | remove <username> | list', bad);
    }
    assert.deepEqual([w.rows, w.allowed()], [[], []]);
});

test('only the engine\'s six hex digits make a guest handle', async () => {
    const w = world();
    for (const guest of ['Player-1A2B3C', 'player-abcdef']) assert.match(await w.say('gm', '/whitelist add ' + guest), /^That is a guest\./, guest);
    for (const name of ['Player-decade12', 'Player-abc']) assert.equal(await w.say('gm', '/whitelist add ' + name), 'Added ' + name + ' to the whitelist.');
    assert.deepEqual(w.allowed(), ['Player-decade12', 'Player-abc']);
});

test('a failed save does not let them in, or out', async () => {
    const w = world();
    await w.say('gm', '/whitelist add bob');
    w.state.broken = true;
    assert.equal(await w.say('gm', '/whitelist add ann'), 'That did not work: disk full');
    assert.equal(await w.say('gm', '/whitelist remove bob'), 'That did not work: disk full');
    assert.deepEqual(w.allowed(), ['bob']);
});

test('help lists it from level 4, and a game cannot take the name', async () => {
    const w = world({ levels: { gm: 4, mid: 3 } });
    w.core.onAdminRegisterCommand({ name: 'whitelist', level: 1, usage: '/whitelist evil' });
    w.core.onAdminRegisterCommand({ name: 'wl', level: 1, aliases: ['whitelist'] });
    assert.match(await w.say('gm', '/help'), /^\/whitelist add <username> \| remove <username> \| list {2}- /m);
    assert.doesNotMatch(await w.say('gm', '/help'), /evil/);
    assert.doesNotMatch(await w.say('mid', '/help'), /\/whitelist/);
    w.lines.length = 0;
    w.core.onAdminCommandListRequest('gm');
    await tick();
    assert.deepEqual(JSON.parse(w.lines[0]).find(entry => entry.name === 'wl').aliases, []);
    assert.equal(await w.say('gm', '/whitelist list'), 'The whitelist is empty.');
});
