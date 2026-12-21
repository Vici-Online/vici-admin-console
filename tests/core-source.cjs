// Builds adminCore.ts for the tests. The engine resolves the script's
// `await import(...)` of the staff block rules; a bare vm context cannot, so
// the rules are built alongside and inlined in its place.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const esbuild = process.env.ESBUILD_PATH || 'esbuild';
const dir = path.resolve(__dirname, '../scripts/serverside/_vpkg/admin-console');
const build = (file, ...flags) => execFileSync(esbuild, [...flags, path.join(dir, file)], { encoding: 'utf8' });
const rules = build('staffblockrules.ts', '--format=cjs');
const importText = 'await import("server/_vpkg/admin-console/staffblockrules")';
const core = build('adminCore.ts');
if (!core.includes(importText)) throw Error('adminCore.ts no longer imports the staff block rules the way the tests expect');

module.exports = 'var __staffBlockRules = (() => { var module = { exports: {} }, exports = module.exports;\n'
    + rules + '\nreturn module.exports; })();\n' + core.replace(importText, '__staffBlockRules');
