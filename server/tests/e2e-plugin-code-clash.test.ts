import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { parseConflictName } from '@oxidian/paths';
import { LIMITS, MOBILE_DATA_DEFAULTS, OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION } from '@oxidian/protocol';
import type { MemoryFs } from '@oxidian/sync-client';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';
import { killEverywhere, killedAtEveryStep, pairingOf, startFrom, stateOf, type DeviceState, type RunOptions } from './kill-at-every-step';
import { broken, build, CODE, code, install, LIST, notJust, oldBuild, OWN, PLUGINS, restore, type Build } from './plugin-builds';
import { WatchedNet } from './saved-meanwhile';

/**
 * The files plugins run from (each plugin's code, and the list of plugins switched on) while sync changes them:
 * whatever happens on either side, and wherever the app is killed, they are never away. Above all Oxidian's own,
 * without which nothing on that device ever mends anything again.
 *
 * → KEY: the owner's phone, 2026-12-20: record 0.6.2, disk 0.6.3 (its own update from GitHub), the vault's a third
 *   build. The clash moved main.js and manifest.json aside as conflict copies, the vault's files waited in staging for
 *   the rest of the server's log, and Obsidian was swiped away 53 seconds later. Obsidian doesn't list a plugin
 *   without a manifest.json, so Oxidian never ran again.
 */
// Well past what each takes, for a busy computer. (Those that kill the app at every step have their own.)
setDefaultTimeout(30_000);
let world: World;
let owner: TestDevice;
beforeEach(async () => {
	world = new World();
	owner = await world.setup('Arthur');
	await online(owner);
});
afterEach(() => world.stop());

const vaultPaths = async () => (await owner.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);

/** A second device with everything the owner's has, its app closed. */
async function closedPhone(name = 'Phone', person?: string, options?: JoinOptions): Promise<TestDevice> {
	const phone = await world.join(await owner.engine.api.invite(person ? 'person' : 'device'), person ?? 'Arthur', name, person, options);
	await online(phone);
	await world.settle();
	await offline(phone);
	return phone;
}

/** The owner's device sends what it has, then some notes: the log goes on after the change that matters. */
async function send(notes = 4): Promise<void> {
	await owner.engine.syncNow();
	for (let i = 0; i < notes; i++) owner.fs.put(`Notes/after ${i}.md`, `note ${i}\n`);
	await owner.engine.syncNow();
}

describe('wherever the app is killed, the plugin loads, and its next start leaves exactly one whole build', () => {
	test("Oxidian's own code: this device's update, and another build from the vault", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(phone, 'B');
		install(owner, 'C');
		await send();

		// (And the build that gave way is the one kept, however often it was interrupted.)
		const { faults, steps } = await killEverywhere(stateOf(phone), pairingOf(phone), broken, (fs) => [
			...notJust(fs, 'C'),
			...(fs.text(`.oxidian/unsaved/${OWN}/main.js`) === build('B')['main.js'] ? [] : [`kept ${fs.text(`.oxidian/unsaved/${OWN}/main.js`)}`])
		]);
		expect(faults).toEqual([]);
		// It really was killed all the way through: also while the files went in.
		expect(steps).toEqual(expect.arrayContaining([`write .oxidian/staging/${OWN}/main.js`, `write ${OWN}/main.js`, `write ${OWN}/manifest.json`]));
		// The runs sent nothing: neither over the vault's build, nor copies of their own beside it.
		expect((await vaultPaths()).filter((p) => p.includes('conflict'))).toEqual([]);
		await owner.engine.syncNow();
		expect(notJust(owner.fs, 'C')).toEqual([]);
	}, 60_000);

	test("the same for the computer the other build came from, when this device's update reached the vault first", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const computer = await closedPhone('Computer');
		install(computer, 'C');
		install(owner, 'B');
		await send();
		const { faults } = await killEverywhere(stateOf(computer), pairingOf(computer), broken, (fs) => notJust(fs, 'B'));
		expect(faults).toEqual([]);
	}, 60_000);

	test('a page of the log that ends among the files of one update', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(owner, 'C');
		await send(5);
		const limits = LIMITS as unknown as { changesPage: number };
		const page = limits.changesPage;
		try {
			// The update's three files and five notes, two entries at a time.
			limits.changesPage = 2;
			const { faults, steps } = await killEverywhere(stateOf(phone), pairingOf(phone), broken, (fs) => notJust(fs, 'C'));
			expect(faults).toEqual([]);
			// Its first two files waited for the third, on the next page.
			expect(steps.indexOf(`write ${OWN}/main.js`)).toBeGreaterThan(steps.findIndex((s) => s.startsWith('write .oxidian/staging/') && s.endsWith('styles.css')));
		} finally {
			limits.changesPage = page;
		}
	}, 60_000);

	test("started again without a network, wherever it was killed: a swap begun is finished, one not begun isn't", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(phone, 'B');
		install(owner, 'C');
		await send(2);
		const offlinePorts = { ports: { fetch: () => Promise.reject(new TypeError('offline')) } };
		const seen: string[] = [];
		const which = (fs: MemoryFs) => ['B', 'C'].find((v) => JSON.stringify(code(fs)) === JSON.stringify(build(v))) ?? 'a mix';
		for await (const { run } of killedAtEveryStep(stateOf(phone), pairingOf(phone))) {
			const next = startFrom(stateOf(run), pairingOf(phone), offlinePorts);
			await next.engine.start();
			next.kill();
			seen.push(`${which(run.fs)} → ${which(next.fs)}`);
		}
		// B while the files came; C once the swap had begun, also from the middle of it. Never a mix of the two.
		expect(new Set(seen)).toEqual(new Set(['B → B', 'B → C', 'a mix → C', 'C → C']));
	}, 60_000);

	test("what was staged can't be removed once it is in place: the update is done all the same, and never put in again over what came after it", async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '1', dir);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const remove = phone.fs.remove.bind(phone.fs);
		phone.fs.remove = async (path, trash) => {
			if (path.startsWith('.oxidian/staging/')) throw new Error('EPERM');
			return remove(path, trash);
		};
		install(owner, '2', dir);
		await owner.engine.syncNow();
		await online(phone);
		for (let i = 0; i < 4; i++) await phone.engine.syncNow();
		expect(code(phone.fs, dir)).toEqual(build('2', dir));
		expect(phone.events.filter((e) => e.type === 'error').map((e) => (e.value as { message: string }).message)).toContain("Couldn't clear a file left in staging: EPERM");

		phone.fs.put(`${dir}/main.js`, 'edited here since');
		await phone.engine.syncNow();
		await offline(phone);
		const run = startFrom(stateOf(phone), pairingOf(phone));
		await run.done();
		await run.engine.syncNow();
		await run.engine.stop();
		await owner.engine.syncNow();
		for (const fs of [run.fs, owner.fs]) expect(notJust(fs, { ...build('2', dir), 'main.js': 'edited here since' }, dir)).toEqual([]);
	});

	test("a swap that can't be finished at the start doesn't stop sync from starting: the first pass finishes it", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(owner, 'C');
		await owner.engine.syncNow();
		const killed = startFrom(stateOf(phone), pairingOf(phone), { kill: { what: `write ${OWN}/main.js`, nth: 1 } });
		await killed.done();
		killed.kill();
		expect(code(killed.fs)).not.toEqual(build('C'));

		const next = startFrom(stateOf(killed), pairingOf(phone));
		const errors: string[] = [];
		next.engine.on('error', ({ message }) => errors.push(message));
		// The disk can't be asked about its manifest.json for now.
		const stat = next.fs.stat.bind(next.fs);
		next.fs.stat = async (path) => {
			if (errors.length === 0 && path === `${OWN}/manifest.json`) throw new Error('EIO');
			return stat(path);
		};
		await next.done();
		await next.engine.syncNow();
		expect(errors[0]).toBe("Couldn't finish putting a plugin's update in place: EIO");
		expect(notJust(next.fs, 'C')).toEqual([]);
		await next.engine.stop();
	});

	test("another copy of Oxidian is given its folder's name on the computer: the phone ends with that copy", async () => {
		install(owner, 'A');
		for (const [name, text] of Object.entries(build('C'))) owner.fs.put(`${PLUGINS}/newer/${name}`, text!);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		for (const [from, to] of [[OWN, `${PLUGINS}/older`], [`${PLUGINS}/newer`, OWN]])
			for (const name of CODE) {
				await owner.fs.rename(`${from}/${name}`, `${to}/${name}`);
				owner.engine.fileRenamed(`${from}/${name}`, `${to}/${name}`);
			}
		await send(1);
		expect(notJust(owner.fs, 'C')).toEqual([]);
		const { faults } = await killEverywhere(stateOf(phone), pairingOf(phone), broken, (fs) => notJust(fs, 'C'));
		expect(faults).toEqual([]);
	}, 60_000);

	test('another plugin, new to this device', async () => {
		const dir = `${PLUGINS}/tasks`;
		const phone = await closedPhone();
		install(owner, '1', dir);
		await send();
		// Not there yet, or there whole: never a manifest without its code (Obsidian would list it, and fail to load it).
		const check = (fs: MemoryFs) => (fs.files.has(`${dir}/manifest.json`) ? broken(fs, dir) : null);
		const { faults } = await killEverywhere(stateOf(phone), pairingOf(phone), check, (fs) => notJust(fs, '1', dir));
		expect(faults).toEqual([]);
	}, 60_000);

	test("someone who isn't an admin changes a plugin's code: it goes back to the vault's", async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '1', dir);
		await owner.engine.syncNow();
		const basia = await closedPhone("Basia's laptop", 'Basia');
		install(basia, 'hers', dir);
		const { faults } = await killEverywhere(stateOf(basia), pairingOf(basia), (fs) => broken(fs, dir), (fs) => notJust(fs, '1', dir));
		expect(faults).toEqual([]);
		await owner.engine.syncNow();
		expect(notJust(owner.fs, '1', dir)).toEqual([]);
	}, 60_000);

	test('the list of plugins switched on, changed on both sides: without it Obsidian starts none, and saves an empty one', async () => {
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		phone.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, 'mine']));
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, 'tasks']));
		await send();
		const names = (fs: MemoryFs) => (fs.text(LIST)?.includes(OXIDIAN_PLUGIN_ID) ? null : `the list is ${fs.text(LIST)}`);
		const { faults } = await killEverywhere(stateOf(phone), pairingOf(phone), names, (fs) =>
			fs.text(LIST) === JSON.stringify([OXIDIAN_PLUGIN_ID, 'tasks']) ? [] : [`the list is ${fs.text(LIST)}`]
		);
		expect(faults).toEqual([]);
	}, 60_000);
});

