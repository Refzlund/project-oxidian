import { describe, expect, test } from 'bun:test';
import { MadeEmpty } from './made-empty';
import { MemoryStore } from './memory';

/** A tracker on `store` that fails the test on a save error. */
const tracker = (store = new MemoryStore()) =>
	new MadeEmpty(store, (e) => {
		throw e;
	});

describe('the notes Obsidian made empty', () => {
	test('a mark is kept across a restart, until forgotten', async () => {
		const store = new MemoryStore();
		const first = tracker(store);
		await first.load();
		first.add('Untitled.md');
		first.add('Other.md');
		first.forget('Other.md');
		await first.settled();

		const again = tracker(store);
		await again.load();
		expect(again.has('Untitled.md')).toBe(true);
		expect(again.has('Other.md')).toBe(false);
	});

	test('a mark made while the engine was still loading survives the load', async () => {
		const store = new MemoryStore();
		await store.set('made-empty', ['Old.md']);
		const marks = tracker(store);
		marks.add('Typed fast.md');
		await marks.load();
		expect(marks.has('Old.md')).toBe(true);
		expect(marks.has('Typed fast.md')).toBe(true);
	});

	test("it moves with the note's rename and with its folder's", async () => {
		const marks = tracker();
		await marks.load();
		marks.add('Untitled.md');
		marks.add('Inbox/Untitled 1.md');
		marks.moved('Untitled.md', 'Meeting.md');
		marks.moved('Inbox/', 'Archive/');
		expect(marks.has('Meeting.md')).toBe(true);
		expect(marks.has('Untitled.md')).toBe(false);
		expect(marks.has('Archive/Untitled 1.md')).toBe(true);
		expect(marks.has('Inbox/Untitled 1.md')).toBe(false);
		// A folder whose name only starts the same isn't moved.
		marks.add('Inboxes/a.md');
		marks.moved('Inbox/', 'Elsewhere/');
		expect(marks.has('Inboxes/a.md')).toBe(true);
	});

	test('which file one was that comes back is kept across a restart, and goes along with its text, until it is sent or deleted', async () => {
		const store = new MemoryStore();
		const first = tracker(store);
		await first.load();
		for (const [path, id] of [['Plans/a.md', 'f1'], ['b.md', 'f2'], ['c.md', 'f3']]) await first.stays(path, id);
		first.moved('Plans/', 'Old plans/');
		first.moved('b.md', 'B.md');
		first.copied('B.md', 'B (conflict).md');
		first.copied('none.md', 'none (conflict).md');
		first.forget('c.md');
		await first.settled();

		const again = tracker(store);
		await again.load();
		const said = (path: string) => again.word(path).was;
		expect(['Old plans/a.md', 'B.md', 'B (conflict).md'].map(said)).toEqual(['f1', 'f2', 'f2']);
		expect(['Plans/a.md', 'b.md', 'c.md', 'none (conflict).md'].map((path) => again.word(path))).toEqual([{}, {}, {}, {}]);
		// Nothing of it says that Obsidian made it empty.
		expect(again.has('B.md')).toBe(false);
	});

	test('the oldest mark goes past 500', async () => {
		const marks = tracker();
		await marks.load();
		for (let i = 0; i <= 500; i++) marks.add(`n${i}.md`);
		expect(marks.has('n0.md')).toBe(false);
		expect(marks.has('n1.md')).toBe(true);
		expect(marks.has('n500.md')).toBe(true);
	});

	test('a failed save is reported, and later saves still happen', async () => {
		const store = new MemoryStore();
		const reported: unknown[] = [];
		let fail = true;
		const flaky = Object.assign(Object.create(store), {
			set: async (key: string, value: unknown) => {
				if (fail) throw new Error('disk full');
				return store.set(key, value);
			}
		});
		const marks = new MadeEmpty(flaky, (e) => reported.push(e));
		marks.add('a.md');
		await marks.settled();
		fail = false;
		marks.add('b.md');
		await marks.settled();
		expect(reported.map((e) => (e as Error).message)).toEqual(['disk full']);
		expect(await store.get<string[]>('made-empty')).toEqual(['a.md', 'b.md']);
	});
});
