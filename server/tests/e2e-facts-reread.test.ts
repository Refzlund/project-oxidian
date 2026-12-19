import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import { LIMITS } from '@oxidian/protocol';
import type { VaultCore } from '../src/core/vault';
import { online, sentText, until, World, type TestDevice } from './harness';

/**
 * Notes kept by an older server, whose reader refused YAML with a nested property, are read again once after the
 * upgrade (facts-reread.ts), without anyone editing them: they reach the phone's views, and sharing takes the
 * change as the system's edit (stricter at once, looser after the usual wait). Their text is never changed, and a
 * second pass changes nothing. The older server is played by reading facts the older way while notes are made and
 * edited (`olderServer`), and the upgrade by forgetting the pass (`upgrade`).
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
let core: VaultCore;

type Db = { run(q: string, ...a: unknown[]): void; all<T>(q: string, ...a: unknown[]): T[] };
type Pass = { finished: boolean; retried: boolean; step(): number; pending(): boolean };
/** The vault's own state, which only an older server and an upgrade change this way. */
const inside = () => core as unknown as { sql: Db; factsReread: Pass; now(): number };
const fileId = (path: string) => inside().sql.all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ? AND deleted = 0', path)[0]!.file_id;
const factsAt = (path: string) => JSON.parse(inside().sql.all<{ facts: string }>('SELECT facts FROM files WHERE file_id = ?', fileId(path))[0]!.facts);
const accessOf = (d: TestDevice, path: string) =>
	inside().sql.all<{ level: string; pending: string | null; loosen_at: number | null }>(
		'SELECT level, pending, loosen_at FROM access WHERE file_id = ? AND person_id = ?',
		fileId(path),
		d.info.personId
	)[0];
const progress = () => JSON.parse(inside().sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'facts_read'")[0]!.value);

/** The server upgraded to this reader: a pass over every stored note is due, as on a vault an older server kept. */
function upgrade(): void {
	inside().sql.run("DELETE FROM meta WHERE key = 'facts_read'");
	Object.assign(inside().factsReread, { finished: false, retried: false });
}

/** Facts as the older reader kept them: none for a frontmatter with a nested map or a list of maps, or not YAML. */
function olderFacts(facts: string): string {
	const read = JSON.parse(facts) as { error?: string; properties?: Record<string, unknown> };
	const nested = (v: unknown) => v !== null && typeof v === 'object' && (!Array.isArray(v) || v.some((x) => x !== null && typeof x === 'object'));
	return 'error' in read || Object.values(read.properties ?? {}).some(nested) ? JSON.stringify({ error: 'frontmatter' }) : facts;
}

/** Runs `run` with notes made and edited meanwhile read as the older server read them. */
async function olderServer(run: () => Promise<void>): Promise<void> {
	type Facts = { facts: string };
	const segments = core.segments as unknown as {
		create(...a: unknown[]): Facts;
		apply(...a: unknown[]): { facts: Facts | null } | null;
	};
	const made = segments.create;
	const edited = segments.apply;
	segments.create = (...a) => {
		const r = made.apply(core.segments, a);
		return { ...r, facts: olderFacts(r.facts) };
	};
	segments.apply = (...a) => {
		const r = edited.apply(core.segments, a);
		return r?.facts ? { ...r, facts: { ...r.facts, facts: olderFacts(r.facts.facts) } } : r;
	};
	try {
		await run();
	} finally {
		segments.create = made;
		segments.apply = edited;
	}
}

/** Every live note's text and stored version: what reading facts again must never change. */
const texts = () =>
	inside()
		.sql.all<{ file_id: string; version: number; hash: string; mtime: number }>("SELECT file_id, version, hash, mtime FROM files WHERE kind = 'note' AND deleted = 0 ORDER BY file_id")
		.map((r) => ({ ...r, text: core.segments.text(r.file_id) }));

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	core = world.server.core(world.vault);
	await world.settle();
});
afterAll(() => world.stop());

