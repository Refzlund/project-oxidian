import { afterAll, beforeAll, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, Api, type DeviceInfo } from '@oxidian/sync-client';
import { parseInkDay } from '@oxidian/drawing/ink-day';
import type { StrokeElement } from '@oxidian/drawing/model';
import { parseFilter } from '@oxidian/filters';
import { addressFingerprint } from '../src/core/locations';
import { online, until, World, type TestDevice } from './harness';

/**
 * The companion app's server calls: command ids, `set-properties`, `add-note` by title, `delete-note`, `ink`,
 * where a phone may write, find-notes, linked locations, Ink text and reminder reports. Each goes through the real
 * router and vault, with Obsidian (the laptop) syncing alongside.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
let phone: Api;
let phoneInfo: DeviceInfo;

/** A call the typed client doesn't have yet: the route's raw HTTP answer, signed in as `api`'s device. */
async function raw(api: Api, info: DeviceInfo, rest: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
	const token = await (api as unknown as { session(): Promise<string> }).session();
	const headers = new Headers(init.headers);
	headers.set('authorization', `Bearer ${token}`);
	if (init.body) headers.set('content-type', 'application/json');
	const res = await fetch(`${info.server}/api/vaults/${info.vault}/${rest}`, { ...init, headers });
	return { status: res.status, body: await res.json() };
}

/** A POST with a JSON body, through `raw`. */
const post = (api: Api, info: DeviceInfo, rest: string, body: unknown) => raw(api, info, rest, { method: 'POST', body: JSON.stringify(body) });
/** A widget command, sent by the phone unless another device is named. */
const command = (cmd: Record<string, unknown>, api = phone, info = phoneInfo) => post(api, info, 'widget', { cmd });

/** A pen stroke in a day's units, as the app sends it. */
const stroke = (id: string, x = 10): StrokeElement => ({ id, type: 'stroke', x, y: 10, w: 20, h: 5, points: [[0, 0, 0.5], [20, 5, 0.5]], size: 2 });

/** A live file as a device's person sees it, by path. */
const fileOf = (d: TestDevice, path: string) => d.engine.api.snapshot().then((s) => s.files.find((f) => f.path === path && !f.deleted));

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const keys = keysFrom(await generateKeys());
	phoneInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, ['Lists']), deviceName: "Arthur's phone" }, keys);
	phone = new Api(fetch, phoneInfo, keys, Date.now);
	laptop.fs.put('Calendar/Calendars.md', '---\nCalendars:\n  - Main, 4f6bed\nInk Folder: Calendar/Handwriting\n---\n');
	laptop.fs.put('Lists/shopping.md', '# Shopping\n- [ ] milk\n');
	laptop.fs.put(
		'Calendar/Gym.md',
		'---\n# weekly\nStart: 2026-12-04T07:00\nEnd: 2026-12-04T08:00 # an hour\nRepeat: every week on Friday\nRepeat Pauses:\n  - 2026-12-25\nReminders: [10 minutes before]\n---\nBring shoes.\n'
	);
	await world.settle();
});
afterAll(() => world.stop());

test('pairing (with the folders an older Obsidian sent) answers with no folders; the key reads itself back', async () => {
	expect(phoneInfo).not.toHaveProperty('folders');
	// The claim answer and the device call both name the person, so the app can show who it is paired as.
	expect((phoneInfo as DeviceInfo & { personName?: string }).personName).toBe('Arthur');
	const me = await raw(phone, phoneInfo, 'device');
	// `folders: []`: an older phone app reads it, and takes an empty list as "nothing hidden".
	expect(me.body).toEqual({ deviceId: phoneInfo.deviceId, personId: laptop.info.personId, personName: 'Arthur', name: "Arthur's phone", kind: 'widget', folders: [] });
	expect((await raw(basia.engine.api, basia.info, 'device')).body).toMatchObject({ personId: basia.info.personId, personName: 'Basia', kind: 'full', folders: null });
	const people = await laptop.engine.api.people();
	const listed = people.devices.find((d) => d.deviceId === phoneInfo.deviceId)!;
	expect(listed.kind).toBe('widget');
	expect(listed).not.toHaveProperty('folders');
});

test('a command sent twice with the same id changes the note once and answers the same both times', async () => {
	const shopping = (await fileOf(laptop, 'Lists/shopping.md'))!;
	const first = await command({ t: 'add-task', id: 'cmd-1', fileId: shopping.fileId, text: 'butter' });
	const again = await command({ t: 'add-task', id: 'cmd-1', fileId: shopping.fileId, text: 'butter' });
	expect(first).toEqual({ status: 200, body: { fileId: shopping.fileId } });
	expect(again).toEqual(first);
	await world.settle();
	expect(laptop.fs.text('Lists/shopping.md')).toBe('# Shopping\n- [ ] milk\n- [ ] butter\n');
	// Another id is another command.
	await command({ t: 'add-task', id: 'cmd-2', fileId: shopping.fileId, text: 'butter' });
	await world.settle();
	expect(laptop.fs.text('Lists/shopping.md')).toBe('# Shopping\n- [ ] milk\n- [ ] butter\n- [ ] butter\n');
});

