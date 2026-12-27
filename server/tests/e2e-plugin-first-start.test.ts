import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { OXIDIAN_PLUGIN_ID } from '@oxidian/protocol';
import { MARKS_ITS_UPDATES, MemoryFs, MemoryStore, ownCodeReplaced } from '@oxidian/sync-client';
import { checkPlugin } from './fixtures/updater-0.8.1';
import { offline, online, type TestDevice, until, World } from './harness';
import { killEverywhere, pairingOf, startFrom, stateOf, type DeviceState, type Pairing } from './kill-at-every-step';
import { broken, build, CODE, code, install, notJust, oldBuild, OWN, restore, type Build } from './plugin-builds';

/**
 * A phone's first start of a build that marks what Oxidian's updater writes (`OwnUpdates`). The build came there without
 * a mark: written by the updater of the build before, which knows of none, or put back by the phone app. Taken for a
 * stranger's change it would give way to the vault's older build, whose updater would bring it again, at every check.
 *
 * → KEY: the updater here is the real one, the file as it is in the versions 0.6.2 to 0.8.1 (`fixtures/`).
 */

/** The release on GitHub. */
const NEW = '0.8.2';
/** (A main.js under 100 characters is no release to the updater.) */
const long = (files: Build): Build => ({ ...files, 'main.js': files['main.js']!.padEnd(120) });
const release = long(build(NEW));
const old = (version: string) => long(oldBuild(version));
const phoneOnly = { ports: { ownCodeByUpdaterOnly: true } };

// Well past what each takes, for a busy computer.
setDefaultTimeout(30_000);
let world: World;
let owner: TestDevice;
beforeEach(async () => {
	world = new World();
	owner = await world.setup('Arthur');
	await online(owner);
});
afterEach(() => world.stop());

/** Another phone with what the owner's has, closed. It ran only builds that mark nothing. */
async function closedPhone(person?: string): Promise<TestDevice> {
	const phone = await world.join(await owner.engine.api.invite(person ? 'person' : 'device'), person ?? 'Arthur', 'Phone', person);
	await online(phone);
	await world.settle();
	await offline(phone);
	return phone;
}

const versionOf = (files: Build) => (JSON.parse(files['manifest.json']!) as { version: string }).version;
const codeIn = (state: DeviceState): Build => Object.fromEntries(CODE.map((name) => [name, new TextDecoder().decode(state.files.get(`${OWN}/${name}`)!.bytes)]));

/** One check by the updater of the old build in `state`: its own code, writing past sync, as `adapter.write` does. */
async function oldCheck(state: DeviceState): Promise<{ state: DeviceState; installed: boolean }> {
	const files = codeIn(state);
	const result = await checkPlugin(
		{
			getJson: async () => ({ tag_name: NEW, assets: CODE.map((name) => ({ name, browser_download_url: name })) }),
			getText: async (name) => release[name]!,
			id: OXIDIAN_PLUGIN_ID,
			version: versionOf(files),
			appVersion: '1.15.1',
			mayInstall: async () => ({ ok: true }),
			write: async (name, text) => void (files[name] = text),
			reload: () => {}
		},
		true
	);
	if (result.kind === 'failed') throw new Error(result.message);
	return { state: restore(state, files), installed: result.kind === 'installed' };
}

/**
 * Six hours of the phone: whatever build is on it runs, and its updater checks. An old build's installs the release past
 * sync, then the release starts in its place. (An old build's own sync is left out: it takes what the vault has.)
 */
async function sixHours(from: DeviceState, pairing: Pairing): Promise<{ state: DeviceState; installed: boolean }> {
	const { state, installed } = codeIn(from)['main.js']!.includes(MARKS_ITS_UPDATES) ? { state: from, installed: false } : await oldCheck(from);
	const run = startFrom(state, pairing, phoneOnly);
	await run.done();
	await run.engine.syncNow();
	await run.engine.stop();
	return { state: stateOf(run), installed };
}

/** The vault, and the owner's device with it, has exactly this build. */
async function vaultHas(files: Build): Promise<void> {
	await owner.engine.syncNow();
	expect(notJust(owner.fs, files)).toEqual([]);
	expect((await owner.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path).sort()).toEqual(CODE.map((name) => `${OWN}/${name}`));
}

