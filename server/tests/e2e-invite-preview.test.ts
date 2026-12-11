import { afterAll, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { online, randomBytes, World } from './harness';

/**
 * Before inviting someone, an admin sees what they'd get: every shared file worked out as for a newcomer, whoever
 * owns it, pictures following the notes that embed them. The preview matches what the newcomer then really gets.
 */
const world = new World();
afterAll(() => world.stop());

test("the preview counts every owner's files as a newcomer would get them, and matches what they then get", async () => {
	const arthur = await world.setup('Arthur');
	await online(arthur);
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);

	arthur.fs.put('Notes/a.md', 'shared\n');
	arthur.fs.put('Notes/secret.md', '---\nPrivate: true\n---\n![[in-private.png]]\n');
	arthur.fs.put('Pics/in-private.png', randomBytes(3000, 1));
	arthur.fs.put('Pics/free.png', randomBytes(3000, 2));
	arthur.fs.put('Work/x.md', 'read only for everyone\n');
	arthur.fs.put('.obsidian/appearance.json', '{}');
	await arthur.engine.api.setRules([
		{ id: 'w', filter: 'file.inFolder("Work")', who: 'everyone', level: 'read' },
		{ id: 'b', filter: 'file.inFolder("Notes")', who: [basia.info.personId], level: 'hidden' }
	]);
	// Basia's own files count too, under her rules (none here): a newcomer gets them.
	basia.fs.put('B/hers.md', 'from basia\n');
	await world.settle();

	const preview = await arthur.engine.api.invitePreview();
	expect(preview).toEqual({ files: 6, edit: 3, read: 1, hidden: 2 });

	// Only admins may ask.
	const refused = await basia.engine.api.invitePreview().catch((e) => e);
	expect(refused).toBeInstanceOf(SyncError);
	expect((refused as SyncError).code).toBe('forbidden');

	// Carl joins: he gets exactly what the preview said.
	const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(carl);
	await world.settle();
	const visible = (await carl.engine.api.snapshot()).files.filter((f) => f.scope === 'vault');
	expect(visible.length).toBe(preview.edit + preview.read);
	expect(visible.filter((f) => f.level === 'read').map((f) => f.path)).toEqual(['Work/x.md']);
	expect(carl.fs.files.has('Pics/in-private.png')).toBe(false);
	expect(carl.fs.files.has('Notes/secret.md')).toBe(false);
});

test("a file held back from everyone (someone else's embed would open it) is held from people invited later too", async () => {
	const [arthur, basia] = world.devices;
	arthur.fs.put('Sh/s.md', 'shared\n');
	await world.settle();
	arthur.fs.put('Scans/id.png', randomBytes(400, 9));
	arthur.fs.put('P/p.md', '---\nPrivate: true\n---\n![[id.png]]\n');
	await world.settle();
	// Basia embeds Arthur's private scan in his shared note: held, until Arthur shares it.
	basia.fs.put('Sh/s.md', 'shared\n![[id.png]]\n');
	await world.settle(6);
	expect(basia.fs.files.has('Scans/id.png')).toBe(false);

	const before = await arthur.engine.api.invitePreview();
	const eve = await world.join(await arthur.engine.api.invite('person'), 'Eve', "Eve's laptop", 'Eve');
	await online(eve);
	await world.settle(4);
	expect(eve.fs.files.has('Scans/id.png')).toBe(false);
	// An unrelated edit by Arthur doesn't open it for her either.
	arthur.fs.put('Sh/s.md', 'shared\n![[id.png]]\nArthur adds a line\n');
	await world.settle(6);
	expect(eve.fs.files.has('Scans/id.png')).toBe(false);
	expect(basia.fs.files.has('Scans/id.png')).toBe(false);
	// The preview counted it as hidden, which is what Eve got.
	const visible = (await eve.engine.api.snapshot()).files.filter((f) => f.scope === 'vault').length;
	expect(visible).toBe(before.edit + before.read);

	// Arthur shares it as it is now: everyone gets it, Eve too.
	const scan = (await arthur.engine.api.snapshot()).files.find((f) => f.path === 'Scans/id.png')!;
	expect((await arthur.engine.api.heldFiles()).filter((f) => f.path === 'Scans/id.png')).toEqual([
		{ fileId: scan.fileId, path: 'Scans/id.png', reason: 'held', device: null, embedded: true }
	]);
	expect((await basia.engine.api.heldFiles()).map((f) => f.path)).not.toContain('Scans/id.png');
	await arthur.engine.api.release(scan.fileId);
	await world.settle(4);
	expect(eve.fs.files.has('Scans/id.png')).toBe(true);
	expect(basia.fs.files.has('Scans/id.png')).toBe(true);
	expect((await arthur.engine.api.heldFiles()).map((f) => f.path)).not.toContain('Scans/id.png');
});