describe('a clash over plugin code', () => {
	/** The copies kept of the file at `path`, oldest first: where each is, and its content. */
	const kept = (fs: MemoryFs, path: string) =>
		[...fs.files.keys()].filter((p) => parseConflictName(p)?.original === `.oxidian/unsaved/${path}`).map((copy) => ({ copy, text: fs.text(copy) }));

	test("the vault's build goes in before the rest of the server's log, not after it", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(phone, 'B');
		install(owner, 'C');
		await send(12);
		const run = startFrom(stateOf(phone), pairingOf(phone));
		await run.done();
		const steps = run.power.steps;
		const placed = steps.indexOf(`write ${OWN}/manifest.json`);
		expect(placed).toBeGreaterThan(0);
		expect(steps.findIndex((s) => s.startsWith('replaceText Notes/after'))).toBeGreaterThan(placed);
		await run.engine.stop();
	});

	test("Oxidian's own is settled in silence but for the reload; a copy of the build that gave way is kept, and stays here", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(phone, 'B');
		install(owner, 'C');
		await owner.engine.syncNow();
		const updated: unknown[] = [];
		phone.engine.on('self-updated', (e) => updated.push(e));
		await online(phone);
		await world.settle();
		expect(notJust(phone.fs, 'C')).toEqual([]);
		expect(updated).toEqual([{ version: 'C' }]);
		expect(phone.events.filter((e) => e.type !== 'notice')).toEqual([]);
		expect(phone.fs.text(`.oxidian/unsaved/${OWN}/main.js`)).toBe(build('B')['main.js']);
		expect((await vaultPaths()).filter((p) => !p.startsWith(`${OWN}/`))).toEqual([]);
	});

	test("a plugin the person has is said, once, with where their version is", async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '1', dir);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		phone.fs.put(`${dir}/main.js`, 'edited here');
		install(owner, '2', dir);
		await owner.engine.syncNow();
		await online(phone);
		await world.settle();
		expect(notJust(phone.fs, '2', dir)).toEqual([]);
		const copies = kept(phone.fs, `${dir}/main.js`);
		expect(copies.map((c) => c.text)).toEqual(['edited here']);
		expect(phone.events.filter((e) => e.type === 'conflict')).toEqual([{ type: 'conflict', value: { path: `${dir}/main.js`, copy: copies[0].copy } }]);
		expect(notJust(owner.fs, '2', dir)).toEqual([]);
	});

	test("clash after clash, each version of the person's is kept under its own name, the last five of them; and none twice", async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '0', dir);
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		for (let i = 1; i <= 7; i++) {
			phone.fs.put(`${dir}/main.js`, `mine ${i}`);
			phone.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, `mine ${i}`]));
			install(owner, `${i}`, dir);
			owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, `theirs ${i}`]));
			await owner.engine.syncNow();
			await online(phone);
			await phone.engine.syncNow();
			await offline(phone);
			expect(notJust(phone.fs, `${i}`, dir)).toEqual([]);
			// The second doesn't cost the first.
			if (i === 2) expect(kept(phone.fs, `${dir}/main.js`).map((c) => c.text)).toEqual(['mine 1', 'mine 2']);
		}
		const five = [3, 4, 5, 6, 7];
		expect(kept(phone.fs, `${dir}/main.js`).map((c) => c.text)).toEqual(five.map((i) => `mine ${i}`));
		expect(kept(phone.fs, LIST).map((c) => c.text)).toEqual(five.map((i) => JSON.stringify([OXIDIAN_PLUGIN_ID, `mine ${i}`])));

		// The same version gives way again: it is there already, and that is what's said.
		phone.events.length = 0;
		phone.fs.put(`${dir}/main.js`, 'mine 5');
		install(owner, '8', dir);
		await owner.engine.syncNow();
		await online(phone);
		await phone.engine.syncNow();
		const copies = kept(phone.fs, `${dir}/main.js`);
		expect(copies.map((c) => c.text)).toEqual(five.map((i) => `mine ${i}`));
		expect(phone.events.filter((e) => e.type === 'conflict').map((e) => (e.value as { copy: string }).copy)).toEqual([copies[2].copy]);
	});

	test('killed at every step of a sixth clash: each version is there once, the last five of them, or six until the next clash', async () => {
		const path = `${PLUGINS}/tasks/main.js`;
		install(owner, '0', `${PLUGINS}/tasks`);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const clash = async (i: number) => {
			phone.fs.put(path, `mine ${i}`);
			owner.fs.put(path, `theirs ${i}`);
			await owner.engine.syncNow();
		};
		for (let i = 1; i <= 5; i++) {
			await clash(i);
			await online(phone);
			await phone.engine.syncNow();
			await offline(phone);
		}
		await clash(6);
		const { faults } = await killEverywhere(stateOf(phone), pairingOf(phone), () => null, (fs) => {
			const texts = kept(fs, path).map((c) => c.text).join();
			const right = [2, 1].some((oldest) => texts === Array.from({ length: 7 - oldest }, (_, i) => `mine ${i + oldest}`).join());
			return right && fs.text(path) === 'theirs 6' ? [] : [`kept ${texts}, holds ${fs.text(path)}`];
		});
		expect(faults).toEqual([]);
	}, 60_000);

	test('changed here again while the new build waits: that version is the one kept, and the new build still goes in', async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '1', dir);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		phone.fs.put(`${dir}/main.js`, 'edited once');
		install(owner, '2', dir);
		await owner.engine.syncNow();
		// Its manifest can't be written to staging for now: the plugin waits, whole, as it is here.
		const fs = phone.fs as unknown as { set(path: string, bytes: Uint8Array): void };
		const set = fs.set.bind(fs);
		fs.set = (path, bytes) => {
			if (path === `.oxidian/staging/${dir}/manifest.json`) throw new Error('EIO');
			set(path, bytes);
		};
		await online(phone);
		await phone.engine.syncNow();
		expect(phone.fs.text(`${dir}/main.js`)).toBe('edited once');
		phone.fs.put(`${dir}/main.js`, 'edited twice');
		await phone.engine.syncNow();
		expect(phone.fs.text(`${dir}/main.js`)).toBe('edited twice');
		expect(kept(phone.fs, `${dir}/main.js`).map((c) => c.text)).toEqual(['edited once', 'edited twice']);
		// Once more, just before the pass that puts the new build in, which hasn't looked at the file since.
		phone.fs.put(`${dir}/main.js`, 'edited a third time');
		// And saved again just as that pass has made its copy.
		let saved = false;
		fs.set = (path, bytes) => {
			set(path, bytes);
			if (saved || !path.startsWith('.oxidian/unsaved/')) return;
			saved = true;
			phone.fs.put(`${dir}/main.js`, 'edited a fourth time');
		};
		await phone.engine.syncNow();
		expect(saved).toBe(true);
		expect(notJust(phone.fs, '2', dir)).toEqual([]);
		expect(kept(phone.fs, `${dir}/main.js`).map((c) => c.text)).toEqual(['edited once', 'edited twice', 'edited a third time', 'edited a fourth time']);
	});
});

