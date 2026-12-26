import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { MemoryFs } from '@oxidian/sync-client';
import { MOBILE_DATA_DEFAULTS, OXIDIAN_PLUGIN_ID, type FileMeta } from '@oxidian/protocol';
import { offline, online, randomBytes, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf, type DeviceState } from './kill-at-every-step';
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

	/** A phone on its first sync of a vault with 150 notes, each taking a moment (`ms`): held in the middle of it. */
	async function onItsFirstSync(kind: 'person' | 'device', ms = 3): Promise<TestDevice> {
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
			fetch: (async (url: string, init?: RequestInit) => (/\/notes\//.test(String(url)) && (await Bun.sleep(ms)), fetch(url, init))) as typeof fetch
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

	for (const [who, kind, vault] of [
		['an admin', 'device', '0.9.2'],
		["someone who isn't an admin", 'person', '0.9.1']
	] as const)
		for (const [where, ports] of [['phone', { ownCodeByUpdaterOnly: true }], ['computer', {}]] as const)
			test(`by ${who} on a ${where} that knew the vault's build: a newer one that is in the log, not read yet, doesn't take its place`, async () => {
				const d = await world.join(await owner.engine.api.invite(kind), 'Second', 'Second', kind === 'person' ? 'Basia' : undefined, ports);
				await online(d);
				await world.settle();
				expect(notJust(d.fs, '0.9.0')).toEqual([]);
				await offline(d);
				for (let i = 0; i < 60; i++) owner.fs.put(`Notes/${i}.md`, `note ${i}\n`);
				await world.settle();
				install(owner, '0.9.1');
				await world.settle();
				d.online = true;
				await d.engine.start();
				expect(await press(d, '0.9.2')).toBe('0.9.2');
				for (let i = 0; i < 4; i++) await world.settle();
				expect(notJust(d.fs, '0.9.2')).toEqual([]);
				expect(notJust(owner.fs, vault)).toEqual([]);
			});

	/** All of it anew, as before each test. */
	async function anotherWorld(): Promise<void> {
		await world.stop();
		world = new World();
		owner = await world.setup('Arthur');
		await online(owner);
		install(owner, '0.9.0');
		await owner.engine.syncNow();
	}

	/** The phone started anew on what is left of it, until all is through. */
	async function startedAgain(phone: TestDevice, state = stateOf(phone)) {
		const again = startFrom(state, pairingOf(phone), { ports: { ownCodeByUpdaterOnly: true, adoptConfig: true } });
		await again.done();
		await again.engine.syncNow();
		await again.engine.stop();
		return again.fs;
	}

	test('its own server gives no answer then: the build is in at once, and whose it is follows when the server is back, on this start or the next one', async () => {
		for (const [kind, how, vault] of [
			['person', 'this start', '0.9.1'],
			['person', 'the next one', '0.9.1'],
			['device', 'this start', '0.9.2'],
			['device', 'the next one', '0.9.2']
		] as const) {
			const phone = await onItsFirstSync(kind);
			const net = (phone.engine as unknown as { api: { fetcher: typeof fetch } }).api;
			const { fetcher } = net;
			net.fetcher = (() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;
			expect(await press(phone, '0.9.2')).toBe('0.9.2');
			if (how === 'this start') {
				await phone.engine.syncNow().catch(() => {});
				net.fetcher = fetcher;
				for (let i = 0; i < 4; i++) await world.settle();
				expect(HERE(phone)).toBe(150);
				expect(notJust(phone.fs, '0.9.2')).toEqual([]);
			}
			await offline(phone);
			expect({ kind, how, faults: notJust(await startedAgain(phone), '0.9.2') }).toEqual({ kind, how, faults: [] });
			await owner.engine.syncNow();
			expect(notJust(owner.fs, vault)).toEqual([]);
			await anotherWorld();
		}
	});

	test("the server's list of files never comes: that holds up neither the update nor the reload after it", async () => {
		const phone = await onItsFirstSync('person');
		const { api } = phone.engine as unknown as { api: { snapshot: () => Promise<unknown> } };
		api.snapshot = () => new Promise(() => {});
		const began = Date.now();
		expect(await press(phone, '0.9.2')).toBe('0.9.2');
		await offline(phone);
		expect(Date.now() - began).toBeLessThan(3_000);
		expect(notJust(await startedAgain(phone), '0.9.2')).toEqual([]);
	});

	test("the phone is closed in the moment its last file is written: the next start knows that it was asked for, and what was staged of the vault's build doesn't go in over it", async () => {
		for (const kind of ['person', 'device'] as const) {
			const phone = await onItsFirstSync(kind);
			const left: DeviceState[] = [];
			await phone.engine.changeOwnCode(async () => {
				install(phone, '0.9.2');
				left.push(stateOf(phone));
			}, true);
			await offline(phone);
			// (The log names the vault's build at its start too: its files came down first, and wait for the last of them.)
			expect((left[0].data.get('staged-plugins') as string[] | undefined)?.length ?? 0).toBeGreaterThan(0);
			expect({ kind, faults: notJust(await startedAgain(phone, left[0]), '0.9.2') }).toEqual({ kind, faults: [] });
			await owner.engine.syncNow();
			expect(notJust(owner.fs, kind === 'device' ? '0.9.2' : '0.9.1')).toEqual([]);
			await anotherWorld();
		}
	});

	test('and closed at any moment of that next start', async () => {
		const phone = await onItsFirstSync('person');
		const left: DeviceState[] = [];
		await phone.engine.changeOwnCode(async () => {
			install(phone, '0.9.2');
			left.push(stateOf(phone));
		}, true);
		await offline(phone);
		// (Only the steps that are about Oxidian's own code: its notes are 150 more.)
		const pairing = pairingOf(phone);
		const options = { ports: { ownCodeByUpdaterOnly: true, adoptConfig: true } };
		const whole = startFrom(left[0], pairing, options);
		await whole.done();
		whole.kill();
		const about = ['own-code', 'staged-plugin', 'placing-plugins', `${OWN}/`, '.oxidian/staging/'];
		const steps = whole.power.steps.map((what, i) => ({ what, nth: whole.power.steps.slice(0, i + 1).filter((s) => s === what).length }));
		const points = steps.filter(({ what }) => about.some((part) => what.includes(part)));
		expect(points.map(({ what }) => what)).toContain('delete own-code-to-compare');
		for (const kill of points) {
			const run = startFrom(left[0], pairing, { ...options, kill });
			await run.done();
			run.kill();
			expect({ kill, faults: notJust(await startedAgain(phone, stateOf(run)), '0.9.2') }).toEqual({ kill, faults: [] });
		}
	}, 120_000);

	test('it found nothing to install, or failed: what was here before is taken for no more than it is', async () => {
		world.adoptConfig = true;
		for (const run of [async () => null, () => Promise.reject(new Error('disk full'))]) {
			const phone = await world.join(await owner.engine.api.invite('device'), 'Phone', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
			// (Newer than the vault's: the phone app put it there. A device that joins takes the vault's all the same.)
			install(phone, '0.9.5');
			phone.online = true;
			await phone.engine.start();
			await phone.engine.changeOwnCode(run, true).catch(() => {});
			await world.settle();
			expect(notJust(phone.fs, '0.9.0')).toEqual([]);
			await offline(phone);
		}
	});

	test("the vault's build moved on since this pass last asked for the server's list of files: it is asked for anew, and an admin's update still takes that one's place", async () => {
		const phone = await onItsFirstSync('device', 25);
		const { ctx } = phone.engine as unknown as { ctx: { ownCodeThere: Promise<Map<string, FileMeta>> } };
		const { files } = await owner.engine.api.snapshot();
		ctx.ownCodeThere = Promise.resolve(new Map(files.filter((f) => f.path.startsWith(`${OWN}/`)).map((f) => [f.path, f])));
		install(owner, '0.9.2');
		await owner.engine.syncNow();
		expect(HERE(phone)).toBeLessThan(150);
		expect(await press(phone, '0.9.3')).toBe('0.9.3');
		for (let i = 0; i < 4; i++) await world.settle();
		expect(notJust(phone.fs, '0.9.3')).toEqual([]);
		expect(notJust(owner.fs, '0.9.3')).toEqual([]);
	});

	test('while files are looked at, or new ones go up, one after another: in the middle of that', async () => {
		for (const what of ['changed', 'new']) {
			let slow = false;
			let sent = 0;
			const phone = await world.join(await owner.engine.api.invite('person'), what, what, what, {
				ownCodeByUpdaterOnly: true,
				fetch: (async (url: string, init?: RequestInit) => {
					if (slow && init?.method && init.method !== 'GET') {
						sent++;
						await Bun.sleep(5);
					}
					return fetch(url, init);
				}) as typeof fetch
			});
			// (Each is asked of the server by itself: more than fit into a batch, or no notes.)
			const files = Array.from({ length: 60 }, (_, i) => `${what}/${i}.png`);
			if (what === 'changed') for (const path of files) phone.fs.put(path, `${path} ${'x'.repeat(300)}`);
			await online(phone);
			await world.settle();
			for (const path of files) phone.fs.put(path, `${path} ${'y'.repeat(200_000)}`);
			slow = true;
			const pass = phone.engine.syncNow();
			await until(() => sent > 5);
			await press(phone, '0.9.2');
			const at = sent;
			await pass;
			expect({ what, all: sent > at + 20 }).toEqual({ what, all: true });
			await offline(phone);
		}
	});

	test('while files that are kept here from now on come down, one after another; stopped then, it stops there, and the rest comes at the next start', async () => {
		const names = Array.from({ length: 40 }, (_, i) => `Library/${i}.png`);
		for (const [i, path] of names.entries()) owner.fs.put(path, randomBytes(300 + i, i));
		await world.settle();
		let slow = false;
		const phone = await world.join(await owner.engine.api.invite('person'), 'Basia', "Basia's phone", 'Basia', {
			ownCodeByUpdaterOnly: true,
			joinChoices: { folders: [{ path: 'Library', mode: 'demand' }] },
			fetch: (async (url: string, init?: RequestInit) => (slow && /chunk/.test(String(url)) && (await Bun.sleep(30)), fetch(url, init))) as typeof fetch
		});
		await online(phone);
		await world.settle();
		const whole = (d: Pick<TestDevice, 'fs'>) => names.filter((path, i) => d.fs.files.get(path)?.bytes.length === 300 + i).length;
		expect(whole(phone)).toBe(0);
		slow = true;
		void phone.engine.setDeviceMode('Library', 'keep').catch(() => {});
		await until(() => whole(phone) > 2, 10_000);
		await press(phone, '0.9.2');
		expect(whole(phone)).toBeLessThan(20);
		await offline(phone);
		expect(whole(phone)).toBeLessThan(25);
		const again = startFrom(stateOf(phone), pairingOf(phone), { ports: { ownCodeByUpdaterOnly: true } });
		await again.done();
		await again.engine.syncNow();
		await again.engine.stop();
		expect(whole(again)).toBe(40);
	});

	test('one that waits for its turn by itself has it at once when the person asks for it, and is taken for what they asked for', async () => {
		const phone = await onItsFirstSync('device');
		const waits = phone.engine.changeOwnCode(async (coming) => (coming ? null : (install(phone, '0.9.2'), HERE(phone))));
		await Bun.sleep(20);
		phone.engine.hurryOwnCode();
		expect(await waits).toBeLessThan(150);
		for (let i = 0; i < 4; i++) await world.settle();
		expect(notJust(phone.fs, '0.9.2')).toEqual([]);
		expect(notJust(owner.fs, '0.9.2')).toEqual([]);
	});
});
