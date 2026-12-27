import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { fileAt } from './agent-harness';
import type { TestDevice } from './harness';
import { DAY, PRIVATE, access, ada, ben, embedsOf, has, joins, letGo, list, picture, save, send, sql, start, tells, timesTold, tooMuch, waits, world, write } from './waiting-files';

/*
	Attachments that no note of their owner's shows, beyond the ordinary (e2e-files-no-note-shows.test.ts): who changed the note, how its
	text came, and how many files it names.
*/

setDefaultTimeout(60_000);
beforeEach(start);
afterEach(() => world.stop());

// ── Who changed the note ──

/** A picture that is new, and is in an open note until `d` takes it out of there. */
async function takenOutBy(d: TestDevice, then: readonly string[] = []): Promise<boolean> {
	await write(ada, 'Album.md', '![[boat.png]]\n');
	return tells(ada, async () => {
		expect(await send(ada, 'Pics/boat.png')).toMatchObject({ ok: true });
		for (const text of ['nothing\n', ...then]) {
			save(d, 'Album.md', text);
			await world.settle(2, false);
			expect(ada.fs.text('Album.md')).toBe(text);
		}
	});
}

test('a new one that somebody else takes out of a note is listed, and its owner is told', async () => {
	expect(await takenOutBy(ben)).toBe(true);
	expect(await list()).toEqual([waits()]);
});

test('so is one that an access takes out of it', async () => {
	expect(await takenOutBy(await access(''))).toBe(true);
	expect(await list()).toEqual([waits()]);
});

test('its owner isn’t told of one that they take out of it themselves, but it’s listed', async () => {
	expect(await takenOutBy(ada, ['![[tree.png]]\n'])).toBe(false);
	expect(await list()).toEqual([waits()]);
});

test('but of another one with its name, where the note shows only one of them by then', async () => {
	await write(ada, 'Album.md', '![[boat.png]]\n');
	const isTold = await tells(ada, async () => {
		for (const path of ['Pics/boat.png', 'Other/boat.png']) expect(await send(ada, path)).toMatchObject({ ok: true });
		save(ada, 'Album.md', '![[Pics/boat.png]]\n');
		await world.settle(2, false);
	});
	expect(isTold).toBe(true);
	expect(await list()).toEqual([waits('Other/boat.png')]);
	expect(has(ben)).toBe(true);
});

test('of that one also when they are older than the note, and another note was changed meanwhile', async () => {
	await write(ada, 'Album.md', 'nothing\n');
	for (const path of ['Pics/boat.png', 'Other/boat.png']) expect(await send(ada, path)).toMatchObject({ ok: true });
	for (const [path, text] of [['Else.md', '![[tree.png]]\n'], ['Album.md', '![[boat.png]]\n']] as const) {
		save(ada, path, text);
		await world.settle(2, false);
	}
	const before = timesTold(ada);
	expect(before).toBeGreaterThan(0);
	await write(ada, 'Album.md', '![[Pics/boat.png]]\n');
	expect(timesTold(ada)).toBeGreaterThan(before);
	expect(await list()).toEqual([waits('Other/boat.png')]);
});

for (const includePrivate of [true, false])
	test(`one that an access ${includePrivate ? 'with' : 'without'} Private files makes, and then puts in an open note, is listed, and its person is told`, async () => {
		await letGo();
		await write(ada, 'Open/Album.md', 'mine\n');
		const agent = await access('Open', includePrivate);
		const isTold = await tells(ada, async () => {
			expect(await send(agent, 'Open/boat.png')).toMatchObject({ ok: true });
			save(agent, 'Open/Album.md', '![[boat.png]]\n');
			await world.settle(2, false);
		});
		expect(isTold).toBe(true);
		expect(await ada.engine.api.heldFiles()).toMatchObject([{ ...waits('Open/boat.png'), embedded: true }]);
	});