describe("a vault used from phones only: the update an old build's updater brings stays, and goes to the others", () => {
	for (const version of ['0.6.2', '0.8.1', '0.3.1']) {
		test(`from ${version}`, async () => {
			install(owner, old(version));
			await owner.engine.syncNow();
			const phone = await closedPhone();
			let state = stateOf(phone);
			const installs: boolean[] = [];
			for (let i = 0; i < 4; i++) {
				const next = await sixHours(state, pairingOf(phone));
				installs.push(next.installed);
				state = next.state;
				expect(codeIn(state)).toEqual(release);
			}
			// Once: not again at each check.
			expect(installs).toEqual([true, false, false, false]);
			await vaultHas(release);
		}, 20_000);
	}

	test('closed at any moment of that first start', async () => {
		install(owner, old('0.7.0'));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const { state } = await oldCheck(stateOf(phone));
		const { faults, steps } = await killEverywhere(state, pairingOf(phone), broken, (fs) => notJust(fs, release), phoneOnly);
		expect(faults).toEqual([]);
		expect(steps).toContain(`set ${MARKS_ITS_UPDATES}`);
		await vaultHas(release);
	}, 60_000);

	test("before the phone's first sync is finished, too: the phone app put the vault's Oxidian there, so it is no setting of this device's own", async () => {
		install(owner, old('0.8.1'));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const { state } = await oldCheck(stateOf(phone));
		// As it is until then, with a record of each file the phone app fetched from the vault.
		state.data.delete('config-settled');
		state.data.set('config-at-join', []);
		const run = startFrom(state, pairingOf(phone), { ports: { ...phoneOnly.ports, adoptConfig: true } });
		const commits: number[] = [];
		const commit = run.engine.api.commit;
		run.engine.api.commit = (ops, marker) => {
			commits.push(ops.length);
			return commit(ops, marker);
		};
		await run.done();
		await run.engine.syncNow();
		await run.engine.stop();
		expect(run.store.data.get('config-settled')).toBe(true);
		expect(notJust(run.fs, release)).toEqual([]);
		expect(commits).toEqual([3]);
		await vaultHas(release);
	});

	test('its files reach the vault in one commit, though the log still brings the version before', async () => {
		install(owner, old('0.6.2'));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		// Read by nobody here yet, and older than the release too.
		install(owner, old('0.7.0'));
		await owner.engine.syncNow();
		const { state } = await oldCheck(stateOf(phone));
		const run = startFrom(state, pairingOf(phone), phoneOnly);
		const commits: number[] = [];
		const commit = run.engine.api.commit;
		run.engine.api.commit = (ops, marker) => {
			commits.push(ops.length);
			return commit(ops, marker);
		};
		await run.done();
		await run.engine.stop();
		expect(commits).toEqual([3]);
		expect(notJust(run.fs, release)).toEqual([]);
		await vaultHas(release);
	});
});

test('an old build arrives through sync later (a computer that was off): its updater brings the release again, once', async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const phone = await closedPhone();
	let { state } = await sixHours(stateOf(phone), pairingOf(phone));
	install(owner, old('0.3.1'));
	await owner.engine.syncNow();
	const installs: boolean[] = [];
	const held: string[] = [];
	for (let i = 0; i < 5; i++) {
		const next = await sixHours(state, pairingOf(phone));
		installs.push(next.installed);
		state = next.state;
		held.push(versionOf(codeIn(state)));
	}
	// The computer's build goes in, as every build made there does; then the release comes back, and stays.
	expect(held).toEqual(['0.3.1', NEW, NEW, NEW, NEW]);
	expect(installs).toEqual([false, true, false, false, false]);
	await vaultHas(release);
}, 20_000);

test('an old build came to the disk past sync, and brought the release: one more round, then it stays', async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const phone = await closedPhone();
	let { state } = await sixHours(stateOf(phone), pairingOf(phone));
	// A computer put an old build in the vault; the phone app put the same one back on the disk, so sync never placed it.
	install(owner, old('0.3.1'));
	await owner.engine.syncNow();
	state = restore(state, old('0.3.1'));
	const installs: boolean[] = [];
	for (let i = 0; i < 5; i++) {
		const next = await sixHours(state, pairingOf(phone));
		installs.push(next.installed);
		state = next.state;
	}
	expect(installs).toEqual([true, true, false, false, false]);
	expect(codeIn(state)).toEqual(release);
	await vaultHas(release);
}, 20_000);