test('set-properties edits only its lines, live in an open editor, and two phones adding pauses both keep theirs', async () => {
	const gym = (await fileOf(laptop, 'Calendar/Gym.md'))!;
	const live = (await laptop.engine.openNote('Calendar/Gym.md'))!;
	await until(() => (laptop.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(live.fileId));
	const set = await command({ t: 'set-properties', id: 'p1', fileId: gym.fileId, set: { start: '2026-12-04T07:30' }, expect: { Start: '2026-12-04T07:00' } });
	expect(set).toEqual({ status: 200, body: { fileId: gym.fileId } });
	await until(() => live.text.toString().includes('Start: 2026-12-04T07:30\n'));
	// A second phone of the same person, at the same time as the first.
	const keys = keysFrom(await generateKeys());
	const otherInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, ['Calendar']), deviceName: 'Tablet' }, keys);
	const other = new Api(fetch, otherInfo, keys, Date.now);
	const [a, b] = await Promise.all([
		command({ t: 'set-properties', fileId: gym.fileId, add: { 'Repeat Pauses': ['2027-01-01'] } }),
		command({ t: 'set-properties', fileId: gym.fileId, add: { 'repeat pauses': ['2027-01-08'] } }, other, otherInfo)
	]);
	expect([a.status, b.status]).toEqual([200, 200]);
	await until(() => live.text.toString().includes('2027-01-08') && live.text.toString().includes('2027-01-01'));
	live.close();
	await world.settle();
	const text = laptop.fs.text('Calendar/Gym.md')!;
	expect(text.split('Repeat Pauses:')[0]).toBe('---\n# weekly\nStart: 2026-12-04T07:30\nEnd: 2026-12-04T08:00 # an hour\nRepeat: every week on Friday\n');
	expect(text).toContain('Repeat Pauses:\n  - 2026-12-25\n');
	expect(text).toContain('Reminders: [10 minutes before]\n---\nBring shoes.\n');
	expect(text.match(/  - 2027-01-0[18]\n/g)!.sort()).toEqual(['  - 2027-01-01\n', '  - 2027-01-08\n']);
});

test('a set on a property changed elsewhere is refused with the current value, and nothing is written', async () => {
	const gym = (await fileOf(laptop, 'Calendar/Gym.md'))!;
	const before = laptop.fs.text('Calendar/Gym.md');
	const refused = await command({ t: 'set-properties', id: 'stale', fileId: gym.fileId, set: { Start: '2026-12-04T09:00', Title: 'Gym!' }, add: { Reminders: ['1 hour before'] }, expect: { Start: '2026-12-04T07:00' } });
	expect(refused).toEqual({ status: 409, body: { error: 'changed', current: { Start: '2026-12-04T07:30' } } });
	await world.settle();
	expect(laptop.fs.text('Calendar/Gym.md')).toBe(before);
	// A refused command isn't remembered: the same id with the value it now sees goes through.
	const ok = await command({ t: 'set-properties', id: 'stale', fileId: gym.fileId, remove: ['repeat'], expect: { Start: 'anything: not set, not checked' } });
	expect(ok.status).toBe(200);
	await world.settle();
	expect(laptop.fs.text('Calendar/Gym.md')).not.toContain('Repeat: every week');
});

