import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { SubscriptionItem } from '@oxidian/protocol';
import { online, World, type TestDevice } from './harness';

/**
 * Lenient subscriptions in Obsidian's whole Bases language, through the real router and vault: links compared by
 * the files they lead to, among the files the subscriber may see only; a view's base named by `base`, whose
 * formulas then work and which `this` names; and a base that changes, worked out again.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

type Answer = { id: string; version: number; items: SubscriptionItem[]; skipped?: string[]; unread?: number };
const paths = (a: Answer) => a.items.map((i) => i.path);
const note = (props: Record<string, string>) => `---\n${Object.entries(props).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;

/** A device's call to the vault, as a device makes it; the answer's body, or a failing status. */
async function call(device: TestDevice, rest: string, body?: unknown): Promise<unknown> {
	const api = device.engine.api as unknown as { session(): Promise<string> };
	const headers: Record<string, string> = { authorization: `Bearer ${await api.session()}` };
	if (body) headers['content-type'] = 'application/json';
	const res = await fetch(`${device.info.server}/api/vaults/${device.info.vault}/${rest}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
	const answer = await res.json();
	if (res.status !== 200) throw new Error(`${rest}: ${res.status} ${JSON.stringify(answer)}`);
	return answer;
}
/** A subscription made from a device (Arthur's laptop unless named); its first answer. */
const subscribe = (sub: Record<string, unknown>, device = arthur) => call(device, 'subscriptions', { sub }) as Promise<Answer>;

beforeAll(async () => {
	world = new World(undefined, false, { startAt: Date.UTC(2026, 11, 18, 12) });
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);

	arthur.fs.put('People/Zed Person.md', note({ Born: '1990-05-17' }));
	arthur.fs.put('Calendar/Dinner.md', note({ Title: 'Dinner', For: '"[[Zed Person|Zed]]"', Start: '2026-12-20T18:00', Summer: '2026-07-01T12:00' }));
	arthur.fs.put('Calendar/Lunch.md', note({ Title: 'Lunch', For: '"[[Someone Else]]"', Start: '2026-12-21T12:00' }));
	arthur.fs.put('Calendar/Views.base', 'formulas:\n  shout: note.Title.lower()\n  loop: formula.loop\nviews:\n  - type: table\n    name: All\n');
	// Basia's, and hidden from Arthur by her rule: a twin of Zed nearer the events, and a base of her own.
	basia.fs.put('Calendar/Zed Person.md', note({ tags: 'secret', Born: '1900-01-01' }));
	basia.fs.put('Calendar/Hers/Hers.base', 'formulas:\n  shout: note.Title.lower()\n');
	await world.settle();
	await basia.engine.api.setRules([{ id: 'b', filter: 'file.hasTag("secret") || file.inFolder("Calendar/Hers")', who: [arthur.info.personId], level: 'hidden' }]);
	await world.settle();
});
afterAll(() => world.stop());

test('the filter from the phone: an event For Zed is left out, as in Obsidian, by the file the link leads to', async () => {
	const a = await subscribe({ id: 'not-zed', filter: { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'For != link("Zed Person", "Zed")'] }, lenient: true });
	expect(paths(a)).toEqual(['Calendar/Lunch.md']);
	expect(a.skipped).toEqual([]);
});

test("a link resolves only to files the subscriber may see: Basia's hidden twin nearer the event is as if it didn't exist", async () => {
	// Obsidian takes the nearest file of that name; the nearest Arthur may see is People/Zed Person.md.
	const a = await subscribe({ id: 'zed-born', filter: { and: ['file.inFolder("Calendar")', 'For.asFile().properties.Born.year == 1990'] }, lenient: true });
	expect(paths(a)).toEqual(['Calendar/Dinner.md']);
	const probe = await subscribe({ id: 'probe', filter: { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'file("Calendar/Zed Person") == null'] }, lenient: true });
	expect(paths(probe)).toEqual(['Calendar/Dinner.md', 'Calendar/Lunch.md']);
	// Basia sees her own twin, the nearest of that name for her, born in 1900: resolving is per reader.
	expect(paths(await subscribe({ id: 'zed-born', filter: { and: ['file.inFolder("Calendar")', 'For.asFile().properties.Born.year == 1990'] }, lenient: true }, basia))).toEqual([]);
});

test("a view's base: its formulas work and `this` is the base; without it they're skipped, never guessed", async () => {
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'formula.shout == "dinner"', 'this.file.name == "Views.base"'] };
	const withBase = await subscribe({ id: 'formula', filter, lenient: true, base: 'Calendar/Views.base' });
	expect(paths(withBase)).toEqual(['Calendar/Dinner.md']);
	expect(withBase.skipped).toEqual([]);
	const without = await subscribe({ id: 'formula', filter, lenient: true });
	expect(paths(without)).toEqual(['Calendar/Dinner.md', 'Calendar/Lunch.md']);
	expect(without.skipped).toEqual(['formula.shout == "dinner"', 'this.file.name == "Views.base"']);
});

test("a base the subscriber may not see is as if none were named", async () => {
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'formula.shout == "dinner"'] };
	const hidden = await subscribe({ id: 'hers', filter, lenient: true, base: 'Calendar/Hers/Hers.base' });
	const missing = await subscribe({ id: 'none', filter, lenient: true, base: 'Calendar/Nowhere.base' });
	expect({ items: paths(hidden), skipped: hidden.skipped }).toEqual({ items: paths(missing), skipped: missing.skipped });
	expect(hidden.skipped).toEqual(['formula.shout == "dinner"']);
});

test('a formula that refers to itself leaves every note out, as Obsidian does, and is not a skipped part', async () => {
	const a = await subscribe({ id: 'loop', filter: { and: ['file.inFolder("Calendar")', { not: ['formula.loop'] }] }, lenient: true, base: 'Calendar/Views.base' });
	expect(a.items).toEqual([]);
	expect(a.skipped).toEqual([]);
});

test("a hidden file at the base's path changes nothing when it's edited, as if it didn't exist", async () => {
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'now() < date("2026-12-18T13:00")'] };
	const first = await subscribe({ id: 'hers-edit', filter, lenient: true, base: 'Calendar/Hers/Hers.base' });
	expect(paths(first)).toEqual(['Calendar/Dinner.md', 'Calendar/Lunch.md']);
	// Past the hour, which nothing rechecks before midnight: only working the subscription out again would see it.
	world.server.advance(60 * 60_000);
	basia.fs.put('Calendar/Hers/Hers.base', 'formulas:\n  shout: note.Title.lower() + "?"\n');
	await world.settle();
	const after = (await call(arthur, 'subscriptions/hers-edit')) as Answer;
	expect({ version: after.version, items: paths(after) }).toEqual({ version: first.version, items: paths(first) });
});

test("a note's modified time and size are the server's, not Obsidian's: skipped, never guessed", async () => {
	for (const leaf of ['file.mtime > now()', 'file.size > 1000000']) {
		const a = await subscribe({ id: 'stat', filter: { and: ['file.inFolder("Calendar")', 'file.ext == "md"', leaf] }, lenient: true });
		expect({ items: paths(a), skipped: a.skipped }).toEqual({ items: ['Calendar/Dinner.md', 'Calendar/Lunch.md'], skipped: [leaf] });
	}
});

test("a note's links are answered from its text and facts, when both parsers read them alike", async () => {
	const a = await subscribe({ id: 'links', filter: { and: ['file.inFolder("Calendar")', 'file.hasLink("Zed Person")'] }, lenient: true });
	expect({ items: paths(a), skipped: a.skipped }).toEqual({ items: ['Calendar/Dinner.md'], skipped: [] });
});

test("a base moved to the path the subscription names works it out again", async () => {
	arthur.fs.put('Calendar/Draft.base', 'formulas:\n  shout: note.Title.lower()\n');
	await world.settle();
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'formula.shout == "dinner"'] };
	const before = await subscribe({ id: 'later', filter, lenient: true, base: 'Calendar/Later.base' });
	expect(paths(before)).toEqual(['Calendar/Dinner.md', 'Calendar/Lunch.md']);
	await arthur.fs.rename('Calendar/Draft.base', 'Calendar/Later.base');
	await world.settle();
	expect(paths((await call(arthur, 'subscriptions/later')) as Answer)).toEqual(['Calendar/Dinner.md']);
});

test("a date is read in the subscriber's zone as it was on that day: summer time in July", async () => {
	// 12:00 in Copenhagen on 1 July is 10:00 UTC (UTC+2); December's offset (UTC+1) would make it 11:00.
	const filter = { and: ['file.inFolder("Calendar")', 'note.Summer == date("2026-07-01T10:00Z")'] };
	const a = await subscribe({ id: 'summer', filter, lenient: true, zone: 'Europe/Copenhagen', zoneOffset: 60 });
	expect({ items: paths(a), skipped: a.skipped }).toEqual({ items: ['Calendar/Dinner.md'], skipped: [] });
});

test("a subscription may do only so much work at once: past it, what's left is skipped, never guessed", async () => {
	const subs = world.server.core(arthur.info.vault).subs;
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'note.Title == "Dinner"'] };
	const before = subs.batchWork;
	subs.batchWork = 0;
	try {
		const spent = await subscribe({ id: 'work', filter, lenient: true });
		expect(spent.skipped).toEqual(filter.and);
		expect(paths(spent)).toContain('People/Zed Person.md');
	} finally {
		subs.batchWork = before;
	}
	const a = await subscribe({ id: 'work', filter, lenient: true });
	expect({ items: paths(a), skipped: a.skipped }).toEqual({ items: ['Calendar/Dinner.md'], skipped: [] });
});

test("a hidden base that becomes visible works the subscription out again", async () => {
	// Basia's base, as she last wrote it (above).
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"', 'formula.shout == "dinner?"'] };
	const hidden = await subscribe({ id: 'shown-later', filter, lenient: true, base: 'Calendar/Hers/Hers.base' });
	expect(hidden.skipped).toEqual(['formula.shout == "dinner?"']);
	await basia.engine.api.setRules([{ id: 'b', filter: 'file.hasTag("secret")', who: [arthur.info.personId], level: 'hidden' }]);
	await world.settle();
	try {
		expect(paths((await call(arthur, 'subscriptions/shown-later')) as Answer)).toEqual(['Calendar/Dinner.md']);
	} finally {
		await basia.engine.api.setRules([{ id: 'b', filter: 'file.hasTag("secret") || file.inFolder("Calendar/Hers")', who: [arthur.info.personId], level: 'hidden' }]);
		await world.settle();
	}
});

test("the base changing works the subscription out again with its new formulas", async () => {
	await subscribe({ id: 'shout', filter: { and: ['file.inFolder("Calendar")', 'formula.shout == "lunch"'] }, lenient: true, base: 'Calendar/Views.base' });
	// The work for one changed file is none here: working the subscription out again is work over the whole vault.
	const subs = world.server.core(arthur.info.vault).subs;
	const before = subs.touchWork;
	subs.touchWork = 0;
	try {
		arthur.fs.put('Calendar/Views.base', 'formulas:\n  shout: note.Title.lower() + "!"\n');
		await world.settle();
	} finally {
		subs.touchWork = before;
	}
	expect(paths((await call(arthur, 'subscriptions/shout')) as Answer)).toEqual([]);
	const again = await subscribe({ id: 'shout', filter: { and: ['file.inFolder("Calendar")', 'formula.shout == "lunch!"'] }, lenient: true, base: 'Calendar/Views.base' });
	expect(paths(again)).toEqual(['Calendar/Lunch.md']);
});

test("one person's subscriptions share their work on each edit, however many they have", async () => {
	const subs = world.server.core(arthur.info.vault).subs;
	const leaf = '"a".repeat(3000).split("").length > 0';
	const filter = { and: ['file.inFolder("Calendar")', leaf] };
	await subscribe({ id: 'share-1', filter, lenient: true }, basia);
	await subscribe({ id: 'share-2', filter, lenient: true }, basia);
	const before = subs.touchWork;
	// About 3 600 units each: enough for one of the two on Lunch's edit, not both.
	subs.touchWork = 5000;
	try {
		arthur.fs.put('Calendar/Lunch.md', note({ Title: 'Lunch', For: '"[[Someone Else]]"', Start: '2026-12-21T12:00', Room: 'B' }));
		await world.settle();
	} finally {
		subs.touchWork = before;
	}
	const skipped = await Promise.all(['share-1', 'share-2'].map(async (id) => ((await call(basia, `subscriptions/${id}`)) as Answer).skipped ?? []));
	expect(skipped.filter((s) => s.includes(leaf)).length).toBe(1);
});

test("a note's text is loaded once in a batch, however many of a person's subscriptions read its links", async () => {
	const subs = world.server.core(arthur.info.vault).subs;
	// Her earlier subscriptions out of the way, so these two are all the work hers do on Lunch's edit.
	for (const id of ['share-1', 'share-2']) await subscribe({ id, filter: 'file.inFolder("Nowhere")', lenient: true }, basia);
	const leaf = '!file.links.isEmpty()';
	const filter = { and: ['file.inFolder("Calendar")', leaf] };
	await subscribe({ id: 'link-1', filter, lenient: true }, basia);
	await subscribe({ id: 'link-2', filter, lenient: true }, basia);
	const before = subs.touchWork;
	// Reading Lunch's links loads its text (5 000 units, to check they read alike): room for that once, not twice.
	subs.touchWork = 8000;
	try {
		arthur.fs.put('Calendar/Lunch.md', note({ Title: 'Lunch', For: '"[[Someone Else]]"', Start: '2026-12-21T12:00', Room: 'C' }));
		await world.settle();
	} finally {
		subs.touchWork = before;
	}
	for (const id of ['link-1', 'link-2']) {
		const a = (await call(basia, `subscriptions/${id}`)) as Answer;
		expect({ id, items: paths(a).sort(), skipped: a.skipped }).toEqual({ id, items: ['Calendar/Dinner.md', 'Calendar/Lunch.md'], skipped: [] });
	}
});

test('a link property written without quotes: a list in a list to both readers, compared as Obsidian compares it', async () => {
	// YAML reads `For: [[Zed Person]]` as a list holding a list holding the text `Zed Person`, as Obsidian does.
	arthur.fs.put('Plain/Unquoted.md', note({ For: '[[Zed Person]]' }));
	arthur.fs.put('Plain/Quoted.md', note({ For: '"[[Zed Person]]"' }));
	await world.settle();
	const run = async (id: string, leaf: string) => {
		const a = await subscribe({ id, filter: { and: ['file.inFolder("Plain")', leaf] }, lenient: true });
		return { items: paths(a).sort(), skipped: a.skipped };
	};
	// A one-item list compares its item, twice down: the text `Zed Person` equals a link written `Zed Person`.
	expect(await run('unquoted', 'For == link("Zed Person")')).toEqual({ items: ['Plain/Quoted.md', 'Plain/Unquoted.md'], skipped: [] });
	// A text and a link compare by what the link is written as; two links by the file they lead to.
	expect(await run('unquoted-path', 'For == link("People/Zed Person")')).toEqual({ items: ['Plain/Quoted.md'], skipped: [] });
	// No text in the list is one whole `[[…]]`: no link, for either reader.
	expect(await run('unquoted-links', 'file.hasLink("Zed Person")')).toEqual({ items: ['Plain/Quoted.md'], skipped: [] });
	// An edit is read afresh: what one batch read of a file isn't kept for the next.
	expect(await run('plain-linked', '!file.links.isEmpty()')).toEqual({ items: ['Plain/Quoted.md'], skipped: [] });
	arthur.fs.put('Plain/Quoted.md', note({ For: 'Zed' }));
	await world.settle();
	expect(paths((await call(arthur, 'subscriptions/plain-linked')) as Answer)).toEqual([]);
});

test("a note the server couldn't read, through the router: matched by its path, counted in `unread`, its properties never in `skipped`", async () => {
	arthur.fs.put('Unread/Lost.md', note({ Start: '2026-12-20' }) + '#' + 'a'.repeat(5000) + '\n');
	arthur.fs.put('Unread/Read.md', note({ Start: '2026-12-20' }));
	await world.settle();
	const lenient = await subscribe({ id: 'unread', filter: 'file.inFolder("Unread")', lenient: true, props: ['Start'] });
	expect(lenient.items.map((i) => [i.path, i.props]).sort()).toEqual([['Unread/Lost.md', {}], ['Unread/Read.md', { Start: '2026-12-20' }]]);
	expect([lenient.skipped, lenient.unread]).toEqual([[], 1]);
	const strict = await subscribe({ id: 'unread-strict', filter: 'file.inFolder("Unread")', props: ['Start'] });
	expect([paths(strict), strict.unread]).toEqual([['Unread/Read.md'], undefined]);
});
