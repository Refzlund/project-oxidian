import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, type DeviceInfo } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';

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

describe('asking the server for one note (an editor that cannot open it live)', () => {
	test('corrects a level changed with nothing logged, once a session; a new session asks again', async () => {
		await arthur.engine.api.setRules([]);
		arthur.fs.put('Check/Note.md', 'check\n');
		await world.settle();
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Check")', who: 'everyone', level: 'read' }]);
		await world.settle();
		expect(basia.engine.mayOnlyRead('Check/Note.md')).toBe(false);
		const events = readOnlyEvents(basia);
		await basia.engine.checkLevel('Check/Note.md');
		expect(basia.engine.mayOnlyRead('Check/Note.md')).toBe(true);
		expect(events).toEqual(['Check/Note.md']);
		// Loosened again: this session asked already, so it isn't asked again (each editor refresh calls it).
		await arthur.engine.api.setRules([]);
		await world.settle();
		await basia.engine.checkLevel('Check/Note.md');
		expect(basia.engine.mayOnlyRead('Check/Note.md')).toBe(true);
		// A new session asks once more.
		await offline(basia);
		await online(basia);
		await until(() => basia.engine.connected);
		await basia.engine.checkLevel('Check/Note.md');
		expect(basia.engine.mayOnlyRead('Check/Note.md')).toBe(false);
		// A path no synced file has: nothing asked, nothing learned.
		await basia.engine.checkLevel('Nowhere.md');
		expect(basia.engine.mayOnlyRead('Nowhere.md')).toBe(false);
	});

	test('a device synced before levels were kept learns a read-only note by asking', async () => {
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Old")', who: 'everyone', level: 'read' }]);
		arthur.fs.put('Old/Note.md', 'old\n');
		await world.settle();
		expect(basia.engine.mayOnlyRead('Old/Note.md')).toBe(true);
		// What a device from before kept: no levels at all.
		await offline(basia);
		for (const key of await basia.store.keys('ro:')) await basia.store.delete(key);
		await online(basia);
		await until(() => basia.engine.connected);
		expect(basia.engine.mayOnlyRead('Old/Note.md')).toBe(false);
		await basia.engine.checkLevel('Old/Note.md');
		expect(basia.engine.mayOnlyRead('Old/Note.md')).toBe(true);
		await arthur.engine.api.setRules([]);
		await world.settle();
	});
});

describe("an opening's answer", () => {
	test('is not answered offline (its level is a default), answered once the server says', async () => {
		arthur.fs.put('Answer.md', 'a\n');
		await world.settle();
		try {
			await offline(basia);
			const note = (await basia.engine.openNote('Answer.md'))!;
			expect(note.answered).toBe(false);
			await online(basia);
			await until(() => note.answered === true, 3000);
			note.release();
		} finally {
			if (!basia.online) await online(basia);
		}
	});
});

describe('the awareness of someone who may only read', () => {
	test('reaches the others without what they would have in hand (a draft), its pointer motion kept; a writer’s keeps both', async () => {
		await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Shared")', who: 'everyone', level: 'read' }]);
		arthur.fs.put('Shared/Board.md', 'board\n');
		await world.settle();
		const [a, b] = await Promise.all([arthur.engine.openNote('Shared/Board.md'), basia.engine.openNote('Shared/Board.md')]);
		try {
			const place = { kind: 'drawing', x: 1, y: 2, selected: [] };
			const draft = { kind: 'drawing', seq: 1, t: 0, at: 0, state: 'held', body: { g: 'create', put: [{ id: 'x', type: 'embed', src: 'https://example.invalid/', x: 0, y: 0, w: 9, h: 9 }], gone: [] } };
			const motion = { seq: 1, at: 0, samples: [[0, 1, 2]] };
			// Basia may only read: her place and pointer reach Arthur, her draft doesn't.
			b!.awareness.setLocalState({ ...b!.awareness.getLocalState(), place, draft, motion, tag: 'reader' });
			const theirs = () => [...a!.awareness.getStates().values()].find((s) => s.tag === 'reader');
			await until(() => !!theirs(), 3000);
			expect(theirs()!.place).toEqual(place);
			expect('draft' in theirs()!).toBe(false);
			expect(theirs()!.motion).toEqual(motion);
			// Arthur may write: his reach Basia whole.
			a!.awareness.setLocalState({ ...a!.awareness.getLocalState(), place, draft, motion, tag: 'writer' });
			const his = () => [...b!.awareness.getStates().values()].find((s) => s.tag === 'writer');
			await until(() => !!his(), 3000);
			expect(his()!.draft).toEqual(draft);
			expect(his()!.motion).toEqual(motion);
		} finally {
			a!.release();
			b!.release();
			await arthur.engine.api.setRules([]);
			await world.settle();
		}
	});
});