describe('a plugin file the person saves while sync replaces it: what they saved is kept', () => {
	const DIR = `${PLUGINS}/tasks`;
	const MAIN = `${DIR}/main.js`;
	const MANIFEST = `${DIR}/manifest.json`;
	const STYLES = `${DIR}/styles.css`;
	/** What the copies kept of the file at `path` hold. */
	const kept = (fs: MemoryFs, path: string) => [...fs.files.keys()].filter((p) => parseConflictName(p)?.original === `.oxidian/unsaved/${path}`).map((copy) => fs.text(copy));

	/** The phone, closed, with build 1 of a plugin; the vault has 2 by now. */
	async function behind(options?: JoinOptions): Promise<TestDevice> {
		install(owner, '1', DIR);
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		await owner.engine.syncNow();
		const phone = await closedPhone('Phone', undefined, options);
		install(owner, '2', DIR);
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, 'tasks']));
		await owner.engine.syncNow();
		return phone;
	}
	/** Calls `then` once, right after the phone first wrote a file whose path `takes` takes. */
	function afterWriting(phone: TestDevice, takes: (path: string) => boolean, then: () => void): void {
		const write = phone.fs.write.bind(phone.fs);
		let done = false;
		phone.fs.write = async (path, pieces, where) => {
			const at = await write(path, pieces, where);
			if (done || !takes(path)) return at;
			done = true;
			then();
			return at;
		};
	}
	/**
	 * Calls `then` as a file is about to go in at `path`, over the one sync has just looked at there: the last moment before
	 * the vault's own look. The first `times` it is asked where that file goes; returns how often it was.
	 */
	function asItGoesIn(phone: TestDevice, path: string, then: (n: number) => void, times = 1): () => number {
		const write = phone.fs.write.bind(phone.fs);
		let n = 0;
		phone.fs.write = (to, pieces, where) =>
			write(
				to,
				pieces,
				where &&
					(async () => {
						const answer = await where();
						if (answer?.path === path && n++ < times) then(n);
						return answer;
					})
			);
		return () => n;
	}
	/** The conflicts the person was told of. */
	const told = (phone: TestDevice) => phone.events.filter((e) => e.type === 'conflict').map((e) => (e.value as { path: string }).path);
	/** The copies left beside plugin code, where they would be files of the vault. */
	const beside = (fs: MemoryFs) => [...fs.files.keys()].filter((p) => p.startsWith('.obsidian/') && p.includes('(conflict'));
	const pass = async (phone: TestDevice) => {
		await online(phone);
		for (let i = 0; i < 3; i++) await phone.engine.syncNow();
	};

	for (const [path, first, second] of [
		[MAIN, 'edited once', 'edited twice'],
		[LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, 'one']), JSON.stringify([OXIDIAN_PLUGIN_ID, 'one', 'two'])]
	])
		test(`just as the copy of it is made: ${path}`, async () => {
			const phone = await behind();
			phone.fs.put(path, first);
			afterWriting(phone, (p) => p.startsWith('.oxidian/unsaved/'), () => phone.fs.put(path, second));
			await pass(phone);
			expect(kept(phone.fs, path)).toEqual([first, second]);
			expect(phone.fs.text(path)).toBe(owner.fs.text(path));
			expect(notJust(phone.fs, '2', DIR)).toEqual([]);
		});

	test('the same on a device that joins, where it is kept with its other settings', async () => {
		world.adoptConfig = true;
		install(owner, '2', DIR);
		await owner.engine.syncNow();
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone');
		install(phone, 'mine', DIR);
		afterWriting(phone, (p) => p === `.oxidian/config-backup/${MAIN}`, () => phone.fs.put(MAIN, 'saved since'));
		await pass(phone);
		expect([phone.fs.text(`.oxidian/config-backup/${MAIN}`), ...kept(phone.fs, MAIN)]).toContain('saved since');
		expect(notJust(phone.fs, '2', DIR)).toEqual([]);
	});

	for (const path of [MAIN, LIST])
		test(`in the last moment, as the new one goes in over it, and once more then: ${path}`, async () => {
			const phone = await behind();
			// (Each longer than the last: two of one size in one millisecond look the same.)
			const asked = asItGoesIn(phone, path, (n) => phone.fs.put(path, `saved ${'again '.repeat(n)}`), 2);
			await pass(phone);
			expect(asked()).toBe(3);
			expect(kept(phone.fs, path).at(-1)).toBe('saved again again ');
			expect(phone.fs.text(path)).toBe(owner.fs.text(path));
			expect(notJust(phone.fs, '2', DIR)).toEqual([]);
			expect(new Set(told(phone))).toEqual(new Set([path]));
			expect(beside(phone.fs)).toEqual([]);
		});

	test('the old files put back after a write failed, and one saved just as it goes back: kept, and the update still goes in', async () => {
		const phone = await behind();
		const over: (string | undefined)[] = [];
		// main.js goes in, then manifest.json, always the last, can't: main.js goes back.
		const write = phone.fs.write.bind(phone.fs);
		let failed = false;
		phone.fs.write = async (path, pieces, where) => {
			if (failed || path !== MANIFEST) return write(path, pieces, where);
			failed = phone.fs.text(MAIN) === build('2', DIR)['main.js'];
			await where?.();
			asItGoesIn(phone, MAIN, () => {
				over.push(phone.fs.text(MAIN));
				phone.fs.put(MAIN, 'saved as it went back');
			});
			throw new Error('EBUSY');
		};
		await pass(phone);
		expect(failed).toBe(true);
		// It was saved over the new one, still there: as the old one went back, not as the new one goes in again later.
		expect(over).toEqual([build('2', DIR)['main.js']]);
		expect(kept(phone.fs, MAIN)).toEqual(['saved as it went back']);
		expect(notJust(phone.fs, '2', DIR)).toEqual([]);
	});

	test('the old files put back after a write failed, and one saved right after: kept too', async () => {
		const phone = await behind();
		const write = phone.fs.write.bind(phone.fs);
		let failed = false;
		phone.fs.write = async (path, pieces, where) => {
			if (failed || path !== MANIFEST) return write(path, pieces, where);
			failed = phone.fs.text(MAIN) === build('2', DIR)['main.js'];
			await where?.();
			afterWriting(phone, (p) => p === MAIN, () => phone.fs.put(MAIN, 'saved once it was back'));
			throw new Error('EBUSY');
		};
		await pass(phone);
		expect(failed).toBe(true);
		expect(kept(phone.fs, MAIN)).toEqual(['saved once it was back']);
		expect(notJust(phone.fs, '2', DIR)).toEqual([]);
	});

	for (const had of [true, false])
		test(`the list of plugins switched on, ${had ? 'saved' : 'made here'} as the vault's comes down: it never leaves its place, and nothing is put beside it`, async () => {
			const net = new WatchedNet();
			const phone = had ? await behind({ fetch: net.fetch }) : await closedPhone('Phone', undefined, { fetch: net.fetch });
			if (!had) {
				owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID, 'tasks']));
				await owner.engine.syncNow();
			}
			const chunk = (await owner.engine.api.snapshot()).files.find((f) => f.path === LIST)!.chunks![0].hash;
			const HERS = JSON.stringify([OXIDIAN_PLUGIN_ID, 'switched on just now']);
			let saved = false;
			const away: boolean[] = [];
			net.watch(() => {
				if (saved || net.asked.at(-1) !== chunk) return;
				saved = true;
				phone.fs.put(LIST, HERS);
				const { rename } = phone.fs;
				phone.fs.rename = async (from, to) => {
					await rename.call(phone.fs, from, to);
					away.push(!phone.fs.files.has(LIST));
				};
			});
			await pass(phone);
			expect(saved).toBe(true);
			expect(phone.fs.text(LIST)).toBe(JSON.stringify([OXIDIAN_PLUGIN_ID, 'tasks']));
			expect(kept(phone.fs, LIST)).toEqual([HERS]);
			expect(beside(phone.fs)).toEqual([]);
			expect(away).not.toContain(true);
			expect(told(phone)).toEqual([LIST]);
		});

	test("as the plugin's other files go in: one still to come is kept as it was saved, one already in is a change of the new build", async () => {
		const phone = await behind();
		// (The manifest goes in last.)
		afterWriting(phone, (p) => p === MAIN, () => {
			phone.fs.put(MAIN, 'the new one, changed');
			phone.fs.put(MANIFEST, '{"id":"tasks","version":"mine"}');
		});
		await pass(phone);
		expect([kept(phone.fs, MAIN), kept(phone.fs, MANIFEST), kept(phone.fs, STYLES)]).toEqual([[], ['{"id":"tasks","version":"mine"}'], []]);
		expect(code(phone.fs, DIR)).toEqual({ ...build('2', DIR), 'main.js': 'the new one, changed' });
		await owner.engine.syncNow();
		expect(owner.fs.text(MAIN)).toBe('the new one, changed');
	});

	test("as a write of it, or of the one before it, fails", async () => {
		const phone = await behind();
		const write = phone.fs.write.bind(phone.fs);
		let failed = false;
		phone.fs.write = async (path, pieces, where) => {
			if (failed || path !== MAIN) return write(path, pieces, where);
			failed = true;
			await where?.();
			phone.fs.put(MAIN, 'saved since');
			phone.fs.put(MANIFEST, '{"id":"tasks","version":"mine"}');
			throw new Error('EBUSY');
		};
		await pass(phone);
		expect(failed).toBe(true);
		expect([kept(phone.fs, MAIN), kept(phone.fs, MANIFEST), kept(phone.fs, STYLES)]).toEqual([['saved since'], ['{"id":"tasks","version":"mine"}'], []]);
		expect(notJust(phone.fs, '2', DIR)).toEqual([]);
	});
});

