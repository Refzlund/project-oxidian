import { afterAll, beforeAll, expect, test } from 'bun:test';
import { sha256 } from '@oxidian/content';
import { utf8 } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { online, offline, until, World, type TestDevice } from './harness';

/**
 * A recovery link: when every device of a person is lost (a broken computer), it adds a new device as that
 * person, admin rights included. It never expires, works once, one per person (a new one cancels the old one),
 * and the server keeps only its hash.
 */
let world: World;
let laptop: TestDevice;
let basia: TestDevice;
const core = () => world.server.core(world.vault);
const failCode = (p: Promise<unknown>) => p.then(() => 'joined', (e: { code?: string }) => e.code ?? String(e));
const claim = async (code: string, deviceName = 'New laptop', personName?: string) =>
	claimInvite(fetch, world.server.url, world.vault, { code, deviceName, personName }, keysFrom(await generateKeys()));

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	laptop.fs.put('Notes/Plan.md', '# Plan\n');
	await world.settle();
});
afterAll(() => world.stop());

test('a person has no recovery link until they make one; the server keeps only its hash', async () => {
	expect(await laptop.engine.api.recovery()).toEqual({ created: null });
	const { code, created } = await laptop.engine.api.createRecovery();
	expect(code.length).toBeGreaterThanOrEqual(24);
	expect((await laptop.engine.api.recovery()).created).toBe(created);
	const rows = core()['sql'].all<{ code: string; kind: string }>("SELECT code, kind FROM invites WHERE kind = 'recovery'");
	expect(rows).toHaveLength(1);
	expect(rows[0].code).toBe('rh:' + (await sha256(utf8.encode(code))));
	expect(JSON.stringify(core()['sql'].all('SELECT * FROM invites'))).not.toContain(code);
	await laptop.engine.api.cancelRecovery();
});

test('after the laptop is lost, the link adds a new device as the same person, admin, with their files; then it is used up', async () => {
	const { code } = await laptop.engine.api.createRecovery();
	await offline(laptop);
	// Long after: a recovery link doesn't expire.
	world.server.advance(400 * 24 * 60 * 60_000);
	const fresh = await world.join(code, 'Arthur', 'Replacement laptop');
	expect(fresh.info.personId).toBe(laptop.info.personId);
	expect(fresh.info.deviceId).not.toBe(laptop.info.deviceId);
	await online(fresh);
	await world.settle();
	expect(fresh.fs.text('Notes/Plan.md')).toBe('# Plan\n');
	expect((await fresh.engine.api.people()).people.find((p) => p.personId === fresh.info.personId)!.admin).toBe(true);
	// As an admin it can still invite people.
	expect(typeof (await fresh.engine.api.invite('person'))).toBe('string');
	// Once only.
	expect(await failCode(claim(code))).toBe('invite-used');
	expect(await fresh.engine.api.recovery()).toEqual({ created: null });
	await offline(fresh);
});

test('making a new link cancels the one before; cancelling stops it at once', async () => {
	const first = (await basia.engine.api.createRecovery()).code;
	const second = (await basia.engine.api.createRecovery()).code;
	expect(await failCode(claim(first))).toBe('invite-used');
	await basia.engine.api.cancelRecovery();
	expect(await failCode(claim(second))).toBe('invite-used');
	expect(await basia.engine.api.recovery()).toEqual({ created: null });
	const third = (await basia.engine.api.createRecovery()).code;
	const info = await claim(third, "Basia's phone");
	expect(info.personId).toBe(basia.info.personId);
});

test('a recovery link never makes an admin of someone who is not one, and each person has their own', async () => {
	const own = (await basia.engine.api.createRecovery()).code;
	const info = await claim(own, "Basia's tablet");
	const people = core()['sql'].all<{ person_id: string; admin: number }>('SELECT person_id, admin FROM people');
	expect(people.find((p) => p.person_id === info.personId)!.admin).toBe(0);
	expect(info.personId).toBe(basia.info.personId);
});

test('what the server stores is no way in: neither its key nor the bare hash works as a code', async () => {
	const { code } = await basia.engine.api.createRecovery();
	const hash = await sha256(utf8.encode(code));
	expect(await failCode(claim('rh:' + hash))).toBe('invite-used');
	expect(await failCode(claim(hash))).toBe('invite-used');
	// The real link still works afterwards.
	expect((await claim(code, "Basia's spare")).personId).toBe(basia.info.personId);
});

