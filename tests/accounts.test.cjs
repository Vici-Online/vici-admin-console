// Guests, the first admin and deleted accounts, on the console's own tables in a
// real SQLite.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const vm = require('node:vm');
const source = new vm.Script(require('./core-source.cjs'));

const CONSOLE = '_vpkg/admin-console/adminPlayer';
const TABLES = ['admin_users', 'admin_permissions', 'admin_file_types', 'join_whitelist'];
const settled = async (rounds = 1) => { while (rounds-- > 0) await new Promise(resolve => setImmediate(resolve)); };

// The engine's lists by name, which ignore case.
class Names extends Map {
    get(name) { return super.get(name.toLowerCase()); }
    set(name, value) { return super.set(name.toLowerCase(), value); }
    delete(name) { return super.delete(name.toLowerCase()); }
}

// Give `file` of another game to start the same one again.
async function game({ configured = [], before = () => {}, loaded = true, file = new DatabaseSync(':memory:') } = {}) {
    before(file);
    const db = {
        exec: async sql => { file.exec(sql); },
        run: async (sql, ...params) => ({ changes: Number(file.prepare(sql).run(...params).changes) }),
        query: async (sql, ...params) => file.prepare(sql).all(...params),
    };
    const whitelist = new Names(), folders = new Names(), runtime = new Names(), online = new Names();
    const npcs = new Map(), sent = [];
    const dev = {
        admins: {
            listConfigured: () => configured,
            setRuntime: (name, grant) => { runtime.set(name, grant); },
            clearRuntime: name => { runtime.delete(name); },
        },
        permissions: {
            listUser: name => folders.get(name) || [],
            addEntry: (name, entry) => { folders.set(name, [...(folders.get(name) || []), entry]); },
            removeEntry: (name, { path, mode }) => { folders.set(name, (folders.get(name) || []).filter(entry => entry.path !== path || entry.mode !== mode)); },
            revokeUser: name => { folders.delete(name); },
        },
    };
    const context = vm.createContext({
        db, dev, console: { log() {}, warn() {} }, notifyServer() {},
        access: { whitelist: { add: name => whitelist.set(name, name), remove: name => whitelist.delete(name) } },
        getServerPlayer: name => online.get(name) || null,
        spawnNpc: options => { npcs.set(npcs.size + 1, { clientR: {}, ...options }); },
        getNpc: id => npcs.get(id) || null,
        getNpcs: () => [...npcs.keys()].map(id => ({ id })),
    });
    source.runInContext(context);
    const enter = username => {
        const pl = { username, speed: 180, map: 'town', x: 0, y: 0, scripts: [], addScript: script => pl.scripts.push(script),
            triggerClient: (script, fn, ...args) => sent.push([username, fn, ...args]) };
        online.set(username, pl);
        return pl;
    };
    const login = async username => {
        const pl = enter(username);
        await context.onPlayerLogin(pl);
        return pl.scripts;
    };
    // What the issuer sees: every line, and the people in the Permissions tab.
    const answers = async start => { sent.length = 0; start(); await settled(12); return sent.slice(); };
    const say = async (issuer, text) => (await answers(() => context.onAdminConsoleCommand(issuer, text))).map(line => line[2]).join('\n');
    const act = (issuer, ...args) => answers(() => context.onAdminPermsAction(issuer, ...args));
    const status = async (...args) => (await act(...args)).find(line => line[1] === 'adminPermsStatus')?.[2];
    const people = async issuer => JSON.parse((await act(issuer, 'list')).at(-1)[2]).map(person => person.username);
    const names = (table = 'admin_users') => file.prepare(`SELECT username FROM ${table} ORDER BY username`).all().map(row => row.username);
    // All that is kept, in the tables and in memory.
    const everything = () => JSON.stringify([TABLES.map(table => file.prepare(`SELECT * FROM ${table}`).all()),
        ...[whitelist, folders, runtime, npcs].map(list => [...list]), vm.runInContext('staffBlockSaid', context)]);
    const world = { act, configured, context, db, dev, enter, everything, file, folders, login, names, npcs, people, runtime, say, sent, status, whitelist };
    if (loaded) { context.onLoad(); await settled(12); }
    return world;
}

