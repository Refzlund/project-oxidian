import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { JOIN_CHOICES_PLUGIN, LIMITS, type JoinFolders } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { topFolders } from '../src/core/join-folders';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * The setup program's onboarding step: GET `/join/<vault>/<code>/folders` lists the vault's top-level folders, and
 * gates the step. It must never name a folder that the joiner, or the code's maker (who holds the code too),
 * couldn't see; must never use the code up; and must refuse when the vault's own copy of Oxidian would ignore the
 * choices.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

const PLUGIN = '.obsidian/plugins/project-oxidian';
const core = () => world.server.core(world.vault);
const folders = (code: string, vault = world.vault) => fetch(`${world.server.url}/join/${vault}/${code}/folders`);
const answer = async (code: string) => {
	const res = await folders(code);
	return { status: res.status, body: (await res.json()) as JoinFolders & { error?: string } };
};
const names = async (code: string) => (await answer(code)).body.folders?.map((f) => f.name);
const claim = async (code: string, deviceName: string, personName?: string) =>
	claimInvite(fetch, world.server.url, world.vault, { code, deviceName, personName }, keysFrom(await generateKeys()));
/** Oxidian's own manifest as the vault syncs it (only an admin's device may change it). */
const pluginVersion = async (version: string) => {
	arthur.fs.put(`${PLUGIN}/manifest.json`, JSON.stringify({ id: 'project-oxidian', version }));
	await world.settle();
};

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person', true), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);

	arthur.fs.put(`${PLUGIN}/main.js`, 'module.exports = class Oxidian {}\n');
	arthur.fs.put(`${PLUGIN}/manifest.json`, JSON.stringify({ id: 'project-oxidian', version: JOIN_CHOICES_PLUGIN }));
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
	// Basia's own: a private folder, and a folder she shares with everyone but Arthur.
	basia.fs.put('Therapy/session.md', '---\nPrivate: true\n---\nnotes\n');
	basia.fs.put('NotForArthur/gift.md', 'a surprise\n');
	await basia.engine.api.setRules([{ id: 'n', filter: 'file.inFolder("NotForArthur")', who: [arthur.info.personId], level: 'hidden' }]);
	await world.settle();
});
afterAll(() => world.stop());

