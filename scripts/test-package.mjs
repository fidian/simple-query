// Packs the package, installs it in an empty project and uses it from ES
// modules, CommonJS and TypeScript.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'simple-query-'));
const run = (command, args, cwd = dir) =>
    execFileSync(command, args, { cwd, stdio: 'inherit' });
const use = `
const row: { name: string } = { name: 'TEST' };
if (!toPredicate(parse('TES'))(row)) throw new Error('no match');
// @ts-expect-error parse takes a string, so the types really resolved
() => parse(5);
`;
const imports = `{ parse, toPredicate } from '@fidian/simple-query';`;

try {
    run('npm', ['pack', '--pack-destination', dir], root);
    writeFileSync(join(dir, 'package.json'), '{"private":true}');
    execFileSync('sh', ['-c', 'npm install --silent ./*.tgz'], { cwd: dir });

    const plain = use.replace(': { name: string }', '');
    writeFileSync(join(dir, 'a.mjs'), `import ${imports}${plain}`);
    writeFileSync(
        join(dir, 'b.cjs'),
        `const { parse, toPredicate } = require('@fidian/simple-query');${plain}`,
    );
    run('node', ['a.mjs']);
    run('node', ['b.cjs']);

    writeFileSync(join(dir, 'c.mts'), `import ${imports}${use}`);
    writeFileSync(join(dir, 'd.cts'), `import ${imports}${use}`);
    run('node', [
        join(root, 'node_modules/typescript/bin/tsc'),
        ...['--noEmit', '--strict', '--module', 'nodenext', 'c.mts', 'd.cts'],
    ]);
    console.log('The packed package works from ESM, CommonJS and TypeScript.');
} finally {
    rmSync(dir, { recursive: true, force: true });
}