test('add-note takes lists, and names the note from its title the calendar way', async () => {
	const gym = await command({ t: 'add-note', folder: 'Calendar/Entries', title: 'Gym', properties: { Start: '2026-12-11T18:00', Reminders: ['10 minutes before', '1 hour before'] } });
	expect(gym.body.path).toBe('Calendar/Entries/Gym.md');
	const second = await command({ t: 'add-note', folder: 'Calendar/Entries', title: 'Gym', properties: { Start: '2026-12-11T19:00' } });
	expect(second.body.path).toBe('Calendar/Entries/Gym 2026-12-11.md');
	const slash = await command({ t: 'add-note', folder: 'Calendar/Entries', title: 'Lunch w/ Oliver', properties: { Start: '2026-12-12' } });
	expect(slash.body.path).toBe('Calendar/Entries/Lunch w Oliver.md');
	const untitled = await command({ t: 'add-note', folder: 'Calendar/Entries', title: '', properties: { Start: '2026-12-12T10:00' } });
	expect(untitled.body.path).toBe('Calendar/Entries/Event 2026-12-12 10.00.md');
	await world.settle();
	expect(laptop.fs.text('Calendar/Entries/Gym.md')).toBe('---\nStart: 2026-12-11T18:00\nReminders:\n  - 10 minutes before\n  - 1 hour before\n---\n');
	expect(laptop.fs.text('Calendar/Entries/Gym 2026-12-11.md')).toBe('---\nStart: 2026-12-11T19:00\nTitle: Gym\n---\n');
	expect(laptop.fs.text('Calendar/Entries/Lunch w Oliver.md')).toBe('---\nStart: 2026-12-12\nTitle: Lunch w/ Oliver\n---\n');
	expect(laptop.fs.text('Calendar/Entries/Event 2026-12-12 10.00.md')).toBe('---\nStart: 2026-12-12T10:00\nTitle: ""\n---\n');
	expect((await command({ t: 'add-note', folder: 'Calendar' })).status).toBe(400);
});

test('delete-note deletes as a commit does, and the note can be brought back from the deleted files', async () => {
	const note = (await fileOf(laptop, 'Calendar/Entries/Gym 2026-12-11.md'))!;
	expect(await command({ t: 'delete-note', id: 'del-1', fileId: note.fileId })).toEqual({ status: 200, body: { fileId: note.fileId } });
	// A retry of a delete already done answers as the first did.
	expect(await command({ t: 'delete-note', id: 'del-1', fileId: note.fileId })).toEqual({ status: 200, body: { fileId: note.fileId } });
	await world.settle();
	expect(laptop.fs.text('Calendar/Entries/Gym 2026-12-11.md')).toBeFalsy();
	const deleted = await laptop.engine.api.deletedFiles();
	expect(deleted.find((f) => f.fileId === note.fileId)).toMatchObject({ path: 'Calendar/Entries/Gym 2026-12-11.md', kind: 'note' });
	expect((await laptop.engine.api.noteVersions(note.fileId)).versions.length).toBeGreaterThan(0);
	// Without rights: Basia's note, which Arthur may only read.
	await basia.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Calendar/Basia")', who: [laptop.info.personId], level: 'read' }]);
	basia.fs.put('Calendar/Basia/Dinner.md', '---\nStart: 2026-12-20\n---\n');
	await world.settle();
	const dinner = (await fileOf(laptop, 'Calendar/Basia/Dinner.md'))!;
	expect((await command({ t: 'delete-note', fileId: dinner.fileId })).body).toEqual({ error: 'forbidden' });
	expect((await command({ t: 'set-properties', fileId: dinner.fileId, set: { Start: '2026-12-21' } })).body).toEqual({ error: 'forbidden' });
});

test('ink: the first stroke makes the day note in the Ink Folder, two phones keep both, the last removed deletes it', async () => {
	const first = await command({ t: 'ink', id: 'ink-1', day: '2026-12-11', height: 240, add: [stroke('aaaa1111')] });
	expect(first.body).toMatchObject({ path: 'Calendar/Handwriting/2026-12-11.md', deleted: false });
	await world.settle();
	const text = laptop.fs.text('Calendar/Handwriting/2026-12-11.md')!;
	expect(text.startsWith('---\nStart: 2026-12-11\nInk: true\noxidian-drawing: true\n---\n')).toBe(true);
	expect(parseInkDay(text).day).toEqual([100, 240]);
	// Two phones writing on the same day at once.
	await Promise.all([command({ t: 'ink', day: '2026-12-11', add: [stroke('bbbb2222', 30)] }), command({ t: 'ink', day: '2026-12-11', add: [stroke('cccc3333', 50)] })]);
	// The same id again replaces that stroke (a lasso move), never doubles it.
	await command({ t: 'ink', day: '2026-12-11', add: [stroke('aaaa1111', 70)] });
	await world.settle();
	const day = parseInkDay(laptop.fs.text('Calendar/Handwriting/2026-12-11.md')!);
	expect(day.strokes.map((s) => s.id).sort()).toEqual(['aaaa1111', 'bbbb2222', 'cccc3333']);
	expect(day.strokes.find((s) => s.id === 'aaaa1111')!.x).toBe(70);
	expect(day.day).toEqual([100, 240]);
	// Too much for one day: refused, and the note is as it was.
	const big = { ...stroke('dddd4444'), points: Array.from({ length: 30_000 }, (_, i) => [i, i, 0.5]) };
	expect((await command({ t: 'ink', day: '2026-12-11', add: [big] })).body).toEqual({ error: 'too-large' });
	expect((await command({ t: 'ink', day: '2026-12-11', add: [{ id: 'x', type: 'stroke' }] })).body).toEqual({ error: 'bad-request' });
	const gone = await command({ t: 'ink', day: '2026-12-11', remove: ['aaaa1111', 'bbbb2222', 'cccc3333'] });
	expect(gone.body).toMatchObject({ deleted: true });
	await world.settle();
	expect(laptop.fs.text('Calendar/Handwriting/2026-12-11.md')).toBeFalsy();
	// Removing from a day with no note changes nothing.
	expect((await command({ t: 'ink', day: '2026-12-12', remove: ['zz'] })).body).toEqual({ fileId: null, path: 'Calendar/Handwriting/2026-12-12.md', deleted: false });
});

