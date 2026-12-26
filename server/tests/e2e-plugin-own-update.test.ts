import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { MemoryFs } from '@oxidian/sync-client';
import { MOBILE_DATA_DEFAULTS, OXIDIAN_PLUGIN_ID } from '@oxidian/protocol';
import { offline, online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf } from './kill-at-every-step';
import { build, code, install, notJust, OWN } from './plugin-builds';

/**
 * Someone who isn't an admin updates Oxidian with its button. Only admins change plugins for everyone, so the update
 * stays on their device: sync neither sends it nor puts the vault's older build back over it, and the vault's takes its
 * place, whole, once that is as new.
 */
setDefaultTimeout(30_000);
let world: World;
let owner: TestDevice;
beforeEach(async () => {
	world = new World();
	owner = await world.setup('Arthur');
	await online(owner);
	install(owner, '0.9.0');
	await owner.engine.syncNow();
});
afterEach(() => world.stop());

/** The device of Basia, who isn't an admin, in step with the vault. */
async function member(ports: Record<string, unknown> = {}): Promise<TestDevice> {
	const d = await world.join(await owner.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia', ports);
	await online(d);
	await world.settle();
	expect(notJust(d.fs, '0.9.0')).toEqual([]);
	return d;
}

/** What Oxidian's updater does on that device. */
const update = (d: TestDevice, version: string) => d.engine.changeOwnCode(async () => install(d, version));
const refusals = (d: TestDevice) => d.events.filter((e) => ['refused', 'unsaved', 'conflict', 'error', 'self-updated'].includes(e.type)).map((e) => e.type);

for (const [where, ports] of [['a computer', {}], ['a phone', { ownCodeByUpdaterOnly: true }]] as const) {
	describe(`on ${where}`, () => {
		test('the update stays, in silence, across a restart, and reaches nobody else', async () => {
			const basia = await member(ports);
			basia.events.length = 0;
			await update(basia, '0.9.2');
			for (let i = 0; i < 3; i++) await world.settle();
			expect(notJust(basia.fs, '0.9.2')).toEqual([]);
			expect(notJust(owner.fs, '0.9.0')).toEqual([]);
			expect(refusals(basia)).toEqual([]);
			expect(basia.engine.progress.state).toBe('idle');

			await offline(basia);
			const again = startFrom(stateOf(basia), pairingOf(basia), { ports });
			await again.done();
			await again.engine.syncNow();
			await again.engine.stop();
			expect(notJust(again.fs, '0.9.2')).toEqual([]);
		});

		test("an older build an admin installs doesn't replace it; one as new or newer does, whole", async () => {
			const basia = await member(ports);
			await update(basia, '0.9.2');
			await world.settle();
			install(owner, '0.9.1');
			await world.settle();
			expect(notJust(basia.fs, '0.9.2')).toEqual([]);
			// Only two of its files differ from the vault's build before.
			install(owner, { ...build('0.9.3'), 'styles.css': build('0.9.1')['styles.css'] });
			await world.settle();
			await world.settle();
			expect(notJust(basia.fs, code(owner.fs))).toEqual([]);
			// In step again: the next one comes as to any device.
			install(owner, '0.9.4');
			await world.settle();
			expect(notJust(basia.fs, '0.9.4')).toEqual([]);
		});

		test('the same release, installed by an admin later: nothing to do, and no reload offered', async () => {
			const basia = await member(ports);
			await update(basia, '0.9.2');
			await world.settle();
			basia.events.length = 0;
			install(owner, '0.9.2');
			await world.settle();
			await world.settle();
			expect(notJust(basia.fs, '0.9.2')).toEqual([]);
			expect(refusals(basia)).toEqual([]);
		});

		test("a file of it is lost: the vault's build comes back whole, never half of each", async () => {
			const basia = await member(ports);
			await update(basia, '0.9.2');
			await world.settle();
			basia.fs.files.delete(`${OWN}/main.js`);
			await world.settle();
			await world.settle();
			expect(notJust(basia.fs, '0.9.0')).toEqual([]);
		});
	});
}

test("looked at once, not at every pass: no requests for it while nothing changes", async () => {
	const basia = await member();
	await update(basia, '0.9.2');
	await world.settle();
	await basia.engine.syncNow();
	let asked = 0;
	const file = basia.engine.api.file;
	basia.engine.api.file = (id) => (asked++, file(id));
	for (let i = 0; i < 3; i++) await basia.engine.syncNow();
	expect(asked).toBe(0);
});

test("on mobile data, with the vault's build held back by the limits: the update goes in, and nothing waits for Wi-Fi because of it", async () => {
	const net = { mobile: false, roaming: false };
	const basia = await member({
		ownCodeByUpdaterOnly: true,
		network: () => net,
		mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
	});
	const long = (version: string) => ({ ...build(version), 'main.js': build(version)['main.js']!.padEnd(500) });
	net.mobile = true;
	install(owner, long('0.9.1'));
	await world.settle();
	expect(notJust(basia.fs, '0.9.0').filter((fault) => !fault.startsWith('left .oxidian/staging/'))).toEqual([]);
	expect(await basia.engine.changeOwnCode(async (coming) => (install(basia, long('0.9.2')), coming))).toBe(false);
	await world.settle();
	await world.settle();
	expect(notJust(basia.fs, long('0.9.2'))).toEqual([]);
	expect([...basia.engine.waitingForWifi().keys()].filter((path) => path.includes(OXIDIAN_PLUGIN_ID))).toEqual([]);
	net.mobile = false;
	basia.engine.networkChanged();
	await world.settle();
	expect(notJust(basia.fs, long('0.9.2'))).toEqual([]);
});

describe('asked for by the person', () => {
	/** What the button does: the turn is asked for at once. */
	const press = (d: TestDevice, version: string) => d.engine.changeOwnCode(async (coming) => (coming ? null : (install(d, version), version)), true);
	const HERE = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('Notes/')).length;

	/** A phone on its first sync of a vault with 150 notes, each taking a moment: held in the middle of it. */
	async function onItsFirstSync(kind: 'person' | 'device'): Promise<TestDevice> {
		world.adoptConfig = true;
		for (let i = 0; i < 150; i++) owner.fs.put(`Notes/${i}.md`, `note ${i}\n`);
		await world.settle();
		// (Last in the log: the first sync comes to it at its very end.)
		install(owner, '0.9.1');
		await world.settle();
		const fs = new MemoryFs();
		install({ fs }, '0.8.3');
		const phone = await world.join(await owner.engine.api.invite(kind), 'Phone', 'Phone', kind === 'person' ? 'Basia' : undefined, {
			fs,
			ownCodeByUpdaterOnly: true,
			fetch: (async (url: string, init?: RequestInit) => (/\/notes\//.test(String(url)) && (await Bun.sleep(3)), fetch(url, init))) as typeof fetch
		});
		phone.online = true;
		await phone.engine.start();
		await until(() => HERE(phone) > 20);
		return phone;
	}

	for (const [kind, who, vault] of [
		['person', "of someone who isn't an admin: it stays there", '0.9.1'],
		['device', "of an admin: it goes to everyone", '0.9.2']
	] as const) {
		test(`on a phone in its first sync, ${who}; in the middle of it, and the vault's older build isn't put back over it`, async () => {
			const phone = await onItsFirstSync(kind);
			expect(await press(phone, '0.9.2')).toBe('0.9.2');
			expect(HERE(phone)).toBeLessThan(150);
			for (let i = 0; i < 4; i++) await world.settle();
			expect(HERE(phone)).toBe(150);
			expect(notJust(phone.fs, '0.9.2')).toEqual([]);
			expect(notJust(owner.fs, vault)).toEqual([]);
			expect(phone.engine.progress.state).toBe('idle');
		});
	}

	test('by itself, an update has its turn once that is through: a joining device takes the vault\'s settings first', async () => {
		const phone = await onItsFirstSync('person');
		await update(phone, '0.9.2');
		expect(HERE(phone)).toBe(150);
	});

	test("a build of the vault's that is held up here, maybe for good, doesn't keep it out: an admin's then takes that one's place for everyone", async () => {
		const phone = await world.join(await owner.engine.api.invite('device'), 'Phone', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		await online(phone);
		await world.settle();
		await offline(phone);
		const had = new Set(world.server.blobs.keys());
		install(owner, { ...build('0.9.1'), 'main.js': build('0.9.1')['main.js']!.padEnd(3000) });
		await owner.engine.syncNow();
		// The server lost what its main.js holds.
		for (const [key, bytes] of world.server.blobs) if (!had.has(key) && bytes.length === 3000) world.server.blobs.delete(key);
		await online(phone);
		await world.settle();
		expect(notJust(phone.fs, '0.9.0').filter((fault) => !fault.startsWith('left .oxidian/staging/'))).toEqual([]);
		// By itself it waits for that one; asked for, it needn't.
		expect(await phone.engine.changeOwnCode(async (coming) => coming)).toBe(true);
		expect(await press(phone, '0.9.2')).toBe('0.9.2');
		for (let i = 0; i < 3; i++) await world.settle();
		expect(notJust(phone.fs, '0.9.2')).toEqual([]);
		expect(notJust(owner.fs, '0.9.2')).toEqual([]);
		expect(phone.engine.progress.state).toBe('idle');
	});

	test('on a device that was removed from the vault too, which says that it syncs no more', async () => {
		const basia = await member({ ownCodeByUpdaterOnly: true });
		await owner.engine.api.revokeDevice(basia.info.deviceId);
		await until(() => !basia.engine.connected);
		await basia.engine.syncNow();
		expect(basia.engine.progress).toMatchObject({ connected: false, refusal: 'revoked' });
		expect(await press(basia, '0.9.2')).toBe('0.9.2');
		await basia.engine.syncNow();
		expect(notJust(basia.fs, '0.9.2')).toEqual([]);
	});
});