describe("the vault goes back to a plugin's version before, with part or all of the one after it staged here", () => {
	const TASKS = `${PLUGINS}/tasks`;
	for (const [dir, which] of [[OWN, 'Oxidian'], [TASKS, 'another plugin']] as const) {
		/** The phone, closed, with A; the vault has B. */
		async function behind(options?: JoinOptions): Promise<TestDevice> {
			install(owner, 'A', dir);
			await owner.engine.syncNow();
			const phone = await closedPhone('Phone', undefined, options);
			install(owner, 'B', dir);
			await owner.engine.syncNow();
			return phone;
		}
		/** Started from `state` once the vault is at A again, the phone ends with A, whole, and nothing left to do. */
		async function endsWithA(phone: TestDevice, state: DeviceState): Promise<string[]> {
			const run = startFrom(state, pairingOf(phone));
			await run.done();
			await run.engine.syncNow();
			const { state: end } = run.engine.progress;
			await run.engine.stop();
			return [...notJust(run.fs, 'A', dir), ...(end === 'idle' ? [] : [`is ${end}`])];
		}

		for (const restarted of [true, false])
			test(`${which}: its main.js couldn't come${restarted ? ', and Obsidian was closed since' : ''}: the phone keeps the version before, whole`, async () => {
				const phone = await behind();
				const fs = phone.fs as unknown as { set(path: string, bytes: Uint8Array): void };
				const set = fs.set.bind(fs);
				fs.set = (path, bytes) => {
					if (path === `.oxidian/staging/${dir}/main.js`) throw new Error('EIO');
					set(path, bytes);
				};
				await online(phone);
				await phone.engine.syncNow();
				expect(phone.fs.files.has(`.oxidian/staging/${dir}/manifest.json`)).toBe(true);
				if (restarted) await offline(phone);
				fs.set = set;
				install(owner, 'A', dir);
				await owner.engine.syncNow();
				if (restarted) return expect(await endsWithA(phone, stateOf(phone))).toEqual([]);
				await world.settle();
				expect(notJust(phone.fs, 'A', dir)).toEqual([]);
			});

		test(`${which}: what is staged can't be removed (another program has it open), and Obsidian is closed after: the same`, async () => {
			const phone = await behind();
			const fs = phone.fs as unknown as { set(path: string, bytes: Uint8Array): void };
			const set = fs.set.bind(fs);
			fs.set = (path, bytes) => {
				if (path === `.oxidian/staging/${dir}/main.js`) throw new Error('EIO');
				set(path, bytes);
			};
			await online(phone);
			await phone.engine.syncNow();
			fs.set = set;
			const remove = phone.fs.remove.bind(phone.fs);
			phone.fs.remove = async (path, trash) => {
				if (path.startsWith('.oxidian/staging/')) throw new Error('EPERM');
				return remove(path, trash);
			};
			install(owner, 'A', dir);
			await owner.engine.syncNow();
			await phone.engine.syncNow();
			await offline(phone);
			expect(phone.fs.files.has(`.oxidian/staging/${dir}/manifest.json`)).toBe(true);
			expect(await endsWithA(phone, stateOf(phone))).toEqual([]);
		});

		test(`${which}: its main.js waits for Wi-Fi: the same`, async () => {
			const net = { mobile: false, roaming: false };
			const phone = await behind({ network: () => net, mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } }) });
			owner.fs.put(`${dir}/main.js`, 'a long main'.padEnd(500));
			await owner.engine.syncNow();
			net.mobile = true;
			await online(phone);
			await phone.engine.syncNow();
			expect(phone.fs.files.has(`.oxidian/staging/${dir}/manifest.json`)).toBe(true);
			install(owner, 'A', dir);
			await world.settle();
			expect(notJust(phone.fs, 'A', dir)).toEqual([]);
			// That main.js is awaited no more: a later version with the main.js that is here needs no Wi-Fi.
			install(owner, { ...build('A', dir), 'manifest.json': build('C', dir)['manifest.json'] }, dir);
			await world.settle();
			expect(phone.engine.waitingForWifi().size).toBe(0);
			expect(notJust(phone.fs, { ...build('A', dir), 'manifest.json': build('C', dir)['manifest.json'] }, dir)).toEqual([]);
			net.mobile = false;
			phone.engine.networkChanged();
			await world.settle();
			expect(notJust(phone.fs, { ...build('A', dir), 'manifest.json': build('C', dir)['manifest.json'] }, dir)).toEqual([]);
		});

		test(`${which}: killed at any step of the update to it: the same`, async () => {
			const phone = await behind();
			const left: { at: string; state: DeviceState }[] = [];
			for await (const { run, at } of killedAtEveryStep(stateOf(phone), pairingOf(phone))) left.push({ at: at ?? 'not killed', state: stateOf(run) });
			install(owner, 'A', dir);
			await owner.engine.syncNow();
			const faults: string[] = [];
			for (const { at, state } of left) faults.push(...(await endsWithA(phone, state)).map((fault) => `${at}: ${fault}`));
			expect(faults).toEqual([]);
			// All of it staged and none of it in place was among them.
			const staged = left.filter(({ state }) => CODE.every((name) => state.files.has(`.oxidian/staging/${dir}/${name}`)) && new TextDecoder().decode(state.files.get(`${dir}/main.js`)!.bytes) === build('A', dir)['main.js']);
			expect(staged.length).toBeGreaterThan(0);
		}, 60_000);
	}
});

