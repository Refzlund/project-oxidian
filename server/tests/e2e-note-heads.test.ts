import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, sentText, World, type TestDevice } from './harness';

/** Notes' frontmatter for on-demand placeholders: only what the caller may see, and only the frontmatter. */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
});

afterAll(() => world.stop());

const idOf = (d: TestDevice, path: string) => (d.store.data.get(`tree:${path}`) as { fileId: string }).fileId;

test('a note with frontmatter gives exactly its block; one without gives nothing', async () => {
	arthur.fs.put('Event.md', '---\nStart: 2026-12-12\ntags: [work]\n---\nthe body says kumquat\n');
	arthur.fs.put('Plain.md', 'no frontmatter here\n');
	await world.settle();
	const heads = await basia.engine.api.noteHeads([idOf(basia, 'Event.md'), idOf(basia, 'Plain.md')]);
	expect(heads.map((h) => h.head)).toEqual(['---\nStart: 2026-12-12\ntags: [work]\n---\n', '']);
	expect(heads[0].version).toBeGreaterThan(0);
	expect(JSON.stringify(heads)).not.toContain('kumquat');
});

test("a note the caller can't see, or a file that isn't a note, is left out", async () => {
	arthur.fs.put('Secret.md', '---\nPrivate: true\nCode: tamarillo\n---\nsh\n');
	arthur.fs.put('Pic.png', 'PNG bytes');
	await world.settle();
	const secret = idOf(arthur, 'Secret.md');
	const heads = await basia.engine.api.noteHeads([secret, idOf(basia, 'Pic.png'), idOf(basia, 'Event.md')]);
	expect(heads.map((h) => h.fileId)).toEqual([idOf(basia, 'Event.md')]);
	expect(sentText(world, basia)).not.toContain('tamarillo');
});
