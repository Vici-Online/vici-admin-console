const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const source = execFileSync(process.env.ESBUILD_PATH || 'esbuild', [
    path.resolve(__dirname, '..', 'scripts/clientside/_vpkg/admin-console/adminPlayer.ts')], { encoding: 'utf8' });

/** Run the client script against a minimal page. `device` is undefined for a client without the touch API. */
async function client(device) {
    const mouse = { x: 0, y: 0, down: false };
    const loadedDocs = [];
    const element = (box = {}) => ({
        offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0, ...box, listeners: {}, style: {},
        addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
        fire(type, x, y) { for (const fn of this.listeners[type] ?? []) fn({ type, mouseX: x, mouseY: y }); },
        setProperty(name, value) { this.style[name] = value; },
        setAttribute() {}, getAttribute: () => '', removeAttribute() {}, focus() {}, blur() {},
    });
    const document = file => {
        const parts = file.endsWith('touch.rml')
            ? { adminTouch: element({ offsetLeft: 16, offsetTop: 216, offsetWidth: 58, offsetHeight: 48 }) }
            : { adminWindow: element({ offsetLeft: 100, offsetTop: 50, offsetWidth: 400, offsetHeight: 300 }) };
        return { file, parts, className: '', shown: false, show() { this.shown = true; }, hide() { this.shown = false; }, close() { this.shown = false; },
            getElementById: id => parts[id] ??= element() };
    };
    const context = {
        console: { log() {}, warn() {} }, triggerServer() {}, escapeRml: text => text,
        getScreenWidth: () => 800, getScreenHeight: () => 600, isKeyDown: () => false,
        getMouseX: () => mouse.x, getMouseY: () => mouse.y, isMouseButtonDown: () => mouse.down,
        rml: { loadDocument: async file => { const doc = document(file); loadedDocs.push(doc); return doc; }, releaseFocus() {} },
    };
    if (device) context.getDeviceType = () => device;
    vm.createContext(context);
    vm.runInContext(source, context);
    context.onLoad();
    context.adminInit(5);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    await settle();
    return { context, mouse, settle, doc: name => loadedDocs.find(doc => doc.file.endsWith(name)) };
}

/** Open the console and use up the deferred centring. */
async function opened(device) {
    const page = await client(device);
    page.context.onKeyPressed('f12');
    await page.settle();
    page.context.onUpdate();
    const shell = page.doc('shell.rml');
    return { ...page, shell, win: shell.parts.adminWindow, title: shell.getElementById('adminDragHandle'), grip: shell.getElementById('resizeHandle') };
}

test('only phones and tablets get the Admin button', async () => {
    for (const device of ['phone', 'tablet']) assert.ok((await client(device)).doc('touch.rml'), device);
    for (const device of ['desktop', undefined]) assert.equal((await client(device)).doc('touch.rml'), undefined);
});

test('a finger on the Admin button opens the console, one beside it does not', async () => {
    const page = await client('phone');
    page.context.onTouchStart({ id: 0, x: 90, y: 240 });
    assert.equal(page.doc('shell.rml'), undefined);
    page.context.onTouchStart({ id: 0, x: 40, y: 240 });
    await page.settle();
    assert.equal(page.doc('shell.rml').className, 'touch');
    assert.equal(page.doc('touch.rml').shown, false);
    page.context.closeConsole();
    assert.equal(page.doc('touch.rml').shown, true);
});

test('a finger drags the window by its title and lets go', async () => {
    const { context, win, title } = await opened('phone');
    title.fire('mousedown', 200, 60);
    title.fire('drag', 230, 100);
    context.onUpdate();
    assert.deepEqual([win.style.left, win.style.top], ['130dp', '90dp']);
    title.fire('dragend', 230, 100);
    title.fire('drag', 300, 300);
    context.onUpdate();
    assert.deepEqual([win.style.left, win.style.top], ['130dp', '90dp']);
});

test('a finger resizes the window from its corner', async () => {
    const { context, win, grip } = await opened('phone');
    grip.fire('mousedown', 500, 350);
    grip.fire('drag', 450, 330);
    context.onUpdate();
    assert.deepEqual([win.style.width, win.style.height], ['350dp', '280dp']);
});

test('the mouse still drags by polling, and stops when its button is up', async () => {
    const { context, mouse, win, title } = await opened('desktop');
    Object.assign(mouse, { x: 200, y: 60, down: true });
    title.fire('mousedown', 200, 60);
    Object.assign(mouse, { x: 260, y: 80 });
    context.onUpdate();
    assert.deepEqual([win.style.left, win.style.top], ['160dp', '70dp']);
    mouse.down = false;
    context.onUpdate();
    Object.assign(mouse, { x: 500, y: 500 });
    context.onUpdate();
    assert.deepEqual([win.style.left, win.style.top], ['160dp', '70dp']);
});

// RmlUi drops the whole innerRML string when it holds an unpaired {{ or }}, so one
// message would blank the entire chat history.
test('admin chat shows braces and brackets as typed', async () => {
    const { context, shell } = await opened('desktop');
    context.adminChatReceive('ann', 'oops }} {{ [[key]] <b> &');
    assert.ok(shell.getElementById('chatMessages').innerRML.includes(
        '<span class="admin-chat-text">oops &#125;&#125; &#123;&#123; &#91;&#91;key]] &lt;b&gt; &amp;</span>'));
});