test('ink: a line in the day’s note that is nested too deep to be written again stays in it as it is, and the phone goes on writing', async () => {
	const path = 'Calendar/Handwriting/2026-12-15.md';
	const deep = `{"id":"deep","type":"stroke","x":1,"y":1,"w":2,"h":2,"size":2,"points":[[0,0,0.5],[2,2,0.5]],"more":${'['.repeat(50_000)}${']'.repeat(50_000)}}`;
	laptop.fs.put(path, `---\nStart: 2026-12-15\nInk: true\noxidian-drawing: true\n---\n\`\`\`oxidian-drawing\n{"version":1,"day":[100,240]}\n${deep}\n${JSON.stringify(stroke('aaaa1111'))}\n\`\`\`\n`);
	await world.settle();
	expect((await command({ t: 'ink', day: '2026-12-15', add: [stroke('bbbb2222', 30)] })).status).toBe(200);
	await world.settle();
	expect(parseInkDay(laptop.fs.text(path)!)).toMatchObject({ day: [100, 240], strokes: [{ id: 'aaaa1111' }, { id: 'bbbb2222' }] });
	expect(laptop.fs.text(path)!.split('\n').filter((line) => line === deep)).toHaveLength(1);
	// With its other strokes gone, the note isn't: the line is still in it.
	expect((await command({ t: 'ink', day: '2026-12-15', remove: ['aaaa1111', 'bbbb2222'] })).body).toMatchObject({ deleted: false });
	await world.settle();
	expect(laptop.fs.text(path)).toContain(deep);
});

/** Lists in lists, `steps` of them. */
const nested = (steps: number): unknown => JSON.parse('['.repeat(steps) + ']'.repeat(steps));

// (mutants: the depth not looked at; brackets in a text counted; a limit that a deep filter doesn't pass)
test('a request with lists in lists deeper than anything Oxidian sends is refused, and does nothing; brackets in a text are only text', async () => {
	const day = '2026-12-14';
	expect(await command({ t: 'ink', day, add: [{ ...stroke('abcd1234'), more: nested(5000) }] })).toEqual({ status: 400, body: { error: 'bad-request' } });
	await world.settle();
	expect(laptop.fs.text(`Calendar/Handwriting/${day}.md`)).toBeFalsy();
	const body = `${'['.repeat(4000)}\n"${'{"'.repeat(4000)}\\`;
	expect((await command({ t: 'add-note', folder: 'Lists', name: 'Brackets', body })).status).toBe(200);
	await world.settle();
	expect(laptop.fs.text('Lists/Brackets.md')).toContain(body);

	// The deepest filter that is read (@oxidian/filters, `DEEPEST`): in a rule, and in what a device asks for.
	const groups = (deep: number) => JSON.parse(`${'{"and":['.repeat(deep)}"file.inFolder(\\"Nowhere\\")"${']}'.repeat(deep)}`);
	const filter = groups(500);
	expect([500, 501].map((deep) => parseFilter(groups(deep), 'rule').ok)).toEqual([true, false]);
	const { api } = basia.engine;
	const before = (await raw(api, basia.info, 'rules')).body.rules;
	expect(await post(api, basia.info, 'rules', { rules: [...before, { id: 'deep', filter, who: 'everyone', level: 'read' }] })).toEqual({ status: 200, body: { ok: true } });
	expect((await post(api, basia.info, 'subscriptions', { sub: { id: 'deep', filter } })).status).toBe(200);
	await api.setRules(before);
});

