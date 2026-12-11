import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/**
 * Answers with only what changed: a phone woken by a push asks with the version it has (`?since=`) and gets the
 * items added or changed since and the ids removed, not the whole calendar again. Whenever the server can't be
 * sure (a version it never recorded changes for, a sorted or limited answer), it sends the whole answer instead.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;

const CALENDAR = { id: 'cal', filter: 'file.inFolder("Calendar") && note.Start', props: ['Start', 'title'] };
const note = (date: string, title: string) => `---\nStart: ${date}\ntitle: ${title}\n---\nbody\n`;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	laptop.fs.put('Calendar/a.md', note('2026-12-01', 'A'));
	laptop.fs.put('Calendar/b.md', note('2026-12-02', 'B'));
	laptop.fs.put('Calendar/c.md', note('2026-12-03', 'C'));
	await world.settle();
});
afterAll(() => world.stop());

const titles = (items: { props: Record<string, unknown> }[]) => items.map((i) => i.props.title).sort();

test('nothing changed: an empty answer at the same version', async () => {
	const first = await phone.engine.api.subscribe(CALENDAR);
	expect(titles(first.items)).toEqual(['A', 'B', 'C']);
	const again = await phone.engine.api.subscription('cal', first.version);
	expect(again).toMatchObject({ version: first.version, since: first.version, items: [], removed: [] });
});

test('one edit, one new note, one deletion: just those come back', async () => {
	const before = (await phone.engine.api.subscription('cal')).version;
	laptop.fs.put('Calendar/a.md', note('2026-12-01', 'A2'));
	laptop.fs.put('Calendar/d.md', note('2026-12-04', 'D'));
	laptop.fs.files.delete('Calendar/b.md');
	await world.settle();

	const changes = await phone.engine.api.subscription('cal', before);
	expect(changes.since).toBe(before);
	expect(changes.version).toBeGreaterThan(before);
	expect(titles(changes.items)).toEqual(['A2', 'D']);
	expect(changes.removed).toHaveLength(1);

	// Applying them to what the phone had gives the whole answer.
	const full = await phone.engine.api.subscription('cal');
	expect(titles(full.items)).toEqual(['A2', 'C', 'D']);
	expect(full.since).toBeUndefined();
});

test('merging the changes into what the phone had gives the whole answer, a note removed and made again included', async () => {
	const had = await phone.engine.api.subscription('cal');
	laptop.fs.files.delete('Calendar/c.md');
	await world.settle();
	laptop.fs.put('Calendar/c.md', note('2026-12-03', 'C again'));
	laptop.fs.put('Calendar/e.md', note('2026-12-05', 'E'));
	await world.settle();
	laptop.fs.files.delete('Calendar/e.md');
	await world.settle();

	const changes = await phone.engine.api.subscription('cal', had.version);
	expect(changes.since).toBe(had.version);
	// What the app does: drop the removed, then put each changed item in place of its old one.
	const merged = new Map(had.items.map((i) => [i.fileId, i]));
	for (const id of changes.removed ?? []) merged.delete(id);
	for (const item of changes.items) merged.set(item.fileId, item);
	const full = await phone.engine.api.subscription('cal');
	expect(titles([...merged.values()])).toEqual(titles(full.items));
	expect(titles(full.items)).toEqual(['A2', 'C again', 'D']);
});

test('a version from before the subscription was registered again, or from the future: the whole answer', async () => {
	const now = (await phone.engine.api.subscription('cal')).version;
	expect((await phone.engine.api.subscription('cal', now + 5)).since).toBeUndefined();
	const again = await phone.engine.api.subscribe(CALENDAR);
	expect((await phone.engine.api.subscription('cal', again.version - 1)).since).toBeUndefined();
	expect((await phone.engine.api.subscription('cal', again.version)).since).toBe(again.version);
});

test('a sorted or limited answer always comes whole: a change moves others in or out of view', async () => {
	const sorted = await phone.engine.api.subscribe({ id: 'sorted', filter: CALENDAR.filter, props: ['Start'], sort: { prop: 'Start' }, limit: 2 });
	expect((await phone.engine.api.subscription('sorted', sorted.version)).since).toBeUndefined();
});
