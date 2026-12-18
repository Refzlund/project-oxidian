import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Api, claimInvite, generateKeys, keysFrom, type DeviceInfo } from '@oxidian/sync-client';
import type { SubscriptionItem } from '@oxidian/protocol';
import type { VaultCore } from '../src/core/vault';
import { online, World, type TestDevice } from './harness';

/**
 * The companion app's calendar views (S1, S2): bases read at upload, so the phone's `bases` subscription gets each
 * visible base's filters and views as JSON; bases stored before that get theirs at the next subscribe; a view's
 * filter as the phone sends it (Family.base's, which names `file.fullname`); and lenient filters, which skip what
 * the server can't evaluate as Obsidian does and say so. Through the real router and vault, a phone key included.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
let phone: Api;
let phoneInfo: DeviceInfo;
let core: VaultCore;

const FAMILY = 'Info/People/Individuals/Family';
const BASES = { id: 'bases', filter: 'file.ext == "base"', props: ['filters', 'views'] };
const fixture = (name: string) => Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text();
const person = (born: string, nationality: string, extra = '') => `---\nDate of Birth: ${born}\nNationality: ${nationality}\n${extra}---\n`;
const paths = (items: SubscriptionItem[]) => items.map((i) => i.path);
const itemAt = (items: SubscriptionItem[], path: string) => items.find((i) => i.path === path)!;
const viewsOf = (item: SubscriptionItem) => item.props.views as Record<string, unknown>[];

type Answer = { id: string; version: number; items: SubscriptionItem[]; since?: number; removed?: string[]; skipped?: string[] };

/** A call as the phone makes it, with its raw status and body (the typed client has no `skipped`). */
async function raw(rest: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
	const token = await (phone as unknown as { session(): Promise<string> }).session();
	const headers = new Headers(init.headers);
	headers.set('authorization', `Bearer ${token}`);
	if (init.body) headers.set('content-type', 'application/json');
	const res = await fetch(`${phoneInfo.server}/api/vaults/${phoneInfo.vault}/${rest}`, { ...init, headers });
	return { status: res.status, body: await res.json() };
}

/** The phone subscribes; the answer, or a failing status. */
async function subscribe(sub: Record<string, unknown>): Promise<Answer> {
	const r = await raw('subscriptions', { method: 'POST', body: JSON.stringify({ sub }) });
	if (r.status !== 200) throw new Error(`subscribe ${sub.id}: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
const answer = async (id: string, since?: number): Promise<Answer> => (await raw(`subscriptions/${id}${since === undefined ? '' : `?since=${since}`}`)).body;

/** The vault's database, for the states only an older server or a rollback leaves behind. */
const sql = () => (core as unknown as { sql: { run(q: string, ...a: unknown[]): void; all<T>(q: string, ...a: unknown[]): T[] } }).sql;
const fileId = (path: string) => sql().all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ? AND deleted = 0', path)[0].file_id;

beforeAll(async () => {
	world = new World(undefined, false, { startAt: Date.UTC(2026, 11, 18, 12) });
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const keys = keysFrom(await generateKeys());
	phoneInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget', false, [FAMILY]), deviceName: "Arthur's phone" }, keys);
	phone = new Api(fetch, phoneInfo, keys, Date.now);
	core = world.server.core(world.vault);
	laptop.fs.put(`${FAMILY}/Family.base`, await fixture('Family.base'));
	laptop.fs.put('Calendar/Calendar.base', await fixture('Calendar.base'));
	laptop.fs.put(`${FAMILY}/Broken.base`, 'views: [unclosed\n');
	laptop.fs.put('Lists/Elsewhere.base', 'views: []\n');
	laptop.fs.put(`${FAMILY}/Mum.md`, person('1960-03-02', 'Danish'));
	laptop.fs.put(`${FAMILY}/Sub/Cousin.md`, person('1990-07-14', 'Polish'));
	laptop.fs.put(`${FAMILY}/Odd.md`, person('1970-01-01', 'Thai', 'Period: 3 fortnights\n'));
	laptop.fs.put('Info/People/Individuals/Malte Arthur Refslund.md', person('1990-01-01', 'Danish'));
	laptop.fs.put('Notes/Has views.md', '---\nviews: 1\n---\n');
	await world.settle();
});
afterAll(() => world.stop());

test("the bases subscription: every base the phone may see, with its filters and views as JSON", async () => {
	const a = await subscribe(BASES);
	// Lists/ is outside the phone key's folders; Calendar is always in them.
	expect(paths(a.items)).toEqual(['Calendar/Calendar.base', `${FAMILY}/Broken.base`, `${FAMILY}/Family.base`]);
	const family = itemAt(a.items, `${FAMILY}/Family.base`);
	expect(family.props.filters).toEqual({
		or: [
			{ or: ['file.fullname == "Malte Arthur Refslund.md"', 'file.fullname == "Barbara Mikołaszek.md"'] },
			{ and: [`file.inFolder("${FAMILY}")`, 'file.ext == "md"'] }
		]
	});
	expect(viewsOf(family).map((v) => v.name)).toEqual(['Overview', 'Family', 'Birthdays']);
	expect(viewsOf(family)[2]).toMatchObject({ type: 'oxidian-calendar-month', repeatAll: 'Every year', 'properties:start': ['Date of Birth'] });
	expect(viewsOf(itemAt(a.items, 'Calendar/Calendar.base'))[0].bringIn).toEqual([`${FAMILY}/Family.base#Birthdays`]);
	// A base that isn't YAML still syncs and shows, with nothing to offer.
	expect(itemAt(a.items, `${FAMILY}/Broken.base`).props).toEqual({});
	expect(a).not.toHaveProperty('skipped');
});