describe('a write into a plugin fails, whatever it leaves there', () => {
	for (const [says, leaves] of [
		['the old file cut off', (d: TestDevice, path: string) => d.fs.put(path, '')],
		['half of the new one', (d: TestDevice, path: string) => d.fs.put(path, build('C')[path.slice(OWN.length + 1)]!.slice(0, 5))],
		['nothing', (d: TestDevice, path: string) => void d.fs.files.delete(path)],
		['the new one, whole', (d: TestDevice, path: string) => d.fs.put(path, build('C')[path.slice(OWN.length + 1)]!)],
		['the old one', () => {}]
	] as const)
		test(`${says}: the plugin is whole, all old, until a later try puts all of the new one in`, async () => {
			for (const name of CODE) {
				install(owner, 'A');
				await owner.engine.syncNow();
				const phone = await closedPhone();
				install(owner, 'C');
				await owner.engine.syncNow();
				const write = phone.fs.write.bind(phone.fs);
				let failing = true;
				phone.fs.write = async (path, pieces, where) => {
					if (!failing || path !== `${OWN}/${name}`) return write(path, pieces, where);
					failing = false;
					// (Asked first, as every disk does: what it leaves, it leaves in place of the file that answer looked at.)
					await where?.();
					leaves(phone, path);
					throw new Error('EIO');
				};
				// What is there once the try that failed is over.
				const { staging } = (phone.engine as unknown as { ctx: { staging: { flush(waiting: unknown): Promise<void> } } }).ctx;
				const flush = staging.flush.bind(staging);
				const after: Build[] = [];
				staging.flush = async (waiting) => {
					const before = failing;
					await flush(waiting);
					if (before && !failing) after.push(code(phone.fs));
				};
				await online(phone);
				await phone.engine.syncNow();
				expect([name, after]).toEqual([name, [build('A')]]);
				// Neither build is the person's, so neither is kept; what was cut off might be.
				if (!says.startsWith('half')) expect([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/'))).toEqual([]);
				await phone.engine.syncNow();
				expect([name, notJust(phone.fs, 'C')]).toEqual([name, []]);
				await offline(phone);
				install(owner, 'A');
				await owner.engine.syncNow();
			}
		});
});

describe("Oxidian's own code is never taken off a device by sync", () => {
	test('removed from the vault: it stays, is not sent back, and the next version still arrives; other plugins go', async () => {
		install(owner, 'A');
		install(owner, '1', `${PLUGINS}/tasks`);
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		owner.fs.put('Notes/kept.md', 'kept\n');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		// As a device on an older Oxidian sends it, its own folder gone from the disk. (This one's wouldn't: see below.)
		const gone = (await owner.engine.api.snapshot()).files.filter((f) => f.path.startsWith(PLUGINS) || f.path === LIST);
		await owner.engine.api.commit(gone.map((f) => ({ op: 'delete' as const, fileId: f.fileId, base: f.version })));
		await world.settle();
		expect(await vaultPaths()).toEqual(['Notes/kept.md']);
		expect(broken(phone.fs, `${PLUGINS}/tasks`)).toBe('no manifest.json');
		expect(notJust(phone.fs, 'A')).toEqual([]);
		expect(phone.fs.text(LIST)).toBe(JSON.stringify([OXIDIAN_PLUGIN_ID]));
		expect(phone.events.filter((e) => e.type === 'refused' || e.type === 'error')).toEqual([]);

		install(owner, 'C');
		await world.settle();
		expect(notJust(phone.fs, 'C')).toEqual([]);
	});

	test('its folder a Git repository here, and none once it was removed from the vault: it stays, and is not sent back', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		phone.fs.put(`${OWN}/.git`, 'gitdir: elsewhere\n');
		await phone.engine.syncNow();
		const gone = (await owner.engine.api.snapshot()).files.filter((f) => f.path.startsWith(OWN));
		await owner.engine.api.commit(gone.map((f) => ({ op: 'delete' as const, fileId: f.fileId, base: f.version })));
		await world.settle();
		phone.fs.files.delete(`${OWN}/.git`);
		await world.settle();
		expect(notJust(phone.fs, 'A')).toEqual([]);
		expect(await vaultPaths()).toEqual([]);

		install(owner, 'C');
		await world.settle();
		expect(notJust(phone.fs, 'C')).toEqual([]);
	});

	test("gone from this disk while Oxidian runs: it comes back from the vault, and isn't deleted for everyone; other plugins are", async () => {
		install(owner, 'A');
		install(owner, '1', `${PLUGINS}/tasks`);
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		for (const path of [`${OWN}/styles.css`, `${OWN}/manifest.json`, LIST, ...CODE.map((name) => `${PLUGINS}/tasks/${name}`)]) phone.fs.files.delete(path);
		await phone.engine.syncNow();
		expect(notJust(phone.fs, 'A')).toEqual([]);
		expect(phone.fs.text(LIST)).toBe(JSON.stringify([OXIDIAN_PLUGIN_ID]));
		await world.settle();
		expect(notJust(owner.fs, 'A')).toEqual([]);
		expect((await vaultPaths()).sort()).toEqual([LIST, ...CODE.map((name) => `${OWN}/${name}`)]);
	});

	test("gone from this disk while Oxidian runs, and nothing else happens in the vault: it is put back in place, all of it", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		await phone.engine.syncNow();
		for (const name of ['main.js', 'manifest.json']) phone.fs.files.delete(`${OWN}/${name}`);
		await phone.engine.syncNow();
		expect(notJust(phone.fs, 'A')).toEqual([]);
	});

	test('the same, and the log is read between the looks at the two: neither is put in place without the other', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		await phone.engine.syncNow();
		const gone = ['main.js', 'manifest.json'].map((name) => `${OWN}/${name}`);
		// As a push does that comes while the first is looked at (`lookAll` asks this of each file just before its look).
		const engine = phone.engine as unknown as { hasOther(path: string): Promise<boolean>; pullWanted: boolean };
		const hasOther = engine.hasOther.bind(engine);
		let looks = 0;
		engine.hasOther = (path) => {
			if (gone.includes(path) && !looks++) engine.pullWanted = true;
			return hasOther(path);
		};
		const write = phone.fs.write.bind(phone.fs);
		const staged: string[][] = [];
		phone.fs.write = (path, pieces, where) => {
			if (path.startsWith(OWN)) staged.push([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/')));
			return write(path, pieces, where);
		};
		for (const path of gone) phone.fs.files.delete(path);
		await phone.engine.syncNow();
		expect(looks).toBe(2);
		expect(staged[0]).toHaveLength(2);
		expect(notJust(phone.fs, 'A')).toEqual([]);
	});

	test('the same, and the vault gets another build just before the look, with no word of it: all of that one is put in place', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		await phone.engine.syncNow();
		const main = `${OWN}/main.js`;
		const engine = phone.engine as unknown as { hasOther(path: string): Promise<boolean>; conn: { stop(): void } };
		// (No push tells of it.)
		engine.conn.stop();
		const hasOther = engine.hasOther.bind(engine);
		let looks = 0;
		engine.hasOther = async (path) => {
			if (path === main && !looks++) {
				install(owner, 'C');
				await owner.engine.syncNow();
			}
			return hasOther(path);
		};
		phone.fs.files.delete(main);
		await phone.engine.syncNow();
		expect(looks).toBe(1);
		expect(notJust(phone.fs, 'C')).toEqual([]);
	});

	for (const fails of [false, true]) test(`a file saved here just as its new version is to be fetched: the others wait for it${fails ? ', also when that then fails' : ''}`, async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const main = `${OWN}/main.js`;
		await online(phone);
		await phone.engine.syncNow();
		// Between two looks at the file: the plan's, which is the second, and the one right before the fetch.
		const stat = phone.fs.stat.bind(phone.fs);
		const engine = phone.engine as unknown as { apply(entry: { file?: { path: string } }): Promise<void>; again: Set<string> };
		const putOff: string[] = [];
		const add = engine.again.add.bind(engine.again);
		engine.again.add = (path) => (putOff.push(path), add(path));
		const apply = engine.apply.bind(engine);
		let armed = false;
		engine.apply = (entry) => {
			if (entry.file?.path === main) armed = true;
			return apply(entry);
		};
		let looks = 0;
		phone.fs.stat = async (path) => {
			const found = await stat(path);
			if (armed && path === main && ++looks === 2) phone.fs.put(main, build('A')['main.js']!);
			return found;
		};
		const write = phone.fs.write.bind(phone.fs);
		const staged: string[][] = [];
		phone.fs.write = (path, pieces, where) => {
			if (path.startsWith(OWN)) staged.push([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/')));
			return write(path, pieces, where);
		};
		const { transfers } = (phone.engine as unknown as { ctx: { transfers: { download(remote: { path: string }, ...rest: unknown[]): Promise<unknown> } } }).ctx;
		const download = transfers.download.bind(transfers);
		let failed = 0;
		transfers.download = async (remote, ...rest) => {
			if (fails && remote.path === main && !failed++) throw new Error('EIO');
			return download(remote, ...rest);
		};
		// (By the push, outside a pass.)
		install(owner, 'C');
		await owner.engine.syncNow();
		await until(() => putOff.includes(main));
		await phone.engine.idle();
		expect(failed).toBe(fails ? 1 : 0);
		if (fails) {
			expect(notJust(phone.fs, 'A').filter((why) => !why.startsWith('left .oxidian/staging/'))).toEqual([]);
			await phone.engine.syncNow();
		}
		// (It was put off for that, or this says nothing.)
		expect(putOff).toContain(main);
		expect(staged[0]).toHaveLength(3);
		expect(notJust(phone.fs, 'C')).toEqual([]);
	});

	test('gone with many notes that are asked about: it comes back without waiting for the answer, and nothing goes before that', async () => {
		install(owner, 'A');
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		const notes = Array.from({ length: 40 }, (_, i) => `Notes/${i}.md`);
		const kept = Array.from({ length: 20 }, (_, i) => `Kept/${i}.md`);
		for (const path of [...notes, ...kept]) owner.fs.put(path, `what ${path} says`);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		for (const path of [...notes, LIST, `${OWN}/main.js`, `${OWN}/manifest.json`]) phone.fs.files.delete(path);
		await online(phone);
		await world.settle();
		await phone.engine.syncNow();
		await phone.engine.idle();
		expect(phone.engine.progress.state).toBe('paused');
		expect(notJust(phone.fs, 'A')).toEqual([]);
		expect(phone.fs.text(LIST)).toBe(JSON.stringify([OXIDIAN_PLUGIN_ID]));
		expect(new Set(phone.events.filter((e) => e.type === 'paused').map((e) => (e.value as { deletes: number }).deletes))).toEqual(new Set([notes.length]));
		await world.settle();
		expect([phone.engine.progress.state, (await vaultPaths()).filter((path) => path.startsWith('Notes/')).length]).toEqual(['paused', notes.length]);

		phone.engine.confirmDeletes();
		await world.settle();
		expect((await vaultPaths()).sort()).toEqual([LIST, ...kept, ...CODE.map((name) => `${OWN}/${name}`)].sort());
		expect(notJust(phone.fs, 'A')).toEqual([]);
	});

	test('gone with notes that are only many together with it: he is asked about those, as before', async () => {
		install(owner, 'A');
		owner.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
		const notes = Array.from({ length: 21 }, (_, i) => `Notes/${i}.md`);
		const kept = Array.from({ length: 22 }, (_, i) => `Notes/kept ${i}.md`);
		for (const path of [...notes, ...kept]) owner.fs.put(path, `what ${path} says`);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		for (const path of [...notes, LIST, ...CODE.map((name) => `${OWN}/${name}`)]) phone.fs.files.delete(path);
		await online(phone);
		await world.settle();
		await phone.engine.syncNow();
		await phone.engine.idle();
		expect([phone.engine.progress.state, (await vaultPaths()).filter((path) => path.startsWith('Notes/')).length]).toEqual(['paused', 43]);
		expect(notJust(phone.fs, 'A')).toEqual([]);
	});

	test('Oxidian uninstalled here, its folder gone as sync stops: it is not written back, nor deleted for everyone', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		for (const name of CODE) phone.fs.files.delete(`${OWN}/${name}`);
		// Stopped while a pass that found them gone was bringing them back.
		const fs = phone.fs as unknown as { set(path: string, bytes: Uint8Array): void };
		const set = fs.set.bind(fs);
		let stopped: Promise<void> | null = null;
		fs.set = (path, bytes) => {
			set(path, bytes);
			if (path.startsWith('.oxidian/staging/')) stopped ??= offline(phone);
		};
		await phone.engine.syncNow();
		expect(stopped).not.toBeNull();
		await stopped;
		expect([...phone.fs.files.keys()].filter((p) => p.startsWith(OWN))).toEqual([]);
		expect(await vaultPaths()).toHaveLength(3);
	});

	test('its folder moved on another device: this device keeps it where it runs from', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		for (const name of CODE) {
			await owner.fs.rename(`${OWN}/${name}`, `${PLUGINS}/elsewhere/${name}`);
			owner.engine.fileRenamed(`${OWN}/${name}`, `${PLUGINS}/elsewhere/${name}`);
		}
		await world.settle();
		expect(code(phone.fs)).toEqual(build('A'));
	});

	test('told it is hidden from this person, or that someone else has its path: it stays where it is', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		const inside = phone.engine as unknown as { lostAccess(fileId: string): Promise<void>; tree: { get(path: string): { fileId: string } } };
		for (const name of CODE) await inside.lostAccess(inside.tree.get(`${OWN}/${name}`).fileId);
		expect(notJust(phone.fs, 'A')).toEqual([]);

		install(phone, 'B');
		phone.engine.api.commit = async (ops) => ops.map(() => ({ ok: false as const, code: 'path-taken' as const }));
		await phone.engine.syncNow();
		expect(notJust(phone.fs, 'B')).toEqual([]);
		expect(phone.engine.progress.state).toBe('incomplete');
	});

	test("a device joining a vault that has settings but not Oxidian's code keeps its own, and an admin's reaches the vault", async () => {
		world.adoptConfig = true;
		owner.fs.put('.obsidian/app.json', '{}');
		install(owner, '1', `${PLUGINS}/tasks`);
		await world.settle();
		for (const [person, name] of [[undefined, 'Phone'], ['Basia', "Basia's phone"]] as const) {
			const d = await world.join(await owner.engine.api.invite(person ? 'person' : 'device'), person ?? 'Arthur', name, person);
			install(d, 'A');
			install(d, '1', `${PLUGINS}/theirs`);
			d.fs.put(LIST, JSON.stringify([OXIDIAN_PLUGIN_ID]));
			// Basia's is judged alone: the vault doesn't have Arthur's phone's yet.
			await online(d);
			await d.engine.syncNow();
			expect(notJust(d.fs, 'A')).toEqual([]);
			expect(d.fs.text(LIST)).toBe(JSON.stringify([OXIDIAN_PLUGIN_ID]));
			// Its other plugins are set aside, as before.
			expect(broken(d.fs, `${PLUGINS}/theirs`)).toBe('no manifest.json');
			expect(d.events.filter((e) => e.type === 'refused')).toEqual([]);
			await offline(d);
			if (person) continue;
			expect((await vaultPaths()).filter((p) => p.startsWith(OWN))).toHaveLength(3);
			for (const f of (await owner.engine.api.snapshot()).files) if (f.path.startsWith(OWN) || f.path === LIST) await owner.engine.api.commit([{ op: 'delete', fileId: f.fileId, base: f.version }]);
		}
	});
});

