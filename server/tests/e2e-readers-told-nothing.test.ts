import { afterEach, expect, test } from 'bun:test';
import { joinTexts, textOf, Y } from '@oxidian/notes';
import { fromBase64, toBase64 } from '@oxidian/protocol';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * An update Yjs makes holds every deletion its document knows, also those the server told it. Up to 0.8.3 a device sends
 * that for a note its person may only read and wrote nothing in. The server must see that it says nothing new; what does is
 * refused as ever.
 */
let world: World;
afterEach(() => world.stop());

const inSegments = Array.from({ length: 9000 }, (_, i) => `${i} one two three four five six seven eight\n`).join('');

/** A note of Arthur's that lost words, twice, which Basia may only read. */
async function start(text: string): Promise<{ arthur: TestDevice; basia: TestDevice; now: string }> {
	world = new World();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Site")', who: 'everyone', level: 'read' }]);
	const now = text.replace('two ', '').replace('three ', '');
	for (const next of [text, text.replace('two ', ''), now]) {
		arthur.fs.put('Site/n.md', next);
		await world.settle(2);
	}
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
	return { arthur, basia, now };
}
const core = () => world.server.core(world.vault);
const told = (d: TestDevice) => d.events.filter((e) => ['error', 'refused', 'unsaved', 'conflict'].includes(e.type));

for (const [what, text] of [['a note', 'one two three four\n'], ['a note in several segments', inSegments]] as const)
	test(`${what} that lost words comes to a reader's device, and stays quiet there, open too`, async () => {
		const { arthur, basia, now } = await start(text);
		expect(basia.fs.text('Site/n.md')).toBe(now);
		const { conn } = (basia.engine as unknown as { notes: { conn: { send(data: string | Uint8Array): boolean } } }).notes;
		const send = conn.send.bind(conn);
		let openings = 0;
		conn.send = (data) => {
			if (typeof data === 'string' && data.includes('"t":"open"')) openings++;
			return send(data);
		};
		const open = (await basia.engine.openNote('Site/n.md'))!;
		await until(() => open.level === 'read');
		await Bun.sleep(500);
		expect(openings).toBeLessThanOrEqual(1);

		const his = (await arthur.engine.openNote('Site/n.md'))!;
		await until(() => his.answered === true);
		his.text.delete(0, 2);
		await until(() => joinTexts(open.segments()) === now.slice(2));
		his.close();
		open.close();
		await world.settle();
		await offline(basia);
		await online(basia);
		await world.settle();
		expect(basia.fs.text('Site/n.md')).toBe(now.slice(2));
		expect(told(basia)).toEqual([]);
	}, 60_000);

test('what a reader does change is refused: words, a deletion alone, and either beside what the server has', async () => {
	const { basia, now } = await start('one two three four\n');
	const { fileId } = (await basia.engine.api.snapshot()).files.find((f) => f.path === 'Site/n.md')!;
	const { api } = basia.engine;
	const edit = async (change: (text: Y.Text) => void, sv?: Uint8Array) => {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, fromBase64((await api.noteState(fileId, toBase64(Y.encodeStateVector(doc)))).update));
		change(textOf(doc));
		return api.noteUpdate(fileId, toBase64(Y.encodeStateAsUpdate(doc, sv)));
	};
	const all = new Uint8Array([0]);
	const nothingNew = core().notes.stateVector(fileId);
	// Nothing changed: all of the note, and the deletions alone.
	await edit(() => {}, all);
	await edit(() => {}, nothingNew);
	for (const from of [all, nothingNew]) {
		await expect(edit((text) => text.insert(0, 'mine '), from)).rejects.toThrow('not allowed');
		await expect(edit((text) => text.delete(0, 2), from)).rejects.toThrow('not allowed');
	}
	expect(core().segments.text(fileId)).toBe(now);

	// Hidden by now: not even whether the server has it is said.
	await world.devices[0]!.engine.api.setRules([]);
	world.devices[0]!.fs.put('Site/n.md', `---\nPrivate: true\n---\n${now}`);
	await world.settle();
	await expect(api.noteUpdate(fileId, toBase64(Y.encodeStateAsUpdate(new Y.Doc())))).rejects.toThrow('does not exist');
});