test('ink: an Ink Folder with a `..`, `.`, empty or hidden part is refused, even from a full device, and nothing is written', async () => {
	const calendars = laptop.fs.text('Calendar/Calendars.md')!;
	const before = (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path).sort();
	for (const folder of ['../../x', 'Calendar/../x', './Ink', 'Calendar//Ink', '.hidden/Ink', 'Calendar/.trash']) {
		laptop.fs.put('Calendar/Calendars.md', `---\nCalendars:\n  - Main, 4f6bed\nInk Folder: "${folder}"\n---\n`);
		await world.settle();
		const fromLaptop = await command({ t: 'ink', day: '2026-12-13', add: [stroke('eeee5555')] }, laptop.engine.api, laptop.info);
		expect([folder, fromLaptop.body]).toEqual([folder, { error: 'bad-request' }]);
	}
	laptop.fs.put('Calendar/Calendars.md', calendars);
	await world.settle();
	expect((await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path).sort()).toEqual(before);
	// The positive control: the same command with a usable folder goes through.
	const ok = await command({ t: 'ink', day: '2026-12-13', add: [stroke('eeee5555')] }, laptop.engine.api, laptop.info);
	expect(ok.body).toMatchObject({ path: 'Calendar/Handwriting/2026-12-13.md', deleted: false });
	await command({ t: 'ink', day: '2026-12-13', remove: ['eeee5555'] }, laptop.engine.api, laptop.info);
	await world.settle();
});

test('add-note and ink write wherever the person may, as their Obsidian would, and never over a note they may only read', async () => {
	// Outside Calendar and Lists, the only folders an older Obsidian paired this phone with.
	const made = await command({ t: 'add-note', folder: 'Journal/2026', name: 'Phone thoughts', body: 'hello\n' });
	expect(made).toEqual({ status: 200, body: { fileId: expect.any(String), path: 'Journal/2026/Phone thoughts.md' } });
	// Basia's note that Arthur may only read (her rule from the delete-note test): there already, so not made.
	expect((await command({ t: 'add-note', folder: 'Calendar/Basia', name: 'Dinner' })).body).toMatchObject({ error: 'path-taken' });

	const calendars = laptop.fs.text('Calendar/Calendars.md')!;
	// An Ink Folder outside Calendar: the day note is made there.
	laptop.fs.put('Calendar/Calendars.md', '---\nCalendars:\n  - Main, 4f6bed\nInk Folder: Handwriting\n---\n');
	await world.settle();
	expect((await command({ t: 'ink', day: '2026-12-22', add: [stroke('ffff6666')] })).body).toMatchObject({ path: 'Handwriting/2026-12-22.md', deleted: false });
	await world.settle();
	expect(laptop.fs.text('Handwriting/2026-12-22.md')).toContain('Ink: true');
	// One in Basia's read-only folder, where her day note is: refused, and hers is left as it was.
	basia.fs.put('Calendar/Basia/2026-12-21.md', '---\nStart: 2026-12-21\n---\nHer page\n');
	laptop.fs.put('Calendar/Calendars.md', '---\nCalendars:\n  - Main, 4f6bed\nInk Folder: Calendar/Basia\n---\n');
	await world.settle();
	expect((await command({ t: 'ink', day: '2026-12-21', add: [stroke('ffff7777')] })).body).toEqual({ error: 'forbidden' });
	await world.settle();
	expect(basia.fs.text('Calendar/Basia/2026-12-21.md')).toBe('---\nStart: 2026-12-21\n---\nHer page\n');
	laptop.fs.put('Calendar/Calendars.md', calendars);
	await world.settle();
});

test('set-properties edits beside a nested map, and refuses an edit that would break the YAML, leaving the note as it was', async () => {
	const original = '---\nStart: 2026-12-05T10:00\nPlace:\n  city: Aarhus\n  street: Banegårdspladsen\nTags: [x]\n---\nBody\n';
	laptop.fs.put('Calendar/Nested.md', original);
	await world.settle();
	const nested = (await fileOf(laptop, 'Calendar/Nested.md'))!;
	// Taking out `Place:` alone would leave its lines orphaned, and Obsidian would show no properties at all.
	expect((await command({ t: 'set-properties', fileId: nested.fileId, remove: ['Place'] })).body).toEqual({ error: 'bad-request' });
	await world.settle();
	expect(laptop.fs.text('Calendar/Nested.md')).toBe(original);
	expect((await command({ t: 'set-properties', fileId: nested.fileId, set: { Start: '2026-12-06T10:00' } })).body).toEqual({ fileId: nested.fileId });
	await world.settle();
	expect(laptop.fs.text('Calendar/Nested.md')).toBe(original.replace('2026-12-05T10:00', '2026-12-06T10:00'));
	// A note whose frontmatter isn't YAML is refused, untouched.
	const broken = '---\nStart: 2026-12-05T10:00\nStart: 2026-12-07T10:00\n---\nBody\n';
	laptop.fs.put('Calendar/Broken.md', broken);
	await world.settle();
	const brokenFile = (await fileOf(laptop, 'Calendar/Broken.md'))!;
	expect((await command({ t: 'set-properties', fileId: brokenFile.fileId, set: { Start: '2026-12-06T10:00' } })).body).toEqual({ error: 'bad-request' });
	await world.settle();
	expect(laptop.fs.text('Calendar/Broken.md')).toBe(broken);
});