const admin = async ({ db }, username, level = 5) => {
    await db.run("INSERT INTO admin_users (username, created_by, level) VALUES (?, 'system', ?)", username, level);
};

// While a function waits for the database, the same functions run for others. This
// runs the tasks of `setUp` in every order in which the database can answer what they
// ask of the tables in `on`; what they ask of others is answered at once. `each` looks
// at the game after every answer, `end` at the end.
async function inEveryOrder(setUp, { on = /admin_users/, each = () => {}, end, failing = () => false, options }) {
    let orders = 0;
    for (let choices = []; choices; ++orders) {
        const world = await game(options);
        const waiting = [];
        const { run, query } = world.db;
        const asked = work => (sql, ...params) => new Promise((resolve, reject) => {
            const fails = failing(sql);
            const answer = async () => {
                if (fails) return reject('database is locked');
                try { resolve(await work(sql, ...params)); } catch (error) { reject(error.message); }
            };
            if (on.test(sql)) waiting.push(answer); else answer();
        });
        const tasks = await setUp(world);
        world.db.run = asked(run);
        world.db.query = asked(query);
        const running = Promise.all(tasks.map(task => task()));
        running.catch(() => {});
        await settled(4);
        const ways = [];
        while (waiting.length > 0) {
            if (ways.length >= choices.length) choices.push(0);
            await waiting.splice(choices[ways.push(waiting.length) - 1], 1)[0]();
            await settled(4);
            each(world, `in the order ${choices}`);
        }
        await running;
        Object.assign(world.db, { run, query });
        await end(world, `in the order ${choices}`);
        // The next order: the last choice that has another one takes that.
        let last = ways.length - 1;
        while (last >= 0 && choices[last] + 1 >= ways[last]) --last;
        choices = last < 0 ? null : [...choices.slice(0, last), choices[last] + 1];
    }
    assert.ok(orders > 1, 'nothing has been interleaved');
}

const nobodyInherits = async ({ login, names }, order) => {
    assert.deepEqual(await login('Mallory'), [], order);
    assert.equal(names().includes('Mallory'), false, order);
};

// --- The first admin ---

test('a guest never becomes the first admin, however early they come', async () => {
    const { login, names } = await game();
    // Before they sign in, players in a lobby are only "Player-".
    for (const guest of ['Player-ab12cd', 'Player-1A2B3C', 'Player-']) assert.deepEqual(await login(guest), [], guest);
    assert.deepEqual(names(), []);
    assert.deepEqual(await login('Alice'), [CONSOLE]);
    assert.deepEqual(names(), ['Alice']);
    assert.deepEqual(await login('Bob'), []);
});

test('an account of today whose name only looks like a guest\'s can be the first admin', async () => {
    for (const name of ['Jean-Luc', 'Player-decade12', 'Player-abc']) {
        const { file, login } = await game();
        assert.deepEqual(await login(name), [CONSOLE], name);
        assert.equal(file.prepare('SELECT level FROM admin_users').get().level, 5);
    }
});

test('a guest has no rights by a name that an older server wrote down', async () => {
    const world = await game();
    const { context, login, people, say, sent, status } = world;
    await admin(world, 'Boss');
    await admin(world, 'Player-ab12cd');
    await login('Boss');
    assert.deepEqual(await login('Player-ab12cd'), []);
    assert.match(await say('Player-ab12cd', '/level Mallory 5'), /needs level 5/);
    sent.length = 0;
    context.adminDeliverGameChat('Boss', 'Boss', 'for the staff only');
    await settled(4);
    assert.deepEqual(sent.map(line => line[0]), ['Boss']);
    // The row shows, and it can go.
    assert.deepEqual(await people('Boss'), ['Boss', 'Player-ab12cd']);
    assert.match(await status('Boss', 'remove', 'Player-ab12cd'), /was removed/);
    assert.deepEqual(await people('Boss'), ['Boss']);
});

