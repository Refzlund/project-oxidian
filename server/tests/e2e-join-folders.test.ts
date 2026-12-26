import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { JOIN_CHOICES_PLUGIN, LIMITS, type JoinFolders, type JoinNestedFolders } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { nestedFolders, topFolders } from '../src/core/join-folders';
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
/** The `?nested=1` answer for a code, as its status and body. */
const tree = async (code: string) => {
	const res = await fetch(`${world.server.url}/join/${world.vault}/${code}/folders?nested=1`);
	return { status: res.status, body: (await res.json()) as JoinNestedFolders & { error?: string } };
};
const paths = async (code: string) => (await tree(code)).body.folders?.map((f) => f.path);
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
	test('a vault that fails to list them says that, and never that the code was used', async () => {
		const code = await arthur.engine.api.invite('person');
		const at = core();
		const { joinFolders } = at;
		const quiet = console.error;
		console.error = () => {};
		at.joinFolders = () => {
			throw new Error('disk I/O error');
		};
		try {
			expect(await answer(code)).toEqual({ status: 500, body: { error: 'server-error' } } as never);
		} finally {
			at.joinFolders = joinFolders;
			console.error = quiet;
		}
		expect((await answer(code)).status).toBe(200);
	});

	test("a new person's code: the shared top-level folders with their files and sizes, A to Z", async () => {
		const res = await folders(await arthur.engine.api.invite('person'));
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		// Notes count no bytes (the server knows no size for them); a picture counts its own.
		// The exact bytes setup programs already out parse (they refuse a name holding `/`), Notes/Deep there or not.
		expect(await res.text()).toBe(
			'{"folders":[{"name":"Notes","files":2,"bytes":0},{"name":"Pics","files":1,"bytes":3000},{"name":"Work","files":1,"bytes":0}]}'
		);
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

	test("a file in its first hold isn't named yet; an answer is kept for a minute per code", async () => {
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

describe('the folder tree (`?nested=1`): every depth, under the same rules', () => {
	test('setting up the tree', async () => {
		arthur.fs.put('Tree/Shared/a.md', 'shared\n');
		arthur.fs.put('Tree/Shared/Deeper/pic.png', randomBytes(1000, 2));
		// A subfolder holding only a private note, and one hidden from Basia alone.
		arthur.fs.put('Tree/OnlyPrivate/p.md', '---\nPrivate: true\n---\nmine\n');
		arthur.fs.put('Tree/NoBasia/x.md', 'not for Basia\n');
		// A hidden subfolder, and a folder below it: neither is named, though their files are Tree's.
		arthur.fs.put('Tree/.cache/c.md', 'cached\n');
		arthur.fs.put('Tree/.cache/Sub/d.md', 'cached deeper\n');
		// A top-level folder whose name sorts between `Tree` and `Tree/…` as plain text.
		arthur.fs.put('Tree b/y.md', 'beside\n');
		await arthur.engine.api.setRules([
			{ id: 's', filter: 'file.inFolder("Secret")', who: 'everyone', level: 'hidden' },
			{ id: 'w', filter: 'file.inFolder("Work")', who: [basia.info.personId], level: 'hidden' },
			{ id: 'nb', filter: 'file.inFolder("Tree/NoBasia")', who: [basia.info.personId], level: 'hidden' }
		]);
		await world.settle();
		world.server.advance(LIMITS.holdMs + 1000);
	});

	test("a new person's code: every folder at every depth, parents first, each with its path, name, files and bytes", async () => {
		const res = await fetch(`${world.server.url}/join/${world.vault}/${await arthur.engine.api.invite('person')}/folders?nested=1`);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		const body = (await res.json()) as JoinNestedFolders;
		expect(body).toEqual({
			folders: [
				{ path: 'Fresh', name: 'Fresh', files: 1, bytes: 0 },
				{ path: 'Notes', name: 'Notes', files: 2, bytes: 0 },
				{ path: 'Notes/Deep', name: 'Deep', files: 1, bytes: 0 },
				{ path: 'Pics', name: 'Pics', files: 1, bytes: 3000 },
				// Tree's own count takes in its hidden subfolder's two files, as the top-level answer counts them.
				{ path: 'Tree', name: 'Tree', files: 5, bytes: 1000 },
				{ path: 'Tree/NoBasia', name: 'NoBasia', files: 1, bytes: 0 },
				{ path: 'Tree/Shared', name: 'Shared', files: 2, bytes: 1000 },
				{ path: 'Tree/Shared/Deeper', name: 'Deeper', files: 1, bytes: 1000 },
				{ path: 'Tree b', name: 'Tree b', files: 1, bytes: 0 },
				{ path: 'Work', name: 'Work', files: 1, bytes: 0 }
			]
		});
		expect(Object.keys(body.folders[0])).toEqual(['path', 'name', 'files', 'bytes']);
	});

	test('its top-level entries are exactly the top-level answer, which stays as it was', async () => {
		const code = await arthur.engine.api.invite('person');
		const top = (await answer(code)).body.folders;
		const nested = (await tree(code)).body.folders;
		expect(nested.filter((f) => !f.path.includes('/')).map(({ name, files, bytes }) => ({ name, files, bytes }))).toEqual(top);
		// Without `?nested=1` (or with any other value), no entry carries a path or a `/`.
		for (const query of ['', '?nested=0', '?nested=true']) {
			const res = await fetch(`${world.server.url}/join/${world.vault}/${code}/folders${query}`);
			const listed = ((await res.json()) as JoinFolders).folders;
			expect(listed).toEqual(top);
			for (const folder of listed) expect(Object.keys(folder)).toEqual(['name', 'files', 'bytes']);
		}
	});

	test('a subfolder holding only what the joiner may not see, or the maker may not, is never named', async () => {
		// Premise: Arthur's own device code does name the private subfolder, so its absence below is the privacy rule.
		expect(await paths(await arthur.engine.api.invite('device'))).toContain('Tree/OnlyPrivate');
		expect(await paths(await arthur.engine.api.invite('person'))).not.toContain('Tree/OnlyPrivate');

		const byBasia = await paths(await basia.engine.api.invite('person'));
		expect(byBasia).toContain('Tree/Shared');
		expect(byBasia).not.toContain('Tree/NoBasia');
		expect((await tree(await basia.engine.api.invite('person'))).body.folders.find((f) => f.path === 'Tree')).toEqual({
			path: 'Tree',
			name: 'Tree',
			files: 4,
			bytes: 1000
		});
	});

	test('the one-minute answer is kept per code AND shape: asking for the tree after the top level gets the tree', async () => {
		const code = await arthur.engine.api.invite('person');
		expect(await names(code)).not.toContain('Deep');
		expect(await paths(code)).toContain('Notes/Deep');
		expect((await answer(code)).body.folders.some((f) => 'path' in f)).toBe(false);
	});

	test('the same refusals: a device code made for someone else, and an unusable code', async () => {
		const forBasia = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		expect(await tree(forBasia)).toEqual({ status: 403, body: { error: 'forbidden' } as never });
		expect(await tree('NoSuchCode123')).toEqual({ status: 409, body: { error: 'invite-used' } as never });
	});

	test("a device code for one's own device: that person's folders at every depth, never the other person's own", async () => {
		const byArthur = await paths(await arthur.engine.api.invite('device'));
		// Premise: his own private and rule-hidden folders are there, so what's absent below is absent by the rule.
		for (const own of ['Diary', 'Secret', 'Tree/OnlyPrivate', 'Tree/NoBasia']) expect(byArthur).toContain(own);
		for (const hers of ['Therapy', 'NotForArthur']) expect(byArthur).not.toContain(hers);

		const byBasia = await paths(await basia.engine.api.invite('device'));
		for (const own of ['Therapy', 'NotForArthur', 'Tree/Shared']) expect(byBasia).toContain(own);
		for (const his of ['Diary', 'Secret', 'Work', 'Tree/OnlyPrivate', 'Tree/NoBasia']) expect(byBasia).not.toContain(his);
	});

	test("a subfolder in its first hold isn't named yet; the tree is kept for a minute per code, then worked out again", async () => {
		arthur.fs.put('Tree/Fresh/new.md', 'just made\n');
		await world.settle(2, false);
		const code = await arthur.engine.api.invite('person');
		expect(await paths(code)).not.toContain('Tree/Fresh');
		world.server.advance(LIMITS.holdMs + 1000);
		// The same code within the minute: the tree it was given.
		expect(await paths(code)).not.toContain('Tree/Fresh');
		// Another code: worked out now, after the wait.
		expect(await paths(await arthur.engine.api.invite('person'))).toContain('Tree/Fresh');
		world.server.advance(60_000);
		expect(await paths(code)).toContain('Tree/Fresh');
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

describe('every folder of a set of files, at every depth', () => {
	/** Each folder's path only, in the order given. */
	const pathsOf = (files: { path: string; size: number }[]) => nestedFolders(files).map((f) => f.path);
	const file = (path: string) => ({ path, size: 1 });

	test('each folder with its path, name and what is below it; hidden folders left out at any depth with what they hold', () => {
		expect(
			nestedFolders([
				{ path: 'Notes/a.md', size: 3 },
				{ path: 'Notes/Deep/b.png', size: 5 },
				{ path: 'Notes/Deep/.git/objects/x', size: 2 },
				{ path: 'Notes/.trash/Old/y.md', size: 4 },
				{ path: '.obsidian/app.json', size: 9 },
				{ path: 'top.md', size: 1 }
			])
		).toEqual([
			{ path: 'Notes', name: 'Notes', files: 4, bytes: 14 },
			{ path: 'Notes/Deep', name: 'Deep', files: 2, bytes: 7 }
		]);
		expect(nestedFolders([])).toEqual([]);
	});

	test('folders differing only in letter case are one, each part spelled as the first A to Z, so a path starts with its parent', () => {
		const files = [
			{ path: 'notes/A/x.md', size: 1 },
			{ path: 'Notes/z.md', size: 2 },
			{ path: 'NOTES/a/y.md', size: 4 }
		];
		const expected = [
			{ path: 'NOTES', name: 'NOTES', files: 3, bytes: 7 },
			{ path: 'NOTES/A', name: 'A', files: 2, bytes: 5 }
		];
		expect(nestedFolders(files)).toEqual(expected);
		expect(nestedFolders([...files].reverse())).toEqual(expected);
		// A child's spelling is its own: `notes/A` came with a lower-case parent, and is still listed under `NOTES`.
		expect(pathsOf([file('notes/A/x.md'), file('NOTES/z.md')])).toEqual(['NOTES', 'NOTES/A']);
	});

	test('part by part, case-insensitively A to Z: a folder is followed by its own subfolders, not by a name that only shares its start', () => {
		expect(pathsOf([file('A.d/1.md'), file('A-c/1.md'), file('A b/1.md'), file('a/x/1.md'), file('A/2.md'), file('b/1.md')])).toEqual([
			'A',
			'A/x',
			'A b',
			'A-c',
			'A.d',
			'b'
		]);
	});

	test('its top-level entries are exactly topFolders', () => {
		const files = [file('notes/b/c.png'), file('Notes/a.md'), file('top.md'), file('.trash/old.md'), file('Zebra/.z/z.md'), file('apple/a.md')];
		expect(nestedFolders(files).filter((f) => !f.path.includes('/')).map(({ name, files, bytes }) => ({ name, files, bytes }))).toEqual(topFolders(files));
	});

	test('a file four folders deep: every folder on its way, each counting it', () => {
		expect(nestedFolders([{ path: 'A/B/C/D/x.md', size: 2 }])).toEqual([
			{ path: 'A', name: 'A', files: 1, bytes: 2 },
			{ path: 'A/B', name: 'B', files: 1, bytes: 2 },
			{ path: 'A/B/C', name: 'C', files: 1, bytes: 2 },
			{ path: 'A/B/C/D', name: 'D', files: 1, bytes: 2 }
		]);
	});

	/** Each listed folder's parent is listed too. */
	const parentsListed = (listed: { path: string }[]) => {
		const listedPaths = new Set(listed.map((f) => f.path));
		return listed.every(({ path }) => !path.includes('/') || listedPaths.has(path.slice(0, path.lastIndexOf('/'))));
	};
	const depth = (path: string) => path.split('/').length;

	test("past the cap a whole depth goes, never part of one: a dated vault's months all listed, all marked as holding more", () => {
		// Daily/YYYY/MM/DD over 2016 to 2026: 1 + 11 years + 132 months fit, the ~4,000 days don't.
		const files: { path: string; size: number }[] = [];
		for (let day = Date.UTC(2016, 0, 1); day < Date.UTC(2027, 0, 1); day += 86_400_000) {
			const [y, m, d] = new Date(day).toISOString().slice(0, 10).split('-');
			files.push(file(`Daily/${y}/${m}/${d}/note.md`));
		}
		files.push(file('Inbox/x.md'));
		const listed = nestedFolders(files.reverse());
		expect(listed.filter((f) => depth(f.path) === 4)).toEqual([]);
		const months = listed.filter((f) => depth(f.path) === 3);
		expect(months).toHaveLength(132);
		expect(months.every((f) => f.more === true)).toBe(true);
		// Above the cut nothing is marked: each year's months are all here.
		expect(listed.filter((f) => depth(f.path) < 3).map((f) => [f.path, f.more])).toEqual([
			['Daily', undefined],
			...Array.from({ length: 11 }, (_, i) => [`Daily/${2016 + i}`, undefined]),
			['Inbox', undefined]
		]);
		expect(listed).toHaveLength(1 + 11 + 132 + 1);
		expect(parentsListed(listed)).toBe(true);
	});

	test('a level that only just fits is listed whole, with no folder marked', () => {
		const pad = (i: number) => String(i).padStart(3, '0');
		const half = LIMITS.joinFoldersMax / 2;
		const listed = nestedFolders(Array.from({ length: half }, (_, i) => file(`T${pad(i)}/C/x.md`)));
		expect(listed).toHaveLength(LIMITS.joinFoldersMax);
		expect(listed.some((f) => 'more' in f)).toBe(false);
	});

	test('one folder too many at a depth: none of that depth, and every folder above it marked', () => {
		const pad = (i: number) => String(i).padStart(3, '0');
		const half = LIMITS.joinFoldersMax / 2;
		const files = Array.from({ length: half }, (_, i) => file(`T${pad(i)}/C/x.md`));
		files.push(file('T000/D/x.md'));
		const listed = nestedFolders(files);
		expect(listed).toHaveLength(half);
		expect(listed.every((f) => depth(f.path) === 1 && f.more === true)).toBe(true);
	});

	test('more top-level folders than the cap: the first ones A to Z, as topFolders, each with subfolders marked', () => {
		const pad = (i: number) => String(i).padStart(4, '0');
		const files = Array.from({ length: LIMITS.joinFoldersMax + 1 }, (_, i) => file(`F${pad(i)}/Sub/x.md`)).reverse();
		const listed = nestedFolders(files);
		expect(listed.map(({ name, files, bytes }) => ({ name, files, bytes }))).toEqual(topFolders(files));
		expect(listed.every((f) => f.more === true)).toBe(true);
	});
});