test('a calendar note the older reader refused reaches the phone once the vault reads it again; no text changes', async () => {
	await olderServer(async () => {
		laptop.fs.put('Calendar/meet.md', '---\nStart: 2026-12-20\nmeta:\n  source: x\n---\nbody\n');
		await world.settle();
	});
	expect(factsAt('Calendar/meet.md')).toEqual({ error: 'frontmatter' });
	const cal = { id: 'cal', filter: 'file.inFolder("Calendar") && note["Start"]', props: ['Start', 'meta'] };
	expect((await phone.engine.api.subscribe(cal)).items).toEqual([]);
	const before = texts();

	upgrade();
	// The alarm comes at once while the pass has work.
	expect(core.nextDue()).toBeLessThanOrEqual(inside().now());
	core.tick();
	expect(factsAt('Calendar/meet.md').properties).toEqual({ Start: '2026-12-20', meta: { source: 'x' } });
	const a = await phone.engine.api.subscription('cal');
	expect(a.items.map((i) => [i.path, i.props])).toEqual([['Calendar/meet.md', { Start: '2026-12-20', meta: { source: 'x' } }]]);
	expect(texts()).toEqual(before);
	expect(progress()).toEqual({ reader: FACTS_READER, after: null, retry: [], failed: [], failedTwice: [] });
	expect(inside().factsReread.pending()).toBe(false);
});

test('a note the older reader left shared though it now says private is hidden from the others at once', async () => {
	laptop.fs.put('Plans.md', '---\nstatus: open\n---\nthe plan\n');
	await world.settle();
	expect(basia.fs.text('Plans.md')).toContain('the plan');
	await olderServer(async () => {
		laptop.fs.put('Plans.md', '---\nstatus: open\nprivate: true\nmeta:\n  source: x\n---\nthe plan, now private\n');
		await world.settle();
	});
	// Its YAML unread, the note kept the access it had.
	expect(basia.fs.text('Plans.md')).toContain('now private');
	const id = fileId('Plans.md');
	await basia.engine.openNote('Plans.md');
	await until(() => (basia.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id));

	upgrade();
	const sentBefore = world.server.sentTo(basia.info.personId).length;
	core.tick();
	// At once: the server's clock hasn't moved, her open note was closed, and her device was told the log moved
	// (before any device of hers asks for changes on its own).
	expect(accessOf(basia, 'Plans.md')).toMatchObject({ level: 'hidden', pending: null, loosen_at: null });
	const sentNow = world.server
		.sentTo(basia.info.personId)
		.slice(sentBefore)
		.map((b) => new TextDecoder().decode(b));
	expect(sentNow).toContain(JSON.stringify({ t: 'closed', file: id, reason: 'hidden' }));
	expect(sentNow.some((m) => m.startsWith('{"t":"head"'))).toBe(true);
	await world.settle(4, false);
	expect(basia.fs.files.has('Plans.md')).toBe(false);
	laptop.fs.put('Plans.md', '---\nstatus: open\nprivate: true\nmeta:\n  source: x\n---\nthe word is quince\n');
	await world.settle();
	expect(sentText(world, basia)).not.toContain('quince');
});

test('a note the older reader held back opens up for the others only after the usual wait', async () => {
	await olderServer(async () => {
		laptop.fs.put('Recipes.md', '---\nstatus: open\nmeta:\n  source: x\n---\nthe word is lychee\n');
		await world.settle();
	});
	expect(accessOf(basia, 'Recipes.md')?.level).toBe('hidden');
	expect(basia.fs.files.has('Recipes.md')).toBe(false);

	upgrade();
	const started = inside().now();
	core.tick();
	const ended = inside().now();
	const access = accessOf(basia, 'Recipes.md')!;
	expect(access).toMatchObject({ level: 'hidden', pending: 'edit' });
	// The server's clock runs on between the two reads.
	expect(access.loosen_at).toBeGreaterThanOrEqual(started + LIMITS.loosenQuietMs);
	expect(access.loosen_at).toBeLessThanOrEqual(ended + LIMITS.loosenQuietMs);
	await world.settle(4, false);
	expect(basia.fs.files.has('Recipes.md')).toBe(false);
	expect(sentText(world, basia)).not.toContain('lychee');
	world.server.advance(LIMITS.loosenQuietMs + 1000);
	await world.settle();
	expect(basia.fs.text('Recipes.md')).toContain('lychee');
});