test("Family.base's own filters, as the phone takes them from that answer, find the family's notes", async () => {
	const family = itemAt((await answer('bases')).items, `${FAMILY}/Family.base`);
	const filter = { and: [family.props.filters, viewsOf(family)[2].filters, 'file.ext == "md"'] };
	const strict = await subscribe({ id: 'v-birthdays', filter, props: ['Date of Birth', 'Nationality'] });
	// Not Malte: the base names him, the view's folder doesn't hold him (and the phone may not see him anyway).
	expect(paths(strict.items)).toEqual([`${FAMILY}/Mum.md`, `${FAMILY}/Odd.md`, `${FAMILY}/Sub/Cousin.md`]);
	expect(itemAt(strict.items, `${FAMILY}/Mum.md`).props).toEqual({ 'Date of Birth': '1960-03-02', Nationality: 'Danish' });
	const lenient = await subscribe({ id: 'v-birthdays-l', filter, props: ['Date of Birth'], lenient: true });
	expect(paths(lenient.items)).toEqual(paths(strict.items));
	expect(lenient.skipped).toEqual([]);
});

test('an edited base changes its item, and only it comes back as changed', async () => {
	const before = await answer('bases');
	laptop.fs.put(`${FAMILY}/Family.base`, (await fixture('Family.base')).replace('name: Birthdays', 'name: Family birthdays'));
	await laptop.engine.syncNow();
	const after = await answer('bases');
	expect(after.version).toBeGreaterThan(before.version);
	expect(viewsOf(itemAt(after.items, `${FAMILY}/Family.base`))[2].name).toBe('Family birthdays');
	const changes = await answer('bases', before.version);
	expect(changes.since).toBe(before.version);
	expect(paths(changes.items)).toEqual([`${FAMILY}/Family.base`]);
	expect(changes.removed).toEqual([]);
});

test("a base's facts never reach sharing rules: a rule on a property named views leaves bases alone", async () => {
	await laptop.engine.api.setRules([{ id: 'views', filter: 'file.hasProperty("views")', who: 'everyone', level: 'hidden' }]);
	await world.settle();
	const seen = (await basia.engine.api.snapshot()).files.map((f) => f.path);
	// The rule is live: a note with that property is hidden from Basia...
	expect(seen).not.toContain('Notes/Has views.md');
	// ...while every base, whose facts have `views`, keeps the sharing it had.
	expect(seen).toEqual(expect.arrayContaining([`${FAMILY}/Family.base`, 'Calendar/Calendar.base', 'Lists/Elsewhere.base']));
	await laptop.engine.api.setRules([]);
	await world.settle();
});

test('a base stored before bases were read gets its facts at the next subscribe, once', async () => {
	const calendar = fileId('Calendar/Calendar.base');
	// As a server before this one left it, and as a restarted vault finds it.
	sql().run('UPDATE files SET base_facts = NULL, base_hash = NULL WHERE file_id = ?', calendar);
	(core as unknown as { basesRead: boolean }).basesRead = false;
	core.subs.touched(calendar);
	expect(itemAt((await answer('bases')).items, 'Calendar/Calendar.base').props).toEqual({});
	// Any subscribe reads it, before answering.
	await subscribe({ id: 'other', filter: 'file.inFolder("Calendar")' });
	const read = await answer('bases');
	expect(viewsOf(itemAt(read.items, 'Calendar/Calendar.base'))[0].name).toBe('Main Calendar');
	// Idempotent: nothing left to read, and reading the same facts again changes nothing anyone holds.
	expect(core.files.basesToRead(100)).toEqual([]);
	expect(core.basesToRead()).toEqual([]);
	const row = sql().all<{ hash: string; base_facts: string }>('SELECT hash, base_facts FROM files WHERE file_id = ?', calendar)[0];
	core.setBaseFacts([{ fileId: calendar, hash: row.hash, facts: row.base_facts }]);
	await subscribe({ id: 'other', filter: 'file.inFolder("Calendar")' });
	expect((await answer('bases')).version).toBe(read.version);
});