describe('the folders a joiner can choose about', () => {
	test("a new person's code: the shared top-level folders with their files and sizes, A to Z", async () => {
		const res = await folders(await arthur.engine.api.invite('person'));
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		// Notes count no bytes (the server knows no size for them); a picture counts its own.
		expect(await res.json()).toEqual({
			folders: [
				{ name: 'Notes', files: 2, bytes: 0 },
				{ name: 'Pics', files: 1, bytes: 3000 },
				{ name: 'Work', files: 1, bytes: 0 }
			]
		});
	});

	test("a person code names only what its maker sees too: Basia's folder hidden from Arthur isn't in Arthur's code", async () => {
		expect(await names(await arthur.engine.api.invite('person'))).not.toContain('NotForArthur');
		// Her own code may name it: she and any newcomer see it.
		expect(await names(await basia.engine.api.invite('person'))).toContain('NotForArthur');
	});

	test("a device code for one's own device: what its person sees, private folders included", async () => {
		expect(await names(await arthur.engine.api.invite('device'))).toEqual(['Diary', 'Notes', 'Pics', 'Secret', 'Work']);
		expect(await names(await basia.engine.api.invite('device'))).toEqual(['Notes', 'NotForArthur', 'Pics', 'Therapy']);
	});

	test("a device code someone made for another person's device is refused, so it never shows them her own folders", async () => {
		const forBasia = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		expect(await answer(forBasia)).toEqual({ status: 403, body: { error: 'forbidden' } as never });
		// Refusing it doesn't spend it: the device still joins.
		expect((await claim(forBasia, "Basia's desktop")).personId).toBe(basia.info.personId);
	});

	test("a file in its first 30 seconds isn't named yet; an answer is kept for a minute per code", async () => {
		arthur.fs.put('Fresh/new.md', 'just made\n');
		await world.settle(2, false);
		const code = await arthur.engine.api.invite('person');
		expect(await names(code)).not.toContain('Fresh');
		world.server.advance(LIMITS.holdMs + 1000);
		// The same code within the minute: the answer it was given.
		expect(await names(code)).not.toContain('Fresh');
		// Another code: worked out now, after the wait.
		expect(await names(await arthur.engine.api.invite('person'))).toContain('Fresh');
		world.server.advance(60_000);
		expect(await names(code)).toContain('Fresh');
	});

	test('asking never uses the code up', async () => {
		const code = await arthur.engine.api.invite('person');
		for (let i = 0; i < 3; i++) expect((await folders(code)).status).toBe(200);
		expect((await claim(code, "Carl's laptop", 'Carl')).personId).toBeTruthy();
		// Used now: refused like `/info`, though an answer was kept for it.
		expect(await answer(code)).toEqual({ status: 409, body: { error: 'invite-used' } as never });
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

	test("a removed person's links are refused, those they made and those for them, even one removal didn't delete", async () => {
		const dana = await world.join(await arthur.engine.api.invite('person', true), 'Dana', "Dana's laptop", 'Dana');
		await online(dana);
		const byDana = await dana.engine.api.invite('person');
		const forDana = await arthur.engine.api.invite('device', false, undefined, { personId: dana.info.personId });
		expect((await folders(byDana)).status).toBe(200);
		await arthur.engine.api.removePerson(dana.info.personId);
		expect((await folders(byDana)).status).toBe(409);
		expect((await folders(forDana)).status).toBe(409);
		// Written straight in, out of the removal's reach: refused by the maker's removal alone.
		const late = 'LateLinkFromDana123456';
		core()['sql'].run("INSERT INTO invites (code, kind, person_id, admin, created_by, expires) VALUES (?, 'person', NULL, 0, ?, ?)", late, dana.info.personId, Number.MAX_SAFE_INTEGER);
		expect(await answer(late)).toEqual({ status: 409, body: { error: 'invite-used' } as never });
		// The join page's own check (`peekInvite`) refuses it too, not only the folders' check of the maker.
		expect((await fetch(`${world.server.url}/join/${world.vault}/${late}/info`)).status).toBe(409);
	});
});

describe("the gate: the vault's own copy of Oxidian must take the choices", () => {
	test('an older copy, or none synced, answers plugin-too-old; the first release that takes them is enough', async () => {
		const code = await arthur.engine.api.invite('person');
		await pluginVersion('0.1.0');
		expect(await answer(code)).toEqual({ status: 409, body: { error: 'plugin-too-old' } as never });
		await pluginVersion('not a version');
		expect((await answer(code)).body.error).toBe('plugin-too-old');
		arthur.fs.remove(`${PLUGIN}/manifest.json`, false);
		await world.settle();
		expect((await answer(code)).body.error).toBe('plugin-too-old');

		await pluginVersion(JOIN_CHOICES_PLUGIN);
		expect((await folders(code)).status).toBe(200);
		await pluginVersion('9.0.0');
		expect((await folders(code)).status).toBe(200);
	});

	test("a code that can't be used says so first, whatever the copy", async () => {
		await pluginVersion('0.1.0');
		expect(await answer('NoSuchCode123')).toEqual({ status: 409, body: { error: 'invite-used' } as never });
		await pluginVersion(JOIN_CHOICES_PLUGIN);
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

	test('at most as many as a join file may choose about: the first ones, A to Z', () => {
		const many = Array.from({ length: LIMITS.joinFoldersMax + 1 }, (_, i) => ({ path: `F${String(i).padStart(4, '0')}/x.md`, size: 0 }));
		const listed = topFolders(many.reverse());
		expect(listed).toHaveLength(LIMITS.joinFoldersMax);
		expect(listed[0].name).toBe('F0000');
		expect(listed.at(-1)!.name).toBe(`F${String(LIMITS.joinFoldersMax - 1).padStart(4, '0')}`);
	});

	test("a folder's name doesn't depend on which of its files came first", () => {
		const files = [
			{ path: 'notes/a.md', size: 1 },
			{ path: 'Notes/b.md', size: 1 }
		];
		expect(topFolders(files)).toEqual(topFolders([...files].reverse()));
	});
});
