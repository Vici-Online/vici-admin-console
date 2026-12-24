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
    assert.deepEqual(parse(':vani ViciDefaults/skeletons/fists.vani idle west'),
        { kind: 'vani', path: 'ViciDefaults/skeletons/fists.vani', words: ['idle', 'west'] });
    assert.deepEqual(parse(':vani fists.vani'), { kind: 'vani', path: 'fists.vani', words: [] });
    assert.deepEqual(parse(':image ViciDefaults/images/a.png'), { kind: 'image', path: 'ViciDefaults/images/a.png' });
    for (const ext of ['jpg', 'jpeg', 'gif']) assert.equal(parse(':image a.' + ext).kind, 'image');
});

test('a malformed :vani or :image is an error', () => {
    for (const said of [':vani', ':vani a.png', ':vani a.vani b c d', ':image a.vani', ':image ../x.png', ':image /x.png', ':image'])
        assert.equal(typeof parse(said).error, 'string', said);
});

const state = { placer: 'ann', placedAt: 1000, textSet: false };
const decide = (s, who, level, said, now) => plain(rules.decideStaffBlockGrab(s, who, level, said, now));

test('text is set once, by the placer, within thirty seconds', () => {
    assert.deepEqual(decide(state, 'ann', 3, 'hi', 5000), { do: 'set', content: { kind: 'text', text: 'hi' } });
    assert.equal(decide(state, 'ANN', 3, 'hi', 30999).do, 'set');
    assert.deepEqual(decide(state, 'ann', 3, '', 5000), { do: 'nothing' });
    assert.deepEqual(decide(state, 'bob', 5, 'hi', 5000), { do: 'nothing' });
    assert.match(decide(state, 'ann', 3, 'hi', 31001).message, /30 seconds/);
    assert.match(decide({ ...state, textSet: true }, 'ann', 3, 'hi', 5000).message, /already/);
});

test('an image or animation can be set and replaced by the placer at any time', () => {
    const late = 9999999;
    assert.equal(decide(state, 'ann', 3, ':image a.png', late).do, 'set');
    assert.equal(decide({ ...state, textSet: true }, 'ann', 3, ':vani a.vani', late).do, 'set');
    assert.deepEqual(decide(state, 'bob', 5, ':image a.png', 5000), { do: 'nothing' });
    assert.equal(decide(state, 'ann', 3, ':vani', 5000).do, 'refuse');
});

test(':delete works for any admin of level 3, at any time', () => {
    assert.deepEqual(decide(state, 'bob', 3, ':delete', 99999), { do: 'delete' });
    assert.deepEqual(decide({ ...state, textSet: true }, 'bob', 4, ':delete', 99999), { do: 'delete' });
    assert.equal(decide(state, 'bob', 2, ':delete', 5000).do, 'refuse');
});

test('a skeleton file is read for its animation and direction names', () => {
    const rig = { animations_arr: [{ name: 'walk' }, { name: 'idle' }], bones_per_direction_map: { west: [], east: [], s: [] } };
    const b64 = Buffer.from(JSON.stringify(rig) + ' \u00e9', 'utf8').toString('base64');
    assert.equal(rules.decodeBase64Text(b64), JSON.stringify(rig) + ' \u00e9');
    assert.deepEqual(plain(rules.readVaniNames(JSON.stringify(rig))), { animations: ['walk', 'idle'], directions: ['west', 'east', 's'] });
    assert.equal(rules.readVaniNames('not json'), null);
});

test('animation and direction are exact names from the file, in either order, with defaults', () => {
    const names = { animations: ['walk', 'idle'], directions: ['west', 'east', 's'] };
    const pick = words => plain(rules.chooseVaniPlayback(names, words));
    assert.deepEqual(pick([]), { animation: 'idle', direction: 's' });
    assert.deepEqual(pick(['walk']), { animation: 'walk', direction: 's' });
    assert.deepEqual(pick(['west']), { animation: 'idle', direction: 'west' });
    assert.deepEqual(pick(['east', 'walk']), { animation: 'walk', direction: 'east' });
    assert.deepEqual(plain(rules.chooseVaniPlayback({ animations: ['spin'], directions: ['up', 'down'] }, [])), { animation: 'spin', direction: 'down' });
    assert.deepEqual(plain(rules.chooseVaniPlayback({ animations: [], directions: ['a'] }, [])), { animation: '', direction: 'a' });
    const bad = pick(['w']).error;
    assert.ok(bad.includes('walk') && bad.includes('idle') && bad.includes('west') && bad.includes('east'), bad);
    assert.equal(typeof pick(['walk', 'idle']).error, 'string');
    assert.equal(typeof pick(['west', 'east']).error, 'string');
});