test('a note that somebody else changed, or an access of theirs: it counts for both, whoever has the picture', async () => {
	const cleo = await joins('Cleo');
	await ben.engine.api.setRules([{ id: 'trips', filter: 'file.hasTag("trip")', who: [cleo.info.personId], level: 'hidden' }]);
	const agent = await access('', true);
	for (const [name, editor] of [['boat', ada], ['tree', agent]] as const) {
		await write(ben, `${name}.md`, `#trip ![[${name}.png]]\n`);
		await write(editor, `${name}.md`, '#trip\n');
		expect(ben.fs.text(`${name}.md`)).toBe('#trip\n');
		await picture(`Ada/${name}.png`, ada);
		await picture(`Ben/${name}.png`, ben);
	}
	expect(await list(ada)).toEqual([waits('Ada/boat.png'), waits('Ada/tree.png')]);
	expect(await list(ben)).toEqual([waits('Ben/boat.png'), waits('Ben/tree.png')]);
});

// ── How the text came ──

test('a note that is kept as a whole file is one as well', async () => {
	expect(await send(ada, 'Trip.md', `${PRIVATE}![[boat.png]]\n`)).toMatchObject({ ok: true });
	expect(await send(ada, 'Trip.md', PRIVATE, await fileAt(ada, 'Trip.md'))).toMatchObject({ ok: true });
	await picture();
	expect(await list()).toEqual([waits()]);
});

test('so is one that isn’t taken', async () => {
	expect(await send(ben, 'Trip.md', 'here\n')).toMatchObject({ ok: true });
	await world.settle();
	const file = await fileAt(ada, 'Trip.md');
	await ben.engine.api.setPathSetting('file', file.fileId, 'hidden');
	expect(await send(ada, 'Trip.md', '![[boat.png]]\n', file)).toMatchObject({ ok: false, code: 'not-found' });
	await picture();
	expect(await list()).toEqual([waits()]);
});

for (const whole of [false, true])
	test(`and a new one, from the start${whole ? ', as a whole file' : ''}`, async () => {
		const text = '---\na: [\n---\n![[boat.png]]\n';
		if (whole) expect(await send(ada, 'Trip.md', text)).toMatchObject({ ok: true });
		else await write(ada, 'Trip.md', text);
		await picture();
		expect(await list()).toEqual([waits()]);
	});

// ── How many it names ──

test('a text with up to 500 embeds stands for those alone, one with more for any attachment', async () => {
	await letGo(embedsOf(500));
	await picture('Pics/p499.png');
	await picture('Pics/other.png');
	expect(await list()).toEqual([waits('Pics/p499.png')]);
	expect(has(ben, 'Pics/other.png')).toBe(true);

	await letGo(embedsOf(501));
	await picture('Pics/another.png');
	expect(await list()).toEqual([waits('Pics/another.png'), waits('Pics/p499.png')]);
	expect(has(ben, 'Pics/another.png')).toBe(false);
});

test('so does one with more that is kept on its device', async () => {
	await tooMuch(embedsOf(501));
	await picture('Pics/other.png');
	expect(await list()).toEqual([waits('Pics/other.png')]);
});

test('more than 5000 names of one person are any name, for them alone', async () => {
	const until = String(Date.now() + 90 * DAY);
	const names = () => sql().all<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'last-shown:%'").length;
	const fill = (n: number) => {
		for (let i = 0; i < n; i++) sql().run('INSERT INTO meta (key, value) VALUES (?, ?)', `last-shown:${ada.info.personId}:n${i}.png`, until);
	};
	fill(4999);
	await letGo();
	expect(names()).toBe(5000);
	await picture('Pics/other.png');
	expect(await list()).toEqual([]);

	await letGo('![[tree.png]]');
	expect(names()).toBe(1);
	await picture('Pics/another.png');
	await picture('Pics/bens.png', ben);
	expect(await list()).toEqual([waits('Pics/another.png')]);
	expect(has(ada, 'Pics/bens.png')).toBe(true);
});
