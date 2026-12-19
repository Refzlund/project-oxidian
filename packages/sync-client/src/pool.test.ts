import { expect, test } from 'bun:test';
import { KeyedPool } from './pool';

/** A task that stays running until the test lets it finish, recording when it started and ended. */
function gate(log: string[], name: string) {
	let open = () => {};
	const done = new Promise<void>((resolve) => (open = resolve));
	return {
		task: async () => {
			log.push(`start ${name}`);
			await done;
			log.push(`end ${name}`);
		},
		finish: async () => {
			open();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('never more than its size at once', async () => {
	const pool = new KeyedPool(4, Infinity);
	let now = 0;
	let most = 0;
	await Promise.all(
		Array.from({ length: 40 }, (_, i) =>
			pool.run([`f${i}`], 0, async () => {
				most = Math.max(most, ++now);
				await new Promise((resolve) => setTimeout(resolve, 1 + (i % 3)));
				now--;
			})
		)
	);
	expect(most).toBe(4);
});

test('two tasks on one path never overlap, and run in the order given; other paths overtake', async () => {
	const pool = new KeyedPool(4, Infinity);
	const log: string[] = [];
	const a1 = gate(log, 'a1');
	const a2 = gate(log, 'a2');
	const b = gate(log, 'b');
	void pool.run(['Notes/A.md'], 0, a1.task);
	void pool.run(['notes/a.md'], 0, a2.task);
	void pool.run(['Notes/b.md'], 0, b.task);
	await tick();
	expect(log).toEqual(['start a1', 'start b']);
	await a1.finish();
	expect(log).toEqual(['start a1', 'start b', 'end a1', 'start a2']);
	await a2.finish();
	await b.finish();
	await pool.idle();
});

test("a rename's source and target are both held: two files renamed into each other's names run one after the other", async () => {
	const pool = new KeyedPool(4, Infinity);
	const log: string[] = [];
	const ab = gate(log, 'a→b');
	const ba = gate(log, 'b→a');
	void pool.run(['a.md', 'b.md'], 0, ab.task);
	void pool.run(['b.md', 'a.md'], 0, ba.task);
	await tick();
	expect(log).toEqual(['start a→b']);
	await ab.finish();
	expect(log.at(-1)).toBe('start b→a');
	await ba.finish();
});

test('a folder meets every file inside it, in both directions, and nothing beside it', async () => {
	const pool = new KeyedPool(4, Infinity);
	const log: string[] = [];
	const inside = gate(log, 'inside');
	const folder = gate(log, 'folder');
	const after = gate(log, 'after');
	const beside = gate(log, 'beside');
	void pool.run(['Old/a.md'], 0, inside.task);
	void pool.run(['Old/', 'New/'], 0, folder.task);
	void pool.run(['New/x.md'], 0, after.task);
	void pool.run(['Older/a.md'], 0, beside.task);
	await tick();
	expect(log).toEqual(['start inside', 'start beside']);
	await inside.finish();
	expect(log.at(-1)).toBe('start folder');
	await folder.finish();
	expect(log.at(-1)).toBe('start after');
	await after.finish();
	await beside.finish();
});

test('chunk bytes in flight stay within the budget; a task larger than it runs alone', async () => {
	const pool = new KeyedPool(4, 32);
	const log: string[] = [];
	const big1 = gate(log, 'big1');
	const big2 = gate(log, 'big2');
	const huge = gate(log, 'huge');
	const small = gate(log, 'small');
	void pool.run(['1'], 16, big1.task);
	void pool.run(['2'], 16, big2.task);
	void pool.run(['3'], 40, huge.task);
	// Waits behind the huge one rather than overtaking it, so a large file is never starved by small ones.
	void pool.run(['4'], 1, small.task);
	await tick();
	expect(log).toEqual(['start big1', 'start big2']);
	await big1.finish();
	expect(log.at(-1)).toBe('end big1');
	await big2.finish();
	expect(log.at(-1)).toBe('start huge');
	await huge.finish();
	expect(log.at(-1)).toBe('start small');
	await small.finish();
});

test('a failing task fails its own caller only', async () => {
	const pool = new KeyedPool(2, Infinity);
	const failed = pool.run(['a'], 0, async () => {
		throw new Error('boom');
	});
	const fine = pool.run(['a'], 0, async () => 'ok');
	await expect(failed).rejects.toThrow('boom');
	expect(await fine).toBe('ok');
	await pool.idle();
});

test('vacancy waits while the pool is full', async () => {
	const pool = new KeyedPool(2, Infinity);
	const log: string[] = [];
	const one = gate(log, '1');
	const two = gate(log, '2');
	void pool.run(['1'], 0, one.task);
	void pool.run(['2'], 0, two.task);
	let free = false;
	void pool.vacancy().then(() => (free = true));
	await tick();
	expect(free).toBe(false);
	await one.finish();
	expect(free).toBe(true);
	await two.finish();
});
