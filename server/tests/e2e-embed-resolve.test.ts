import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { VaultCore } from '../src/core/vault';
import { online, sentText, until, World, type TestDevice } from './harness';

/**
 * Which attachment an embed points at (sharing.ts `resolve`): an exact path, or a bare name only when one live file
 * has it. A file's `path_key` holds a NUL, which SQLite's LIKE stops at: a pattern built on it matched every key, so
 * every embed pointed at every one of its owner's attachments. These end, as the sharing tests do, by searching
 * every byte the server sent to the person who mustn't see something.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let core: VaultCore;

type Db = { all<T>(q: string, ...a: unknown[]): T[] };
const db = () => (core as unknown as { sql: Db }).sql;
const embeddedEver = (path: string) => db().all<{ e: number }>('SELECT embedded_ever AS e FROM files WHERE path = ? AND deleted = 0', path)[0]?.e;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => world.devices.every((d) => d.engine.connected));
	core = world.server.core(world.vault);
});
afterAll(() => world.stop());

test('a photo embedded only by a private note stays hidden when a shared note embeds another of its name', async () => {
	arthur.fs.put('Private/photo.png', 'PNG zzprivate-photo-bytes');
	arthur.fs.put('Trips/photo.png', 'PNG zztrip-photo-bytes');
	arthur.fs.put('Diary.md', '---\nprivate: true\n---\n![[Private/photo.png]]\n');
	// Two files have this name: it points at neither.
	arthur.fs.put('Trips/Paris.md', 'Paris ![[photo.png]]\n');
	await world.settle();
	expect(basia.fs.text('Trips/Paris.md')).toContain('Paris');
	expect(basia.fs.files.has('Private/photo.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('zzprivate-photo-bytes');
});

test('a bare name that one file has points at it, written in any case, letters beyond A to Z included', async () => {
	arthur.fs.put('Private/Ødegaard.png', 'PNG zzodegaard-bytes');
	arthur.fs.put('Ødegaard notes.md', '---\nprivate: true\n---\n![[øDEGAARD.png]]\n');
	await world.settle();
	expect(embeddedEver('Private/Ødegaard.png')).toBe(1);
	expect(basia.fs.files.has('Private/Ødegaard.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('zzodegaard-bytes');
});

test('a bare name points at the one file of that name, not at one whose name only ends the same', async () => {
	arthur.fs.put('Private/secret.png', 'PNG zzsecret-bytes');
	arthur.fs.put('Other/topsecret.png', 'PNG zztopsecret-bytes');
	arthur.fs.put('Secrets.md', '---\nprivate: true\n---\n![[secret.png]]\n');
	await world.settle();
	expect(embeddedEver('Private/secret.png')).toBe(1);
	expect(embeddedEver('Other/topsecret.png')).toBe(0);
	expect(basia.fs.files.has('Private/secret.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('zzsecret-bytes');
});

test("a bare name naming someone else's file points at none: hers still opens by her rules", async () => {
	basia.fs.put('Hers/zzpic.png', 'PNG zzhers-bytes');
	arthur.fs.put('Mine.md', 'mine ![[zzpic.png]]\n');
	await world.settle();
	expect(embeddedEver('Hers/zzpic.png')).toBe(0);
	expect(arthur.fs.text('Hers/zzpic.png')).toBe('PNG zzhers-bytes');
});

test('a bare name found through a capital that lower-cases to ASCII (the Kelvin sign) still points at its file', async () => {
	// `\u212Aey.png` lower-cases to `key.png` in JavaScript, but SQLite's lower leaves the sign as it is.
	arthur.fs.put('Private/\u212Aey.png', 'PNG zzkelvin-bytes');
	arthur.fs.put('Keys.md', '---\nprivate: true\n---\n![[key.png]]\n');
	await world.settle();
	expect(embeddedEver('Private/\u212Aey.png')).toBe(1);
	expect(basia.fs.files.has('Private/\u212Aey.png')).toBe(false);
	expect(sentText(world, basia)).not.toContain('zzkelvin-bytes');
});

test('an attachment no note embeds opens by its rules, though another note embeds something', async () => {
	arthur.fs.put('Misc/orphan.png', 'PNG zzorphan-bytes');
	arthur.fs.put('Misc/Album.md', '![[Misc/cover.png]]\n');
	arthur.fs.put('Misc/cover.png', 'PNG zzcover-bytes');
	await world.settle();
	expect(embeddedEver('Misc/orphan.png')).toBe(0);
	expect(basia.fs.text('Misc/orphan.png')).toBe('PNG zzorphan-bytes');
	expect(basia.fs.text('Misc/cover.png')).toBe('PNG zzcover-bytes');
});

test('a note that embeds itself, or another note, points at no attachment: reading it ends', async () => {
	arthur.fs.put('Loop/A.md', 'a ![[B.md]] ![[A.md]]\n');
	arthur.fs.put('Loop/B.md', 'b ![[A.md]]\n');
	await world.settle();
	expect(basia.fs.text('Loop/A.md')).toContain('a ');
	expect(basia.fs.text('Loop/B.md')).toContain('b ');
});

test('a vault whose only file is a note with an embed: the note is stored', async () => {
	const solo = new World();
	try {
		const laptop = await solo.setup('Solo');
		await online(laptop);
		laptop.fs.put('Only.md', '![[Only.md]] and ![[missing.png]]\n');
		await solo.settle();
		const files = await laptop.engine.api.snapshot();
		expect(files.files.map((f) => f.path)).toContain('Only.md');
		expect(laptop.events.filter((e) => e.type === 'error')).toEqual([]);
	} finally {
		await solo.stop();
	}
});
