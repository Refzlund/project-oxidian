import { afterEach, expect, test } from 'bun:test';
import { MemoryFs, MemoryStore } from '@oxidian/sync-client';
import { joinAgent, makeAgent, sentTo } from './agent-harness';
import { offline, online, World, type JoinOptions } from './harness';

/**
 * What sync is writing into a note's file is in the file's record first (`TreeRecord.swap`). On a person's device a file found missing
 * with such a record was being written as Obsidian ended, and is put back. An agent's program puts a file there in one step: one
 * that is missing was moved or deleted. A moved one stays moved: put back, the moved copy would be a new file, open to everyone.
 * A deleted one is put back for another reason: its owner changed it, and nothing says that whoever deleted it had seen that.
 */
let world: World;
afterEach(() => world.stop());

const NOTE = 'Work/Quiet/plan.md';
const TEXT = 'the zebra plan\nfor the winter\nwith the old boat and two oars\n';
const LATER = `${TEXT}and for the spring\n`;

for (const when of ['before', 'after'] as const)
	for (const then of ['moved', 'deleted'] as const)
		test(`killed just ${when} a change was written into a closed note, which was then ${then}: it's ${then === 'moved' ? 'still that note' : 'put back with the change'}, and nobody else gets it`, async () => {
			world = new World();
			const ada = await world.setup('Ada');
			await online(ada);
			ada.fs.put('Work/keep.md', 'keep\n');
			await world.settle(2);
			await ada.engine.api.setPathSetting('folder', 'Work/Quiet', 'hidden');
			const basia = await world.join(await ada.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
			await online(basia);
			ada.fs.put(NOTE, TEXT);
			await world.settle(2);
			const made = await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }], { includePrivate: true });
			const join = (fs: MemoryFs, store: MemoryStore, formerDevice?: string) => joinAgent(world, made, ['Work'], { fs, store, agent: { deleteBrake: { share: 0.9, min: 5, max: 50 }, formerDevice } as JoinOptions['agent'] });
			const first = await join(new MemoryFs(), new MemoryStore());
			await first.engine.syncNow();
			const { fileId } = (await ada.engine.api.snapshot()).files.find((f) => f.path === NOTE)!;

			// Its disk and its store as they were at that moment.
			let left: { files: MemoryFs['files']; data: MemoryStore['data'] } | undefined;
			const replace = first.fs.replaceText.bind(first.fs);
			first.fs.replaceText = async (path, was, text) => {
				const take = () => (left ??= { files: new Map(first.fs.files), data: structuredClone(first.store.data) });
				if (path === NOTE && when === 'before') take();
				const done = await replace(path, was, text);
				if (path === NOTE) take();
				return done;
			};
			ada.fs.put(NOTE, LATER);
			await ada.engine.syncNow();
			world.server.advance(31_000);
			await first.engine.syncNow();
			await offline(first);

			const [fs, store] = [new MemoryFs(), new MemoryStore()];
			for (const [path, file] of left!.files) fs.files.set(path, file);
			for (const [key, value] of left!.data) store.data.set(key, value);
			expect([...store.data.values()].some((v) => !!(v as { swap?: unknown } | null)?.swap)).toBe(true);
			if (then === 'moved') await fs.rename(NOTE, 'Work/Open/winter.md');
			else fs.files.delete(NOTE);

			const again = await join(fs, store, first.info.deviceId);
			await again.engine.flush();
			world.server.advance(31_000);
			await world.settle(4);
			expect(sentTo(world, basia)).not.toContain('zebra');
			const files = (await ada.engine.api.snapshot()).files.filter((f) => f.path !== 'Work/keep.md').map((f) => [f.path, f.fileId]);
			expect(files).toEqual([[then === 'moved' ? 'Work/Open/winter.md' : NOTE, fileId]]);
			expect(again.fs.text(NOTE)).toBe(then === 'moved' ? undefined : LATER);
		}, 40_000);
