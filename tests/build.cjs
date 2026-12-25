// Builds one script for the tests. The engine resolves a script's
// `await import(...)`; a bare vm context cannot, so each imported module is
// bundled and put in its place.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Set ESBUILD_PATH to the esbuild executable, or put esbuild on PATH.
const esbuild = process.env.ESBUILD_PATH || 'esbuild';
const root = path.resolve(__dirname, '..');
const fundamentals = [process.env.VICI_FUNDAMENTALS_PATH, path.join(root, 'vici-fundamentals'), path.join(root, '../vici-fundamentals')]
    .find(dir => dir && fs.existsSync(path.join(dir, 'vici-package.json')));
if (!fundamentals) throw Error('Clone https://github.com/Vici-Online/vici-fundamentals beside this repository, or set VICI_FUNDAMENTALS_PATH.');

/** @param specifier Import path as a script writes it, such as `server/_vpkg/admin-console/staffblockrules`. */
const bundle = specifier => {
    const [side, ...rest] = specifier.split('/');
    const file = path.join(rest[1] === 'vici-fundamentals' ? fundamentals : root, 'scripts', side === 'server' ? 'serverside' : side, ...rest);
    return execFileSync(esbuild, ['--bundle', '--format=cjs', '--log-level=error', `--alias:shared=${fundamentals}/scripts/shared`, file + '.ts'], { encoding: 'utf8' });
};

/** @param file Path of a script in this repository. */
module.exports = file => execFileSync(esbuild, [path.join(root, file)], { encoding: 'utf8' })
    .replace(/^(?!\s*\/\/)(.*)await import\("([^"]+)"\)/gm, (_, before, specifier) => before
        + '(() => { var module = { exports: {} }, exports = module.exports;\n' + bundle(specifier) + '\nreturn module.exports; })()');
