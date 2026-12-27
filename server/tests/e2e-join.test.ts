import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { installerFileName, JOIN_FILE, SERVER_REPO, SETUP_OLDEST, LIMITS, parseInstallerFileName, type JoinFile, type JoinInfo } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';
import { startLocalServer } from '../src/local/server';

/**
 * Easy setup (Docs/Easy setup (design).md): an admin makes a join link for anyone; the link opens a page on the
 * vault's own server that offers a ready vault, the Windows setup program, or the companion app; and nothing but
 * a device's POST to `claim` uses the code up.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
const core = () => world.server.core(world.vault);
const failCode = (p: Promise<unknown>) => p.then(() => 'joined', (e: { code?: string }) => e.code ?? String(e));
const claim = async (code: string, deviceName: string, extra: { personName?: string; phone?: boolean } = {}) =>
	claimInvite(fetch, world.server.url, world.vault, { code, deviceName, ...extra }, keysFrom(await generateKeys()));
const page = (code: string, what = '', userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)') =>
	fetch(`${world.server.url}/join/${world.vault}/${code}${what ? '/' + what : ''}`, { headers: { 'user-agent': userAgent } });
const PLUGIN = '.obsidian/plugins/project-oxidian';

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia <b>');
	await online(basia);
	// Oxidian's own code, synced like any plugin's (only an admin's device may change it).
	arthur.fs.put(`${PLUGIN}/main.js`, 'module.exports = class Oxidian {}\n');
	arthur.fs.put(`${PLUGIN}/manifest.json`, '{"id":"project-oxidian","version":"9.9.9"}');
	arthur.fs.put(`${PLUGIN}/styles.css`, '.oxidian{}');
	await world.settle();
});
afterAll(() => world.stop());

describe('join links for anyone', () => {
	test("an admin makes a link for someone else's device; that person's other devices are told who made it", async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId, vaultName: 'Family' });
		const phone = await claim(code, "Basia's phone");
		expect(phone.personId).toBe(basia.info.personId);
		const notices = () => basia.events.filter((e) => e.type === 'notice').map((e) => e.value as { kind: string; deviceName: string; by?: string });
		await until(() => notices().length === 1);
		expect(notices()[0]).toMatchObject({ kind: 'device-joined', deviceName: "Basia's phone", by: 'Arthur' });
		// Arthur's own devices hear nothing: it's Basia's account.
		expect(arthur.events.filter((e) => e.type === 'notice')).toEqual([]);
	});

	test('a link someone makes for their own device tells nobody', async () => {
		const before = basia.events.filter((e) => e.type === 'notice').length;
		await claim(await basia.engine.api.invite('device'), "Basia's tablet");
		await world.settle(1);
		expect(basia.events.filter((e) => e.type === 'notice')).toHaveLength(before);
	});

	test("someone who isn't an admin can't make a link for another person; nobody can for a removed or unknown one", async () => {
		expect(await failCode(basia.engine.api.invite('device', false, undefined, { personId: arthur.info.personId }))).toBe('forbidden');
		expect(await failCode(arthur.engine.api.invite('device', false, undefined, { personId: 'nobody' }))).toBe('not-found');
		const gone = await claim(await arthur.engine.api.invite('person'), "Finn's laptop", { personName: 'Finn' });
		await arthur.engine.api.removePerson(gone.personId);
		expect(await failCode(arthur.engine.api.invite('device', false, undefined, { personId: gone.personId }))).toBe('not-found');
	});

	test("a removed person's unused links stop working, links for others included", async () => {
		const carlCode = await arthur.engine.api.invite('person', true);
		const carl = await world.join(carlCode, 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		const forBasia = await carl.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		const forNewcomer = await carl.engine.api.invite('person');
		expect((await page(forBasia, 'info')).status).toBe(200);
		const carlsIds = (await carl.engine.api.openInvites()).map((i) => i.id);
		await arthur.engine.api.removePerson(carl.info.personId);
		// Gone from the list too, not just refused when used.
		const left = (await arthur.engine.api.openInvites()).map((i) => i.id);
		expect(carlsIds.filter((id) => left.includes(id))).toEqual([]);
		expect((await page(forBasia, 'info')).status).toBe(409);
		expect(await failCode(claim(forBasia, 'Sneaky laptop'))).toBe('invite-used');
		expect(await failCode(claim(forNewcomer, 'Sneaky laptop', { personName: 'Carl again' }))).toBe('invite-used');
		// A link made before the removal and kept out of `remove`'s reach (written straight in) is refused too.
		const people = core()['people'];
		const late = 'LateLinkFromCarl123456';
		core()['sql'].run("INSERT INTO invites (code, kind, person_id, admin, created_by, expires) VALUES (?, 'device', ?, 0, ?, ?)", late, basia.info.personId, carl.info.personId, Number.MAX_SAFE_INTEGER);
		expect(people.peek(late)).toBeNull();
		expect(await failCode(claim(late, 'Sneaky laptop'))).toBe('invite-used');
		await offline(carl);
	});

	test("open links are listed (all to an admin, only their own to others); a code goes only to its maker", async () => {
		const mine = await basia.engine.api.invite('device');
		const admins = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		const forArthur = await arthur.engine.api.openInvites();
		const ownId = (await basia.engine.api.openInvites()).find((i) => i.code === mine)!.id;
		const basiasOwn = forArthur.find((i) => i.id === ownId)!;
		// Arthur sees Basia's own link, but not its code: with it he could join as her and she'd never be told.
		expect(basiasOwn).toMatchObject({ personId: basia.info.personId });
		expect(basiasOwn.code).toBeUndefined();
		expect(JSON.stringify(forArthur)).not.toContain(mine);
		expect(forArthur.map((i) => i.code)).toContain(admins);
		const forBasia = await basia.engine.api.openInvites();
		expect(forBasia.map((i) => i.code)).toContain(mine);
		expect(JSON.stringify(forBasia)).not.toContain(admins);
		// Basia can't cancel Arthur's; Arthur, an admin, cancels Basia's by its id.
		expect(await failCode(basia.engine.api.cancelInvite(admins))).toBe('forbidden');
		await arthur.engine.api.cancelInvite(basiasOwn.id);
		await arthur.engine.api.cancelInvite(admins);
		expect(await failCode(claim(mine, 'x'))).toBe('invite-used');
		expect((await arthur.engine.api.openInvites()).map((i) => i.id)).not.toContain(basiasOwn.id);
	});

	test("someone who isn't an admin sees everyone's names but only their own devices", async () => {
		const { people, devices } = await basia.engine.api.people();
		expect(people.map((p) => p.name)).toContain('Arthur');
		expect(devices.length).toBeGreaterThan(0);
		expect(devices.every((d) => d.personId === basia.info.personId)).toBe(true);
	});

	test("a new person's link lasts a week; a device link lasts a day", async () => {
		const person = await arthur.engine.api.invite('person');
		const device = await arthur.engine.api.invite('device');
		world.server.advance(LIMITS.inviteMs + 60_000);
		expect(await failCode(claim(device, 'Late laptop'))).toBe('invite-used');
		world.server.advance(LIMITS.personInviteMs - LIMITS.inviteMs - 120_000);
		expect((await claim(person, "Carl's laptop", { personName: 'Carl' })).personId).toBeTruthy();
	});

	test('settings can show when each device last signed in', async () => {
		const { devices } = await arthur.engine.api.people();
		expect(devices.find((d) => d.deviceId === arthur.info.deviceId)!.lastSeen).toBeGreaterThan(0);
	});
});

describe('the join page', () => {
	test('opening the page, its info and its downloads never uses the code up', async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId, vaultName: 'Family' });
		for (const what of ['', 'info', 'vault.zip', ''] as const) expect((await page(code, what)).status).toBe(200);
		expect((await claim(code, "Basia's other laptop")).personId).toBe(basia.info.personId);
		// Afterwards the page says so, and offers nothing to download.
		const after = await page(code);
		expect(after.status).toBe(404);
		const html = await after.text();
		expect(html).toContain('This link no longer works');
		expect(html).not.toContain('vault.zip');
		expect((await page(code, 'vault.zip')).status).toBe(404);
	});

	test('it names who invited whom, with names escaped, and leads with the step for the device it is opened on', async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId, vaultName: 'Family <i>' });
		const windows = await (await page(code)).text();
		expect(windows).toContain('Basia &#60;b&#62;');
		expect(windows).toContain('Family &#60;i&#62;');
		expect(windows).not.toContain('<b>Basia <b>');
		expect(windows.indexOf('setup.exe')).toBeLessThan(windows.indexOf('Other devices'));
		// The ready vault is offered once, not once per other platform.
		expect(windows.split('/vault.zip').length - 1).toBe(1);
		const android = await (await page(code, '', 'Mozilla/5.0 (Linux; Android 15; SM-S921B)')).text();
		expect(android.indexOf('oxidian://join?')).toBeLessThan(android.indexOf('Other devices'));
		expect(android).toContain('oxidian-companion.apk');
		const iphone = await (await page(code, '', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).text();
		expect(iphone.indexOf('vault.zip')).toBeLessThan(iphone.indexOf('Other devices'));
		expect(iphone).toContain('On My iPhone');
	});

	test('info is JSON for the companion app, and refuses codes a join page has no use for', async () => {
		const code = await arthur.engine.api.invite('person', false, undefined, { vaultName: 'Family' });
		const info = (await (await page(code, 'info')).json()) as JoinInfo;
		expect(info).toMatchObject({ kind: 'person', by: 'Arthur', vaultName: 'Family', setupOldest: SETUP_OLDEST });
		expect(info.personName).toBeUndefined();
		const widget = await arthur.engine.api.invite('widget', false, ['Lists']);
		expect((await page(widget, 'info')).status).toBe(409);
		expect((await page('NoSuchCode123', 'info')).status).toBe(409);
		// A vault that doesn't exist reads the same.
		expect((await fetch(`${world.server.url}/join/nope/${code}/info`)).status).toBe(409);
	});

	test('a vault that fails to look a code up says that, and never that the code was used', async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId });
		const core = world.server.core(world.vault);
		const { peekInvite } = core;
		const quiet = console.error;
		console.error = () => {};
		core.peekInvite = () => {
			throw new Error('disk I/O error');
		};
		try {
			for (const what of ['info', 'folders']) {
				const answer = await page(code, what);
				expect([answer.status, await answer.json()]).toEqual([500, { error: 'server-error' }]);
			}
		} finally {
			core.peekInvite = peekInvite;
			console.error = quiet;
		}
		expect((await page(code, 'info')).status).toBe(200);
	});

	test('the ready vault holds Oxidian as the vault has it, switched on, and the join file', async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId, vaultName: 'Family: Home' });
		const res = await page(code, 'vault.zip');
		expect(res.headers.get('content-type')).toBe('application/zip');
		expect(res.headers.get('content-disposition')).toContain('filename="Family Home.zip"');
		const files = unzip(new Uint8Array(await res.arrayBuffer()));
		expect(Object.keys(files).sort()).toEqual(
			[`Family Home/${PLUGIN}/main.js`, `Family Home/${PLUGIN}/manifest.json`, `Family Home/${PLUGIN}/styles.css`, 'Family Home/.obsidian/community-plugins.json', `Family Home/${JOIN_FILE}`].sort()
		);
		const text = (p: string) => new TextDecoder().decode(files[`Family Home/${p}`]);
		expect(text(`${PLUGIN}/manifest.json`)).toContain('9.9.9');
		expect(JSON.parse(text('.obsidian/community-plugins.json'))).toEqual(['project-oxidian']);
		const join = JSON.parse(text(JOIN_FILE)) as JoinFile;
		expect(join).toEqual({ server: world.server.url, vault: world.vault, code, vaultName: 'Family: Home' });
		// And the join file's code works.
		expect((await claim(join.code, "Basia's Mac")).personId).toBe(basia.info.personId);
	});

	test('a vault with no synced copy of Oxidian says so instead of offering a download', async () => {
		const other = new World();
		try {
			const admin = await other.setup('Dana');
			const code = await admin.engine.api.invite('person');
			const res = await fetch(`${other.server.url}/join/${other.vault}/${code}`, { headers: { 'user-agent': 'Windows' } });
			expect(res.status).toBe(404);
			const html = await res.text();
			expect(html).toContain("doesn't have Oxidian's own files yet");
			expect(html).not.toContain('vault.zip');
		} finally {
			await other.stop();
		}
	});
});

describe('the Windows setup program', () => {
	test('is fetched from the releases and named after the link, so one signed program serves every invite', async () => {
		const asked: string[] = [];
		const server = startLocalServer({
			setupKey: 'k',
			repo: 'someone/oxidian-server',
			fetchOut: async (url) => {
				asked.push(url);
				return new Response(new Uint8Array([0x4d, 0x5a, 1, 2]));
			}
		});
		try {
			const { setupVault } = await import('@oxidian/sync-client');
			await setupVault(fetch, server.url, 'home', { setupKey: 'k', personName: 'Arthur', deviceName: 'Laptop' }, keysFrom(await generateKeys()));
			const code = server.core('home')['people'].invite({ person: server.core('home')['people'].list().people[0].personId, admin: true }, 'person');
			const res = await fetch(`${server.url}/join/home/${code}/setup.exe`);
			expect(res.status).toBe(200);
			// Always the upstream repository: a deployed copy (`repo`) has no releases of its own.
			expect(asked).toEqual([`https://github.com/${SERVER_REPO}/releases/latest/download/oxidian-setup.exe`]);
			const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition')!)![1];
			expect(name).toBe(installerFileName({ server: server.url, vault: 'home', code }));
			expect(parseInstallerFileName(name)).toEqual({ server: server.url, vault: 'home', code });
			expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0x4d, 0x5a, 1, 2]);
		} finally {
			await server.stop();
		}
	});

	test('when GitHub fails, the page offers the ready vault instead', async () => {
		const server = startLocalServer({ setupKey: 'k', fetchOut: async () => new Response('nope', { status: 404 }) });
		try {
			const { setupVault } = await import('@oxidian/sync-client');
			await setupVault(fetch, server.url, 'home', { setupKey: 'k', personName: 'Arthur', deviceName: 'Laptop' }, keysFrom(await generateKeys()));
			const people = server.core('home')['people'];
			const code = people.invite({ person: people.list().people[0].personId, admin: true }, 'person');
			const res = await fetch(`${server.url}/join/home/${code}/setup.exe`);
			expect(res.status).toBe(503);
			expect(await res.text()).toContain("setup program isn't available");
		} finally {
			await server.stop();
		}
	});
});

describe('the companion app joining with a join link', () => {
	test('gets a limited key (no folders: it reads what its person may), and a code for the vault on the same phone', async () => {
		const code = await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId, vaultName: 'Family' });
		const app = await claim(code, "Basia's phone (app)", { phone: true });
		expect(app.personId).toBe(basia.info.personId);
		expect(app).not.toHaveProperty('folders');
		expect(app.vaultCode).toBeTruthy();
		const { devices } = await arthur.engine.api.people();
		const listed = devices.find((d) => d.deviceId === app.deviceId)!;
		expect(listed.kind).toBe('widget');
		expect(listed).not.toHaveProperty('folders');
		// The vault code joins a full device of the same person; it is listed, and works once.
		expect((await arthur.engine.api.openInvites()).map((i) => i.code)).toContain(app.vaultCode!);
		const info = (await (await page(app.vaultCode!, 'info')).json()) as JoinInfo;
		expect(info).toMatchObject({ kind: 'device', personName: 'Basia <b>', personId: basia.info.personId, by: 'Arthur', vaultName: 'Family' });
		const vault = await claim(app.vaultCode!, "Basia's phone");
		expect(vault.personId).toBe(basia.info.personId);
		expect((await arthur.engine.api.people()).devices.find((d) => d.deviceId === vault.deviceId)!.kind).toBe('full');
		expect(await failCode(claim(app.vaultCode!, 'again'))).toBe('invite-used');
	});

	test("a new person's link makes the person, and their phone's vault code tells nobody (it's their own)", async () => {
		const code = await arthur.engine.api.invite('person');
		const app = await claim(code, "Erik's phone (app)", { phone: true, personName: 'Erik' });
		const erik = await world.join(app.vaultCode!, 'Erik', "Erik's phone");
		expect(erik.info.personId).toBe(app.personId);
		const notices = core()['sql'].all<{ kind: string }>('SELECT kind FROM notices WHERE person_id = ?', app.personId);
		expect(notices).toEqual([]);
	});

	test("a widget or recovery code can't be used this way, and the refusal doesn't spend it", async () => {
		const widget = await arthur.engine.api.invite('widget', false, ['Lists']);
		expect(await failCode(claim(widget, 'phone', { phone: true }))).toBe('bad-request');
		expect((await claim(widget, 'Real widget')).personId).toBe(arthur.info.personId);
		const recovery = (await basia.engine.api.createRecovery()).code;
		expect(await failCode(claim(recovery, 'phone', { phone: true }))).toBe('bad-request');
		expect((await claim(recovery, "Basia's spare")).personId).toBe(basia.info.personId);
	});

	test("a phone vault from someone else's link tells the person when the vault joins too", async () => {
		// By name, never by how many there are: the notice of the test before may only come now.
		const told = (deviceName: string) => basia.events.filter((e) => e.type === 'notice').map((e) => e.value as { deviceName: string; by?: string }).filter((n) => n.deviceName === deviceName);
		const app = await claim(await arthur.engine.api.invite('device', false, undefined, { personId: basia.info.personId }), 'Phone app', { phone: true });
		await until(() => told('Phone app').length > 0);
		expect(told('Phone vault')).toEqual([]);
		await claim(app.vaultCode!, 'Phone vault');
		await until(() => told('Phone vault').length > 0);
		for (const name of ['Phone app', 'Phone vault']) expect(told(name)).toMatchObject([{ by: 'Arthur' }]);
	});
});

/** Reads a stored zip (the kind `zip.ts` writes) by its central directory. */
function unzip(bytes: Uint8Array): Record<string, Uint8Array> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const end = bytes.length - 22;
	expect(view.getUint32(end, true)).toBe(0x06054b50);
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const out: Record<string, Uint8Array> = {};
	for (let i = 0; i < count; i++) {
		expect(view.getUint32(at, true)).toBe(0x02014b50);
		const size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const local = view.getUint32(at + 42, true);
		const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
		const dataAt = local + 30 + view.getUint16(local + 26, true);
		out[name] = bytes.subarray(dataAt, dataAt + size);
		at += 46 + nameLength;
	}
	return out;
}
