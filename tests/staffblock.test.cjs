const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const esbuild = process.env.ESBUILD_PATH || 'esbuild';
const source = execFileSync(esbuild, ['--format=cjs',
    path.resolve(__dirname, '..', 'scripts/serverside/_vpkg/admin-console/staffblockrules.ts')], { encoding: 'utf8' });
const mod = { exports: {} };
vm.runInNewContext(source, { module: mod, exports: mod.exports });
const rules = mod.exports;
// Objects made inside the vm have another realm's prototypes; compare their plain shape.
const plain = value => JSON.parse(JSON.stringify(value));
const parse = said => plain(rules.parseStaffBlockContent(said));

test('plain speech becomes text, capped at 120 characters', () => {
    assert.deepEqual(parse('hello there'), { kind: 'text', text: 'hello there' });
    assert.equal(parse('x'.repeat(200)).text.length, 120);
    assert.deepEqual(parse(':bogus x'), { kind: 'text', text: ':bogus x' });
});

test(':delete, :vani and :image are recognised', () => {
    assert.deepEqual(parse(':delete'), { kind: 'delete' });
    assert.deepEqual(parse(':vani ViciDefaults/skeletons/fists.vani idle'),
        { kind: 'vani', path: 'ViciDefaults/skeletons/fists.vani', animation: 'idle' });
    assert.deepEqual(parse(':vani fists.vani'), { kind: 'vani', path: 'fists.vani', animation: '' });
    assert.deepEqual(parse(':image ViciDefaults/images/a.png'), { kind: 'image', path: 'ViciDefaults/images/a.png' });
    for (const ext of ['jpg', 'jpeg', 'gif']) assert.equal(parse(':image a.' + ext).kind, 'image');
});

test('a malformed :vani or :image is an error', () => {
    for (const said of [':vani', ':vani a.png', ':image a.vani', ':image ../x.png', ':image /x.png', ':image'])
        assert.equal(typeof parse(said).error, 'string', said);
});

const state = { placer: 'ann', placedAt: 1000, locked: false };
const decide = (s, who, level, said, now) => plain(rules.decideStaffBlockGrab(s, who, level, said, now));

test('only the placer sets a block, within ten seconds, once', () => {
    assert.deepEqual(decide(state, 'ann', 3, 'hi', 5000), { do: 'set', content: { kind: 'text', text: 'hi' } });
    assert.deepEqual(decide(state, 'ANN', 3, 'hi', 5000).do, 'set');
    assert.deepEqual(decide(state, 'ann', 3, '', 5000), { do: 'nothing' });
    assert.deepEqual(decide(state, 'bob', 5, 'hi', 5000), { do: 'nothing' });
    assert.deepEqual(decide(state, 'ann', 3, 'hi', 11001), { do: 'nothing' });
    assert.deepEqual(decide({ ...state, locked: true }, 'ann', 3, 'hi', 5000), { do: 'nothing' });
    assert.equal(decide(state, 'ann', 3, ':vani', 5000).do, 'refuse');
});

test(':delete works for any admin of level 3, at any time', () => {
    assert.deepEqual(decide(state, 'bob', 3, ':delete', 99999), { do: 'delete' });
    assert.deepEqual(decide({ ...state, locked: true }, 'bob', 4, ':delete', 99999), { do: 'delete' });
    assert.equal(decide(state, 'bob', 2, ':delete', 5000).do, 'refuse');
});

test('a file is found by full path or by name', () => {
    const tree = { '': ['a/', 'b/'], a: ['x.png', 'y.vani', 'deep/'], 'a/deep': ['z.png'], b: ['x.png'] };
    const listDir = dir => (tree[dir.replace(/^\/|\/$/g, '')] || []).map(name =>
        ({ name: name.replace('/', ''), isDirectory: name.endsWith('/') }));
    const resolve = wanted => plain(rules.resolveStaffBlockFile(wanted, listDir));
    assert.deepEqual(resolve('a/y.vani'), { path: 'a/y.vani' });
    assert.deepEqual(resolve('y.vani'), { path: 'a/y.vani' });
    assert.deepEqual(resolve('z.png'), { path: 'a/deep/z.png' });
    assert.equal(resolve('q.png').error, 'That file could not be found.');
    assert.equal(resolve('a/q.png').error, 'That file could not be found.');
    const many = resolve('x.png').error;
    assert.ok(many.includes('a/x.png') && many.includes('b/x.png'), many);
});

// The root script's side: /staffblock and what a grab does to a real block.
const coreSource = require('./core-source.cjs');
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