test('a block is placed ahead of any facing, including diagonals', () => {
    const ahead = d => plain(rules.staffBlockAhead(d));
    assert.deepEqual(ahead('e'), [28, 0]);
    assert.deepEqual(ahead('n'), [0, -28]);
    assert.deepEqual(ahead('sw'), [-20, 20]);
    assert.deepEqual(ahead('ne'), [20, -20]);
    assert.deepEqual(ahead('sideways'), [0, 28]);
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
            : dir === '/art' ? [{ name: 'pic.png', isDirectory: false }, { name: 'rig.vani', isDirectory: false }] : [],
            readFile: file => file === 'art/pic.png' ? Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
                Buffer.from('IHDR'), Buffer.from([0, 0, 0, 48, 0, 0, 0, 20]), Buffer.alloc(8)]).toString('base64') : file === 'art/rig.vani' ? Buffer.from(JSON.stringify({ animations_arr: [{ name: 'spin' }, { name: 'idle' }],
                bones_per_direction_map: { west: [], s: [] } })).toString('base64') : '' },
        Date: { now: () => now },
        getServerPlayer: name => player(name),
        spawnNpc: opts => {
            // The engine removed keepAlive and throws on it.
            if ('keepAlive' in opts) throw new TypeError('spawnNpc: keepAlive was removed; use unwatched: "run"');
            const id = nextId++, played = [];
            const attached = [];
            npcs.set(id, { ...opts, clientR: {}, played, attached, skeletonPath: opts.skeleton,
                skeleton: { direction: '', play: o => played.push(o.animation), addAttachment: (slot, file) => { attached.push(file); return {}; } },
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
    assert.deepEqual([block.map, block.x, block.y, block.unwatched], ['world#0,0', 128, 200, 'run']);
    assert.equal(block.script, '_vpkg/admin-console/staffblock');
    assert.deepEqual(plain(block.serverOnly), { staffBlock: true, placer: 'ann', placedAt: 1000, textSet: false });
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
    assert.match(w.replies.at(-1)[1], /already/);

    await w.say('ann', '/staffblock');
    w.later(30001);
    await w.grab(2, 'ann', 'too late');
    assert.deepEqual(plain(w.npcs.get(2).clientR), {});
    assert.match(w.replies.at(-1)[1], /30 seconds/);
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
    assert.equal(w.npcs.get(2).skeletonPath, '_vpkg/admin-console/staffblock.vani');
});

test(':vani swaps the skeleton, keeps the touch area, and plays the chosen animation and direction', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'ann', ':vani art/rig.vani bogus');
    assert.ok(w.replies.at(-1)[1].includes('spin') && w.replies.at(-1)[1].includes('west'));
    assert.equal(w.npcs.get(1).skeletonPath, '_vpkg/admin-console/staffblock.vani');
    await w.grab(1, 'ann', ':vani art/rig.vani west spin');
    const block = w.npcs.get(1);
    assert.equal(block.skeletonPath, 'art/rig.vani');
    assert.deepEqual(plain(block.played), ['spin']);
    assert.equal(block.skeleton.direction, 'west');
    assert.deepEqual(plain(block.attached), ['_vpkg/admin-console/staffblock_touch.vani']);
});

test('text and a picture live together; the picture can be replaced long after, the text cannot', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'ann', 'notice');
    w.later(600000);
    await w.grab(1, 'ann', ':image pic.png');
    assert.deepEqual(plain(w.npcs.get(1).clientR), { text: 'notice', image: 'art/pic.png', imageW: 48, imageH: 20 });
    await w.grab(1, 'ann', ':vani rig.vani');
    assert.deepEqual(plain(w.npcs.get(1).clientR), { text: 'notice' });
    assert.deepEqual(plain(w.npcs.get(1).played), ['idle']);
    await w.grab(1, 'ann', ':image pic.png');
    assert.equal(w.npcs.get(1).skeletonPath, '_vpkg/admin-console/staffblock.vani');
    assert.equal(w.npcs.get(1).clientR.image, 'art/pic.png');
    await w.grab(1, 'ann', 'changed');
    assert.equal(w.npcs.get(1).clientR.text, 'notice');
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
    w.chat('ann', 'second');
    await w.touch(2, 'ann');
    await w.touch(3, 'ann');
    assert.deepEqual([w.npcs.get(2).clientR.text, plain(w.npcs.get(3).clientR)], ['second', {}]);

    w.chat('ann', 'stale');
    w.later(10001);
    await w.touch(3, 'ann');
    assert.deepEqual(plain(w.npcs.get(3).clientR), {});
});

test(':delete stays armed: each delete renews the ten seconds, until something else is said', async () => {
    const w = world({ ann: 3 });
    for (let i = 0; i < 4; i++) await w.say('ann', '/staffblock');
    w.chat('ann', ':delete');
    w.later(9000);
    await w.touch(1, 'ann');
    w.later(9000);
    await w.touch(2, 'ann');
    assert.deepEqual([w.npcs.has(1), w.npcs.has(2)], [false, false]);
    w.later(10001);
    await w.touch(3, 'ann');
    assert.ok(w.npcs.has(3));
    w.chat('ann', ':delete');
    w.chat('ann', 'never mind');
    await w.touch(4, 'ann');
    assert.ok(w.npcs.has(4));
});

