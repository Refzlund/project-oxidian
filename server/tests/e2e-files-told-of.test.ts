import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { online, type TestDevice } from './harness';
import { DAY, PRIVATE, access, ada, alone, ben, has, joins, letGo, list, picture, send, start, tells, tooMuch, waits, world, write } from './waiting-files';

/*
	When somebody is told of an attachment that waits for them, and what becomes of those that were there before.
*/

setDefaultTimeout(60_000);
beforeEach(start);
afterEach(() => world.stop());

// ── When its owner is told ──

/** One that waits in a folder which others don't see yet. */
async function inShut(d = ada): Promise<void> {
	await letGo('![[boat.png]]', d);
	await picture('Shut/boat.png', d);
}

test('one that waits is told of as its folder stops being Private', async () => {
	await ada.engine.api.setPathSetting('folder', 'Shut', 'hidden');
	await inShut();
	expect(await list()).toEqual([]);
	expect(await tells(ada, () => ada.engine.api.setPathSetting('folder', 'Shut', null))).toBe(true);
	expect(await list()).toEqual([waits('Shut/boat.png')]);
	expect(has(ben, 'Shut/boat.png')).toBe(false);
});

test('and as their rules no longer keep it from others', async () => {
	await ada.engine.api.setRules([{ id: 'shut', filter: 'file.inFolder("Shut")', who: 'everyone', level: 'hidden' }]);
	await inShut();
	expect(await list()).toEqual([]);
	expect(await tells(ada, () => ada.engine.api.setRules([]))).toBe(true);
	expect(await list()).toEqual([waits('Shut/boat.png')]);
	expect(has(ben, 'Shut/boat.png')).toBe(false);
});

test('a folder or rules with none in them say nothing', async () => {
	await picture('Shut/tree.png');
	expect(
		await tells(ada, async () => {
			for (const level of ['hidden', null] as const) await ada.engine.api.setPathSetting('folder', 'Shut', level);
			await ada.engine.api.setRules([]);
		})
	).toBe(false);
});

test('one that waits is told of as somebody’s files go to the admin who removes them', async () => {
	const cleo = await joins('Cleo');
	await letGo('![[boat.png]]', ben);
	await picture('Pics/boat.png', ben);
	expect(await list(ben)).toEqual([waits()]);
	ben.online = false;
	expect(await tells(ada, () => ada.engine.api.removePerson(ben.info.personId))).toBe(true);
	expect(await list()).toEqual([waits()]);
	expect(has(cleo)).toBe(false);
});

test('so is one that only somebody removed had, however long ago', async () => {
	const cleo = await joins('Cleo');
	await ada.engine.api.setRules([{ id: 'album', filter: 'file.path == "Album.md"', who: [cleo.info.personId], level: 'hidden' }]);
	await letGo();
	await picture();
	await write(ada, 'Album.md', '![[boat.png]]\n');
	await write(ada, 'Album.md', 'nothing\n');
	expect([await list(), has(ben), has(cleo)]).toEqual([[], true, false]);
	world.server.advance(2 * DAY);
	world.server.core(world.vault).collectGarbage();
	ben.online = false;
	expect(await tells(ada, () => ada.engine.api.removePerson(ben.info.personId))).toBe(true);
	expect([await list(), has(cleo)]).toEqual([[waits()], false]);
});

test('nothing is said to somebody alone, until the first other person joins', async () => {
	await world.stop();
	await alone();
	expect(
		await tells(ada, async () => {
			await letGo();
			await picture();
			await ada.engine.stop();
			await online(ada);
		})
	).toBe(false);
	let first: TestDevice | undefined;
	expect(await tells(ada, async () => void (first = await joins('Cleo')))).toBe(true);
	expect(await list()).toEqual([waits()]);
	expect(has(first!)).toBe(false);
});

test('one that comes weeks later is listed as well', async () => {
	await letGo();
	world.server.advance(29 * DAY);
	await picture();
	expect(await list()).toEqual([waits()]);
});

// ── What was there before ──

/** A text that may name anything isn't taken. */
const anything = (first?: () => Promise<void>) => tooMuch('![[x.png]] '.repeat(5001), first);
const pictures = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('Pics/')).sort();

test('a text that may name anything stands for new attachments', async () => {
	await world.stop();
	await alone();
	await picture('Pics/new.png');
	await anything();
	const first = await joins('Cleo');
	await world.settle();
	expect(await list()).toEqual([waits('Pics/new.png')]);
	expect(pictures(first)).toEqual([]);
});

test('what others have by then doesn’t', async () => {
	await picture('Pics/had.png');
	await anything(async () => expect(await send(ada, 'Pics/new.png')).toMatchObject({ ok: true }));
	await world.settle();
	expect(await list()).toEqual([waits('Pics/new.png')]);
	const cleo = await joins('Cleo');
	await world.settle();
	expect([ben, cleo].map(pictures)).toEqual([['Pics/had.png'], ['Pics/had.png']]);
});

test('nor what a note shows, also once it shows it no more', async () => {
	const agent = await access('Pics');
	await write(ada, 'Album.md', '![[shown.png]]\n');
	await tooMuch('![[shown.png]] ![[new.png]]', async () => {
		for (const path of ['Pics/shown.png', 'Pics/new.png']) expect(await send(ada, path)).toMatchObject({ ok: true });
	});
	await world.settle();
	expect(await list()).toEqual([waits('Pics/new.png')]);
	await write(ada, 'Album.md', 'nothing\n');
	expect([ben, agent].map(pictures)).toEqual([['Pics/shown.png'], ['Pics/shown.png']]);
});

test('one that a Private note shows by now isn’t listed', async () => {
	await letGo();
	await picture();
	await write(ada, 'Trip.md', `${PRIVATE}![[boat.png]]\n`);
	expect([await list(), has(ben)]).toEqual([[], false]);
});

test('one that others got by a note is no longer listed, whatever becomes of that note', async () => {
	await letGo();
	await picture();
	await write(ada, 'Album.md', '![[boat.png]]\n');
	await write(ada, 'Album.md', 'nothing\n');
	expect([await list(), has(ben)]).toEqual([[], true]);
});

// ── An access without Private files ──

test('an access without Private files gets one once it is shared', async () => {
	await letGo();
	const agent = await access('Pics');
	await picture();
	expect(await list()).toEqual([waits()]);
	expect(has(agent)).toBe(false);
	await ada.engine.api.release((await ada.engine.api.heldFiles())[0].fileId);
	await world.settle();
	expect([await list(), has(agent), has(ben)]).toEqual([[], true, true]);
});

test('it goes by the same as one begins to wait', async () => {
	await world.stop();
	await alone();
	const agent = await access('Pics');
	await picture();
	expect(has(agent)).toBe(true);
	await tooMuch('![[boat.png]]');
	await world.settle();
	expect(await list()).toEqual([waits()]);
	expect(has(agent)).toBe(false);
});
