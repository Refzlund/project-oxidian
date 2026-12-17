import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Y } from '@oxidian/notes';
import { toBase64 } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * A segment a layout change replaced stays readable for a while (`noteRetired`), so a device can move edits the
 * server never got onto the new segments. It holds the note's text from before the change, so it is shown only to
 * whoever could read the note then: as a note's earlier versions are only its owner's.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(from + i)).join('');
/** About 300 KB, one segment; with the paste, past twice the target, so Arthur's device splits it. */
const BODY = lines(0, 3500);
const PASTE = lines(900_000, 2600);
const EMPTY_SV = toBase64(Y.encodeStateVector(new Y.Doc()));

const core = () => world.server.core(world.vault);
const idOf = async (path: string) => (await arthur.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
/** A request's outcome: `ok`, or its error code. */
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => arthur.engine.connected && basia.engine.connected);
}, 30_000);

afterAll(() => world.stop());

/** Arthur pastes into his note, which grows past twice the target: his device splits it. Its one old key is its id. */
async function arthurSplits(path: string, id: string): Promise<void> {
	arthur.fs.put(path, arthur.fs.text(path)! + PASTE);
	await world.settle(1);
	await until(() => core().segments.layout(id).layout > 0, 15_000);
}

test('shared with someone while it was replaced: they read the copy, as its owner does', async () => {
	arthur.fs.put('Shared.md', BODY);
	await world.settle();
	const id = await idOf('Shared.md');
	expect(basia.fs.text('Shared.md')).toBe(BODY);
	await arthurSplits('Shared.md', id);
	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('ok');
	expect(await code(arthur.engine.api.noteRetired(id, EMPTY_SV))).toBe('ok');
}, 60_000);

test('private while it was replaced: not shown to someone without access, nor to someone it is shared with afterwards', async () => {
	arthur.fs.put('Private.md', BODY);
	await world.settle();
	const id = await idOf('Private.md');
	await arthur.engine.api.setPathSetting('file', id, 'hidden');
	await world.settle(2, false);
	expect(basia.fs.text('Private.md')).toBeUndefined();
	await arthurSplits('Private.md', id);

	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('not-found');
	// Shared now (past the sharing wait): she reads the note as it is, never what it was before she could.
	await arthur.engine.api.setPathSetting('file', id, null);
	await world.settle();
	expect(basia.fs.text('Private.md')).toBe(BODY + PASTE);
	expect(await code(basia.engine.api.noteState(core().segments.layout(id).keys[0], EMPTY_SV))).toBe('ok');
	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('not-found');
	expect(await code(arthur.engine.api.noteRetired(id, EMPTY_SV))).toBe('ok');
}, 60_000);

test('shared but still in the sharing wait when it was replaced: not shown, even once the wait is over', async () => {
	arthur.fs.put('Waiting.md', BODY);
	await world.settle();
	const id = await idOf('Waiting.md');
	await arthur.engine.api.setPathSetting('file', id, 'hidden');
	await world.settle(2, false);
	// Shared again, but the server holds that back for its wait, which this split doesn't let pass.
	await arthur.engine.api.setPathSetting('file', id, null);
	arthur.fs.put('Waiting.md', BODY + PASTE);
	await world.settle(1, false);
	await until(() => core().segments.layout(id).layout > 0, 15_000);
	expect(basia.fs.text('Waiting.md')).toBeUndefined();

	await world.settle();
	expect(basia.fs.text('Waiting.md')).toBe(BODY + PASTE);
	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('not-found');
}, 60_000);

test('could read it when it was replaced, but not any more: refused', async () => {
	arthur.fs.put('Withdrawn.md', BODY);
	await world.settle();
	const id = await idOf('Withdrawn.md');
	expect(basia.fs.text('Withdrawn.md')).toBe(BODY);
	await arthurSplits('Withdrawn.md', id);
	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('ok');
	// Hidden from her now (at once: making something private never waits).
	await arthur.engine.api.setPathSetting('file', id, 'hidden');
	await world.settle(2, false);
	expect(basia.fs.text('Withdrawn.md')).toBeUndefined();
	expect(await code(basia.engine.api.noteRetired(id, EMPTY_SV))).toBe('not-found');
	expect(await code(arthur.engine.api.noteRetired(id, EMPTY_SV))).toBe('ok');
}, 60_000);
