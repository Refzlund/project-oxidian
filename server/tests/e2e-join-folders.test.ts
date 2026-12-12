import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { LIMITS, type JoinFolders } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { topFolders } from '../src/core/join-folders';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * The setup program's "what this device keeps" step: GET `/join/<vault>/<code>/folders` lists the vault's
 * top-level folders as the joiner would get them, for a usable person or device code only, like `/info`.
 * It must never name a folder the joiner couldn't see, and never use the code up.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

const folders = (code: string, vault = world.vault) => fetch(`${world.server.url}/join/${vault}/${code}/folders`);
const names = async (code: string) => ((await (await folders(code)).json()) as JoinFolders).folders.map((f) => f.name);
const claim = async (code: string, deviceName: string, personName?: string) =>
	claimInvite(fetch, world.server.url, world.vault, { code, deviceName, personName }, keysFrom(await generateKeys()));

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);

	arthur.fs.put('Notes/a.md', 'shared\n');
	arthur.fs.put('Notes/Deep/b.md', 'deeper\n');
	arthur.fs.put('Pics/free.png', randomBytes(3000, 1));
	// Hidden from everyone by a rule, and a folder holding only a private note: neither may be named.
	arthur.fs.put('Secret/plans.md', 'no one else\n');
	arthur.fs.put('Diary/today.md', '---\nPrivate: true\n---\ndear diary\n');
	// Shared, but hidden from Basia alone.
	arthur.fs.put('Work/x.md', 'work\n');
	// Not folders a device chooses about.
	arthur.fs.put('Top note.md', 'at the top\n');
	arthur.fs.put('.obsidian/appearance.json', '{}');
	await arthur.engine.api.setRules([
		{ id: 's', filter: 'file.inFolder("Secret")', who: 'everyone', level: 'hidden' },
		{ id: 'w', filter: 'file.inFolder("Work")', who: [basia.info.personId], level: 'hidden' }
	]);
	await world.settle();
});
afterAll(() => world.stop());

describe('the folders a joiner can choose about', () => {
	test("a new person's code: the shared top-level folders with their files and sizes, A to Z", async () => {
		const code = await arthur.engine.api.invite('person');
		const res = await folders(code);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		const answer = (await res.json()) as JoinFolders;
		// Notes count no bytes (the server knows no size for them); a picture counts its own.
		expect(answer).toEqual({
			folders: [
				{ name: 'Notes', files: 2, bytes: 0 },
				{ name: 'Pics', files: 1, bytes: 3000 },
				{ name: 'Work', files: 1, bytes: 0 }
			]
		});
	});

	test("a device code: what that person sees, so a folder hidden from them isn't named", async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		expect(await names(code)).toEqual(['Notes', 'Pics']);
		// Arthur's own device sees his own folders, private and rule-hidden ones included.
		const own = await arthur.engine.api.invite('device');
		expect(await names(own)).toEqual(['Diary', 'Notes', 'Pics', 'Secret', 'Work']);
	});

	test('asking never uses the code up', async () => {
		const code = await arthur.engine.api.invite('person');
		for (let i = 0; i < 3; i++) expect((await folders(code)).status).toBe(200);
		expect((await claim(code, "Carl's laptop", 'Carl')).personId).toBeTruthy();
		// Used now: refused like `/info`.
		expect((await folders(code)).status).toBe(409);
		expect(await (await folders(code)).json()).toEqual({ error: 'invite-used' });
	});

	test('refused for every code a join page refuses: widget, cancelled, expired, unknown, another vault', async () => {
		const widget = await arthur.engine.api.invite('widget', false, ['Notes']);
		expect((await folders(widget)).status).toBe(409);

		const cancelled = await arthur.engine.api.invite('person');
		await arthur.engine.api.cancelInvite(cancelled);
		expect((await folders(cancelled)).status).toBe(409);

		expect((await folders('NoSuchCode123')).status).toBe(409);
		const real = await arthur.engine.api.invite('person');
		expect((await folders(real, 'no-such-vault')).status).toBe(409);
		expect((await folders(real)).status).toBe(200);

		const device = await arthur.engine.api.invite('device');
		world.server.advance(LIMITS.inviteMs + 60_000);
		expect((await folders(device)).status).toBe(409);
	});

	test("a removed person's links are refused, those they made and those for them", async () => {
		const dana = await world.join(await arthur.engine.api.invite('person', true), 'Dana', "Dana's laptop", 'Dana');
		await online(dana);
		const byDana = await dana.engine.api.invite('person');
		const forDana = await arthur.engine.api.invite('device', false, undefined, { personId: dana.info.personId });
		expect((await folders(byDana)).status).toBe(200);
		expect((await folders(forDana)).status).toBe(200);
		await arthur.engine.api.removePerson(dana.info.personId);
		expect((await folders(byDana)).status).toBe(409);
		expect((await folders(forDana)).status).toBe(409);
	});
});

describe('top-level folders of a set of files', () => {
	test('one entry per folder in any letter case, files at any depth, hidden folders and top-level files left out', () => {
		expect(
			topFolders([
				{ path: 'notes/b/c.png', size: 5 },
				{ path: 'Notes/a.md', size: 3 },
				{ path: 'top.md', size: 1 },
				{ path: '.obsidian/app.json', size: 2 },
				{ path: '.trash/old.md', size: 2 },
				{ path: 'Zebra/z.md', size: 7 },
				{ path: 'apple/a.md', size: 1 }
			])
		).toEqual([
			{ name: 'apple', files: 1, bytes: 1 },
			{ name: 'Notes', files: 2, bytes: 8 },
			{ name: 'Zebra', files: 1, bytes: 7 }
		]);
		expect(topFolders([])).toEqual([]);
	});

	test("a folder's name doesn't depend on which of its files came first", () => {
		const files = [
			{ path: 'notes/a.md', size: 1 },
			{ path: 'Notes/b.md', size: 1 }
		];
		expect(topFolders(files)).toEqual(topFolders([...files].reverse()));
	});
});
