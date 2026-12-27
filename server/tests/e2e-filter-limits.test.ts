import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LIMITS, SyncError, type RuleInput, type StoredRule } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { online, snapshot, World, type TestDevice } from './harness';

/**
 * Filters that are more than is read: refused when they're saved, with a word that says why. And those saved before there was a
 * limit, written here as an earlier server left them: closed towards others, told to who wrote them, and nothing of that
 * person's own goes from any device of theirs.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

const FILES = { 'Work/Plan.md': 'the plan\n', 'Work/Budget.md': 'numbers\n', 'Lists/Shopping.md': 'milk\n', 'Lists/photo.png': 'PNG photo' };

/** A note of these after a change that has rules asked of it again. */
const changed = (path: string) => `---\nStatus: draft\n---\n${FILES[path as keyof typeof FILES]}`;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
	await world.settle();
	expect([held(phone), held(basia)]).toEqual([Object.keys(FILES).sort(), Object.keys(FILES).sort()]);
});
afterEach(() => world.stop());

/** The files of the vault that a device holds. */
const held = (d: TestDevice) => Object.keys(snapshot(d.fs)).filter((path) => /^(Work|Lists)\//.test(path)).sort();
/** What a device said of files that went, or of sync that stopped. */
const lost = (d: TestDevice) => d.events.filter((e) => ['file-removed', 'paused', 'conflict'].includes(e.type));

const inside = () => world.server.core(world.vault) as unknown as { sql: Sql; sharing: { cache: Map<string, unknown> }; subs: { compiled: Map<string, unknown>; loaded: boolean } };
/** Nothing in memory any more, as when the server starts again after an update. */
function startAgain(): void {
	const { sharing, subs } = inside();
	sharing.cache.clear();
	subs.compiled.clear();
	subs.loaded = false;
}
/** A rule in the database as an earlier server wrote it. */
function storedRule(filter: unknown, level: string): void {
	inside().sql.run('INSERT INTO rules (rule_id, owner, filter, who, level, ord) VALUES (?, ?, ?, ?, ?, 0)', 'old', laptop.info.personId, JSON.stringify(filter), JSON.stringify([basia.info.personId]), level);
	startAgain();
}

const nested = (depth: number): unknown => Array.from({ length: depth }).reduce((inner) => ({ or: [inner, 'false'] }), 'file.inFolder("Work")');
const long = { or: Array.from({ length: 20_000 }, (_, i) => `file.inFolder("Archive/Folder ${i}")`) };
const refused = (asked: Promise<unknown>) => asked.then(() => null, (e: unknown) => (e instanceof SyncError ? [e.code, e.message] : e));

const over: [string, unknown, string][] = [
	['with groups nested too deep', nested(600), "This filter can't be read: it has groups inside groups more than 500 deep."],
	['that is too long', long, "This filter can't be read: it's longer than 500,000 characters. Split it into several, or name folders instead of single files."],
	['with too many brackets', `${'('.repeat(1500)}file.inFolder("Work")${')'.repeat(1500)}`, "This filter can't be read: it has too many brackets, lists or functions inside one another."]
];

describe('a rule saved by an earlier server', () => {
	for (const [what, filter, why] of over) {
		test(`${what}: its owner's files stay on all their devices, and are closed to whom it names`, async () => {
			storedRule(filter, 'read');
			// Who gets each is worked out again: a note gets a property, the picture another place, and one is new.
			for (const path of Object.keys(FILES)) if (path.endsWith('.md')) laptop.fs.put(path, changed(path));
			await laptop.fs.rename('Lists/photo.png', 'Work/photo.png');
			await world.settle();
			phone.fs.put('Work/New.md', 'made on the phone\n');
			await phone.engine.syncNow();
			await world.settle();

			const all = ['Lists/Shopping.md', 'Work/Budget.md', 'Work/New.md', 'Work/Plan.md', 'Work/photo.png'];
			for (const own of [laptop, phone]) {
				expect(held(own)).toEqual(all);
				expect(own.fs.text('Work/Plan.md')).toBe(changed('Work/Plan.md'));
				expect(lost(own)).toEqual([]);
			}
			// One that comes later gets them too.
			const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's tablet");
			await online(tablet);
			await world.settle();
			expect(held(tablet)).toEqual(all);
			expect(tablet.fs.text('Work/photo.png')).toBe('PNG photo');
			expect(held(basia)).toEqual([]);
		}, 20_000);

		test(`${what}: who wrote it sees which one, why, and all of its text, and can mend it`, async () => {
			storedRule(filter, 'read');
			const fine: RuleInput = { id: 'fine', filter: 'file.inFolder("Lists")', who: 'everyone', level: 'read' };
			inside().sql.run("INSERT INTO rules (rule_id, owner, filter, who, level, ord) VALUES ('fine', ?, ?, ?, 'read', 1)", laptop.info.personId, JSON.stringify(fine.filter), JSON.stringify(fine.who));
			startAgain();

			const listed = await laptop.engine.api.rules();
			expect(listed.map(({ id, who, level, unread }) => ({ id, who, level, unread }))).toEqual([
				{ id: 'old', who: [basia.info.personId], level: 'read', unread: why },
				{ id: 'fine', who: 'everyone', level: 'read', unread: undefined }
			]);
			expect(listed[0].filter).toBe(typeof filter === 'string' ? filter : JSON.stringify(filter));

			// Saved again as an Oxidian without the limits does: refused in words it has, and nothing is lost by it.
			const asSaved = ({ id, filter: text, who, level }: StoredRule): RuleInput => ({ id, filter: typeof text === 'string' && text.startsWith('{') ? JSON.parse(text) : text, who, level });
			expect(await refused(laptop.engine.api.setRules(listed.map(asSaved)))).toEqual(['too-large', 'That is larger than the server accepts in one piece.']);
			expect(await laptop.engine.api.rules()).toEqual(listed);

			laptop.fs.put('Work/Plan.md', changed('Work/Plan.md'));
			await world.settle();
			expect(held(basia)).not.toContain('Work/Plan.md');
			await laptop.engine.api.setRules([{ id: 'old', filter: 'file.inFolder("Lists")', who: [basia.info.personId], level: 'hidden' }]);
			await world.settle();
			expect(held(basia)).toEqual(['Work/Budget.md', 'Work/Plan.md']);
			expect((await laptop.engine.api.rules())[0]).not.toHaveProperty('unread');
		}, 20_000);
	}
});

describe('a rule that is more than is read', () => {
	test('is refused when it is saved, and the rules before it stay', async () => {
		const fine: RuleInput = { id: 'fine', filter: 'file.inFolder("Lists")', who: 'everyone', level: 'read' };
		await laptop.engine.api.setRules([fine]);
		for (const filter of [long, nested(600), 'true || '.repeat(70_000)]) {
			expect(await refused(laptop.engine.api.setRules([{ id: '', filter, who: 'everyone', level: 'hidden' } as RuleInput]))).toEqual(['too-large', 'That is larger than the server accepts in one piece.']);
		}
		// All of them together count too: each of these is asked of every file.
		const many = Array.from({ length: 4 }, (_, i): RuleInput => ({ id: `r${i}`, filter: `${'true || '.repeat(35_000)}true`, who: 'everyone', level: 'read' }));
		expect(JSON.stringify(many).length).toBeGreaterThan(LIMITS.rulesChars);
		expect((await refused(laptop.engine.api.setRules(many)))?.[0 as never]).toBe('too-large' as never);
		expect((await laptop.engine.api.rules()).map((r) => r.id)).toEqual(['fine']);
	});

	test('one text of thousands of folders in a row is none: it is saved and asked', async () => {
		const row = `${Array.from({ length: 15_000 }, (_, i) => `file.inFolder("F${i}")`).join(' || ')} || file.inFolder("Work")`;
		await laptop.engine.api.setRules([{ id: '', filter: row, who: 'everyone', level: 'hidden' }]);
		await world.settle();
		expect(held(basia)).toEqual(['Lists/Shopping.md', 'Lists/photo.png']);
		expect((await laptop.engine.api.rules())[0].filter).toBe(row);
	});
});

describe('a subscription', () => {
	const paths = (items: { path: string }[]) => items.map((item) => item.path).sort();

	for (const lenient of [false, true]) {
		test(`${lenient ? 'that follows a view' : 'of its own'}, saved by an earlier server and more than is read: says so when asked, and forgets nothing`, async () => {
			const spec = { id: 's', filter: { and: ['file.inFolder("Work")'] }, lenient };
			expect(paths((await basia.engine.api.subscribe(spec)).items)).toEqual(['Work/Budget.md', 'Work/Plan.md']);
			inside().sql.run('UPDATE subscriptions SET spec = ? WHERE sub_id = ?', JSON.stringify({ ...spec, filter: nested(600) }), 's');
			startAgain();
			expect((await refused(basia.engine.api.subscription('s')))?.[0 as never]).toBe('bad-request' as never);

			// Files change; one is closed to its person. What it held otherwise is still there, and nothing else came.
			laptop.fs.put('Work/Plan.md', 'changed\n');
			laptop.fs.put('Work/Budget.md', '---\nPrivate: true\n---\n');
			laptop.fs.put('Lists/Shopping.md', 'eggs\n');
			await world.settle();
			const kept = inside().sql.all<{ item: string }>("SELECT item FROM sub_items WHERE sub_id = 's'").map((r) => JSON.parse(r.item) as { path: string });
			expect(paths(kept)).toEqual(['Work/Plan.md']);
			expect((await refused(basia.engine.api.subscription('s')))?.[0 as never]).toBe('bad-request' as never);
			// Asked anew with one that can be read, it's as any other.
			expect(paths((await basia.engine.api.subscribe(spec)).items)).toEqual(['Work/Plan.md']);
		});
	}

	test('that is more than is read is refused, and what the device had before stays', async () => {
		const spec = { id: 's', filter: { and: ['file.inFolder("Work")'] } };
		await basia.engine.api.subscribe(spec);
		for (const lenient of [false, true]) for (const filter of [long, nested(600)]) expect((await refused(basia.engine.api.subscribe({ ...spec, lenient, filter } as never)))?.[0 as never]).toBe('bad-request' as never);
		expect(paths((await basia.engine.api.subscription('s')).items)).toEqual(['Work/Budget.md', 'Work/Plan.md']);
	});
});
