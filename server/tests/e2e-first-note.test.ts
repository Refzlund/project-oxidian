import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/** Somebody tries Oxidian with a vault of one note, which names something that isn't there. The server refused it at every try. */
let world: World;
let arthur: TestDevice;
beforeEach(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
});
afterEach(() => world.stop());

const NAMES = { 'a picture': '![[plan.png]]\n', 'a picture in a folder': '![[Pics/plan.png]]\n', 'another note': '![[Plan]]\n', itself: '![[Welcome]]\n', 'a picture, the Markdown way': '![](plan.png)\n' };
const errors = (d: TestDevice) => d.events.filter((e) => e.type === 'error').map((e) => e.value);

/** A second device of his has what the first has: it reached the server. */
async function reached(files: Record<string, string>): Promise<void> {
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'phone');
	await online(phone);
	await world.settle(3);
	for (const [path, text] of Object.entries(files)) expect(phone.fs.text(path)).toBe(text);
}

describe('the only file of a vault', () => {
	for (const [what, text] of Object.entries(NAMES))
		test(`is a note that names ${what}, not there: it syncs at once, and so does what he writes on in it`, async () => {
			arthur.fs.put('Welcome.md', text);
			await arthur.engine.syncNow();
			expect(errors(arthur)).toEqual([]);
			await reached({ 'Welcome.md': text });
			arthur.fs.put('Welcome.md', text + 'More.\n');
			arthur.engine.fileChanged('Welcome.md');
			await world.settle(3);
			expect(errors(arthur)).toEqual([]);
			await reached({ 'Welcome.md': text + 'More.\n' });
		});
});

test('a note that is the only one left, after all else was deleted, still syncs', async () => {
	arthur.fs.put('Other.md', 'x\n');
	arthur.fs.put('Welcome.md', 'words\n');
	await world.settle();
	arthur.fs.files.delete('Other.md');
	arthur.engine.fileDeleted('Other.md');
	await world.settle();
	arthur.fs.put('Welcome.md', 'words ![[plan.png]]\n');
	arthur.engine.fileChanged('Welcome.md');
	await world.settle(3);
	expect(errors(arthur)).toEqual([]);
	await reached({ 'Welcome.md': 'words ![[plan.png]]\n' });
});

test('several files at a first sync: none is refused on the way', async () => {
	const files = { 'Welcome.md': '![[plan.png]] ![[Second]]\n', 'Second.md': '![[Welcome]]\n', 'Pics/plan.png': 'a plan' };
	for (const [path, content] of Object.entries(files)) arthur.fs.put(path, content);
	await arthur.engine.syncNow();
	expect(errors(arthur)).toEqual([]);
	await reached(files);
});
