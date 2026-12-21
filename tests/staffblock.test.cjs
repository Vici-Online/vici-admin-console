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