test('Ink notes come with their text up to 256 KB; other notes keep the 64 KB limit', async () => {
	const filler = 'x'.repeat(100 * 1024);
	laptop.fs.put('Calendar/Handwriting/2026-11-01.md', `---\nStart: 2026-11-01\nInk: true\noxidian-drawing: true\n---\n${filler}\n`);
	laptop.fs.put('Calendar/Long.md', `---\nStart: 2026-11-01\n---\n${filler}\n`);
	await world.settle();
	const answer = (await post(phone, phoneInfo, 'subscriptions', { sub: { id: 'big', filter: 'file.inFolder("Calendar") && Start == "2026-11-01"', text: true } })).body;
	const byPath = Object.fromEntries(answer.items.map((i: { path: string; text?: string }) => [i.path, i.text?.length ?? null]));
	expect(byPath['Calendar/Handwriting/2026-11-01.md']).toBeGreaterThan(100 * 1024);
	expect(byPath['Calendar/Long.md']).toBeNull();
});

test('a linked Location sends the linked note address and coordinates, only when the person may read it', async () => {
	const address = 'Østergade 11G, 5492 Vissenbjerg';
	laptop.fs.put('Places/Work.md', `---\nLocation: ${address}\nLocation Coordinates: "55.3, 10.1 #${addressFingerprint(address)}"\nSecret: zanzibar\n---\nDoor code 1234\n`);
	laptop.fs.put('Places/Meeting room.md', '---\nLocation: "[[Work]]"\n---\n');
	laptop.fs.put('Calendar/Standup.md', '---\nStart: 2026-12-14T09:00\nLocation: "[[Meeting room]]"\n---\n');
	await basia.engine.api.setRules([
		{ id: 'ro', filter: 'file.inFolder("Calendar/Basia")', who: [laptop.info.personId], level: 'read' },
		{ id: 'h', filter: 'file.inFolder("Basia private")', who: [laptop.info.personId], level: 'hidden' }
	]);
	basia.fs.put('Basia private/Flat.md', '---\nLocation: Hidden street 1\n---\n');
	laptop.fs.put('Calendar/Visit.md', '---\nStart: 2026-12-15\nLocation: "[[Flat]]"\n---\n');
	await world.settle();
	const answer = (await post(phone, phoneInfo, 'subscriptions', { sub: { id: 'cal', filter: 'file.inFolder("Calendar") && (Start >= "2026-12-14")', props: ['Start', 'Location'] } })).body;
	const standup = answer.items.find((i: { path: string }) => i.path === 'Calendar/Standup.md');
	expect(standup.linkedLocation).toEqual({ address, coordinates: { lat: 55.3, lng: 10.1 } });
	const visit = answer.items.find((i: { path: string }) => i.path === 'Calendar/Visit.md');
	expect(visit.linkedLocation).toBeUndefined();
	const sent = JSON.stringify(answer);
	expect(sent).not.toContain('zanzibar');
	expect(sent).not.toContain('Door code');
	expect(sent).not.toContain('Hidden street');
	// The linked note moves: the event's item changes with it.
	laptop.fs.put('Places/Work.md', '---\nLocation: Vestergade 2\n---\n');
	await world.settle();
	const after = (await phone.subscription('cal')).items.find((i) => i.path === 'Calendar/Standup.md') as { linkedLocation?: unknown };
	expect(after.linkedLocation).toEqual({ address: 'Vestergade 2', coordinates: null });
});

test('locationProps: a place kept under another name is found by link and by alias, and only when the subscription names it', async () => {
	const address = 'Klostervej 3, 5000 Odense';
	// Not "Work": a link to [[Work]] would find Places/Work.md from the test above.
	laptop.fs.put('Sites/Office.md', `---\naliases: [HQ]\nPlace: ${address}\nPlace Coordinates: "55.4, 10.4 #${addressFingerprint(address)}"\n---\n`);
	laptop.fs.put('Calendar/Planning.md', '---\nStart: 2026-10-05T10:00\nPlace: "[[Office]]"\n---\n');
	laptop.fs.put('Calendar/Review.md', '---\nStart: 2026-10-05T14:00\nPlace: "[[HQ]]"\n---\n');
	await world.settle();
	const filter = 'file.inFolder("Calendar") && Start >= "2026-10-05" && Start < "2026-10-06"';
	const linkedOf = async (sub: Record<string, unknown>) => {
		const items: { path: string; linkedLocation?: unknown }[] = (await post(phone, phoneInfo, 'subscriptions', { sub })).body.items;
		return Object.fromEntries(items.map((i) => [i.path, i.linkedLocation ?? null]));
	};

	const place = { address, coordinates: { lat: 55.4, lng: 10.4 } };
	expect(await linkedOf({ id: 'place-names', filter, locationProps: ['Place'] })).toEqual({ 'Calendar/Planning.md': place, 'Calendar/Review.md': place });
	expect(await linkedOf({ id: 'place-default', filter })).toEqual({ 'Calendar/Planning.md': null, 'Calendar/Review.md': null });
});

