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

type Answer = { id: string; version: number; items: SubscriptionItem[]; skipped?: string[] };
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
	arthur.fs.put('Calendar/Dinner.md', note({ Title: 'Dinner', For: '"[[Zed Person|Zed]]"', Start: '2026-12-20T18:00' }));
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

test("the base changing works the subscription out again with its new formulas", async () => {
	await subscribe({ id: 'shout', filter: { and: ['file.inFolder("Calendar")', 'formula.shout == "lunch"'] }, lenient: true, base: 'Calendar/Views.base' });
	arthur.fs.put('Calendar/Views.base', 'formulas:\n  shout: note.Title.lower() + "!"\n');
	await world.settle();
	expect(paths((await call(arthur, 'subscriptions/shout')) as Answer)).toEqual([]);
	const again = await subscribe({ id: 'shout', filter: { and: ['file.inFolder("Calendar")', 'formula.shout == "lunch!"'] }, lenient: true, base: 'Calendar/Views.base' });
	expect(paths(again)).toEqual(['Calendar/Lunch.md']);
});
