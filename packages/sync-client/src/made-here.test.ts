import { expect, test } from 'bun:test';
import { MadeHere } from './made-here';
import type { Clock, LocalStore } from './ports';

/** A store and a clock, and the files that were sent. */
function world() {
	const data = new Map<string, unknown>();
	let writes = 0;
	let due: (() => void)[] = [];
	const store = { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void (writes++, data.set(key, value)), delete: async (key: string) => void (writes++, data.delete(key)) } as unknown as LocalStore;
	const clock: Clock = { now: () => 100_000, after: (_ms, fn) => (due.push(fn), () => void (due = due.filter((other) => other !== fn))) };
	const sent = new Set<string>();
	return { data, sent, writes: () => writes, make: () => new MadeHere(store, () => clock, (path) => sent.has(path)), pass: () => due.splice(0).forEach((fn) => fn()) };
}

test('a file that was made here is that until it’s sent, by whatever name, and after a restart', async () => {
	const { data, make, pass, writes } = world();
	const made = make();
	await made.load();
	for (const path of ['a.md', 'In/b.csv', 'In/c.png']) made.made(path, true);
	made.moved('a.md', 'plan.md');
	made.moved('In/', 'Out/');
	expect(['a.md', 'plan.md', 'In/b.csv', 'Out/b.csv', 'Out/c.png'].map((path) => made.has(path))).toEqual([false, true, false, true, true]);
	// Another program made one at that name since.
	made.made('Out/c.png', false);
	pass();
	expect([data.get('made-here'), writes()]).toEqual([[['plan.md', 0], ['Out/b.csv', 0]], 1]);
	const next = make();
	await next.load();
	expect([next.has('plan.md'), next.has('Out/c.png')]).toEqual([true, false]);
});

test('what was written here in a known file is that until it’s synced, or another program writes in it, told of or not', async () => {
	const { sent, make } = world();
	const made = make();
	await made.load();
	for (const path of ['a.md', 'b.md', 'c.md']) {
		sent.add(path);
		made.wrote(path, true);
	}
	made.isSynced('b.md');
	made.wrote('c.md', false);
	await made.settled();
	const next = make();
	await next.load();
	expect(['a.md', 'b.md', 'c.md'].map((path) => next.isWrittenHere(path, 0))).toEqual([true, false, false]);
	expect([next.has('a.md'), next.isWrittenHere('a.md', 160_000), next.has('a.md')]).toEqual([true, false, false]);
});

test('a file that is older than what was written here is another program’s, which kept the time of the one it copied', async () => {
	const { make } = world();
	const made = make();
	await made.load();
	const isStill = (mtime: number) => (made.wrote('a.md', true), made.isWrittenHere('a.md', mtime));
	expect([99_990, 97_000, 102_000, 96_000, 1].map(isStill)).toEqual([true, true, true, false, false]);
});

test('nothing is written down of files that are sent soon, and nothing stays of those that were', async () => {
	const { data, sent, make, pass, writes } = world();
	const made = make();
	await made.load();
	for (let i = 0; i < 6_000; i++) {
		made.made(`${i}.md`, true);
		sent.add(`${i}.md`);
	}
	pass();
	expect([writes(), made.has('5999.md')]).toEqual([0, false]);
	made.made('late.md', true);
	await made.settled();
	expect(data.get('made-here')).toEqual([['late.md', 0]]);
	sent.add('late.md');
	await made.settled();
	expect([...data.keys()]).toEqual([]);
});