/** Every page of a find-notes search, following `next`, as `api`'s device; with each page's `next`. */
async function findAll(api: Api, info: DeviceInfo, query: string): Promise<{ paths: string[]; pages: number; nexts: string[] }> {
	const paths: string[] = [];
	const nexts: string[] = [];
	let after = '';
	for (let pages = 1; ; pages++) {
		const page = (await raw(api, info, `notes/find?${query}${after}`)).body;
		paths.push(...page.notes.map((n: { path: string }) => n.path));
		if (!page.more) return { paths, pages, nexts };
		nexts.push(page.next);
		after = `&after=${encodeURIComponent(page.next)}`;
	}
}

test('find-notes lists every note the person may see, anywhere, page by page past 200, and none hidden from them', async () => {
	for (let i = 0; i < 250; i++) laptop.fs.put(`Archive/Note ${String(i).padStart(3, '0')}.md`, `note ${i}\n`);
	// Sorted right after the first page's last note: a hidden note there must not leak through `next` either.
	basia.fs.put('Archive/Note 199b.md', '---\nPrivate: true\n---\nzanzibar\n');
	laptop.fs.put('Archive/Board.canvas', '{"nodes":[],"edges":[]}');
	await world.settle();
	const snapshot = (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted);
	// Premise: Arthur's full device sees no hidden note, and the canvas is a file of another kind.
	expect(snapshot.map((f) => f.path)).not.toContain('Archive/Note 199b.md');
	expect(snapshot.map((f) => f.path)).not.toContain('Basia private/Flat.md');
	expect(snapshot.find((f) => f.path === 'Archive/Board.canvas')?.kind).toBe('blob');
	const notes = snapshot.filter((f) => f.kind === 'note').map((f) => f.path);

	const all = await findAll(phone, phoneInfo, 'q=');
	// Exactly the notes his full device sees, each once, over pages; the first holds 200.
	expect([...all.paths].sort()).toEqual([...notes].sort());
	expect(all.pages).toBe(2);
	expect(all.paths.slice(0, 200)).toEqual(Array.from({ length: 200 }, (_, i) => `Archive/Note ${String(i).padStart(3, '0')}.md`));
	expect(all.nexts.join('\n').toLowerCase()).not.toContain('199b');
	// The same pages as a full device of his gets.
	expect(await findAll(laptop.engine.api, laptop.info, 'q=')).toEqual(all);

	// A search: on the path, any capitals, anywhere in the vault; hidden notes never match.
	const shop = (await raw(phone, phoneInfo, `notes/find?q=${encodeURIComponent('SHOP')}`)).body;
	expect(shop).toEqual({ notes: [{ fileId: (await fileOf(laptop, 'Lists/shopping.md'))!.fileId, path: 'Lists/shopping.md', basename: 'shopping' }], more: false });
	expect((await raw(phone, phoneInfo, 'notes/find?q=work')).body.notes.map((n: { path: string }) => n.path)).toEqual(['Places/Work.md']);
	expect((await raw(phone, phoneInfo, 'notes/find?q=flat')).body.notes).toEqual([]);
	expect((await findAll(phone, phoneInfo, 'q=199')).paths).toEqual(['Archive/Note 199.md']);

	// By id, without paging the vault: where a widget's note is now; nothing for a note hidden from the person.
	const last = (await fileOf(laptop, 'Archive/Note 249.md'))!.fileId;
	expect((await raw(phone, phoneInfo, `notes/find?q=&id=${last}`)).body).toEqual({ notes: [{ fileId: last, path: 'Archive/Note 249.md', basename: 'Note 249' }], more: false });
	const hidden = (await basia.engine.api.snapshot()).files.find((f) => f.path === 'Archive/Note 199b.md')!.fileId;
	expect((await raw(phone, phoneInfo, `notes/find?q=&id=${hidden}`)).body).toEqual({ notes: [], more: false });

	// Other kinds only when asked for.
	expect((await raw(phone, phoneInfo, 'notes/find?q=board')).body.notes).toEqual([]);
	expect((await raw(phone, phoneInfo, 'notes/find?q=board&kinds=blob')).body.notes.map((n: { path: string }) => n.path)).toEqual(['Archive/Board.canvas']);
	expect((await raw(phone, phoneInfo, 'notes/find?q=archive/board&kinds=note,blob')).body.notes.map((n: { path: string }) => n.path)).toEqual(['Archive/Board.canvas']);
	expect((await raw(phone, phoneInfo, 'notes/find?q=&kinds=folder')).body).toEqual({ error: 'bad-request' });
	expect((await raw(phone, phoneInfo, 'notes/find?q=&after=not-ours')).body).toEqual({ error: 'bad-request' });
	expect((await raw(phone, phoneInfo, `notes/find?q=&after=${encodeURIComponent('[1,2]')}`)).body).toEqual({ error: 'bad-request' });
	// 250 notes synced and paged over HTTP: more than the default 5 s on a busy machine.
}, 60_000);