test('the overlay cannot take keyboard focus, so a block appearing does not pull it from a chat bar', () => {
    const rcss = require('node:fs').readFileSync(path.resolve(__dirname, '..', 'assets/_vpkg/admin-console/staffblock.rcss'), 'utf8');
    assert.match(rcss, /body#staffBlock\s*\{[^}]*\bfocus:\s*none;/);
});

test('a PNG reports its pixel size; anything else does not', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'),
        Buffer.from([0, 0, 1, 0x2c, 0, 0, 0, 0x40]), Buffer.alloc(40)]);
    assert.deepEqual(plain(rules.pngSize(png.toString('base64'))), { width: 300, height: 64 });
    assert.equal(rules.pngSize(Buffer.from('GIF89a not a png at all, really').toString('base64')), null);
    assert.equal(rules.pngSize(''), null);
});

test('an image block tells clients the image and its size', async () => {
    const w = world({ ann: 3 });
    await w.say('ann', '/staffblock');
    await w.grab(1, 'ann', ':image pic.png');
    assert.deepEqual(plain(w.npcs.get(1).clientR), { image: 'art/pic.png', imageW: 48, imageH: 20 });
});

// The block's client script draws the image as one still particle that follows the block.
const clientSource = execFileSync(esbuild, [path.resolve(__dirname, '..', 'scripts/npcclient/_vpkg/admin-console/staffblock.ts')], { encoding: 'utf8' });

test('the client shows an image as a still particle, replaces it, renews it and removes it', async () => {
    const spawned = [];
    const element = () => ({ innerRML: '', offsetWidth: 100, offsetHeight: 18, setProperty() {}, setAttribute() {} });
    const text = element();
    const context = vm.createContext({
        console, Map,
        rml: { loadDocument: async () => ({ show() {}, close() {}, getElementById: id => id === 'staffBlockText' ? text : null }) },
        worldToScreen: (x, y) => ({ x, y }), getScreenWidth: () => 800, getScreenHeight: () => 600,
        particles: { spawn: def => { const e = { def, alive: true, kill() { this.alive = false; } }; spawned.push(e); return e; } },
    });
    vm.runInContext(clientSource, context);
    const npc = { npcId: 7, renderX: 100, renderY: 100, clientR: {} };
    context.onLoad(npc);
    await tick();
    context.onUpdate(npc);
    assert.equal(spawned.length, 0);

    npc.clientR = { image: 'art/pic.png', imageW: 48, imageH: 20, text: 'a<b }} [[key]]' };
    context.onUpdate(npc);
    context.onUpdate(npc);
    assert.equal(spawned.length, 1);
    const def = plain(spawned[0].def);
    assert.deepEqual([def.texture, def.size, def.sizeY, def.count, def.alpha, def.alphaEnd, def.follow.npc], ['art/pic.png', 48, 20, 1, 1, 1, 7]);
    assert.equal(text.innerRML, '<span>a&#60;b &#125;&#125; &#91;&#91;key]]</span>');

    spawned[0].alive = false;                 // the particle's life ran out
    context.onUpdate(npc);
    assert.equal(spawned.length, 2);

    npc.clientR = { image: 'art/other.png', imageW: 32, imageH: 32 };
    context.onUpdate(npc);
    assert.deepEqual([spawned[1].alive, spawned.length, spawned[2].def.texture], [false, 3, 'art/other.png']);

    npc.clientR = {};
    context.onUpdate(npc);
    assert.deepEqual([spawned[2].alive, spawned.length], [false, 3]);

    npc.clientR = { image: 'art/pic.png' };
    context.onUpdate(npc);
    assert.deepEqual([spawned[3].def.size, spawned[3].def.sizeY], [32, 32]);
    context.onUnload(npc);
    assert.equal(spawned[3].alive, false);
});

test('/help lists what to say to a staff block under /staffblock, for level 3 and up only', async () => {
    const w = world({ ann: 3, low: 2 });
    await w.say('ann', '/help');
    const lines = w.replies.map(r => r[1]);
    const at = lines.findIndex(line => line.startsWith('/staffblock'));
    assert.ok(at >= 0);
    const under = lines.slice(at + 1, at + 5);
    assert.ok(under.every(line => line.startsWith('- ')), under.join(' | '));
    assert.ok(under.some(line => line.includes(':vani <file> [animation] [direction]')));
    assert.ok(under.some(line => line.includes(':image <file>')));
    assert.ok(under.some(line => line.includes(':delete')));
    w.replies.length = 0;
    await w.say('low', '/help');
    assert.ok(!w.replies.some(r => r[1].includes(':vani')));
});