test('nobody can make a guest an admin', async () => {
    const world = await game();
    await admin(world, 'Boss');
    await world.login('Boss');
    assert.match(await world.say('Boss', '/level Player-ab12cd 3'), /^That is a guest\./);
    assert.match(await world.status('Boss', 'add', 'Player-ab12cd'), /^That is a guest\./);
    assert.deepEqual(world.names(), ['Boss']);
});

for (const players of [['Alice', 'Bob'], ['Alice', 'Bob', 'Carol']]) {
    test(`of ${players.length} who log in to a new game at once, one becomes the admin`, async () => {
        await inEveryOrder(async world => {
            world.scripts = {};
            return players.map(name => async () => { world.scripts[name] = await world.login(name); });
        }, {
            end: ({ names, scripts }, order) => {
                assert.equal(names().length, 1, `${names()} ${order}`);
                for (const name of players) assert.deepEqual(scripts[name], name === names()[0] ? [CONSOLE] : [], order);
            },
        });
    });
}

test('who has left while the login waited does not become the admin', async () => {
    const { context, db, enter, login, names } = await game();
    const { query } = db;
    const pl = enter('Alice');
    db.query = async (...args) => {
        db.query = query;
        pl.speed = -1;  // what a handle reads whose player is not there any more
        return query(...args);
    };
    await context.onPlayerLogin(pl);
    assert.deepEqual(names(), []);
    assert.deepEqual(await login('Bob'), [CONSOLE]);
});

test('an account that is deleted at any moment of the first login leaves nothing', async () => {
    // The server that calls the hook runs queries in the order in which they come.
    for (let left = 0; left < 5; ++left) {
        const { context, db, enter, everything, login, names } = await game();
        const { run, query } = db;
        const queue = [];
        const later = work => (...args) => new Promise(resolve => queue.push(() => resolve(work(...args))));
        Object.assign(db, { run: later(run), query: later(query) });
        const pl = enter('Alice');
        const running = [context.onPlayerLogin(pl)];
        for (let answers = 0; queue.length > 0 || answers <= left; ++answers) {
            if (answers === left) { pl.speed = -1; running.push(context.onPlayerDeleted('id-of-alice', 'Alice')); }
            queue.shift()?.();
            await settled(2);
        }
        await Promise.all(running);
        Object.assign(db, { run, query });
        assert.doesNotMatch(everything(), /alice/i, `left after ${left} answers`);
        // Whoever was the admin, however shortly, has no heir.
        assert.deepEqual(await login('Bob'), names().includes('(nobody)') ? [] : [CONSOLE]);
    }
});

// --- A deleted account ---

// Alice in every place that the console has, in whatever case, and Bob beside her.
async function everywhere(world) {
    const { context, db, dev, enter, whitelist } = world;
    for (const name of ['aLICE', 'Bob']) {
        await admin(world, name);
        await db.run('INSERT INTO admin_permissions (username, permission, granted_by) VALUES (?, ?, ?)', name, 'game:npc', 'ALICE');
        for (const by of ['Alice', 'Bob'])
            await db.run('INSERT INTO admin_file_types (username, extension, mode, granted_by) VALUES (?, ?, ?, ?)', name, by === 'Bob' ? '.vani' : '.png', 'rw', by);
        await db.run('INSERT INTO join_whitelist (username, added_by) VALUES (?, ?)', name, 'alice');
        whitelist.set(name, name);
        dev.permissions.addEntry(name, { path: '/art/', mode: 'rw' });
        await context.adminApplyFileTypes(name);
        enter(name);
        context.onAdminConsoleCommand(name, '/staffblock');
        context.onPlayerChats(name, 'hello');
        await settled(4);
    }
    await db.run("UPDATE admin_users SET created_by = 'Alice'");
}