test("an old build that couldn't be put in place changes nothing: a copy put back later still gives way", async () => {
	install(owner, release);
	await owner.engine.syncNow();
	const phone = await closedPhone();
	const first = startFrom(stateOf(phone), pairingOf(phone), phoneOnly);
	await first.done();
	// (Before the older build is in the vault: the push may bring it here at once.)
	const write = first.fs.write.bind(first.fs);
	let failed = 0;
	first.fs.write = async (path, pieces, where) => {
		if (path !== `${OWN}/manifest.json`) return write(path, pieces, where);
		failed++;
		throw new Error('EPERM');
	};
	install(owner, old('0.3.1'));
	await owner.engine.syncNow();
	await until(async () => {
		await first.engine.syncNow();
		return failed > 0;
	}, 15_000);
	expect(code(first.fs)).toEqual(release);
	await first.engine.stop();

	// The release after it, put back by the phone app: were this its first start under the rule, it would go to the vault.
	const later = long(build('0.8.3'));
	const run = startFrom(restore(stateOf(first), later), pairingOf(phone), phoneOnly);
	await run.done();
	await run.engine.stop();
	expect(notJust(run.fs, old('0.3.1'))).toEqual([]);
	await vaultHas(old('0.3.1'));
});

test("closed with part of an update here, then updated further by its updater without sync (which couldn't start): that newer build stays whole, and goes to the vault", async () => {
	install(owner, release);
	await owner.engine.syncNow();
	const phone = await closedPhone();
	install(owner, long(build('0.8.3')));
	await owner.engine.syncNow();
	const cut = startFrom(stateOf(phone), pairingOf(phone), { ...phoneOnly, kill: { what: 'set staged-plugins', nth: 1 } });
	await cut.done();
	cut.kill();
	// One of its files, whole.
	expect(Object.keys(cut.store.data.get('staged-plugin-files') as object)).toHaveLength(1);
	expect(code(cut.fs)).toEqual(release);

	const later = long(build('0.8.4'));
	const state = restore(stateOf(cut), later);
	const store = new MemoryStore();
	for (const [key, value] of state.data) store.data.set(key, value);
	await store.set('staged-plugins', [...((await store.get<string[]>('staged-plugins')) ?? []), '.obsidian/plugins/other/main.js']);
	await ownCodeReplaced(store, '.obsidian');
	expect(await store.get<string[]>('staged-plugins')).toEqual(['.obsidian/plugins/other/main.js']);
	const run = startFrom({ files: state.files, data: store.data }, pairingOf(phone), phoneOnly);
	await run.done();
	await run.engine.syncNow();
	await run.engine.stop();
	expect(notJust(run.fs, later)).toEqual([]);
	await vaultHas(later);
});

test("a phone that joins with a newer build than the vault's takes the vault's, as it does every other setting", async () => {
	world.adoptConfig = true;
	const older = long(build('0.7.9'));
	install(owner, older);
	await owner.engine.syncNow();
	const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
	install(phone, release);
	await online(phone);
	await world.settle();
	expect(notJust(phone.fs, older)).toEqual([]);
	await vaultHas(older);
});

test("the server gives no answer at that first start: nothing is decided until it does, on the same start or a later one", async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const phone = await closedPhone();
	const { state } = await oldCheck(stateOf(phone));
	let reachable = false;
	const network: typeof fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => (reachable ? fetch(input, init) : Promise.reject(new TypeError('offline'))), {
		preconnect: fetch.preconnect
	});
	const run = startFrom(state, pairingOf(phone), { ports: { ...phoneOnly.ports, fetch: network } });
	await run.engine.start();
	await run.engine.syncNow();
	expect(notJust(run.fs, release)).toEqual([]);
	expect(run.store.data.has(MARKS_ITS_UPDATES)).toBe(false);
	const closedOffline = stateOf(run);

	reachable = true;
	await run.engine.syncNow();
	await run.engine.stop();
	expect(notJust(run.fs, release)).toEqual([]);
	await vaultHas(release);

	const { state: later } = await sixHours(closedOffline, pairingOf(phone));
	expect(codeIn(later)).toEqual(release);
});

