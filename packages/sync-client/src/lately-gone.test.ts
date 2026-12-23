import { expect, test } from 'bun:test';
import { textHash } from './context';
import { LatelyGone } from './lately-gone';
import { MemoryFs, MemoryStore } from './memory';
import { TreeStore } from './tree';

test('with many files missing, they are not all looked at again for each new one, however long that takes', async () => {
	const [missing, made] = [600, 30];
	const [fs, store] = [new MemoryFs(), new MemoryStore()];
	// Each look at the disk takes 3 ms, by a clock of its own.
	let now = 1_000_000;
	let looks = 0;
	const stat = fs.stat.bind(fs);
	fs.stat = (path) => ((now += 3), looks++, stat(path));
	const tree = new TreeStore(store, () => now);
	const gone = new LatelyGone({ store, fs, tree, now: () => now, hashOf: async () => '', textOf: async () => null, oneAudience: () => false, hears: () => true, waits: () => false });
	for (let i = 0; i < missing; i++) {
		const text = `page ${i} has the words ${i * 7} and ${i * 13}\n`;
		await store.set(`text:n${i}`, text);
		await tree.set({ path: `Old/${i}.md`, fileId: `n${i}`, kind: 'note', version: 1, hash: await textHash(text), size: text.length, mtime: 1 });
	}
	await gone.missing(tree.all());
	looks = 0;

	for (let i = 0; i < made; i++) {
		const path = `New/${i}.md`;
		fs.put(path, `something else altogether, number ${i}\n`);
		expect(await gone.why({ path, ...(await stat(path))! })).toBeNull();
	}
	expect(looks).toBeLessThan(2 * missing);
}, 20_000);
