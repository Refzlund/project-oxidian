import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProgram } from './build';
import { licenceTexts } from './licences';

test('the program starts with the licence texts of the packages in it, and still runs', async () => {
	const { code } = await buildProgram();
	const [top, comment] = [code.slice(0, code.indexOf('\n')), code.slice(code.indexOf('/*!'), code.indexOf('*/'))];
	expect(top).toBe('#!/usr/bin/env node');
	expect(code.indexOf('/*!')).toBe(top.length + 1);
	for (const name of ['lib0', 'valibot', 'y-protocols', 'yaml', 'yjs']) expect(comment).toMatch(new RegExp(`^${name} \\d+\\.\\d+`, 'm'));
	expect(comment).toContain('Permission is hereby granted');
	// The same build gives the same text: its hash is what a server names it by.
	expect((await buildProgram()).code).toBe(code);
}, 60_000);

test('a package without a licence text is not built in unseen', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'oxidian-licences-'));
	try {
		const at = join(dir, 'node_modules', '@some', 'one');
		await mkdir(at, { recursive: true });
		await Bun.write(join(at, 'package.json'), '{"name":"@some/one","version":"1.2.3"}');
		const file = join(at, 'dist', 'index.js');
		await expect(licenceTexts([file])).rejects.toThrow('@some/one 1.2.3 has no licence text');
		await Bun.write(join(at, 'LICENCE.txt'), 'Use it. */ alert(1)\r\n');
		expect(await licenceTexts([file, join(at, 'other.js'), 'src/own.ts'])).toBe('/*!\nThis file holds these packages:\n\n@some/one 1.2.3\n\nUse it. * / alert(1)\n*/\n');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
