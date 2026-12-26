import { expect, test } from 'bun:test';
import { textHash } from './context';
import { LatelyGone } from './lately-gone';
import { MemoryFs, MemoryStore } from './memory';
import { TreeStore } from './tree';

/** A missing file and what is asked of a new one, with a clock of its own. */
async function vault(files: Record<string, string>) {
	const clock = { now: 1_000_000 };
	const [fs, store] = [new MemoryFs(), new MemoryStore()];
	const tree = new TreeStore(store, () => clock.now);
	const gone = new LatelyGone({ store, fs, tree, now: () => clock.now, hashOf: async () => '', textOf: async () => null, oneAudience: () => false, newWaits: () => false, shows: async (_path, files) => files.map(({ fileId }) => fileId), staysAnyway: async () => false, hears: () => true, waits: () => false });
	for (const [path, text] of Object.entries(files)) {
		await store.set(`text:${path}`, text);
		await tree.set({ path, fileId: path, kind: 'note', version: 1, hash: await textHash(text), size: text.length, mtime: 1 });
	}
	return { clock, fs, tree, gone, why: async (path: string) => gone.why({ path, ...(await fs.stat(path))! }) };
}

test('a file that is back, copied and missing again within a moment is what the copy may be, though that was asked about in between', async () => {
	const LETTER = 'We meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n';
	const { clock, fs, tree, gone, why } = await vault({ 'Quiet/letter.md': LETTER, 'Quiet/boats.md': 'an entirely unrelated page about boats, oars, winters and the long coast up north\n' });
	await gone.missing(tree.all());
	fs.put('Open/first.md', LETTER.replace('Tuesday', 'Friday'));
	expect(await why('Open/first.md')).not.toBeNull();

	fs.put('Quiet/letter.md', LETTER);
	clock.now += 5_000;
	fs.put('Open/second.md', LETTER.replace('Tuesday', 'Sunday'));
	expect(await why('Open/second.md')).toBeNull();
	clock.now += 5_000;
	fs.files.delete('Quiet/letter.md');
	gone.tell(tree.get('Quiet/letter.md')!);
	expect(await why('Open/second.md')).toContain('letter.md');
});

test('with many files missing, they are not all looked at again for each new one, however long that takes', async () => {
	const [missing, made] = [600, 30];
	const { clock, fs, tree, gone } = await vault(Object.fromEntries(Array.from({ length: missing }, (_, i) => [`Old/${i}.md`, `page ${i} has the words ${i * 7} and ${i * 13}\n`])));
	// Each look at the disk takes 3 ms.
	let looks = 0;
	const stat = fs.stat.bind(fs);
	fs.stat = (path) => ((clock.now += 3), looks++, stat(path));
	await gone.missing(tree.all());
	looks = 0;

	for (let i = 0; i < made; i++) {
		const path = `New/${i}.md`;
		fs.put(path, `something else altogether, number ${i}\n`);
		expect(await gone.why({ path, ...(await stat(path))! })).toBeNull();
	}
	expect(looks).toBeLessThan(2 * missing);
}, 20_000);
