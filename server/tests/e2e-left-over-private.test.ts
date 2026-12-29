import { afterEach, describe, expect, test } from 'bun:test';
import { realClock, type Ports } from '@oxidian/sync-client';
import { until } from './harness';
import { at, ben, closed, held, hide, hideFile, move, pc, phone, put, start, stop, tell, texts, toldBen, world } from './renaming';

/**
 * A Private file that stayed on her laptop, as another program had it open when she chose "Not on this device" for its folder. What she does to
 * it by hand after that is seen by her alone, and she keeps it on her phone.
 */
afterEach(stop);

const TEXT = 'plum for her birthday, a surprise, and nobody knows of it\n';
const OPEN = { 'Open/a.md': 'for all\n', 'Open/b.csv': 'for;all\n' };

for (const [what, path, text, isPrivate] of [
	['a note that says so itself', 'Plans/gift.md', `---\nprivate: true\n---\n${TEXT}`, async () => {}],
	['a file marked so', 'Plans/gift.txt', TEXT, () => hideFile('Plans/gift.txt')],
	['a note in a folder marked so', 'Plans/gift.md', TEXT, () => hide('Plans')]
] as const)
	describe(what, () => {
		const to = path.replace('Plans/', 'Open/');
		/** It's all that is left of its folder on her laptop. */
		async function left(): Promise<void> {
			await start({ [path]: text, 'Plans/list.md': 'the usual things\n', ...OPEN });
			await isPrivate();
			await world.settle();
			const { remove } = pc.fs;
			pc.fs.remove = async (p, trash) => {
				if (p === path) throw new Error('EBUSY');
				await remove.call(pc.fs, p, trash);
			};
			await pc.engine.setDeviceMode('Plans', 'skip');
			await world.settle();
			expect(at(pc)).toEqual([...Object.keys(OPEN), path]);
		}
		const list = { 'Plans/list.md': 'the usual things\n' };
		/** Neither the file nor a word of it reached Ben. */
		const seenByHer = async (onLaptop: Record<string, string>, onPhone: Record<string, string>) => {
			expect([texts(pc), texts(phone)]).toEqual([onLaptop, onPhone]);
			expect(at(ben).filter((p) => p !== 'Plans/list.md')).toEqual(Object.keys(OPEN));
			expect(toldBen()).not.toContain('plum');
		};

		test('deleted while Obsidian is closed: she still has it on her phone', async () => {
			await left();
			await closed(() => void pc.fs.files.delete(path));
			await seenByHer(OPEN, { ...OPEN, [path]: text, ...list });
		});

		test('deleted while it runs, and the folder kept again: it is back, and hers', async () => {
			await left();
			await closed(() => {});
			pc.fs.files.delete(path);
			await tell([path], [], 'gone');
			await pc.engine.setDeviceMode('Plans', 'keep');
			await world.settle(3);
			await seenByHer({ ...OPEN, [path]: text, ...list }, { ...OPEN, [path]: text, ...list });
		});

		test('moved while Obsidian is closed: it is there on both, and hers', async () => {
			await left();
			await closed(() => move(path, to));
			await seenByHer({ ...OPEN, [to]: text }, { ...OPEN, [to]: text, ...list });
		});

		test('moved and written into while Obsidian is closed: both are hers', async () => {
			await left();
			const more = `${text}but me\n`;
			await closed(() => {
				pc.fs.files.delete(path);
				put({ [to]: more });
			});
			await seenByHer({ ...OPEN, [to]: more }, { ...OPEN, [to]: more, [path]: text, ...list });
			if (what !== 'a note that says so itself') expect(await held()).toEqual({ [to]: 'was-closed' });
		});

		test('taken away while it runs, and there again a moment later in another folder and written into: both are hers', async () => {
			await left();
			await closed(() => {});
			const more = `${text}and a line\nand another\nbut me\n`;
			pc.fs.files.delete(path);
			pc.engine.fileDeleted(path);
			await Bun.sleep(1500);
			put({ [to]: more });
			pc.engine.fileCreated(to, pc.fs.files.get(to)!.bytes.length);
			await world.settle(4);
			await Bun.sleep(1000);
			await world.settle(4);
			await seenByHer({ ...OPEN, [to]: more }, { ...OPEN, [to]: more, [path]: text, ...list });
		}, 30_000);

		test('deleted, and made anew in another folder a while later: a file that was closed to somebody stays closed', async () => {
			await left();
			await closed(() => {});
			// (So long a missing file waits by itself: a moment here.)
			(pc.engine as unknown as { ports: Ports }).ports.clock = { now: realClock.now, after: (ms, fn) => realClock.after(ms === 10_000 ? 250 : ms, fn) };
			pc.fs.files.delete(path);
			pc.engine.fileDeleted(path);
			await until(() => pc.engine.fileIdOf(path) === null, 10_000);
			const more = `${text}and a line\nand another\nbut me\n`;
			put({ [to]: more });
			pc.engine.fileCreated(to, pc.fs.files.get(to)!.bytes.length);
			await world.settle(4);
			await Bun.sleep(1000);
			await world.settle(4);
			await seenByHer({ ...OPEN, [to]: more }, { ...OPEN, [to]: more, [path]: text, ...list });
		}, 30_000);
	});