describe('a phone left as the clash left it (2026-12-20), once Oxidian is put back', () => {
	const at = '2026-12-20 1506';
	const strays = [`${OWN}/main (conflict Arthur ${at}).js`, `${OWN}/manifest (conflict Arthur ${at}).json`];

	/**
	 * The phone's disk and store as found: main.js and manifest.json only as conflict copies of its own build (`own`), the
	 * vault's (`vault`) whole in staging, the store naming the staged paths (0.6.3 kept no more), and no records of the
	 * two moved files. `was`: the build all had before, whose styles.css is still in place.
	 */
	async function asFound(was = build('A'), own = build('B'), vault = build('C')): Promise<{ phone: TestDevice; state: DeviceState }> {
		install(owner, was);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		const stylesThen = structuredClone(phone.store.data.get(`tree:${OWN}/styles.css`));
		install(owner, vault);
		await owner.engine.syncNow();
		// Read past C's entries, as the phone was.
		await online(phone);
		await phone.engine.syncNow();
		await offline(phone);

		const { fs, store } = phone;
		for (const name of CODE) {
			fs.put(`.oxidian/staging/${OWN}/${name}`, vault[name]!);
			fs.files.delete(`${OWN}/${name}`);
		}
		fs.put(strays[0], own['main.js']!);
		fs.put(strays[1], own['manifest.json']!);
		fs.put(`${OWN}/styles.css`, was['styles.css']!);
		fs.put(`${OWN}/data.json`, '{"mine":true}');
		for (const name of ['main.js', 'manifest.json']) {
			store.data.delete(`fid:${(store.data.get(`tree:${OWN}/${name}`) as { fileId: string }).fileId}`);
			store.data.delete(`tree:${OWN}/${name}`);
		}
		store.data.set(`tree:${OWN}/styles.css`, stylesThen);
		store.data.delete('staged-plugin-files');
		store.data.set('staged-plugins', CODE.map((name) => `${OWN}/${name}`));
		return { phone, state: stateOf(phone) };
	}
	/** What its folder may hold at the end: one build, and the plugin's own data. */
	const settled = (fs: MemoryFs, version: string | Build) => notJust(fs, version).filter((fault) => !fault.includes('data.json'));

	for (const [restored, says] of [
		['C', "the vault's build"],
		['D', 'another build']
	] as const) {
		test(`put back as ${says}: it settles on the vault's, clears the copies out of its folder, and sends none of it`, async () => {
			const { phone, state } = await asFound();
			// What the phone app writes: the code, whole. (It leaves the rest alone.)
			const disk = restore(state, build(restored));

			const { faults } = await killEverywhere(disk, pairingOf(phone), broken, (fs) => settled(fs, 'C'), { ports: { ownCodeByUpdaterOnly: true } });
			expect(faults).toEqual([]);
			const run = startFrom(disk, pairingOf(phone), { ports: { ownCodeByUpdaterOnly: true } });
			await run.done();
			await run.engine.syncNow();
			expect(run.fs.text(`${OWN}/data.json`)).toBe('{"mine":true}');
			expect(strays.map((p) => run.fs.text(`.oxidian/unsaved/${p}`))).toEqual([build('B')['main.js'], build('B')['manifest.json']]);
			expect(run.engine.progress.state).toBe('idle');
			// The vault's build was whole in staging all along: used, not fetched again.
			expect(run.engine.progress.downloaded).toEqual({ files: 0, bytes: 0 });
			await run.engine.stop();

			expect((await vaultPaths()).filter((p) => p.includes('conflict'))).toEqual([]);
			await owner.engine.syncNow();
			expect(notJust(owner.fs, 'C').filter((fault) => !fault.includes('data.json'))).toEqual([]);
		}, 60_000);
	}

	// (Which of the two wins the phone's first start under the rule, and why the numbers decide it only there: `OwnUpdates`.)
	for (const [vault, ends, why] of [
		[oldBuild('0.3.1'), '0.8.2', "the vault's build is older: it is the release that stays, and goes to the others"],
		[build('0.3.1'), '0.8.2', "the vault's is a newer build under an older number: the same, as its own updater would do"],
		[build('0.9.0'), '0.9.0', "the vault's is newer: it goes in, and the release goes nowhere"],
		[oldBuild('1.0.0'), '1.0.0', "the vault's is older under a newer number: the same"]
	] as const) {
		test(`put back by the phone app as the latest release, 0.8.2; ${why}`, async () => {
			const { phone, state } = await asFound(oldBuild('0.6.2'), oldBuild('0.6.3'), vault);
			const disk = restore(state, build('0.8.2'));
			const expected = ends === '0.8.2' ? build('0.8.2') : vault;
			const { faults } = await killEverywhere(disk, pairingOf(phone), broken, (fs) => settled(fs, expected), { ports: { ownCodeByUpdaterOnly: true } });
			expect(faults).toEqual([]);

			// Started again, and again: it stays so.
			let run = startFrom(disk, pairingOf(phone), { ports: { ownCodeByUpdaterOnly: true } });
			for (let i = 0; i < 3; i++) {
				await run.done();
				await run.engine.syncNow();
				await run.engine.stop();
				expect(settled(run.fs, expected)).toEqual([]);
				run = startFrom(stateOf(run), pairingOf(phone), { ports: { ownCodeByUpdaterOnly: true } });
			}
			await owner.engine.syncNow();
			expect(settled(owner.fs, expected)).toEqual([]);
			expect((await vaultPaths()).filter((p) => p.includes('conflict'))).toEqual([]);
		}, 60_000);
	}

	test('a plugin new to the phone, staged by an older Oxidian (which kept only the paths) and never put in: it comes in', async () => {
		const dir = `${PLUGINS}/tasks`;
		install(owner, '1', dir);
		await owner.engine.syncNow();
		const phone = await closedPhone();
		// The log read past it, and neither its files nor a record of them here.
		for (const name of CODE) {
			phone.fs.files.delete(`${dir}/${name}`);
			phone.store.data.delete(`fid:${(phone.store.data.get(`tree:${dir}/${name}`) as { fileId: string }).fileId}`);
			phone.store.data.delete(`tree:${dir}/${name}`);
		}
		phone.store.data.delete('staged-plugin-files');
		phone.store.data.set('staged-plugins', CODE.map((name) => `${dir}/${name}`));
		const run = startFrom(stateOf(phone), pairingOf(phone));
		await run.done();
		expect(notJust(run.fs, '1', dir)).toEqual([]);
		await run.engine.stop();
	});

	test("one that can't be cleared is told, and stops nothing: the rest of the disk still syncs", async () => {
		const phone = await closedPhone();
		phone.fs.put('.oxidian/staging/stuck.js', 'left behind');
		phone.fs.put('.oxidian/staging/zz.js', 'left behind too');
		phone.fs.put('Pics/a.png', 'a picture');
		const remove = phone.fs.remove.bind(phone.fs);
		phone.fs.remove = async (path, trash) => {
			if (path === '.oxidian/staging/stuck.js') throw new Error('EPERM');
			return remove(path, trash);
		};
		await online(phone);
		await phone.engine.syncNow();
		expect(await vaultPaths()).toEqual(['Pics/a.png']);
		expect(phone.fs.files.has('.oxidian/staging/zz.js')).toBe(false);
		expect(phone.events.filter((e) => e.type === 'error')[0]).toEqual({ type: 'error', value: { message: "Couldn't clear a file left in staging: EPERM", path: '.oxidian/staging/stuck.js' } });
	});

	test("staged files nothing waits for (the folder was paired anew) are cleared; another plugin's old copies stay, unsent", async () => {
		const phone = await closedPhone();
		phone.fs.put(`.oxidian/staging/${OWN}/main.js`, 'left behind');
		const other = `${PLUGINS}/tasks/main (conflict Arthur ${at}).js`;
		phone.fs.put(other, 'an old copy');
		await online(phone);
		await world.settle();
		expect([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/'))).toEqual([]);
		expect(phone.fs.text(other)).toBe('an old copy');
		expect(await vaultPaths()).toEqual([]);
	});
});

describe("a phone sends only what Oxidian's updater wrote there: the phone app's copy, put back, may be older than the vault's", () => {
	const phoneOnly = { ports: { ownCodeByUpdaterOnly: true } };
	/** The owner's own builds carry old numbers, so no case here may turn on which number is higher: the vault's is `0.3.1`. */
	const VAULT = '0.3.1';
	/** A phone that started under the rule before (its very first start is `e2e-plugin-first-start.test.ts`). */
	const phoneThere = () => closedPhone('Phone', undefined, { ownCodeByUpdaterOnly: true });
	/** The vault, and the owner's device, still have exactly the build `version`. */
	const vaultHas = async (version: string) => {
		await owner.engine.syncNow();
		expect(notJust(owner.fs, version)).toEqual([]);
		expect((await vaultPaths()).sort()).toEqual(CODE.map((name) => `${OWN}/${name}`));
	};

	test("the record is the vault's version, and what was put back is another: it gives way, and nothing goes up", async () => {
		install(owner, VAULT);
		await owner.engine.syncNow();
		const phone = await phoneThere();
		for (const copy of ['0.2.0', '0.6.3']) {
			const { faults } = await killEverywhere(restore(stateOf(phone), build(copy)), pairingOf(phone), broken, (fs) => notJust(fs, VAULT), phoneOnly);
			expect(faults).toEqual([]);
			await vaultHas(VAULT);
		}
	}, 60_000);

	test('the record is older than both: the same', async () => {
		install(owner, '0.6.2');
		await owner.engine.syncNow();
		const phone = await phoneThere();
		install(owner, VAULT);
		await owner.engine.syncNow();
		const { faults } = await killEverywhere(restore(stateOf(phone), build('0.6.3')), pairingOf(phone), broken, (fs) => notJust(fs, VAULT), phoneOnly);
		expect(faults).toEqual([]);
		await vaultHas(VAULT);
	}, 60_000);

	test('there is no record (a clash dropped it, or the store is new): the same, and no file is offered to find out', async () => {
		install(owner, VAULT);
		await owner.engine.syncNow();
		const phone = await phoneThere();
		const from = restore(stateOf(phone), build('0.6.3'));
		for (const name of CODE) {
			from.data.delete(`fid:${(from.data.get(`tree:${OWN}/${name}`) as { fileId: string }).fileId}`);
			from.data.delete(`tree:${OWN}/${name}`);
		}
		// (First: a file offered once is on the server, and wouldn't travel again.)
		const run = startFrom(from, pairingOf(phone), phoneOnly);
		await run.done();
		expect(run.engine.progress.uploaded).toEqual({ files: 0, bytes: 0 });
		await run.engine.stop();
		const { faults } = await killEverywhere(from, pairingOf(phone), broken, (fs) => notJust(fs, VAULT), phoneOnly);
		expect(faults).toEqual([]);
		await vaultHas(VAULT);
	}, 60_000);

	test("what its updater writes goes up, whatever the numbers; the same build put back later, once the vault has moved on, doesn't", async () => {
		install(owner, VAULT);
		await owner.engine.syncNow();
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		await online(phone);
		await world.settle();
		for (const version of ['0.6.3', '0.1.0']) {
			await phone.engine.changeOwnCode(async () => install(phone, version));
			await world.settle();
			await vaultHas(version);
			expect(notJust(phone.fs, version)).toEqual([]);
		}
		install(owner, VAULT);
		await world.settle();
		expect(notJust(phone.fs, VAULT)).toEqual([]);
		// Written by its updater, but another copy put over it before it was sent.
		await phone.engine.changeOwnCode(async () => install(phone, '0.6.4'));
		install(phone, '0.2.0');
		await world.settle();
		await vaultHas(VAULT);
		expect(notJust(phone.fs, VAULT)).toEqual([]);
		install(phone, '0.1.0');
		await world.settle();
		await vaultHas(VAULT);
		expect(notJust(phone.fs, VAULT)).toEqual([]);
	});

	test("the phone app puts back the very build its updater installed, once the vault has moved on: that mark counts no more", async () => {
		install(owner, VAULT);
		await owner.engine.syncNow();
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		await online(phone);
		await world.settle();
		await phone.engine.changeOwnCode(async () => install(phone, '0.8.2'));
		await world.settle();
		await vaultHas('0.8.2');
		install(owner, '0.9.0');
		await world.settle();
		await offline(phone);
		const run = startFrom(restore(stateOf(phone), build('0.8.2')), pairingOf(phone), phoneOnly);
		await run.done();
		await run.engine.syncNow();
		await run.engine.stop();
		expect(notJust(run.fs, '0.9.0')).toEqual([]);
		await vaultHas('0.9.0');
	});

	test("an update its updater couldn't finish is no update: what is on the disk isn't sent", async () => {
		install(owner, VAULT);
		await owner.engine.syncNow();
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		await online(phone);
		await world.settle();
		await phone.engine
			.changeOwnCode(async () => {
				install(phone, '0.6.3');
				throw new Error('disk full');
			})
			.catch(() => {});
		await world.settle();
		await vaultHas(VAULT);
		expect(notJust(phone.fs, VAULT)).toEqual([]);
	});

	test("a build installed on a computer reaches the phone, with a lower number than the vault's", async () => {
		install(owner, '0.6.3');
		await owner.engine.syncNow();
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		await online(phone);
		await world.settle();
		// As `bun run build` does: the three files written over, by nobody sync knows.
		install(owner, VAULT);
		await world.settle();
		await vaultHas(VAULT);
		expect(notJust(phone.fs, VAULT)).toEqual([]);
	});

	test("in a vault without Oxidian, someone who isn't an admin keeps theirs here; the server's list is asked for once, not at every pass", async () => {
		owner.fs.put('Notes/a.md', 'a\n');
		await owner.engine.syncNow();
		const basia = await closedPhone("Basia's phone", 'Basia', { ownCodeByUpdaterOnly: true });
		install(basia, 'A');
		let lists = 0;
		const snapshot = basia.engine.api.snapshot;
		basia.engine.api.snapshot = () => (lists++, snapshot());
		await online(basia);
		await basia.engine.syncNow();
		expect(lists).toBe(1);
		for (let i = 0; i < 3; i++) await basia.engine.syncNow();
		expect(lists).toBe(1);
		expect(notJust(basia.fs, 'A')).toEqual([]);
		// Another build, which wasn't refused yet: the vault may have one by now.
		install(basia, 'B');
		await basia.engine.syncNow();
		expect(lists).toBe(2);
		// An admin's reaches the vault, and so her phone.
		install(owner, 'C');
		await world.settle();
		expect(notJust(basia.fs, 'C')).toEqual([]);
	});

	test('a vault with no Oxidian at all gets the first phone\'s, so others can join with it', async () => {
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { ownCodeByUpdaterOnly: true });
		install(phone, 'A');
		await online(phone);
		await world.settle();
		await vaultHas('A');
	});

	test("over the mobile-data limits, the three wait together: neither this phone nor the vault gets half of a build", async () => {
		install(owner, VAULT);
		owner.fs.put(`${OWN}/main.js`, 'a long main'.padEnd(500));
		await owner.engine.syncNow();
		const net = { mobile: false, roaming: false };
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, {
			ownCodeByUpdaterOnly: true,
			network: () => net,
			mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
		});
		await online(phone);
		await world.settle();
		const vaults = code(owner.fs);
		expect(code(phone.fs)).toEqual(vaults);

		// Put back: small enough to travel, but the vault's main.js isn't.
		net.mobile = true;
		install(phone, 'put back');
		for (let i = 0; i < 12; i++) await phone.engine.syncNow();
		expect(code(phone.fs)).toEqual(build('put back'));
		expect(phone.events.filter((e) => e.type === 'plugin-waiting').map((e) => e.value)).toEqual([{ plugin: OXIDIAN_PLUGIN_ID, files: ['main.js'], reason: 'fetch' }]);
		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(code(phone.fs)).toEqual(vaults);

		// Its updater's: too large to go up, so its manifest.json doesn't go alone.
		net.mobile = true;
		await phone.engine.changeOwnCode(async () => {
			install(phone, 'updated');
			phone.fs.put(`${OWN}/main.js`, 'updated main'.padEnd(500));
		});
		const updated = code(phone.fs);
		await world.settle();
		expect(code(owner.fs)).toEqual(vaults);
		expect(phone.engine.waitingForWifi().get(`${OWN}/manifest.json`)).toBe('size');
		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(code(owner.fs)).toEqual(updated);
	});
});