test("folders sent by an older Obsidian change nothing: its folder tick is answered as done, and the key still sees all", async () => {
	expect(await post(laptop.engine.api, laptop.info, 'devices/folders', { deviceId: phoneInfo.deviceId, folders: ['Places'] })).toEqual({ status: 200, body: { folders: [] } });
	await phone.subscribe({ id: 'every', filter: 'file.name != ""' });
	const paths = (await phone.subscription('every')).items.map((i) => i.path);
	expect(paths).toEqual(expect.arrayContaining(['Lists/shopping.md', 'Places/Work.md', 'Journal/2026/Phone thoughts.md']));
});

test('reminder reports: the phone tells, its person full devices read the latest', async () => {
	const until = Date.UTC(2026, 11, 25);
	expect(await post(phone, phoneInfo, 'reminder-status', { on: true, plannedUntil: until })).toEqual({ status: 200, body: { ok: true } });
	const read = (await raw(laptop.engine.api, laptop.info, 'reminder-status')).body;
	expect(read.phones).toEqual([{ deviceId: phoneInfo.deviceId, name: "Arthur's phone", on: true, plannedUntil: until, at: expect.any(Number) }]);
	// Someone else's devices never see it; the phone's key can't read reports.
	expect((await raw(basia.engine.api, basia.info, 'reminder-status')).body).toEqual({ phones: [] });
	expect((await raw(phone, phoneInfo, 'reminder-status')).body).toEqual({ error: 'forbidden' });
});

test("a phone's report names the calendars whose reminder rules it rings, until it says otherwise or nothing", async () => {
	const until = Date.UTC(2026, 11, 25);
	const said = async (report: Record<string, unknown>) => {
		expect((await post(phone, phoneInfo, 'reminder-status', { on: true, plannedUntil: until, fetchedAgo: 1200, ...report })).status).toBe(200);
		const [status, ...more] = (await raw(laptop.engine.api, laptop.info, 'reminder-status')).body.phones;
		expect(more).toEqual([]);
		expect(status).toMatchObject({ on: true, plannedUntil: until });
		return status;
	};
	const ruleViews = [{ base: 'People/Family.base', view: 'Birthdays' }];
	expect((await said({ ruleViews })).ruleViews).toEqual(ruleViews);
	expect((await said({ ruleViews: [] })).ruleViews).toEqual([]);
	// An older app, and a list that isn't one: not said, also when the report before said it.
	await said({ ruleViews });
	expect(await said({})).not.toHaveProperty('ruleViews');
	await said({ ruleViews });
	expect(await said({ ruleViews: [{ base: 'People/Family.base' }] })).not.toHaveProperty('ruleViews');
	// How long ago it began to fetch, taken off the server's time. Not said, it counts as five minutes. Not to be believed: Obsidian can't go by the calendars it names.
	const { at } = await said({ ruleViews, fetchedAgo: 0 });
	const hourAgo = (await said({ ruleViews, fetchedAgo: 3_600_000 })).at;
	expect(hourAgo).toBeGreaterThanOrEqual(at - 3_600_000);
	expect(hourAgo).toBeLessThan(at - 3_500_000);
	const unsaid = await said({ ruleViews, fetchedAgo: undefined });
	expect(unsaid.ruleViews).toEqual(ruleViews);
	expect(unsaid.at).toBeGreaterThanOrEqual(at - 300_000);
	expect(unsaid.at).toBeLessThan(at - 200_000);
	for (const fetchedAgo of [null, -1, 3_600_001, '5', {}]) {
		const status = await said({ ruleViews, fetchedAgo });
		expect([fetchedAgo, status.ruleViews, status.at >= at]).toEqual([fetchedAgo, undefined, true]);
	}
});

test('a widget key unpairs itself and is then refused', async () => {
	expect(await post(phone, phoneInfo, 'device/unpair', {})).toEqual({ status: 200, body: { ok: true } });
	expect((await phone.subscription('every').catch((e) => e)).code).toBe('revoked');
});
