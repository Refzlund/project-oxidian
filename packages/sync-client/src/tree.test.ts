import { expect, test } from 'bun:test';
import { deviceFilesOf } from '@oxidian/paths';
import type { Ctx, PathScope } from './context';
import { MemoryStore } from './memory';
import { batchable } from './new-files';
import { RACY_MS, TreeStore, unchanged, type TreeRecord } from './tree';

const rec = (mtime: number, seen?: number): TreeRecord => ({ path: 'a', fileId: 'f', kind: 'blob', version: 1, hash: 'h', size: 10, mtime, seen });

test("time and size are trusted only when the record wasn't made in the same moment as the file's time", () => {
	const now = 1_000_000;
	// Recorded well after the file was written: trusted.
	expect(unchanged(rec(now - 10_000, now), { mtime: now - 10_000, size: 10 })).toBe(true);
	// Recorded within the window: a second write in the same tick would look the same, so the content is checked.
	expect(unchanged(rec(now - 500, now), { mtime: now - 500, size: 10 })).toBe(false);
	// A file dated in the future (a wrong camera clock) is trusted, not read again on every pass.
	expect(unchanged(rec(now + 365 * 86_400_000, now), { mtime: now + 365 * 86_400_000, size: 10 })).toBe(true);
	expect(unchanged(rec(now + RACY_MS / 2, now), { mtime: now + RACY_MS / 2, size: 10 })).toBe(false);
	// Records from before \`seen\` existed: trusted, as before.
	expect(unchanged(rec(now), { mtime: now, size: 10 })).toBe(true);
	// Anything different: changed.
	expect(unchanged(rec(now - 10_000, now), { mtime: now - 10_000, size: 11 })).toBe(false);
	expect(unchanged(undefined, { mtime: 1, size: 1 })).toBe(false);
});

test('a file that was deleted here answers to no look by its name or its id, whatever is written down of it after, and at the next start', async () => {
	const store = new MemoryStore();
	const tree = new TreeStore(store);
	const file = { ...rec(1), path: 'Plan.md', fileId: 'plan' };
	await tree.set(file);
	const deletedHere = { place: 'Old plan.md', names: ['Old plan.md'], was: { size: 12, mtime: 2 } };
	tree.leave(file, deletedHere);
	const nowhere = (t: TreeStore) => {
		expect([t.get('Plan.md'), t.byFile('plan')]).toEqual([undefined, undefined]);
		expect([t.left('Plan.md')?.fileId, t.leftFile('plan')?.path, t.all().length, t.allLeft().length]).toEqual(['plan', 'Plan.md', 1, 1]);
	};
	nowhere(tree);
	// Work that was under way writes its record as it knew it.
	await tree.set({ ...file, version: 2 });
	nowhere(tree);
	const next = new TreeStore(store);
	await next.load();
	nowhere(next);
	expect(next.leftFile('plan')).toMatchObject({ version: 2, deletedHere });
	// By any spelling: for the server it's one name.
	expect([next.left('plan.MD')?.fileId, next.left('Plan2.md')]).toEqual(['plan', undefined]);

	// Read again by the same list, after a stop: also what wasn't written down by then. Of a store that has started over, nothing is left.
	const other = { ...file, path: 'Notes.md', fileId: 'notes' };
	await tree.set(other);
	tree.leave(other, { place: 'Notes.md', names: [] });
	await tree.load();
	expect([tree.get('Notes.md'), tree.leftAt('Notes.md').length, tree.all().length]).toEqual([undefined, 1, 2]);
	await tree.keepLeft('notes');
	expect([...store.data.keys()].sort()).toEqual(['left:notes', 'left:plan']);
	const kept = new Map(store.data);
	store.data.clear();
	await tree.load();
	expect(tree.all()).toEqual([]);
	for (const [key, value] of kept) if (key !== 'left:notes') store.data.set(key, value);

	// It's back, and moved: a file like any other.
	await next.back('plan');
	await next.set({ ...next.get('Plan.md')!, path: 'Plans/Plan.md' });
	expect([next.byFile('plan')?.path, next.byFile('plan')?.deletedHere, next.allLeft()]).toEqual(['Plans/Plan.md', undefined, []]);
});

test('a file that was deleted here is forgotten with its record, and another may have its name before and after', async () => {
	const store = new MemoryStore();
	const tree = new TreeStore(store);
	const file = { ...rec(1), path: 'Plan.md', fileId: 'plan' };
	await tree.set(file);
	tree.leave(file, { place: 'Plan.md', names: [] });
	await tree.keepLeft('plan');
	await tree.forgetLeft('plan');
	await tree.keepLeft('plan');
	expect([tree.all(), tree.allLeft(), tree.left('Plan.md')]).toEqual([[], [], undefined]);
	await tree.set({ ...file, fileId: 'another' });
	expect([tree.get('Plan.md')?.fileId, tree.left('Plan.md')]).toEqual(['another', undefined]);

	// One more, and what has its name is written down before the delete is: neither takes the other's record away, here and at the next start.
	tree.leave({ ...file, fileId: 'another' }, { place: 'Plan.md', names: [] });
	await tree.set({ ...file, fileId: 'third' });
	await tree.keepLeft('another');
	const next = new TreeStore(store);
	await next.load();
	for (const t of [tree, next]) expect([t.get('Plan.md')?.fileId, t.left('Plan.md')?.fileId, t.leftAt('Plan.md').length, t.all().length]).toEqual(['third', 'another', 1, 2]);
	// An older version knows nothing of these. What it wrote down after that is what counts: the file came down again.
	const { deletedHere: when, ...again } = { ...(await store.get<TreeRecord>('left:another'))!, seen: 5 };
	store.data.set('left:another', { ...again, deletedHere: when });
	const both = new Map(store.data);
	for (const [since, left] of [[1, undefined], [0, 'another'], [-1, 'another']] as const) {
		store.data.set('tree:Again.md', { ...again, path: 'Again.md', seen: 5 + since });
		const reader = new TreeStore(store);
		await reader.load();
		expect([since, reader.leftFile('another')?.fileId, reader.byFile('another')?.path]).toEqual([since, left, left ? undefined : 'Again.md']);
		store.data.clear();
		for (const [key, value] of both) store.data.set(key, value);
	}
	// It can't be back as long as another has that path.
	expect([await next.back('another'), await next.back('another', 'Plans/Plan.md'), next.byFile('another')?.path]).toEqual([false, true, 'Plans/Plan.md']);
	expect([...store.data.keys()].filter((key) => key.startsWith('left:'))).toEqual([]);
});

test('what is at a name that a file deleted here had, or where it was, is looked at by itself and not sent in a batch', async () => {
	const tree = new TreeStore(new MemoryStore());
	await tree.set({ ...rec(1), path: 'Plan.md', fileId: 'plan' });
	tree.leave(tree.get('Plan.md')!, { place: 'Plans/New plan.md', names: ['Plans/New plan.md'] });
	const scope: PathScope = { configDir: '.obsidian', exclusions: [], gitRepos: [], deviceFiles: deviceFilesOf('.obsidian', []) };
	const ctx = { ...scope, tree, refused: new Map(), madeEmpty: { isBack: () => false }, isExact: () => false } as unknown as Ctx;
	const inBatch = () => ['Plan.md', 'plan.md', 'Plans/New plan.md', 'Another.md'].map((path) => batchable(ctx, { path, size: 1, mtime: 1 }));
	expect(inBatch()).toEqual([false, false, false, true]);
	await tree.forgetLeft('plan');
	expect(inBatch()).toEqual([true, true, true, true]);
});
