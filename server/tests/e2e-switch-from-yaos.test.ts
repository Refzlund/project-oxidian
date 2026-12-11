import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, randomBytes, snapshot, World, type TestDevice } from './harness';

/**
 * The switch from YAOS: every device already has the vault (YAOS kept them in step). One device seeds the new
 * server; the others join with their copies. Identical files are adopted silently, a note that differs gets one
 * conflict copy, and for settings the seeding device wins: each joining device's own differing settings, and its
 * own plugins and themes, are moved to `.oxidian/config-backup/` (never synced), not sent to everyone or copied.
 */
let world: World;
let laptop: TestDevice;
let desktop: TestDevice;
let phone: TestDevice;
const vault: Record<string, string | Uint8Array> = {
	'Notes/Plan.md': '# Plan\n\nsteps\n',
	'Notes/Diary.md': 'today\n',
	'Board.canvas': '{"nodes":[]}',
	'Pics/cat.png': randomBytes(50_000, 3),
	'.obsidian/app.json': '{"vimMode":false}',
	'.obsidian/community-plugins.json': '["dataview"]',
	'.obsidian/plugins/dataview/manifest.json': '{"id":"dataview","version":"0.5.0"}',
	'.obsidian/plugins/dataview/main.js': 'dataview 0.5',
	'.obsidian/plugins/dataview/data.json': '{"refresh":1000}',
	'.obsidian/workspace.json': '{"laptop":true}'
};
const BACKUP = '.oxidian/config-backup/';

beforeAll(async () => {
	world = new World();
	world.adoptConfig = true;
	laptop = await world.setup('Arthur');
	for (const [p, v] of Object.entries(vault)) laptop.fs.put(p, v);
	await online(laptop);
	await laptop.engine.syncNow();
});
afterAll(() => world.stop());

test('a device with the same vault joins silently: nothing copied, nothing sent', async () => {
	desktop = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Desktop');
	for (const [p, v] of Object.entries(vault)) desktop.fs.put(p, v);
	desktop.fs.put('.obsidian/workspace.json', '{"desktop":true}');
	await online(desktop);
	await desktop.engine.syncNow();
	expect(desktop.events.filter((e) => e.type === 'conflict')).toEqual([]);
	expect(desktop.engine.progress.uploaded.files).toBe(0);
	expect([...desktop.fs.files.keys()].filter((p) => p.startsWith(BACKUP))).toEqual([]);
	expect(desktop.fs.text('.obsidian/workspace.json')).toBe('{"desktop":true}');
});

test("a device whose settings differ takes the seeding device's, keeping its own in the backup; its notes are handled as before", async () => {
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	for (const [p, v] of Object.entries(vault)) phone.fs.put(p, v);
	// Differs from the vault: an older plugin version and other settings, a plugin and a theme only it has, and a
	// note edited on the phone after YAOS last synced.
	phone.fs.put('.obsidian/app.json', '{"vimMode":true}');
	phone.fs.put('.obsidian/plugins/dataview/main.js', 'dataview 0.4');
	phone.fs.put('.obsidian/plugins/dataview/manifest.json', '{"id":"dataview","version":"0.4.0"}');
	phone.fs.put('.obsidian/plugins/old-thing/main.js', 'old');
	phone.fs.put('.obsidian/plugins/old-thing/manifest.json', '{"id":"old-thing","version":"1"}');
	phone.fs.put('.obsidian/themes/Phone/theme.css', 'body{}');
	phone.fs.put('.obsidian/community-plugins.json', '["dataview","old-thing"]');
	phone.fs.put('Notes/Diary.md', 'today, on the phone\n');
	await online(phone);
	await world.settle();

	// The seeding device's settings everywhere; nothing of the phone's went to the others.
	for (const d of [laptop, desktop, phone]) {
		expect(d.fs.text('.obsidian/app.json')).toBe('{"vimMode":false}');
		expect(d.fs.text('.obsidian/plugins/dataview/main.js')).toBe('dataview 0.5');
		expect(d.fs.text('.obsidian/community-plugins.json')).toBe('["dataview"]');
		expect(d.fs.files.has('.obsidian/plugins/old-thing/main.js')).toBe(false);
		expect(d.fs.files.has('.obsidian/themes/Phone/theme.css')).toBe(false);
	}
	// The phone's own are kept, outside sync.
	expect(phone.fs.text(`${BACKUP}.obsidian/app.json`)).toBe('{"vimMode":true}');
	expect(phone.fs.text(`${BACKUP}.obsidian/plugins/dataview/main.js`)).toBe('dataview 0.4');
	expect(phone.fs.text(`${BACKUP}.obsidian/plugins/old-thing/main.js`)).toBe('old');
	expect(phone.fs.text(`${BACKUP}.obsidian/themes/Phone/theme.css`)).toBe('body{}');
	expect(phone.fs.text(`${BACKUP}.obsidian/community-plugins.json`)).toBe('["dataview","old-thing"]');
	// No conflict copies of settings; the note that differs is the only one.
	const copies = phone.events.filter((e) => e.type === 'conflict').map((e) => (e.value as { path: string }).path);
	expect(copies.every((p) => !p.startsWith('.obsidian/'))).toBe(true);
	expect(Object.keys(snapshot(laptop.fs)).filter((p) => p.includes('conflict')).every((p) => p.startsWith('Notes/Diary'))).toBe(true);
	// Told once, with the list.
	const told = phone.events.filter((e) => e.type === 'config-adopted');
	expect(told).toHaveLength(1);
	expect((told[0].value as { files: string[] }).files.sort()).toEqual([
		'.obsidian/app.json',
		'.obsidian/community-plugins.json',
		'.obsidian/plugins/dataview/main.js',
		'.obsidian/plugins/dataview/manifest.json',
		'.obsidian/plugins/old-thing/main.js',
		'.obsidian/plugins/old-thing/manifest.json',
		'.obsidian/themes/Phone/theme.css'
	]);
	// Every device has the same synced files.
	const synced = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([p]) => !p.startsWith('.oxidian/') && p !== '.obsidian/workspace.json'));
	expect(synced(phone)).toEqual(synced(laptop));
	expect(synced(desktop)).toEqual(synced(laptop));
});

