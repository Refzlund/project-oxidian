import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { toBase64 } from '@oxidian/protocol';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * Name clashes (design: "Basia creates a file at the same path as one of Arthur's hidden files: both exist. Basia
 * sees hers at her path; Arthur sees it with ' (Basia)' added. The same applies when a hidden file becomes visible
 * onto a path someone has since used." Letter case doesn't tell paths apart).
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(phone);
	await online(basia);
	await world.settle();
});
afterAll(() => world.stop());

const copies = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.includes('conflict'));

test("Basia's file at the path of Arthur's hidden one: she keeps hers there; Arthur's devices show it with her name", async () => {
	laptop.fs.put('Ideas/Gift.md', '---\nPrivate: true\n---\nsurprise for Basia\n');
	await world.settle();
	basia.fs.put('Ideas/gift.md', 'my list\n');
	await world.settle();
	expect(basia.fs.text('Ideas/gift.md')).toBe('my list\n');
	expect([...basia.fs.files.keys()].filter((p) => p.startsWith('Ideas/'))).toEqual(['Ideas/gift.md']);
	for (const d of [laptop, phone]) {
		expect(d.fs.text('Ideas/Gift.md')).toContain('surprise for Basia');
		expect(d.fs.text('Ideas/gift (Basia).md')).toBe('my list\n');
	}
	expect(sentText(world, basia)).not.toContain('surprise');
	for (const d of [laptop, phone, basia]) expect(copies(d)).toEqual([]);
});

test("edits go both ways on the file Arthur sees with Basia's name", async () => {
	basia.fs.put('Ideas/gift.md', 'my list\nsocks\n');
	await world.settle();
	expect(laptop.fs.text('Ideas/gift (Basia).md')).toBe('my list\nsocks\n');
	laptop.fs.put('Ideas/gift (Basia).md', 'my list\nsocks\nbook\n');
	await world.settle();
	expect(basia.fs.text('Ideas/gift.md')).toBe('my list\nsocks\nbook\n');
	expect(laptop.fs.text('Ideas/Gift.md')).toContain('surprise for Basia');
});

test("a new file can't be made where Arthur sees Basia's (another device of his, offline, say): the server says it's taken", async () => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'from an offline phone\n');
	const update = toBase64(Y.encodeStateAsUpdate(doc));
	const [r] = await phone.engine.api.commit([{ op: 'note', path: 'Ideas/Gift (basia).md', update, mtime: 1 }]);
	expect(r.ok).toBe(false);
	expect(r.ok ? '' : r.code).toBe('path-taken');
	expect(r.ok ? '' : r.current?.path).toBe('Ideas/gift (Basia).md');
	// A name that only looks like it is fine.
	laptop.fs.put('Ideas/gift (Basia) note.md', 'unrelated\n');
	await world.settle();
	expect(basia.fs.text('Ideas/gift (Basia) note.md')).toBe('unrelated\n');
	expect(basia.fs.text('Ideas/gift.md')).toBe('my list\nsocks\nbook\n');
});

test("when Arthur's hidden file goes, his devices show Basia's at the plain path", async () => {
	await laptop.fs.remove('Ideas/Gift.md', true);
	laptop.engine.fileDeleted('Ideas/Gift.md');
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(d.fs.text('Ideas/gift.md')).toBe('my list\nsocks\nbook\n');
		expect(d.fs.files.has('Ideas/gift (Basia).md')).toBe(false);
	}
	expect(basia.fs.text('Ideas/gift.md')).toBe('my list\nsocks\nbook\n');
});