test('a second pass changes nothing: no facts, access, log entries, subscriptions or texts', async () => {
	const db = inside().sql;
	const state = () => ({
		facts: db.all('SELECT file_id, facts FROM files ORDER BY file_id'),
		segments: db.all('SELECT * FROM seg_facts ORDER BY seg_key'),
		access: db.all('SELECT * FROM access ORDER BY file_id, person_id'),
		log: db.all('SELECT MAX(seq) AS seq FROM log'),
		subs: db.all('SELECT * FROM sub_items ORDER BY 1, 2, 3'),
		texts: texts()
	});
	const before = state();
	upgrade();
	expect(inside().factsReread.step()).toBe(0);
	expect(inside().factsReread.pending()).toBe(false);
	expect(state()).toEqual(before);
});

test('notes are read in steps of twenty, each step moving the pass on, until all are read', async () => {
	const many = Array.from({ length: 25 }, (_, i) => `Many/N${String(i).padStart(2, '0')}.md`);
	await olderServer(async () => {
		for (const path of many) laptop.fs.put(path, `---\nStart: 2026-12-2${path.at(-4)}\nmeta: {n: 1}\n---\n`);
		await world.settle();
	});
	const unread = () => many.filter((p) => 'error' in factsAt(p)).length;
	expect(unread()).toBe(25);

	upgrade();
	inside().factsReread.step();
	// The notes from the earlier tests come first; the step stopped short of the last of these.
	expect(unread()).toBeGreaterThan(0);
	expect(unread()).toBeLessThan(25);
	expect(progress().after).not.toBeNull();
	expect(core.nextDue()).toBeLessThanOrEqual(inside().now());
	inside().factsReread.step();
	expect(unread()).toBe(0);
	expect(inside().factsReread.pending()).toBe(false);
});

test('a note whose read fails keeps the facts it had, is reported, and the others are read', async () => {
	await olderServer(async () => {
		laptop.fs.put('Fails/A.md', '---\nmeta: {n: 1}\n---\n');
		laptop.fs.put('Fails/B.md', '---\nmeta: {n: 2}\n---\n');
		await world.settle();
	});
	const failing = fileId('Fails/A.md');
	// Failing after its facts were stored: the note's transaction must leave it as it was.
	const touched = core.subs.touched.bind(core.subs);
	const touch = spyOn(core.subs, 'touched').mockImplementation((id: string) => {
		if (id === failing) throw new Error('a bug with this note');
		touched(id);
	});
	const errors = spyOn(console, 'error').mockImplementation(() => {});
	let reported: unknown[][] = [];
	try {
		upgrade();
		while (inside().factsReread.pending()) inside().factsReread.step();
		reported = [...errors.mock.calls];
	} finally {
		touch.mockRestore();
		errors.mockRestore();
	}
	expect(factsAt('Fails/A.md')).toEqual({ error: 'frontmatter' });
	expect(factsAt('Fails/B.md').properties).toEqual({ meta: { n: 2 } });
	expect(progress().failed).toEqual([failing]);
	expect(reported.some((c) => String(c[0]).includes(failing))).toBe(true);

	// The next object to start reads it once more.
	Object.assign(inside().factsReread, { finished: false, retried: false });
	core.tick();
	expect(factsAt('Fails/A.md').properties).toEqual({ meta: { n: 1 } });
	expect(progress().failed).toEqual([]);
});