describe("Oxidian's own updater and sync never write its folder at once", () => {
	test('its turn waits for what sync is doing, and sync for it', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		install(owner, 'C');
		await owner.engine.syncNow();
		await online(phone);
		const order: string[] = [];
		phone.engine.on('remote-file', ({ path }) => order.push(path));
		// Asked for while the pass that brings C is under way.
		await phone.engine.changeOwnCode(async (coming) => {
			order.push(`turn, coming: ${coming}`);
			await Bun.sleep(30);
			order.push('turn over');
		});
		// (The first two in the order they arrived in.)
		expect(order.slice(0, 2).sort()).toEqual([`${OWN}/main.js`, `${OWN}/styles.css`]);
		expect(order.slice(2)).toEqual([`${OWN}/manifest.json`, 'turn, coming: false', 'turn over']);
	});

	test('asked for before Oxidian is uninstalled, its turn comes after: nothing is written back into the folder', async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		for (const name of CODE) phone.fs.files.delete(`${OWN}/${name}`);
		let ran = false;
		const turn = phone.engine.changeOwnCode(async () => {
			ran = true;
			install(phone, 'B');
		});
		await Promise.all([expect(turn).rejects.toThrow('Sync stopped on this device before Oxidian could be updated.'), offline(phone)]);
		expect(ran).toBe(false);
		expect([...phone.fs.files.keys()].filter((p) => p.startsWith(OWN))).toEqual([]);
	});

	test("the vault's build speaks a newer protocol, which this one can't put in place: it isn't on its way, so the updater may bring one that can", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const phone = await closedPhone();
		await online(phone);
		const manifest = (version: string) => JSON.stringify({ id: OXIDIAN_PLUGIN_ID, version, oxidianProtocol: PROTOCOL_VERSION + 1 });
		install(owner, { ...build('C'), 'manifest.json': manifest('C') });
		await world.settle();
		expect(notJust(phone.fs, 'A').filter((fault) => !fault.startsWith('left .oxidian/staging/'))).toEqual([]);
		const coming = () => phone.engine.changeOwnCode(async (c) => c);
		expect(await coming()).toBe(false);

		// Another one, not whole yet: that is on its way.
		const fs = phone.fs as unknown as { set(path: string, bytes: Uint8Array): void };
		const set = fs.set.bind(fs);
		fs.set = (path, bytes) => {
			if (path === `.oxidian/staging/${OWN}/main.js`) throw new Error('EIO');
			set(path, bytes);
		};
		install(owner, { ...build('D'), 'manifest.json': manifest('D') });
		await world.settle();
		expect(await coming()).toBe(true);
	});

	test("told when the vault's build is still on its way here, and what it throws reaches it", async () => {
		install(owner, 'A');
		await owner.engine.syncNow();
		const net = { mobile: false, roaming: false };
		const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone', undefined, {
			network: () => net,
			mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
		});
		await online(phone);
		await world.settle();
		net.mobile = true;
		install(owner, 'C');
		owner.fs.put(`${OWN}/main.js`, 'main C'.padEnd(500));
		await world.settle();
		expect(await phone.engine.changeOwnCode(async (coming) => coming)).toBe(true);
		expect(phone.engine.changeOwnCode(async () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full');
		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(await phone.engine.changeOwnCode(async (coming) => coming)).toBe(false);
	});
});