test("a hidden file becoming visible onto a path someone has since used: they keep theirs, and see the other with its owner's name", async () => {
	laptop.fs.put('Plans/Trip.md', '---\nPrivate: true\n---\nArthur trip\n');
	await world.settle();
	basia.fs.put('Plans/Trip.md', 'Basia trip\n');
	await world.settle();
	expect(basia.fs.text('Plans/Trip.md')).toBe('Basia trip\n');
	// Arthur makes his visible.
	laptop.fs.put('Plans/Trip.md', 'Arthur trip, shared now\n');
	await world.settle();
	expect(basia.fs.text('Plans/Trip.md')).toBe('Basia trip\n');
	expect(basia.fs.text('Plans/Trip (Arthur).md')).toBe('Arthur trip, shared now\n');
	expect(laptop.fs.text('Plans/Trip.md')).toBe('Arthur trip, shared now\n');
	expect(laptop.fs.text('Plans/Trip (Basia).md')).toBe('Basia trip\n');
	for (const d of [laptop, phone, basia]) expect(copies(d)).toEqual([]);
	// Hidden again: Basia's device drops it, and keeps hers.
	laptop.fs.put('Plans/Trip.md', '---\nPrivate: true\n---\nArthur trip, private again\n');
	await world.settle();
	expect(basia.fs.files.has('Plans/Trip (Arthur).md')).toBe(false);
	expect(basia.fs.text('Plans/Trip.md')).toBe('Basia trip\n');
});

test('a visible file still holds its path: a new file there is a clash as before', async () => {
	laptop.fs.put('Shared.md', 'Arthur\n');
	await world.settle();
	expect(basia.fs.text('Shared.md')).toBe('Arthur\n');
	const core = world.server.core(world.vault);
	expect(core.snapshot({ person: basia.info.personId, device: basia.info.deviceId } as never).files.filter((f) => f.path.toLowerCase() === 'shared.md')).toHaveLength(1);
});

describe('three people', () => {
	let w: World;
	let arthur: TestDevice;
	let b: TestDevice;
	let carl: TestDevice;
	beforeAll(async () => {
		w = new World(undefined, true);
		arthur = await w.setup('Arthur');
		await online(arthur);
		b = await w.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
		carl = await w.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		for (const d of [b, carl]) await online(d);
		await w.settle();
		await arthur.engine.api.setRules([{ id: 'a1', filter: 'file.inFolder("Shared")', who: [b.info.personId], level: 'hidden' }]);
		await b.engine.api.setRules([{ id: 'b1', filter: 'file.inFolder("Shared")', who: [carl.info.personId], level: 'hidden' }]);
		arthur.fs.put('Shared/Plan.md', "arthur's plan\n");
		await w.settle();
	});
	afterAll(() => w.stop());

	test("a hidden file appearing or going at a path tells nobody who can't see it, not even when", async () => {
		const before = (await carl.engine.api.changes(0)).next;
		b.fs.put('Shared/Plan.md', "---\nPrivate: true\n---\nbasia's plan\n");
		await w.settle();
		await b.fs.remove('Shared/Plan.md', true);
		b.engine.fileDeleted('Shared/Plan.md');
		await w.settle();
		expect((await carl.engine.api.changes(before)).entries).toEqual([]);
		expect(sentText(w, carl)).not.toContain('basia');
	});

	test("a real file named like someone's shown name: each reader still sees every file at a path of its own", async () => {
		b.fs.put('Shared/Plan.md', "basia's plan\n");
		await w.settle();
		expect(arthur.fs.text('Shared/Plan (Basia).md')).toBe("basia's plan\n");
		carl.fs.put('Shared/Plan (Basia).md', "carl's file\n");
		await w.settle();
		const paths = (await arthur.engine.api.snapshot()).files.map((f) => f.path).filter((p) => p.startsWith('Shared/'));
		expect(new Set(paths.map((p) => p.toLowerCase())).size).toBe(paths.length);
		expect(arthur.fs.text('Shared/Plan.md')).toBe("arthur's plan\n");
		expect(arthur.fs.text('Shared/Plan (Basia).md')).toBe("carl's file\n");
		expect(arthur.fs.text('Shared/Plan (Basia 2).md')).toBe("basia's plan\n");
		expect(copies(arthur)).toEqual([]);
		expect(carl.fs.text('Shared/Plan (Basia).md')).toBe("carl's file\n");
		expect(carl.fs.files.has('Shared/Plan (Basia 2).md')).toBe(false);
		// A subscription gives the paths Arthur sees, and matches on them.
		const sub = await arthur.engine.api.subscribe({ id: 'plans', filter: 'file.inFolder("Shared") && file.name.contains("Basia")' });
		expect(sub.items.map((i) => i.path).sort()).toEqual(['Shared/Plan (Basia 2).md', 'Shared/Plan (Basia).md']);
	});
});
