import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, type DeviceInfo } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * What the engine knows of a person's level on a note without opening it live (`mayOnlyRead`): an editor that
 * can't bind (a note with CRLF, typing not saved yet) is made read-only from it. Learned from the level each file
 * arrives with, from the level opening a note answers with, and from a save the server refused as read-only; kept
 * across restarts.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let basiaInfo: DeviceInfo;
let basiaKeys: ReturnType<typeof keysFrom>;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basiaKeys = keysFrom(await generateKeys());
	basiaInfo = await claimInvite(fetch, world.server.url, world.vault, { code: await arthur.engine.api.invite('person'), deviceName: "Basia's laptop", personName: 'Basia' }, basiaKeys);
	basia = await world.joined('Basia', basiaInfo, basiaKeys);
	await online(basia);
	await until(() => world.devices.every((d) => d.engine.connected));
});

afterAll(() => world.stop());

/** The paths whose read-only change `d`'s engine announced, in order. */
function readOnlyEvents(d: TestDevice): string[] {
	const paths: string[] = [];
	d.engine.on('read-only', ({ path }) => paths.push(path));
	return paths;
}

describe('a note shared read-only', () => {
	test('is known read-only from the level it arrived with, without being opened; a note shared to edit is not', async () => {
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Shared")', who: 'everyone', level: 'read' }]);
		arthur.fs.put('Shared/Plan.md', 'plan\n');
		arthur.fs.put('Open.md', 'open\n');
		await world.settle();
		expect(basia.fs.text('Shared/Plan.md')).toBe('plan\n');
		expect(basia.engine.mayOnlyRead('Shared/Plan.md')).toBe(true);
		expect(basia.engine.mayOnlyRead('Open.md')).toBe(false);
		// The owner edits it; a path no file has is not read-only.
		expect(arthur.engine.mayOnlyRead('Shared/Plan.md')).toBe(false);
		expect(basia.engine.mayOnlyRead('Nowhere.md')).toBe(false);
	});

	test('is still known read-only after a restart, before the server has said anything', async () => {
		await basia.engine.stop();
		basia.online = false;
		const again = await world.joined('Basia again', basiaInfo, basiaKeys, {
			fs: basia.fs,
			store: basia.store,
			fetch: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch
		});
		await again.engine.start();
		try {
			expect(again.engine.mayOnlyRead('Shared/Plan.md')).toBe(true);
			expect(again.engine.mayOnlyRead('Open.md')).toBe(false);
		} finally {
			await again.engine.stop();
			world.devices.splice(world.devices.indexOf(again), 1);
			await online(basia);
			await until(() => basia.engine.connected);
		}
	});

	test('follows the file when it is renamed', async () => {
		await arthur.fs.rename('Shared/Plan.md', 'Shared/Plan 2.md');
		arthur.engine.fileRenamed('Shared/Plan.md', 'Shared/Plan 2.md');
		await world.settle();
		expect(basia.fs.text('Shared/Plan 2.md')).toBe('plan\n');
		expect(basia.engine.mayOnlyRead('Shared/Plan 2.md')).toBe(true);
		expect(basia.engine.mayOnlyRead('Shared/Plan.md')).toBe(false);
	});
});

describe('a note made read-only after it arrived (the server logs nothing for that)', () => {
	test('becomes known read-only when it is opened, announced once', async () => {
		await arthur.engine.api.setRules([]);
		arthur.fs.put('Later/Open.md', 'later\n');
		await world.settle();
		expect(basia.engine.mayOnlyRead('Later/Open.md')).toBe(false);
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Later")', who: 'everyone', level: 'read' }]);
		await world.settle();
		expect(basia.engine.mayOnlyRead('Later/Open.md')).toBe(false);
		const events = readOnlyEvents(basia);
		const note = (await basia.engine.openNote('Later/Open.md'))!;
		await until(() => note.level === 'read');
		await until(() => basia.engine.mayOnlyRead('Later/Open.md'));
		note.release();
		expect(events).toEqual(['Later/Open.md']);
		// Loosened again (once the 30-second wait has passed): opening says so, and it's no longer read-only.
		await arthur.engine.api.setRules([]);
		await world.settle();
		const again = (await basia.engine.openNote('Later/Open.md'))!;
		await until(() => again.level === 'edit');
		await until(() => !basia.engine.mayOnlyRead('Later/Open.md'));
		again.release();
		expect(events).toEqual(['Later/Open.md', 'Later/Open.md']);
	});

	test('becomes known read-only when a save of it is refused', async () => {
		arthur.fs.put('Late2/Note.md', 'two\n');
		await world.settle();
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Late2")', who: 'everyone', level: 'read' }]);
		await world.settle();
		expect(basia.engine.mayOnlyRead('Late2/Note.md')).toBe(false);
		basia.fs.put('Late2/Note.md', 'two\nmine\n');
		basia.engine.fileChanged('Late2/Note.md');
		await world.settle();
		expect(basia.fs.text('.oxidian/unsaved/Late2/Note.md')).toBe('two\nmine\n');
		expect(basia.engine.mayOnlyRead('Late2/Note.md')).toBe(true);
		await arthur.engine.api.setRules([]);
		await world.settle();
	});
});
