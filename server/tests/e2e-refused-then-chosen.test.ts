import { afterEach, expect, test } from 'bun:test';
import { online, World } from './harness';

/**
 * Basia writes into a note as Arthur takes that right from her, and chooses at once that its folder isn't to be on her device. The server refuses
 * what she wrote: it's kept on her device, beside the vault, whatever becomes of the note there.
 */
let world: World;
afterEach(() => world.stop());

const PATH = 'Site/n.md';
for (const level of ['read', 'hidden'] as const)
	for (const typed of [false, true])
		test(`${level === 'read' ? 'she may only read it now' : "she doesn't see it any more"}, and what she wrote was ${typed ? 'typed' : 'saved by another program'}: she still has that`, async () => {
			world = new World();
			const arthur = await world.setup('Arthur');
			await online(arthur);
			arthur.fs.put(PATH, 'one\n');
			arthur.fs.put('Site/m.md', 'two\n');
			const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
			await online(basia);
			await world.settle();
			const closes = () => arthur.engine.api.setRules([{ id: 'b', filter: 'file.inFolder("Site")', who: [basia.info.personId], level }]);

			if (typed) {
				const note = (await basia.engine.openNote(PATH))!;
				await closes();
				note.text.insert(note.text.length, 'hers\n');
				note.release();
			} else {
				await closes();
				basia.fs.put(PATH, 'one\nhers\n');
				basia.engine.fileChanged(PATH);
			}
			await basia.engine.setDeviceMode('Site', 'skip');
			await basia.engine.syncNow();
			await basia.engine.idle();
			await world.settle(2);

			expect([...basia.fs.files.keys()].filter((path) => basia.fs.text(path)!.includes('hers'))).toEqual([`.oxidian/unsaved/${PATH}`]);
			expect(arthur.fs.text(PATH)).toBe('one\n');
		});