test("a file of Oxidian's that can't be read then is told, and holds up nothing else", async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const phone = await closedPhone();
	const { state } = await oldCheck(stateOf(phone));
	owner.fs.put('Pics/a.png', 'a picture');
	await owner.engine.syncNow();
	const run = startFrom(state, pairingOf(phone), phoneOnly);
	const read = run.fs.read.bind(run.fs);
	run.fs.read = (path) => {
		if (path === `${OWN}/styles.css`) throw new Error('EIO');
		return read(path);
	};
	const errors: string[] = [];
	run.engine.on('error', ({ message }) => errors.push(message));
	await run.done();
	await run.engine.stop();
	expect(errors[0]).toBe("Couldn't tell where this device's Oxidian came from: EIO");
	expect(run.fs.text('Pics/a.png')).toBe('a picture');
	expect(broken(run.fs)).toBeNull();
});

describe('the vault has a newer build than the one the phone starts with', () => {
	test("the vault's goes in, and the older one goes nowhere", async () => {
		install(owner, old('0.7.0'));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const { state } = await oldCheck(stateOf(phone));
		const newer = long(build('0.9.0'));
		install(owner, newer);
		await owner.engine.syncNow();
		const { faults } = await killEverywhere(state, pairingOf(phone), broken, (fs) => notJust(fs, newer), phoneOnly);
		expect(faults).toEqual([]);
		await vaultHas(newer);
	}, 60_000);

	test("one whose number can't be compared counts as newer: its updater wouldn't replace it either", async () => {
		const dev = old('dev');
		install(owner, old('0.7.0'));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const { state } = await oldCheck(stateOf(phone));
		install(owner, dev);
		await owner.engine.syncNow();
		const installs: boolean[] = [];
		let next = { state, installed: false };
		for (let i = 0; i < 3; i++) {
			next = await sixHours(next.state, pairingOf(phone));
			installs.push(next.installed);
			expect(codeIn(next.state)).toEqual(dev);
		}
		expect(installs).toEqual([false, false, false]);
		await vaultHas(dev);
	}, 20_000);
});

test("on the phone of someone who isn't an admin, the newer build stays, untold, and goes to nobody", async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const basia = await closedPhone('Basia');
	// Put there by the phone app; her own Update now leaves the same.
	const run = startFrom(restore(stateOf(basia), release), pairingOf(basia), phoneOnly);
	const told: string[] = [];
	for (const event of ['refused', 'unsaved', 'conflict', 'error'] as const) run.engine.on(event, () => told.push(event));
	await run.done();
	await run.engine.syncNow();
	await run.engine.stop();
	expect(notJust(run.fs, release)).toEqual([]);
	expect(told).toEqual([]);
	await vaultHas(old('0.7.0'));
});

test("a computer has no such first start: its builds go up as they always did, and in a clash the vault's wins, whatever the numbers", async () => {
	install(owner, old('0.6.2'));
	await owner.engine.syncNow();
	const computer = await closedPhone();
	const older = old('0.3.1');
	install(owner, older);
	await owner.engine.syncNow();
	const run = startFrom(restore(stateOf(computer), release), pairingOf(computer));
	await run.done();
	await run.engine.syncNow();
	expect(notJust(run.fs, older)).toEqual([]);
	expect(run.store.data.has(MARKS_ITS_UPDATES)).toBe(false);
	await vaultHas(older);
	// Written again over that, by its updater or a build made there.
	install(run, release);
	await run.engine.syncNow();
	await run.engine.stop();
	await vaultHas(release);
});