test('nothing is kept about a deleted account, and all about the others', async () => {
    const world = await game();
    const { context, everything, folders, names, npcs, runtime, whitelist } = world;
    await everywhere(world);
    const count = everything().match(/alice/gi).length;
    assert.ok(count >= 15, `she is in ${count} places`);
    for (let i = 0; i < 2; ++i) {  // the server may call it again
        await context.onPlayerDeleted('id-of-alice', 'Alice');
        assert.doesNotMatch(everything(), /alice/i);
        assert.deepEqual(names(), ['(nobody)', 'Bob']);
        for (const table of TABLES.slice(1)) assert.deepEqual([...new Set(names(table))], ['Bob'], table);
        assert.equal(names('admin_file_types').length, 2);
        for (const list of [folders, runtime, whitelist]) assert.deepEqual([...list.keys()], ['bob']);
        assert.deepEqual([...npcs.values()].map(npc => npc.serverOnly.placer), ['(nobody)', 'Bob']);  // both blocks stay
        assert.equal(vm.runInContext('staffBlockSaid', context).bob.text, 'hello');
    }
});

test('NPCs of the game that are no staff blocks are left alone', async () => {
    const { context, npcs } = await game();
    npcs.set(7, { serverOnly: { placer: 'Alice' }, clientR: {} });
    await context.onPlayerDeleted('id-of-alice', 'Alice');
    assert.equal(npcs.get(7).serverOnly.placer, 'Alice');
});

