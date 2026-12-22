import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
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

test('a reader that had enough (`| head`) is no failure; an answer that can\'t be written is one, said in words', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'oxidian-reader-'));
	try {
		const file = join(dir, 'oxidian.mjs');
		await Bun.write(file, (await buildProgram()).code);
		for (const exe of [process.execPath, ...(Bun.which('node') ? ['node'] : [])]) {
			const ran = async (args: string[], stdout: 'pipe' | number) => {
				const child = spawn(exe, [file, ...args], { stdio: ['ignore', stdout, 'pipe'], windowsHide: true });
				// Gone before the program has said a word.
				child.stdout?.destroy();
				let said = '';
				child.stderr!.on('data', (d) => (said += d));
				const code = await new Promise((resolve) => child.on('close', resolve));
				return { code, said };
			};
			expect(await ran(['help'], 'pipe')).toEqual({ code: 0, said: '' });
			expect(await ran(['nonsense', '--json'], 'pipe')).toEqual({ code: 2, said: '' });
			if (process.platform !== 'linux') continue;
			const full = await open('/dev/full', 'w');
			for (const args of [['help'], ['help', '--json']]) {
				const { code, said } = await ran(args, full.fd);
				expect([code, said]).toEqual([9, expect.stringMatching(/^oxidian: This machine's disk is full\.\n[^\n]+\n$/)]);
			}
			await full.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 120_000);