test('a removed person’s recovery link stops working, and a widget key cannot make one', async () => {
	const { code } = await basia.engine.api.createRecovery();
	const admin = world.devices.find((d) => d.name === 'Arthur' && d.info.deviceId !== laptop.info.deviceId)!;
	await online(admin);
	await admin.engine.api.removePerson(basia.info.personId);
	expect(await failCode(claim(code))).toBe('invite-used');

	const keys = keysFrom(await generateKeys());
	const widgetInfo = await claimInvite(
		fetch,
		world.server.url,
		world.vault,
		{ code: await admin.engine.api.invite('widget', false, ['Notes']), deviceName: 'Widgets' },
		keys
	);
	const widget = new Api(fetch, widgetInfo, keys, Date.now);
	expect(await failCode(widget.createRecovery())).toBe('forbidden');
	expect(await failCode(widget.recovery())).toBe('forbidden');
	await offline(admin);
});

test("using a recovery link tells the person's other devices, live or when they next connect, once, and nobody else", async () => {
	const world2 = new World();
	try {
		const a = await world2.setup('Arthur');
		await online(a);
		const tablet = await world2.join(await a.engine.api.invite('device'), 'Arthur', 'Tablet');
		const b = await world2.join(await a.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
		await online(b);
		await world2.settle();
		const { code } = await a.engine.api.createRecovery();
		const fresh = await world2.join(code, 'Arthur', 'Replacement laptop');
		const notices = (d: TestDevice) => d.events.filter((e) => e.type === 'notice').map((e) => e.value as { deviceName: string; kind: string });
		// Connected now: told at once.
		await until(() => notices(a).length === 1);
		expect(notices(a)[0]).toMatchObject({ kind: 'recovery-used', deviceName: 'Replacement laptop' });
		// Offline then: told when it connects.
		await online(tablet);
		await until(() => notices(tablet).length === 1);
		// Not the new device, not other people.
		await online(fresh);
		await world2.settle();
		expect(notices(fresh)).toEqual([]);
		expect(notices(b)).toEqual([]);
		// Once: reconnecting doesn't tell it again.
		await until(async () => (await a.engine.api.notices()).length === 0);
		await offline(a);
		await online(a);
		await world2.settle();
		expect(notices(a)).toHaveLength(1);
		expect(await tablet.engine.api.notices()).toEqual([]);
	} finally {
		await world2.stop();
	}
});

test('a device added after a recovery is not told about it as news', async () => {
	const world2 = new World();
	try {
		const a = await world2.setup('Arthur');
		await online(a);
		const { code } = await a.engine.api.createRecovery();
		const fresh = await world2.join(code, 'Arthur', 'Replacement laptop');
		await online(fresh);
		const tablet = await world2.join(await fresh.engine.api.invite('device'), 'Arthur', 'Tablet');
		await online(tablet);
		await world2.settle();
		expect(tablet.events.filter((e) => e.type === 'notice')).toEqual([]);
		expect(await tablet.engine.api.notices()).toEqual([]);
	} finally {
		await world2.stop();
	}
});

test('a device shut out by one that joined with the recovery link is told so when it next tries to connect', async () => {
	const world2 = new World();
	try {
		const a = await world2.setup('Arthur');
		await online(a);
		const { code } = await a.engine.api.createRecovery();
		await offline(a);
		// Someone with the leaked link joins and shuts out the laptop before it is back.
		const thief = await world2.join(code, 'Arthur', "Arthur's laptop");
		await thief.engine.api.revokeDevice(a.info.deviceId);
		await online(a).catch(() => {});
		await until(() => a.events.some((e) => e.type === 'removed'), 5000);
		expect(a.events.find((e) => e.type === 'removed')!.value).toMatchObject({ by: "Arthur's laptop", byRecovery: true });
		// Someone without the device's key learns nothing.
		const res = await fetch(`${world2.server.url}/api/vaults/${world2.vault}/session`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ deviceId: a.info.deviceId, at: Date.now(), signature: 'AAAA' })
		});
		expect(await res.json()).toEqual({ error: 'unauthorized' });
	} finally {
		await world2.stop().catch(() => {});
	}
});