function world(levels) {
    const npcs = new Map(), replies = [];
    let nextId = 1, now = 1000, loads = true;
    const db = {
        exec: async () => {}, run: async () => {},
        query: async (sql, name) => sql.includes('pragma_table_info') ? [{ name: 'level' }]
            : sql.startsWith('SELECT level FROM admin_users') ? (levels[name] ? [{ level: levels[name] }] : []) : [],
    };
    const player = name => ({
        username: name, map: 'world#0,0', x: 100, y: 200, skeleton: { direction: 'e' },
        triggerClient: (script, fn, text) => replies.push([name, text]),
    });
    const context = vm.createContext({
        console: { log() {}, warn() {} }, db, notifyServer() {},
        dev: { admins: { listConfigured: () => [] }, permissions: { listUser: () => [], listAll: () => [] } },
        fs: { listDir: dir => dir === '/' ? [{ name: 'art', isDirectory: true }]
            : dir === '/art' ? [{ name: 'pic.png', isDirectory: false }, { name: 'rig.vani', isDirectory: false }] : [] },
        Date: { now: () => now },
        getServerPlayer: name => player(name),
        spawnNpc: opts => {
            const id = nextId++, played = [];
            npcs.set(id, { ...opts, clientR: {}, played, skeletonPath: opts.skeleton,
                skeleton: { play: o => played.push(o.animation) },
                setSkeleton(file) { if (loads) this.skeletonPath = file; return loads; } });
            return id;
        },
        getNpc: id => npcs.get(id), despawnNpc: id => npcs.delete(id),
    });
    vm.runInContext(coreSource, context);
    return {
        npcs, replies,
        say: async (who, text) => { context.onAdminConsoleCommand(who, text); await tick(); },
        // Say it in game chat, then grab: the root script remembers the line itself.
        grab: async (id, who, said) => { if (said) context.onPlayerChats(who, said); context.onStaffBlockGrab(id, who); await tick(); },
        chat: (who, said) => context.onPlayerChats(who, said), touch: async (id, who) => { context.onStaffBlockGrab(id, who); await tick(); },
        later: ms => { now += ms; }, failLoads: () => { loads = false; },
    };
}

test('/staffblock places a block in front of a level 3 admin and refuses a level 2', async () => {
    const w = world({ ann: 3, low: 2 });
    await w.say('low', '/staffblock');
    assert.equal(w.npcs.size, 0);
    assert.match(w.replies.at(-1)[1], /needs level 3/);
    await w.say('ann', '/staffblock');
    const block = w.npcs.get(1);
    assert.deepEqual([block.map, block.x, block.y, block.keepAlive], ['world#0,0', 128, 200, true]);
    assert.equal(block.script, '_vpkg/admin-console/staffblock');
    assert.deepEqual(plain(block.serverOnly), { staffBlock: true, placer: 'ann', placedAt: 1000, locked: false });
});

test('the placer sets text once; others and late grabs change nothing', async () => {
    const w = world({ ann: 3, bob: 5 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'bob', 'mine now');
    await w.grab(1, 'ann', '');
    assert.deepEqual(plain(w.npcs.get(1).clientR), {});
    await w.grab(1, 'ann', '<b>hi</b>');
    assert.equal(w.npcs.get(1).clientR.text, '<b>hi</b>');
    await w.grab(1, 'ann', 'again');
    assert.equal(w.npcs.get(1).clientR.text, '<b>hi</b>');

    await w.say('ann', '/staffblock');
    w.later(10001);
    await w.grab(2, 'ann', 'too late');
    assert.deepEqual(plain(w.npcs.get(2).clientR), {});
});

test(':image and :vani find the file by name; a bad one is refused and can be retried', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'ann', ':image nope.png');
    assert.equal(w.replies.at(-1)[1], 'That file could not be found.');
    await w.grab(1, 'ann', ':image pic.png');
    assert.equal(w.npcs.get(1).clientR.image, 'art/pic.png');

    await w.say('ann', '/staffblock');
    w.failLoads();
    await w.grab(2, 'ann', ':vani rig.vani spin');
    assert.equal(w.replies.at(-1)[1], 'That file could not be loaded.');
    assert.equal(w.npcs.get(2).serverOnly.locked, false);
});

test(':vani swaps the skeleton and plays the named animation', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'ann', ':vani art/rig.vani spin');
    assert.equal(w.npcs.get(1).skeletonPath, 'art/rig.vani');
    assert.deepEqual(plain(w.npcs.get(1).played), ['spin']);
    assert.equal(w.npcs.get(1).serverOnly.locked, true);
});

test(':delete removes a block for level 3; a grab on a missing or foreign NPC is ignored', async () => {
    const w = world({ ann: 3, bob: 3, low: 2 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'low', ':delete');
    assert.equal(w.npcs.size, 1);
    await w.grab(1, 'bob', ':delete');
    assert.equal(w.npcs.size, 0);
    await w.grab(1, 'bob', ':delete');
    w.npcs.set(9, { serverOnly: {}, clientR: {} });
    await w.grab(9, 'ann', 'hello');
    assert.deepEqual(plain(w.npcs.get(9).clientR), {});
});

test('what was said is remembered for ten seconds and used once', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    w.chat('ann', 'first');
    w.later(9000);
    await w.touch(1, 'ann');
    assert.equal(w.npcs.get(1).clientR.text, 'first');

    await w.say('ann', '/staffblock');
    await w.say('ann', '/staffblock');
    w.chat('ann', ':delete');
    await w.touch(2, 'ann');
    await w.touch(3, 'ann');
    assert.deepEqual([w.npcs.has(2), w.npcs.has(3)], [false, true]);

    w.chat('ann', 'stale');
    w.later(10001);
    await w.touch(3, 'ann');
    assert.deepEqual(plain(w.npcs.get(3).clientR), {});
});