test('facts read from other content than the base has now are never served, and are read again', async () => {
	const calendar = fileId('Calendar/Calendar.base');
	// An older server (after a rollback) stored new content without reading it.
	sql().run("UPDATE files SET base_hash = 'older-content' WHERE file_id = ?", calendar);
	core.subs.touched(calendar);
	expect(itemAt((await answer('bases')).items, 'Calendar/Calendar.base').props).toEqual({});
	expect(core.files.basesToRead(100).map((b) => b.fileId)).toEqual([calendar]);
	(core as unknown as { basesRead: boolean }).basesRead = false;
	await subscribe({ id: 'other', filter: 'file.inFolder("Calendar")' });
	expect(viewsOf(itemAt((await answer('bases')).items, 'Calendar/Calendar.base'))[0].name).toBe('Main Calendar');
});

test('file.fullname is the name with its extension; an unknown file field is refused when subscribing', async () => {
	expect(paths((await subscribe({ id: 'full', filter: 'file.fullname == "Mum.md"' })).items)).toEqual([`${FAMILY}/Mum.md`]);
	expect((await raw('subscriptions', { method: 'POST', body: JSON.stringify({ sub: { id: 'bad', filter: 'file.ctime > 0' } }) })).status).toBe(400);
	// Strict keeps the older file.name; lenient reads it as Obsidian does.
	expect((await subscribe({ id: 'name', filter: 'file.name == "Mum"' })).items).toEqual([]);
	expect(paths((await subscribe({ id: 'name', filter: 'file.name == "Mum"', lenient: true })).items)).toEqual([`${FAMILY}/Mum.md`]);
});

test("lenient: what the server can't evaluate counts towards more, never fewer, and the answer says what", async () => {
	const inFamily = `file.inFolder("${FAMILY}")`;
	const filter = { and: [inFamily, 'file.ext == "md"', 'formula.age > 30', { not: ['this.file.name == "x"'] }, 'file.ctime > 0'] };
	expect((await raw('subscriptions', { method: 'POST', body: JSON.stringify({ sub: { id: 'l', filter } }) })).status).toBe(400);
	const a = await subscribe({ id: 'l', filter, lenient: true });
	expect(paths(a.items)).toEqual([`${FAMILY}/Mum.md`, `${FAMILY}/Odd.md`, `${FAMILY}/Sub/Cousin.md`]);
	expect(a.skipped).toEqual(['formula.age > 30', 'this.file.name == "x"', 'file.ctime > 0']);
	// Under a not, a skipped part counts false: the not keeps the files.
	const not = await subscribe({ id: 'l-not', filter: { and: [inFamily, 'file.ext == "md"', { not: ['formula.x', 'file.hasProperty("Period")'] }] }, lenient: true });
	expect(paths(not.items)).toEqual([`${FAMILY}/Mum.md`, `${FAMILY}/Sub/Cousin.md`]);
});

test('lenient: a leaf that fails for one note lets it through, and is named on every answer from then on', async () => {
	const leaf = 'today() + note.Period > date("2000-01-01")';
	const filter = { and: [`file.inFolder("${FAMILY}")`, leaf] };
	// Strictly, a note it fails for is left out, as always.
	expect((await subscribe({ id: 'p', filter })).items).toEqual([]);
	const a = await subscribe({ id: 'p', filter, lenient: true });
	expect(paths(a.items)).toEqual([`${FAMILY}/Odd.md`]);
	expect(a.skipped).toEqual([leaf]);
	expect((await answer('p')).skipped).toEqual([leaf]);
	expect((await answer('p', a.version)).skipped).toEqual([leaf]);
	// Kept with the subscription, for a vault that restarts.
	expect(sql().all<{ skipped: string }>("SELECT skipped FROM subscriptions WHERE device_id = ? AND sub_id = 'p'", phoneInfo.deviceId)[0].skipped).toBe(JSON.stringify([leaf]));
	// Registered again: it starts over, and finds it again.
	expect((await subscribe({ id: 'p', filter, lenient: true })).skipped).toEqual([leaf]);
});