test('a hook that failed at any point and is called again leaves the same', async () => {
    let clean, failures = 0;
    for (let failAt = -1; ; ++failAt) {
        const world = await game();
        const { context, db, dev } = world;
        await everywhere(world);
        const { run } = db, { revokeUser } = dev.permissions;
        let calls = 0;
        const locked = work => (...args) => { if (calls++ === failAt) throw 'database is locked'; return work(...args); };
        db.run = async (...args) => locked(run)(...args);
        dev.permissions.revokeUser = locked(revokeUser);
        const hook = () => context.onPlayerDeleted('id-of-alice', 'Alice');
        if (failAt >= 0 && failAt < clean?.calls) {
            await assert.rejects(hook, error => error === 'database is locked');  // so the server hears of it
            ++failures;
        }
        await hook();
        const left = world.everything().replace(/"(\w+_at|placedAt|at)":("[^"]*"|\d+)/g, '');  // all but the times
        clean ??= { calls, left };
        assert.equal(left, clean.left, `after a failure at ${failAt}`);
        if (failAt >= clean.calls) break;
    }
    assert.ok(failures >= 6, `${failures} failures`);
});

test('somebody else who deletes an account leaves a new game as it is', async () => {
    const { context, login, names } = await game();
    for (const name of ['Carol', 'Player-ab12cd']) await context.onPlayerDeleted('id', name);
    assert.deepEqual(names(), []);
    assert.deepEqual(await login('Alice'), [CONSOLE]);
});

test('what the server reads back when it starts does not bring a deleted name back', async () => {
    const before = file => file.exec(`
        CREATE TABLE admin_file_types (username TEXT, extension TEXT, mode TEXT, granted_by TEXT, PRIMARY KEY (username, extension));
        CREATE TABLE join_whitelist (username TEXT PRIMARY KEY COLLATE NOCASE, added_by TEXT);
        INSERT INTO admin_file_types VALUES ('Alice', '.vani', 'rw', 'x'), ('Bob', '.vani', 'rw', 'x');
        INSERT INTO join_whitelist VALUES ('Alice', 'x'), ('Bob', 'x');`);
    await inEveryOrder(async ({ context, db }) => {
        for (const name of ['admin_users', 'admin_permissions'])
            await db.exec(`CREATE TABLE ${name} (username TEXT PRIMARY KEY, permission TEXT, created_by TEXT, granted_by TEXT, level INTEGER)`);
        return [async () => context.onLoad(), () => context.onPlayerDeleted('id-of-alice', 'Alice')];
    }, {
        on: /admin_file_types|join_whitelist/,
        options: { before, loaded: false },
        end: ({ everything, runtime, whitelist }, order) => {
            assert.doesNotMatch(everything(), /alice/i, order);
            assert.deepEqual([[...runtime.keys()], [...whitelist.keys()]], [['bob'], ['bob']], order);
        },
    });
});

for (const [what, ...args] of [['addType', '.vani', 'rw'], ['addFolder', '/art/', 'rw'], ['remove']]) {
    test(`an admin who does "${what}" to somebody while they are deleted does not bring them back`, async () => {
        await inEveryOrder(async world => {
            await admin(world, 'Boss');
            await admin(world, 'Alice', 1);
            world.enter('Boss');
            return [
                () => world.context.onPlayerDeleted('id-of-alice', 'Alice'),
                async () => world.context.onAdminPermsAction('Boss', what, 'Alice', ...args),
            ];
        }, {
            on: /admin_(users|file_types) (WHERE username|\()/,
            end: ({ everything }, order) => assert.doesNotMatch(everything(), /alice/i, order),
        });
    });
}

// --- The last admins ---

// The server starts the hooks of all deleted players before it waits for one.
for (const admins of [['Alice', 'Bob'], ['Alice', 'Bob', 'Carol']]) {
    test(`${admins.length} last admins deleted at the same time leave the console to nobody`, async () => {
        await inEveryOrder(async world => {
            for (const name of admins) await admin(world, name);
            return admins.map(name => () => world.context.onPlayerDeleted('id', name));
        }, {
            // Somebody can log in at any moment.
            each: ({ names }, order) => assert.notEqual(names().length, 0, `empty ${order}`),
            end: async (world, order) => {
                assert.deepEqual(world.names(), ['(nobody)'], order);
                await nobodyInherits(world, order);
            },
        });
    });
}

test('who logs in while the last admins are deleted does not inherit the console', async () => {
    await inEveryOrder(async world => {
        await admin(world, 'Alice');
        await admin(world, 'Bob');
        return [
            () => world.context.onPlayerDeleted('id', 'Alice'),
            () => world.context.onPlayerDeleted('id', 'Bob'),
            async () => assert.deepEqual(await world.login('Mallory'), []),
        ];
    }, { end: ({ names }, order) => assert.deepEqual(names(), ['(nobody)'], order) });
});

test('two last admins whose hooks fail anywhere and are called again leave the console to nobody', async () => {
    let failures = 0;
    for (let failAt = 0; failAt < 6; ++failAt) {
        let calls;
        await inEveryOrder(async world => {
            await admin(world, 'Alice');
            await admin(world, 'Bob');
            calls = 0;
            return ['Alice', 'Bob'].map(name => () => world.context.onPlayerDeleted('id', name).catch(() => {
                ++failures;
                return world.context.onPlayerDeleted('id', name);
            }));
        }, {
            failing: sql => /admin_users/.test(sql) && calls++ === failAt,
            each: ({ names }, order) => assert.notEqual(names().length, 0, `empty ${order}`),
            end: async (world, order) => {
                assert.deepEqual(world.names(), ['(nobody)'], order);
                await nobodyInherits(world, order);
            },
        });
    }
    assert.ok(failures > 0);
});

test('an admin who is made meanwhile stays one', async () => {
    await inEveryOrder(async world => {
        await admin(world, 'Alice');
        await admin(world, 'Bob');
        world.enter('Bob');
        return [
            () => world.context.onPlayerDeleted('id', 'Alice'),
            async () => world.context.onAdminPermsAction('Bob', 'level', 'Carol', 5),
        ];
    }, {
        end: async (world, order) => {
            assert.deepEqual(world.names(), ['(nobody)', 'Bob', 'Carol'], order);
            assert.deepEqual(await world.login('Carol'), [CONSOLE], order);
        },
    });
});

test('two admins who remove each other at the same time leave the console to nobody', async () => {
    await inEveryOrder(async world => {
        for (const name of ['Alice', 'Bob']) { await admin(world, name); world.enter(name); }
        return [['Alice', 'Bob'], ['Bob', 'Alice']].map(([issuer, target]) =>
            async () => world.context.onAdminConsoleCommand(issuer, `/level ${target} 0`));
    }, {
        each: ({ names }, order) => assert.notEqual(names().length, 0, `empty ${order}`),
        end: nobodyInherits,
    });
});

test('nobody inherits from the configuration either, when the last name leaves it', async () => {
    const { file, login, people } = await game({ configured: ['Owner'] });
    assert.deepEqual(await login('Bob'), []);
    assert.deepEqual(await login('owner'), [CONSOLE]);
    assert.deepEqual(await people('owner'), ['Owner']);
    await nobodyInherits(await game({ file }));
});

test('at the start, the row and the lists that are read back do not depend on each other', async () => {
    const { file } = await game();
    file.exec("INSERT INTO join_whitelist (username, added_by) VALUES ('Bob', 'x')");
    file.exec("INSERT INTO admin_file_types (username, extension, mode, granted_by) VALUES ('Bob', '.vani', 'rw', 'x')");
    for (const [locked, warning] of [["VALUES ('(nobody)'", /^\[AdminCore\] .*devAdmins.*locked/], ['FROM join_whitelist', /whitelist could not be loaded.*locked/]]) {
        const world = await game({ file, configured: ['Owner'], loaded: false });
        const warnings = [];
        world.context.console.warn = line => warnings.push(line);
        for (const kind of ['run', 'query']) {
            const work = world.db[kind];
            world.db[kind] = async (sql, ...params) => { if (sql.includes(locked)) throw 'database is locked'; return work(sql, ...params); };
        }
        world.context.onLoad();
        await settled(12);
        const rowIsLocked = locked.startsWith('VALUES');
        assert.deepEqual([...world.runtime.keys()], ['bob'], locked);
        assert.deepEqual([...world.whitelist.keys()], rowIsLocked ? ['bob'] : [], locked);
        assert.equal(world.names().includes('(nobody)'), !rowIsLocked, locked);
        assert.equal(warnings.length, 1, String(warnings));
        assert.match(warnings[0], warning);
    }
});

test('who logs in while a server with configured admins starts does not become one', async () => {
    await inEveryOrder(async ({ context, db, login }) => {
        const { exec } = db;
        db.exec = async sql => db.run(sql);  // to be interleaved as well
        return [async () => context.onLoad(), async () => {
            await exec('CREATE TABLE IF NOT EXISTS admin_users (username TEXT PRIMARY KEY, created_by TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 1)');
            assert.deepEqual(await login('Mallory'), []);
        }];
    }, { options: { configured: ['Owner'], loaded: false }, end: ({ names }, order) => assert.deepEqual(names(), ['(nobody)'], order) });
});

test('the row that keeps the console closed shows nowhere, stays, and is nobody', async () => {
    const world = await game();
    const { context, file, login, names, people, say, sent, status } = world;
    for (const name of ['Alice', 'Boss']) await admin(world, name);
    await login('Boss');
    await context.onPlayerDeleted('id-of-alice', 'Alice');
    assert.deepEqual(names(), ['(nobody)', 'Boss']);
    const row = () => file.prepare("SELECT * FROM admin_users WHERE username = '(nobody)'").get();
    const kept = row();

    assert.deepEqual(await people('Boss'), ['Boss']);
    for (const name of ['(nobody)', '(NOBODY)']) {
        for (const command of [`/level ${name} 5`, `/level ${name} 0`, `/whitelist add ${name}`])
            assert.equal(await say('Boss', command), 'That is not a valid username.', command);
        for (const [action, ...args] of [['add'], ['level', 5], ['remove'], ['addFolder', '/art/', 'rw'], ['addType', '.vani', 'rw']])
            assert.equal(await status('Boss', action, name, ...args), 'That is not a valid username.', action);
        // No account can have this name. If one of today's had it, it would have no rights.
        assert.deepEqual(await login(name), []);
        assert.match(await say(name, '/level Mallory 5'), /needs level 5/);
        sent.length = 0;
        context.adminDeliverGameChat('Boss', 'Boss', 'for the staff only');
        await settled(4);
        assert.deepEqual(sent.map(line => line[0]), ['Boss']);
    }
    assert.deepEqual(row(), kept);
    assert.deepEqual(TABLES.slice(1).map(names), [[], [], []]);

    const fresh = await game();
    assert.deepEqual(await fresh.login('(nobody)'), []);
    assert.deepEqual(fresh.names(), []);
});

// --- Two commands on one person ---

// What somebody can open. Whoever is not in the list must not have any of it, or no
// admin would ever see it; and what the server has in memory is what is saved.
function agrees({ db, file, folders, names, runtime }, order) {
    const saved = file.prepare('SELECT extension, mode FROM admin_file_types WHERE username = ? COLLATE NOCASE ORDER BY extension').all('Alice').map(row => ({ ...row }));
    const held = JSON.parse(JSON.stringify(runtime.get('Alice')?.rules || [])).sort((a, b) => a.extension < b.extension ? -1 : 1);
    assert.deepEqual(held, saved, `memory and table differ ${order}`);
    if (!names().some(name => name.toLowerCase() === 'alice'))
        assert.deepEqual([saved, folders.get('Alice') || []], [[], []], `not in the list, but has access ${order}`);
}
const COMMANDS = [['add'], ['level', 3], ['remove'], ['addFolder', '/scripts/', 'rw'], ['removeFolder', '/old/', 'rw'],
    ['addType', '.ts', 'rw'], ['addType', '.vani', 'read'], ['removeType', '.vani']];
const aliceHasFiles = async world => {
    await admin(world, 'Alice', 1);
    await world.act('Boss', 'addFolder', 'Alice', '/old/', 'rw');
    await world.act('Boss', 'addType', 'Alice', '.vani', 'rw');
};

for (const there of [true, false]) {
    test(`any two commands at the same time agree in the end, on somebody who is ${there ? '' : 'not '}an admin`, async () => {
        for (const [i, first] of COMMANDS.entries()) for (const second of COMMANDS.slice(i)) {
            await inEveryOrder(async world => {
                for (const name of ['Boss', 'Vice']) { await admin(world, name); world.enter(name); }
                if (there) await aliceHasFiles(world);
                return [['Boss', first], ['Vice', second]].map(([issuer, [what, ...args]]) =>
                    async () => world.context.onAdminPermsAction(issuer, what, 'Alice', ...args));
            }, {
                on: /^(?!SELECT level).* admin_(users|file_types) (WHERE username|\()/s,
                end: (world, order) => agrees(world, `after ${first} and ${second} ${order}`),
            });
        }
    });
}

test('a removal that fails anywhere leaves nobody with access who is not in the list', async () => {
    let failures = 0;
    for (let failAt = 0; ; ++failAt) {
        const world = await game();
        await admin(world, 'Boss');
        await world.login('Boss');
        await aliceHasFiles(world);
        const { run } = world.db, { revokeUser } = world.dev.permissions;
        let calls = 0;
        const locked = work => (...args) => { if (calls++ === failAt) throw Error('database is locked'); return work(...args); };
        world.db.run = async (...args) => locked(run)(...args);
        world.dev.permissions.revokeUser = locked(revokeUser);
        const said = await world.status('Boss', 'remove', 'Alice');
        if (calls <= failAt) break;
        ++failures;
        assert.match(said, /did not work: database is locked/);
        const listed = (await world.people('Boss')).includes('Alice');
        assert.ok(listed || !/alice/i.test(world.everything()), `not in the list, but has access after a failure at ${failAt}`);
        assert.match(await world.status('Boss', 'remove', 'Alice'), /was removed/);
        assert.doesNotMatch(world.everything(), /alice/i);
    }
    assert.ok(failures >= 4, `${failures} failures`);
});