test("asked once: a copy put back later gives way, however new, and costs no look at the server's list", async () => {
	install(owner, old('0.7.0'));
	await owner.engine.syncNow();
	const phone = await closedPhone();
	// Its first start under the rule, with nothing changed: the list isn't asked for.
	const first = startFrom(stateOf(phone), pairingOf(phone), phoneOnly);
	let lists = 0;
	const snapshot = first.engine.api.snapshot;
	first.engine.api.snapshot = () => (lists++, snapshot());
	await first.done();
	await first.engine.stop();
	expect(lists).toBe(0);
	expect(first.store.data.get(MARKS_ITS_UPDATES)).toEqual({});

	const run = startFrom(restore(stateOf(first), release), pairingOf(phone), phoneOnly);
	await run.done();
	await run.engine.stop();
	expect(code(run.fs)).toEqual(old('0.7.0'));
	await vaultHas(old('0.7.0'));
});

describe("the first sync was begun by a build that marks nothing, and its updater put the release there in the middle of it", () => {
	/** The admin's phone at that moment: as the build before left its store and its disk, with the release over that. */
	async function cutShort(staged: boolean): Promise<{ state: DeviceState; pairing: Pairing }> {
		world.adoptConfig = true;
		// (Named at the log's start already: then its files are down, and wait for the last of them.)
		if (staged) install(owner, old('0.7.8'));
		await owner.engine.syncNow();
		for (let i = 0; i < 100; i++) owner.fs.put(`Notes/${i}.md`, `note ${i}\n`);
		await world.settle();
		install(owner, old('0.7.9'));
		await world.settle();
		const fs = new MemoryFs();
		// (The very build the vault has needn't come down.)
		install({ fs }, old(staged ? '0.7.7' : '0.7.9'));
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, {
			fs,
			fetch: (async (url: string, init?: RequestInit) => (/\/notes\//.test(String(url)) && (await Bun.sleep(3)), fetch(url, init))) as typeof fetch
		});
		await online(phone);
		await until(() => [...fs.files.keys()].filter((path) => path.startsWith('Notes/')).length > 20);
		const state = stateOf(phone);
		await offline(phone);
		// (What today's build writes there, and that one didn't.)
		for (const key of ['own-code-from-start', MARKS_ITS_UPDATES]) state.data.delete(key);
		expect(((state.data.get('staged-plugins') as string[] | undefined) ?? []).length > 0).toBe(staged);
		return { state: restore(state, release), pairing: pairingOf(phone) };
	}

	for (const staged of [false, true])
		test(`it stays, and goes to the vault${staged ? ", also where the vault's build before it was staged already" : ''}`, async () => {
			const { state, pairing } = await cutShort(staged);
			const run = startFrom(state, pairing, { ports: { ...phoneOnly.ports, adoptConfig: true } });
			await run.done();
			await run.engine.syncNow();
			await run.engine.stop();
			expect(notJust(run.fs, release)).toEqual([]);
			await owner.engine.syncNow();
			expect(notJust(owner.fs, release)).toEqual([]);
		});
});

test("a phone that is only joining, updated by its updater without sync (which couldn't start): it stays when the person asked for it, and gives way to the vault's as any setting does when they didn't", async () => {
	world.adoptConfig = true;
	const vaults = long(build('0.8.1'));
	install(owner, vaults);
	// (New files are held from others for a while: a phone that joined before that is over would find no build in the vault.)
	await world.settle();
	for (const asked of [false, true]) {
		const phone = await world.join(await owner.engine.api.invite('person'), 'Basia', 'Phone', 'Basia', phoneOnly.ports);
		install(phone, vaults);
		// Loaded once, and closed before it read anything.
		const first = startFrom(stateOf(phone), pairingOf(phone), { ports: { ...phoneOnly.ports, adoptConfig: true, fetch: (() => new Promise(() => {})) as unknown as typeof fetch } });
		void first.engine.start();
		await until(() => first.store.data.has('own-code-from-start') && first.store.data.has('config-at-join'));
		first.kill();
		const state = restore(stateOf(first), release);
		const store = new MemoryStore();
		for (const [key, value] of state.data) store.data.set(key, value);
		await ownCodeReplaced(store, '.obsidian', asked);
		const run = startFrom({ files: state.files, data: store.data }, pairingOf(phone), { ports: { ...phoneOnly.ports, adoptConfig: true } });
		await run.done();
		await run.engine.syncNow();
		await run.engine.stop();
		expect({ asked, faults: notJust(run.fs, asked ? release : vaults) }).toEqual({ asked, faults: [] });
	}
});
