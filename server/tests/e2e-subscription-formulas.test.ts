import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { SubscriptionItem } from '@oxidian/protocol';
import { textHash } from '../src/core/text-hash';
import { online, World, type TestDevice } from './harness';

/**
 * Two things a subscription's items carry for the phone's views: its base's formulas worked out per file
 * (`formula.X` in `props`, for a lenient subscription that names its base), and a note's text fingerprint
 * (`textHash`, when the subscription asks for it and not for the text), whose change alone is a change to the item.
 */
let world: World;
let arthur: TestDevice;

type Answer = { id: string; version: number; items: SubscriptionItem[]; skipped?: string[]; since?: number };
const note = (props: Record<string, string>, body = '') => `---\n${Object.entries(props).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;
const DINNER = note({ Title: 'Dinner', Start: '2026-12-20T18:00' }, 'Bring wine.\n');
const LUNCH = note({ Title: 'Lunch', Start: '2026-12-21T12:00' });

/** A call to the vault from Arthur's laptop, as a device makes it; the answer's body, or a failing status. */
async function call(rest: string, body?: unknown): Promise<unknown> {
	const api = arthur.engine.api as unknown as { session(): Promise<string> };
	const headers: Record<string, string> = { authorization: `Bearer ${await api.session()}` };
	if (body) headers['content-type'] = 'application/json';
	const res = await fetch(`${arthur.info.server}/api/vaults/${arthur.info.vault}/${rest}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
	const answer = await res.json();
	if (res.status !== 200) throw new Error(`${rest}: ${res.status} ${JSON.stringify(answer)}`);
	return answer;
}
const subscribe = (sub: Record<string, unknown>) => call('subscriptions', { sub }) as Promise<Answer>;
const byPath = (a: Answer) => Object.fromEntries(a.items.map((i) => [i.path, i]));

beforeAll(async () => {
	world = new World(undefined, false, { startAt: Date.UTC(2026, 11, 18, 12) });
	arthur = await world.setup('Arthur');
	await online(arthur);
	arthur.fs.put('Calendar/Dinner.md', DINNER);
	arthur.fs.put('Calendar/Lunch.md', LUNCH);
	arthur.fs.put('Calendar/Views.base', 'formulas:\n  shout: note.Title.lower()\n  day: date(note.Start).date()\n  loop: formula.loop\n  today: today().day\nviews:\n  - type: table\n    name: All\n');
	await world.settle();
});
afterAll(() => world.stop());

test("a lenient subscription with a base gets each file's formulas as properties, sorted by one if asked", async () => {
	const a = await subscribe({
		id: 'formulas',
		filter: { and: ['file.inFolder("Calendar")', 'file.ext == "md"'] },
		lenient: true,
		base: 'Calendar/Views.base',
		props: ['Title', 'formula.shout', 'formula.day', 'formula.loop'],
		sort: { prop: 'formula.shout', desc: true }
	});
	expect(a.items.map((i) => [i.path, i.props])).toEqual([
		['Calendar/Lunch.md', { Title: 'Lunch', 'formula.shout': 'lunch', 'formula.day': '2026-12-21', 'formula.loop': null }],
		['Calendar/Dinner.md', { Title: 'Dinner', 'formula.shout': 'dinner', 'formula.day': '2026-12-20', 'formula.loop': null }]
	]);
	// The formula that refers to itself fails in Obsidian too: null, and named.
	expect(a.skipped).toEqual(['formula.loop']);
});

test('without a base, or strict, `formula.X` is a property of that name, as before', async () => {
	const props = ['formula.shout'];
	const lenient = await subscribe({ id: 'no-base', filter: 'file.inFolder("Calendar")', lenient: true, props });
	const strict = await subscribe({ id: 'strict', filter: 'file.inFolder("Calendar")', props });
	for (const a of [lenient, strict]) expect(a.items.map((i) => i.props)).toEqual([{}, {}, {}]);
	expect(lenient.skipped).toEqual([]);
});

test("a note's text fingerprint when asked for, unless its text is sent: the hash a device keeps for a note", async () => {
	const fingerprints = byPath(await subscribe({ id: 'hashes', filter: 'file.inFolder("Calendar")', props: ['Title'], textHash: true }));
	expect(fingerprints['Calendar/Dinner.md'].textHash).toBe(textHash(DINNER));
	expect(fingerprints['Calendar/Lunch.md'].textHash).toBe(textHash(LUNCH));
	// A base is no note: no fingerprint.
	expect(fingerprints['Calendar/Views.base'].textHash).toBeUndefined();
	const texts = byPath(await subscribe({ id: 'texts', filter: 'file.inFolder("Calendar")', text: true, textHash: true }));
	expect(texts['Calendar/Dinner.md']).toMatchObject({ text: DINNER });
	expect(texts['Calendar/Dinner.md'].textHash).toBeUndefined();
	// Not asked for, strict or lenient: none, as before.
	for (const lenient of [false, true]) {
		const plain = await subscribe({ id: 'plain', filter: 'file.inFolder("Calendar")', props: ['Title'], lenient });
		expect(plain.items.map((i) => i.textHash)).toEqual([undefined, undefined, undefined]);
	}
});

test("a text longer than the server hashes has no fingerprint; one within it does", async () => {
	const subs = world.server.core(arthur.info.vault).subs;
	const before = subs.textHashMax;
	subs.textHashMax = LUNCH.length;
	try {
		const a = byPath(await subscribe({ id: 'capped', filter: 'file.inFolder("Calendar")', props: ['Title'], textHash: true }));
		expect(a['Calendar/Lunch.md'].textHash).toBe(textHash(LUNCH));
		expect(a['Calendar/Dinner.md'].textHash).toBeUndefined();
	} finally {
		subs.textHashMax = before;
	}
});

test("an edit to a note's text alone is a change to a subscription asking for its fingerprint, and only to one", async () => {
	const filter = { and: ['file.inFolder("Calendar")', 'file.ext == "md"'] };
	const first = await subscribe({ id: 'edits', filter, props: ['Title'], textHash: true });
	const without = await subscribe({ id: 'edits-without', filter, props: ['Title'] });
	const edited = DINNER + 'And bread.\n';
	arthur.fs.put('Calendar/Dinner.md', edited);
	await world.settle();
	const changes = (await call(`subscriptions/edits?since=${first.version}`)) as Answer;
	expect(changes.version).toBeGreaterThan(first.version);
	expect(changes.items.map((i) => [i.path, i.props, i.textHash])).toEqual([['Calendar/Dinner.md', { Title: 'Dinner' }, textHash(edited)]]);
	// Without the fingerprint, as before: its title didn't change, so neither did its item.
	const unchanged = (await call(`subscriptions/edits-without?since=${without.version}`)) as Answer;
	expect(unchanged.items).toEqual([]);
});

test('a formula property is worked out again at midnight, as it may read the date', async () => {
	const sub = { id: 'today', filter: 'file.name == "Lunch"', lenient: true, base: 'Calendar/Views.base', props: ['formula.today'] };
	const first = await subscribe(sub);
	const day = first.items[0].props['formula.today'] as number;
	// To the next day, in the subscriber's zone (UTC here).
	world.server.advance(24 * 3_600_000);
	await world.settle();
	const after = (await call('subscriptions/today')) as Answer;
	expect(after.items[0].props['formula.today']).toBe(day === 31 ? 1 : day + 1);
});
