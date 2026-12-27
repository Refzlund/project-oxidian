import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { applyChange } from '@oxidian/notes';
import { LIMITS } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { online, randomBytes, until, World, type TestDevice } from './harness';

/*
	An attachment that no note of its owner's shows waits for them: it's in their list, they are told of it once it's there, and it is
	shared when they say so, or when a note that others read shows it.
*/

setDefaultTimeout(30_000);
const DAY = 24 * 60 * 60 * 1000;
let world: World;
let ada: TestDevice;
let ben: TestDevice;
/** How often Ada was told that something waits for her. */
let told: number;

beforeEach(async () => {
	world = new World();
	ada = await world.setup('Ada');
	await online(ada);
	ben = await world.join(await ada.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	told = 0;
	ada.engine.on('waits-to-be-shared', () => void told++);
});
afterEach(() => world.stop());

const core = () => world.server.core(world.vault);
const sql = () => (core() as unknown as { sql: Sql }).sql;
const write = async (path: string, content: string | Uint8Array) => {
	ada.fs.put(path, content);
	ada.engine.fileChanged(path);
	await world.settle();
};
const picture = (path = 'Pics/boat.png') => write(path, randomBytes(3000, path.length));
const list = async () => (await ada.engine.api.heldFiles()).map(({ path, reason, unshown }) => ({ path, reason, unshown }));
const BOAT = { path: 'Pics/boat.png', reason: 'held', unshown: true } as const;
const has = (device: TestDevice, path = 'Pics/boat.png') => device.fs.files.has(path);

/** A note that was there with the picture in it, and goes on without. */
async function letGo(text = '---\nPrivate: true\n---\n') {
	await write('Trip.md', `${text}![[boat.png]]\n`);
	await write('Trip.md', text);
}

test('one that a note has let go of is listed and told of until its owner shares it', async () => {
	await letGo();
	const before = told;
	await picture();
	expect(await list()).toEqual([BOAT]);
	expect(told).toBeGreaterThan(before);
	const { entries } = await ada.engine.api.sharingTree();
	expect(entries.filter((entry) => entry.mine?.unshown).map((entry) => entry.path)).toEqual(['Pics/boat.png']);

	await ada.engine.api.release((await ada.engine.api.heldFiles())[0].fileId);
	await world.settle();
	expect(await list()).toEqual([]);
	expect(has(ben)).toBe(true);
	expect((await ada.engine.api.sharingTree()).entries.some((entry) => entry.mine?.unshown)).toBe(false);
	// Whoever comes later gets it as well.
	const cleo = await world.join(await ada.engine.api.invite('person'), 'Cleo', "Cleo's laptop", 'Cleo');
	await online(cleo);
	await world.settle();
	expect(has(cleo)).toBe(true);
});

test('so is one whose note was deleted; a note that others read shows it to them', async () => {
	await write('Trip.md', '---\nPrivate: true\n---\n![](Pics/boat.png)\n');
	ada.fs.files.delete('Trip.md');
	ada.engine.fileDeleted('Trip.md');
	await world.settle();
	await picture();
	expect(await list()).toEqual([BOAT]);

	await write('Album.md', '![[Pics/boat.png]]\n');
	await world.settle();
	expect(await list()).toEqual([]);
	expect(has(ben)).toBe(true);
});

test('so is one whose text is kept on its device', async () => {
	await write('Trip.md', 'here\n');
	const note = (await ada.engine.openNote('Trip.md'))!;
	const id = ada.engine.fileIdOf('Trip.md');
	await until(() => (ada.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id!));
	applyChange(note.segments(), 0, 0, `![[boat.png]]\n${'y'.repeat(LIMITS.segmentHardCap + 10)}`, 'editor');
	await until(() => ada.events.some((e) => e.type === 'refused'));
	note.close();
	await picture();
	expect(await list()).toEqual([BOAT]);
});

test('its owner hears of it again as they come back, for as long as it waits', async () => {
	await letGo();
	await picture();
	await ada.engine.stop();
	const before = told;
	await online(ada);
	await world.settle();
	expect(told).toBeGreaterThan(before);
});

test('one that begins to wait in the open as its folder isn\'t Private any more, or it is moved out of it, is told of', async () => {
	await letGo();
	await ada.engine.api.setPathSetting('folder', 'Pics', 'hidden');
	await picture();
	expect(await list()).toEqual([]);
	told = 0;
	await ada.fs.rename('Pics/boat.png', 'Open/boat.png');
	ada.engine.fileRenamed('Pics/boat.png', 'Open/boat.png');
	await world.settle();
	expect(await list()).toEqual([{ ...BOAT, path: 'Open/boat.png' }]);
	expect(told).toBeGreaterThan(0);
	expect(has(ben, 'Open/boat.png')).toBe(false);
});

test('its owner took one out of a note: it is listed, and they are told of another one of that name', async () => {
	// (Nobody has them yet, as they are new.)
	ada.fs.put('Album.md', '![[Pics/boat.png]]\n![[tree.png]]\n');
	ada.engine.fileChanged('Album.md');
	for (const [i, path] of ['Pics/boat.png', 'More/boat.png'].entries()) {
		ada.fs.put(path, randomBytes(3000, i));
		ada.engine.fileChanged(path);
	}
	await world.settle(2, false);
	ada.fs.put('Album.md', '![[tree.png]]\n');
	ada.engine.fileChanged('Album.md');
	await world.settle(2, false);
	await world.settle();
	expect((await list()).map(({ path }) => path)).toEqual(['More/boat.png', 'Pics/boat.png']);
	expect(told).toBeGreaterThan(0);
});

test('one that a rule keeps from somebody, set while it is new, isn\'t listed', async () => {
	ada.fs.put('Pics/boat.png', randomBytes(3000, 1));
	ada.engine.fileChanged('Pics/boat.png');
	await world.settle(2, false);
	const [{ personId }] = (await ada.engine.api.people()).people.filter(({ name }) => name === 'Ben');
	await ada.engine.api.setRules([{ filter: 'file.inFolder("Pics")', who: [personId], level: 'hidden' }] as never);
	await world.settle();
	expect([await list(), told, has(ben)]).toEqual([[], 0, false]);
});

test('one that waits for the edits of its device first is told of once they are here', async () => {
	await letGo();
	await picture();
	const { sharing } = core() as unknown as { sharing: { marked(device: string, mark: number): void } };
	sql().run("UPDATE files SET wait_device = 'phone', wait_mark = 7 WHERE path = ?", BOAT.path);
	expect(await list()).toEqual([{ ...BOAT, reason: 'waiting', unshown: undefined }] as never);
	told = 0;
	sharing.marked('phone', 7);
	core().tellRescoped();
	await until(() => told > 0);
	expect(await list()).toEqual([BOAT]);
});

test('one that came up while the embeds of other notes changed is listed and told of too', async () => {
	// (Nobody has it yet, as it's new.)
	ada.fs.put('Pics/boat.png', randomBytes(3000, 1));
	ada.engine.fileChanged('Pics/boat.png');
	await world.settle(2, false);
	ada.fs.put('Album.md', '![[other.png]]\n');
	ada.engine.fileChanged('Album.md');
	await world.settle(2, false);
	await world.settle();
	expect(await list()).toEqual([BOAT]);
	expect(told).toBeGreaterThan(0);
	await ada.engine.api.release((await ada.engine.api.heldFiles())[0].fileId);
	await world.settle();
	expect([await list(), has(ben)]).toEqual([[], true]);
});

test('any other new one is shared as ever, and nothing is said of it', async () => {
	await letGo('');
	await picture();
	await write('Album.md', '![[Pics/tree.png]]\n');
	await picture('Pics/tree.png');
	await picture('Pics/alone.png');
	expect(['Pics/boat.png', 'Pics/tree.png', 'Pics/alone.png'].map((path) => has(ben, path))).toEqual([true, true, true]);
	expect([await list(), told]).toEqual([[], 0]);
});

test('what is kept of names is cleared; one that waits goes on waiting', async () => {
	await letGo();
	await picture();
	world.server.advance(31 * DAY);
	core().collectGarbage();
	expect(sql().all("SELECT key FROM meta WHERE key LIKE 'last-shown:%'")).toEqual([]);
	expect(await list()).toEqual([BOAT]);

	// Nothing is kept of one that is gone.
	ada.fs.files.delete('Pics/boat.png');
	ada.engine.fileDeleted('Pics/boat.png');
	await world.settle();
	expect(await list()).toEqual([]);
	world.server.advance(DAY);
	core().collectGarbage();
	expect(sql().all("SELECT key FROM meta WHERE key LIKE 'waits-unshown:%'")).toEqual([]);
});
