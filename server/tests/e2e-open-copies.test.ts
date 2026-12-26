import { expect, setDefaultTimeout, test } from 'bun:test';
import { online, World } from './harness';

/** Files that look like copies of a marked one, and that others see, are named to their person, who alone says what becomes of them. */
setDefaultTimeout(60_000);

const PLAN = 'We move the shop to the new street in spring. Anna asks the bank, and Bo finds a van for the shelves.\n';
const OTHER = 'The old boat was sold in summer, and Eve has its oars in the cellar until somebody asks for them again.\n';

test('they are found by name and by what is in them, and marked they are their person’s alone', async () => {
	const world = new World();
	try {
		const arthur = await world.setup('Arthur');
		await online(arthur);
		const { api } = arthur.engine;
		const basia = await world.join(await api.invite('person'), 'Basia', 'b', 'Basia');
		await online(basia);
		const copies = { 'In/plan.md.bak': `${PLAN}as it was\n`, 'Mirror/plan.md': PLAN, 'Mirror/table 2.csv': `${OTHER}one,more\n` };
		const files = { 'In/plan.md': PLAN, 'In/table.csv': OTHER, ...copies, 'Work/plan.md': OTHER, 'Work/shop.md': PLAN };
		for (const [path, text] of Object.entries(files)) arthur.fs.put(path, text);
		basia.fs.put('Hers/plan.md', PLAN);
		await world.settle(3);
		expect((await arthur.engine.copiesOthersSee()).copies).toEqual([]);

		const ids = Object.fromEntries((await api.snapshot()).files.map((file) => [file.path, file.fileId]));
		for (const path of ['In/plan.md', 'In/table.csv']) await api.setPathSetting('file', ids[path], 'hidden');
		await world.settle(2);
		const { copies: found } = await arthur.engine.copiesOthersSee();
		expect(found).toEqual(Object.keys(copies).sort().map((path) => ({ path, fileId: ids[path] })));
		// Hers are nobody's but hers to be asked about.
		expect((await basia.engine.copiesOthersSee()).copies).toEqual([]);
		expect((await arthur.engine.copiesOthersSee(found.slice(1).map(({ fileId }) => fileId))).copies).toEqual(found.slice(0, 1));

		for (const { fileId } of found) await api.setPathSetting('file', fileId, 'hidden');
		await world.settle(2);
		expect([...basia.fs.files.keys()].filter((path) => /^(In|Mirror|Work|Hers)/.test(path)).sort()).toEqual(['Hers/plan.md', 'Work/plan.md', 'Work/shop.md']);
		expect((await arthur.engine.copiesOthersSee()).copies).toEqual([]);
		expect(Object.keys(files).map((path) => arthur.fs.text(path))).toEqual(Object.values(files));
	} finally {
		await world.stop();
	}
});
