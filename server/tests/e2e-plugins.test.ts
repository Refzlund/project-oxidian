import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/**
 * Plugins are the same on every device: an admin installing, enabling, updating, disabling or removing one
 * reaches every device's files, each reported as a server change so the plugin can apply it in the running app.
 * Someone who isn't an admin can't change them; their device goes back to the shared version.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
const changes = new Map<TestDevice, string[]>();

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	for (const d of [phone, basia]) await online(d);
	for (const d of [phone, basia, laptop]) {
		const seen: string[] = [];
		changes.set(d, seen);
		d.engine.on('remote-file', ({ path, deleted }) => seen.push(`${deleted ? '-' : '+'}${path}`));
	}
});
afterAll(() => world.stop());

const list = (d: TestDevice) => JSON.parse(d.fs.text('.obsidian/community-plugins.json')!);
const take = (d: TestDevice) => changes.get(d)!.splice(0).sort();

test('installing and enabling a plugin reaches every device, and is reported', async () => {
	laptop.fs.put('.obsidian/plugins/tasks/manifest.json', '{"id":"tasks","version":"1.0.0"}');
	laptop.fs.put('.obsidian/plugins/tasks/main.js', 'tasks v1');
	laptop.fs.put('.obsidian/community-plugins.json', '["tasks"]');
	laptop.fs.put('.obsidian/plugins/tasks/data.json', '{"mine":true}');
	await world.settle();
	for (const d of [phone, basia]) {
		expect(list(d)).toEqual(['tasks']);
		expect(d.fs.text('.obsidian/plugins/tasks/main.js')).toBe('tasks v1');
		const own = d === phone ? ['+.obsidian/plugins/tasks/data.json'] : [];
		expect(take(d)).toEqual(['+.obsidian/community-plugins.json', ...own, '+.obsidian/plugins/tasks/main.js', '+.obsidian/plugins/tasks/manifest.json']);
	}
	// Each person's plugin settings stay theirs; Arthur's other device has them.
	expect(phone.fs.text('.obsidian/plugins/tasks/data.json')).toBe('{"mine":true}');
	expect(basia.fs.files.has('.obsidian/plugins/tasks/data.json')).toBe(false);
	expect(take(laptop)).toEqual([]);
});

test('updating it updates it everywhere', async () => {
	laptop.fs.put('.obsidian/plugins/tasks/manifest.json', '{"id":"tasks","version":"1.1.0"}');
	laptop.fs.put('.obsidian/plugins/tasks/main.js', 'tasks v1.1');
	await world.settle();
	for (const d of [phone, basia]) {
		expect(d.fs.text('.obsidian/plugins/tasks/main.js')).toBe('tasks v1.1');
		expect(take(d)).toEqual(['+.obsidian/plugins/tasks/main.js', '+.obsidian/plugins/tasks/manifest.json']);
	}
});

test("someone who isn't an admin can't turn it off for everyone; their device goes back to the shared list", async () => {
	basia.fs.put('.obsidian/community-plugins.json', '[]');
	await world.settle();
	expect(list(laptop)).toEqual(['tasks']);
	expect(list(phone)).toEqual(['tasks']);
	expect(list(basia)).toEqual(['tasks']);
	expect(take(basia)).toContain('+.obsidian/community-plugins.json');
	expect(basia.events.some((e) => e.type === 'refused')).toBe(true);
});

test('disabling it disables it everywhere', async () => {
	laptop.fs.put('.obsidian/community-plugins.json', '[]');
	await world.settle();
	for (const d of [phone, basia]) {
		expect(list(d)).toEqual([]);
		expect(take(d)).toEqual(['+.obsidian/community-plugins.json']);
	}
});

test('removing it removes it everywhere', async () => {
	for (const f of ['main.js', 'manifest.json']) laptop.fs.files.delete(`.obsidian/plugins/tasks/${f}`);
	await world.settle();
	for (const d of [phone, basia]) {
		expect(d.fs.files.has('.obsidian/plugins/tasks/main.js')).toBe(false);
		expect(d.fs.files.has('.obsidian/plugins/tasks/manifest.json')).toBe(false);
		expect(take(d)).toEqual(['-.obsidian/plugins/tasks/main.js', '-.obsidian/plugins/tasks/manifest.json']);
	}
});
