import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SubscriptionItem } from '@oxidian/protocol';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * Frontmatter read as Obsidian 1.15.1 reads it (YAML): a note with a nested property reaches the phone's views and is
 * shared by its properties; one whose frontmatter isn't YAML reaches views that need no property, and for sharing
 * stays as it was (failing closed). Every privacy test ends by searching every byte the others were sent.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	for (const d of [basia, carl]) await online(d);
	await laptop.engine.api.setRules([{ id: 'r1', filter: 'note["status"] == "secret"', who: [carl.info.personId], level: 'hidden' }]);
	await world.settle();
});
afterAll(() => world.stop());

const paths = (items: SubscriptionItem[]) => items.map((i) => i.path).sort();

describe('views', () => {
	test('a calendar note with a nested property reaches the calendar, its properties read', async () => {
		laptop.fs.put('Calendar/meet.md', '---\nStart: 2026-12-20\nmeta:\n  source: x\nloc: {lat: 1}\n---\nbody\n');
		await world.settle();
		const a = await phone.engine.api.subscribe({ id: 'cal', filter: 'file.inFolder("Calendar") && note["Start"]', props: ['Start', 'meta', 'loc'] });
		expect(a.items.map((i) => [i.path, i.props])).toEqual([['Calendar/meet.md', { Start: '2026-12-20', meta: { source: 'x' }, loc: { lat: 1 } }]]);
	});

	test('a note whose frontmatter is not YAML reaches a view that needs no property, with none', async () => {
		laptop.fs.put('Calendar/broken.md', '---\nStart: 2026-12-21\nStart: 2026-12-22\n---\nbody #tagged\n');
		await world.settle();
		const all = await phone.engine.api.subscribe({ id: 'folder', filter: 'file.inFolder("Calendar")', props: ['Start'] });
		expect(paths(all.items)).toEqual(['Calendar/broken.md', 'Calendar/meet.md']);
		expect(all.items.find((i) => i.path === 'Calendar/broken.md')!.props).toEqual({});
		const tagged = await phone.engine.api.subscribe({ id: 'tag', filter: 'file.hasTag("tagged")' });
		expect(paths(tagged.items)).toEqual(['Calendar/broken.md']);
		// As in Obsidian, it has no `Start`.
		const dated = await phone.engine.api.subscription('cal');
		expect(paths(dated.items)).toEqual(['Calendar/meet.md']);
	});

	test("a note whose frontmatter Obsidian's reader throws on has no metadata at all: no properties, tags or links", async () => {
		laptop.fs.put('Calendar/no metadata.md', '---\nStart: 2026-12-23\nsee: "[x]()"\n---\nbody #tagged [[Calendar/meet]]\n');
		await world.settle();
		const all = await phone.engine.api.subscribe({ id: 'folder2', filter: 'file.inFolder("Calendar")', props: ['Start'] });
		expect(paths(all.items)).toContain('Calendar/no metadata.md');
		expect(all.items.find((i) => i.path === 'Calendar/no metadata.md')!.props).toEqual({});
		// Not its body's tag either, nor its link, nor its `Start`: Obsidian's reader gave up on the whole note.
		const tagged = await phone.engine.api.subscribe({ id: 'tag2', filter: 'file.hasTag("tagged")' });
		expect(paths(tagged.items)).not.toContain('Calendar/no metadata.md');
		const linking = await phone.engine.api.subscribe({ id: 'links2', filter: 'file.hasLink("Calendar/meet")' });
		expect(paths(linking.items)).not.toContain('Calendar/no metadata.md');
		const dated = await phone.engine.api.subscription('cal');
		expect(paths(dated.items)).not.toContain('Calendar/no metadata.md');
	});
});

describe('sharing', () => {
	test("a note whose frontmatter Obsidian's reader throws on fails closed: a new one is never shared", async () => {
		laptop.fs.put('No metadata.md', '---\nstatus: open\nsee: "[x]( )"\n---\nthe word is zzrowan\n');
		await world.settle();
		expect(laptop.fs.text('No metadata.md')).toContain('zzrowan');
		for (const d of [basia, carl]) {
			expect(d.fs.files.has('No metadata.md')).toBe(false);
			expect(sentText(world, d)).not.toContain('zzrowan');
		}
	});

	test('a note with a nested property is shared by its properties: a rule on them applies', async () => {
		laptop.fs.put('Nested.md', '---\nstatus: secret\nmeta:\n  source: x\n---\nthe word is quince\n');
		laptop.fs.put('Open.md', '---\nstatus: open\nmeta:\n  source: x\n---\nthe word is lychee\n');
		await world.settle();
		expect(basia.fs.text('Nested.md')).toContain('quince');
		expect(carl.fs.files.has('Nested.md')).toBe(false);
		expect(carl.fs.text('Open.md')).toContain('lychee');
		expect(sentText(world, carl)).not.toContain('quince');
	});

	test('a private note with nested properties stays private', async () => {
		laptop.fs.put('Private nested.md', '---\nPrivate: true\nmeta:\n  source: x\n---\nthe word is damson\n');
		await world.settle();
		expect(laptop.fs.text('Private nested.md')).toContain('damson');
		for (const d of [basia, carl]) {
			expect(d.fs.files.has('Private nested.md')).toBe(false);
			expect(sentText(world, d)).not.toContain('damson');
		}
	});

	test('a note whose frontmatter stops being YAML opens up no picture it embeds', async () => {
		laptop.fs.put('pics/plum.png', 'PNG plum-bytes');
		laptop.fs.put('Private album.md', '---\nprivate: true\n---\n![[pics/plum.png]]\n');
		laptop.fs.put('Shared page.md', '---\nstatus: open\n---\nfor Basia\n');
		await world.settle();
		expect(basia.fs.text('Shared page.md')).toContain('for Basia');
		expect(basia.fs.files.has('pics/plum.png')).toBe(false);
		// The shared note keeps its access, unread; it must not share the picture now embedded in it.
		laptop.fs.put('Shared page.md', '---\nstatus: open\nstatus: open\n---\nfor Basia ![[pics/plum.png]]\n');
		await world.settle();
		expect(basia.fs.text('Shared page.md')).toContain('![[pics/plum.png]]');
		expect(basia.fs.files.has('pics/plum.png')).toBe(false);
		expect(sentText(world, basia)).not.toContain('plum-bytes');
	});

	test('a private note stays private when its frontmatter stops being YAML, and when it never was', async () => {
		laptop.fs.put('Private.md', '---\nprivate: true\n---\nthe word is medlar\n');
		laptop.fs.put('Broken private.md', '---\nprivate: true\nprivate: true\n---\nthe word is sloe\n');
		await world.settle();
		laptop.fs.put('Private.md', '---\nprivate: true\nlist: [a, b\n---\nthe word is medlar, still\n');
		await world.settle();
		for (const d of [basia, carl]) {
			expect(d.fs.files.has('Private.md')).toBe(false);
			expect(d.fs.files.has('Broken private.md')).toBe(false);
			const sent = sentText(world, d);
			expect(sent).not.toContain('medlar');
			expect(sent).not.toContain('sloe');
		}
	});
});
