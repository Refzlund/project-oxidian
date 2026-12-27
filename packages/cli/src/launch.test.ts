import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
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

test.skipIf(process.platform !== 'linux')('one that ended counts as ended though its parent never asks after it, as in a container whose first process reaps nothing', async () => {
	// (It ends after the shell has become the other program: a shell collects those that ended before.)
	const parent = spawn('sh', ['-c', 'sleep 0.2 & echo $!; exec sleep 30'], { stdio: ['ignore', 'pipe', 'ignore'] });
	try {
		const pid = Number.parseInt(await new Promise<string>((resolve) => parent.stdout.once('data', (d) => resolve(String(d)))), 10);
		for (let i = 0; i < 100 && processExists(pid); i++) await Bun.sleep(20);
		// Its number is still taken, which a signal alone goes by.
		expect(process.kill(pid, 0)).toBe(true);
		expect(processExists(pid)).toBe(false);
		expect(processExists(parent.pid!)).toBe(true);
	} finally {
		parent.kill('SIGKILL');
	}
}, 20_000);