test('after its first complete sync, a changed setting on that device syncs like any other', async () => {
	phone.fs.put('.obsidian/app.json', '{"vimMode":"later"}');
	await world.settle();
	expect(laptop.fs.text('.obsidian/app.json')).toBe('{"vimMode":"later"}');
	expect(phone.events.filter((e) => e.type === 'config-adopted')).toHaveLength(1);
});

test('the seeding device never moves its own settings away', async () => {
	expect([...laptop.fs.files.keys()].filter((p) => p.startsWith(BACKUP))).toEqual([]);
});

test("a file that keeps failing on a joining device doesn't keep it taking the vault's settings: what's added there later syncs", async () => {
	laptop.fs.put('Notes/Locked.md', 'from the laptop\n');
	await laptop.engine.syncNow();
	const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet');
	for (const [p, v] of Object.entries(vault)) tablet.fs.put(p, v);
	tablet.fs.put('.obsidian/app.json', '{"vimMode":"tablet"}');
	const fs = tablet.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	fs.set = (p, b) => {
		if (p === 'Notes/Locked.md') throw new Error('EACCES: permission denied');
		return set(p, b);
	};
	await online(tablet);
	await world.settle();
	expect(tablet.engine.progress.state).toBe('incomplete');
	// The settings step happened once, with its notice, and is over.
	expect(tablet.fs.text('.obsidian/app.json')).toBe(laptop.fs.text('.obsidian/app.json'));
	expect(tablet.fs.text(`${BACKUP}.obsidian/app.json`)).toBe('{"vimMode":"tablet"}');
	expect(tablet.events.filter((e) => e.type === 'config-adopted')).toHaveLength(1);
	// Days later: a plugin installed and a snippet made on the tablet reach the others.
	tablet.fs.put('.obsidian/plugins/newplug/manifest.json', '{"id":"newplug","version":"1"}');
	tablet.fs.put('.obsidian/plugins/newplug/main.js', 'new');
	tablet.fs.put('.obsidian/snippets/mine.css', 'p{}');
	await world.settle();
	expect(laptop.fs.text('.obsidian/plugins/newplug/main.js')).toBe('new');
	expect(laptop.fs.text('.obsidian/snippets/mine.css')).toBe('p{}');
	expect(tablet.fs.text('.obsidian/plugins/newplug/main.js')).toBe('new');
	expect(tablet.fs.files.has(`${BACKUP}.obsidian/plugins/newplug/main.js`)).toBe(false);
	fs.set = set;
});

test("a joining device's differing plugin keeps its own code in place until the vault's version goes in", async () => {
	const watch = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Watch');
	for (const [p, v] of Object.entries(vault)) watch.fs.put(p, v);
	watch.fs.put('.obsidian/plugins/dataview/main.js', 'dataview 0.3');
	watch.fs.put('.obsidian/plugins/dataview/manifest.json', '{"id":"dataview","version":"0.3.0"}');
	// The vault's manifest can't be fetched for now: the old plugin stays whole on disk, never without main.js.
	const fs = watch.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	fs.set = (p, b) => {
		if (p === '.oxidian/staging/.obsidian/plugins/dataview/manifest.json') throw new Error('EIO');
		return set(p, b);
	};
	await online(watch);
	await world.settle(2);
	expect(watch.fs.text('.obsidian/plugins/dataview/main.js')).toBe('dataview 0.3');
	expect(watch.fs.text('.obsidian/plugins/dataview/manifest.json')).toBe('{"id":"dataview","version":"0.3.0"}');
	expect(watch.fs.text(`${BACKUP}.obsidian/plugins/dataview/main.js`)).toBe('dataview 0.3');
	fs.set = set;
	await world.settle();
	expect(watch.fs.text('.obsidian/plugins/dataview/main.js')).toBe('dataview 0.5');
	expect(watch.fs.text('.obsidian/plugins/dataview/manifest.json')).toBe('{"id":"dataview","version":"0.5.0"}');
	expect(watch.events.filter((e) => e.type === 'conflict')).toEqual([]);
});
