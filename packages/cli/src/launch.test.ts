import { expect, test } from 'bun:test';
import { launch, processExists, windowsArgument } from './launch';

test('an argument reads back as it was on Windows, whatever is in it', async () => {
	const args = ['C:\\Program Files\\x.mjs', 'a"b', 'ends\\', 'b\\"c', '', 'plain'];
	expect(args.map(windowsArgument)).toEqual(['"C:\\Program Files\\x.mjs"', '"a\\"b"', '"ends\\\\"', '"b\\\\\\"c"', '""', '"plain"']);
});

test('a process started apart is known to run, and to have ended', async () => {
	const started = await launch({ exe: process.execPath, args: ['-e', 'setTimeout(() => {}, 1500)'], cwd: process.cwd(), env: process.env });
	expect(started.ended()).toBeNull();
	for (let i = 0; i < 200 && started.ended() === null; i++) await Bun.sleep(50);
	expect(started.ended()).toContain('it stopped');
	expect(processExists(process.pid)).toBe(true);
}, 20_000);
