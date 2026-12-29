import { beforeEach, describe, expect, test } from 'bun:test';
import { realClock, type Ports } from '@oxidian/sync-client';
import { onDemand, settle, startFrom, stateOf, steppedVault, type DeviceState, type MakeVault, type OnDemand, type Run } from './closed-midway';
import { until } from './harness';

/**
 * Basia chooses "Not on this device" for a folder, and a file of it stays for now: open in Obsidian or in another program, or Obsidian
 * ended on the way. Whatever becomes of it on her device after that, Arthur keeps his: she has said already that hers is to go. Only
 * what she moves elsewhere by hand moves for him as well, and what she had deleted before she chose is deleted for him.
 */

const FILES = { 'Pics/Plan.md': 'A line.\n', 'Pics/plan.png': 'not really a picture', 'Pics/plan.txt': 'words\n' } as const;
const PATHS = Object.keys(FILES) as (keyof typeof FILES)[];

let on: OnDemand;
beforeEach(async () => {
	on = await onDemand({ ...FILES, 'Keep/x.md': 'x\n' });
}, 60_000);

/** The files of a device in `Pics` and `Keep`, with what is in them. */
const has = (d: Pick<Run, 'fs'>) => Object.fromEntries([...d.fs.files.keys()].filter((path) => /^(Pics|Keep)\//.test(path)).sort().map((path) => [path, d.fs.text(path)]));
const X = { 'Keep/x.md': 'x\n' };
const WHOLE = { ...X, ...FILES };

/** A vault in which another program has files open, so that they can't be removed, until it lets go of them. `tries`: how often one was to go; `lists`: how often the whole disk was listed. */
function locked(...paths: readonly string[]) {
	const open = new Set(paths);
	const lock = { vault: (() => {}) as unknown as MakeVault, letGo: () => open.clear(), tries: 0, lists: 0 };
	lock.vault = (disk, power, engine) => {
		const made = steppedVault(disk, power, engine);
		const { remove, list } = made;
		return Object.assign(made, {
			list() {
				lock.lists++;
				return list.call(made);
			},
			async remove(at: string, trash: boolean) {
				if (open.has(at)) lock.tries++;
				if (open.has(at)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
				await remove.call(made, at, trash);
			}
		});
	};
	return lock;
}
/** So long a missing file waits by itself, as the program may be writing it anew (`ANOTHER_QUIET_MS`). */
const QUIET = 10_000;
const portsOf = (run: Run) => (run.engine as unknown as { ports: Ports }).ports;
/**
 * Her device's clock, from here on ahead by what is returned (ms), as that is changed.
 * @param quiet - what it takes for `QUIET`
 */
function clockOf(run: Run, quiet = 250): { ahead: number } {
	const clock = { ahead: 0 };
	portsOf(run).clock = { now: () => Date.now() + clock.ahead, after: (ms, fn) => realClock.after(ms === QUIET ? quiet : ms, fn) };
	return clock;
}

async function begin(from: DeviceState = on.whole, vault?: MakeVault): Promise<Run> {
	const run = startFrom(from, on.pairing, vault);
	clockOf(run);
	await run.ready;
	return run;
}
/** Her device once she has chosen, and those files are all that is left of the folder. */
async function chosen(...left: readonly string[]): Promise<Run> {
	const basia = await begin(on.whole, locked(...left).vault);
	await basia.engine.setDeviceMode('Pics', 'skip');
	await settle(on, basia);
	expect(Object.keys(has(basia))).toEqual(['Keep/x.md', ...left]);
	return basia;
}
/** She does something to her files while Obsidian is closed, and opens it again. */
async function whileClosed(run: Run, act: (files: DeviceState['files']) => void): Promise<Run> {
	const state = stateOf(run);
	await run.engine.stop();
	act(state.files);
	return begin(state);
}
function move(files: DeviceState['files'], from: string, to: string): void {
	files.set(to, files.get(from)!);
	files.delete(from);
}
/** Both have caught up, what is looked at only after a while too. */
async function caughtUp(basia: Run): Promise<void> {
	await settle(on, basia);
	await Bun.sleep(400);
	await settle(on, basia);
}
async function end(basia: Run): Promise<void> {
	await basia.engine.stop();
	await on.world.stop();
}

describe('a file that was left is saved by its program, which deletes it for that and writes it anew', () => {
	const SAVED = 'as the program saved it\n';
	/** The files as the vault has them, by their ids: a copy, or another file in one's place, is none of them. */
	const ids = async () => Object.fromEntries((await on.arthur.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));
	const LOOKS: Record<string, (basia: Run, path: string) => Promise<unknown>> = {
		'a pass finds it missing': (basia) => basia.engine.syncNow(),
		'Obsidian tells that it is gone': async (basia, path) => basia.engine.fileDeleted(path),
		'it is looked at': async (basia, path) => basia.engine.fileChanged(path)
	};
	for (const path of ['Pics/Plan.md', 'Pics/plan.png'] as const)
		for (const [what, look] of Object.entries(LOOKS))
			for (const by of ['another', null] as const)
				test(`${path}, and in between ${what}${by ? '' : ', where nothing says who deletes'}: he has what was saved, in the same file`, async () => {
					const basia = await chosen(path);
					clockOf(basia, QUIET);
					portsOf(basia).deletedBy = () => by;
					const had = await ids();
					basia.fs.files.delete(path);
					await look(basia, path);
					await Bun.sleep(700);
					basia.fs.put(path, SAVED);
					basia.engine.fileCreated(path, SAVED.length);
					await settle(on, basia);
					expect(has(on.arthur)).toEqual({ ...WHOLE, [path]: SAVED });
					expect(await ids()).toEqual(had);
					expect(basia.events).toEqual([]);
					await end(basia);
				});

	test('and Obsidian is closed in between, and opened again', async () => {
		const path = 'Pics/plan.png';
		let basia = await chosen(path);
		clockOf(basia, QUIET);
		const had = await ids();
		basia.fs.files.delete(path);
		basia.engine.fileDeleted(path);
		await basia.engine.stop();
		basia.fs.put(path, SAVED);
		basia = await begin(stateOf(basia));
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, { ...WHOLE, [path]: SAVED }]);
		expect(await ids()).toEqual(had);
		await end(basia);
	});

	for (const his of [null, 'as he changed it\n'])
		test(`but never written anew, it is only forgotten here${his ? ', and what he writes into it meanwhile stays away' : ''}`, async () => {
			const path = 'Pics/plan.png';
			const basia = await chosen(path);
			clockOf(basia, 1500);
			const isKnown = () => stateOf(basia).data.has(`tree:${path}`);
			portsOf(basia).deletedBy = () => 'another';
			basia.fs.files.delete(path);
			await basia.engine.syncNow();
			expect(isKnown()).toBe(true);
			if (his) on.arthur.fs.put(path, his);
			await settle(on, basia);
			await Bun.sleep(1500);
			await caughtUp(basia);
			expect(isKnown()).toBe(false);
			expect(basia.events).toEqual([]);
			expect([has(basia), has(on.arthur)]).toEqual([X, { ...WHOLE, [path]: his ?? FILES[path] }]);
			await end(basia);
		});
});

describe('deleted by hand after the choice, a file that was left is still there for him', () => {
	for (const path of PATHS)
		for (const closed of [false, true])
			test(`${path}, open in another program as she chose${closed ? ', and deleted while Obsidian is closed' : ''}`, async () => {
				let basia = await chosen(path);
				if (closed) basia = await whileClosed(basia, (files) => files.delete(path));
				else {
					basia.fs.files.delete(path);
					basia.engine.fileDeleted(path);
				}
				await caughtUp(basia);
				expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
				await end(basia);
			});

	test('a note that was open in Obsidian', async () => {
		const basia = await begin();
		const note = (await basia.engine.openNote('Pics/Plan.md'))!;
		await basia.engine.setDeviceMode('Pics', 'skip');
		await settle(on, basia);
		expect(Object.keys(has(basia))).toEqual(['Keep/x.md', 'Pics/Plan.md']);
		basia.fs.files.delete('Pics/Plan.md');
		note.release();
		basia.engine.fileDeleted('Pics/Plan.md');
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
		await end(basia);
	});

	test('one that the other program wrote into with no network, before she deleted it', async () => {
		const path = 'Pics/plan.png';
		const basia = await chosen(path);
		basia.unplug();
		basia.fs.put(path, 'changed by the program');
		basia.engine.fileChanged(path);
		await basia.engine.idle();
		basia.fs.files.delete(path);
		basia.engine.fileDeleted(path);
		await basia.engine.idle();
		basia.plugIn();
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
		await end(basia);
	});

	for (const [what, path] of [['the choice is kept', 'device-modes'], ['only the list of what is to go is', 'device-to-remove']] as const)
		test(`the whole folder, where Obsidian ended once ${what}${path === 'device-modes' ? '' : ': the choice was never made, and he is without them too'}`, async () => {
			const first = await begin();
			first.power.arm({ what: `store ${path}` });
			void first.engine.setDeviceMode('Pics', 'skip');
			await until(() => first.power.cut, 5000);
			const state = stateOf(first);
			first.end();
			for (const at of PATHS) state.files.delete(at);
			const basia = await begin(state);
			await caughtUp(basia);
			expect(basia.engine.deviceModeOf('Pics')).toBe(path === 'device-modes' ? 'skip' : 'keep');
			expect([has(basia), has(on.arthur)]).toEqual([X, path === 'device-modes' ? WHOLE : X]);
			await end(basia);
		});
});

test('a folder of many files, all open elsewhere as she chose and then deleted by hand: she is asked nothing, and he has them all. What else she deletes is deleted for him', async () => {
	await on.world.stop();
	const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Pics/${10 + i}.txt`, `words ${i}\n`]));
	const kept = { ...X, 'Keep/y.md': 'y\n', 'Keep/z.md': 'z\n' };
	on = await onDemand({ ...kept, 'Keep/once.md': 'once\n', 'Keep/now.md': 'now\n', ...many });
	const his: Record<string, string> = { ...kept, 'Keep/once.md': 'once\n', 'Keep/now.md': 'now\n', ...many };
	for (const closed of [false, true]) {
		const goes = [closed ? 'Keep/once.md' : 'Keep/now.md', ...Object.keys(many)];
		const lock = locked(...Object.keys(many));
		let basia = await begin(on.whole, lock.vault);
		await basia.engine.setDeviceMode('Pics', 'skip');
		await settle(on, basia);
		lock.lists = 0;
		if (closed) basia = await whileClosed(basia, (files) => goes.forEach((path) => files.delete(path)));
		else
			for (const path of goes) {
				basia.fs.files.delete(path);
				basia.engine.fileDeleted(path);
			}
		if (!closed) await Bun.sleep(1000);
		await basia.engine.idle();
		// (Not once for each of them.)
		expect(lock.lists).toBeLessThan(5);
		await caughtUp(basia);
		delete his[goes[0]];
		expect(basia.events).toEqual([]);
		expect([has(basia), has(on.arthur)]).toEqual([Object.fromEntries(Object.entries(his).filter(([path]) => !(path in many))), his]);
		await basia.engine.stop();
	}
	await on.world.stop();
}, 60_000);

for (const path of PATHS) {
	test(`${path}, left as another program had it open, goes from her device once that has closed it`, async () => {
		const { vault, letGo } = locked(path);
		const basia = await begin(on.whole, vault);
		expect((await basia.engine.setDeviceMode('Pics', 'skip')).kept).toEqual([{ path, reason: 'locked' }]);
		expect(Object.keys(has(basia))).toEqual(['Keep/x.md', path]);
		letGo();
		await settle(on, basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
		await end(basia);
	});

	test(`${path}, left and then deleted by hand, comes back when she wants the folder here again`, async () => {
		const basia = await chosen(path);
		basia.fs.files.delete(path);
		basia.engine.fileDeleted(path);
		await settle(on, basia);
		await basia.engine.setDeviceMode('Pics', 'keep');
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([WHOLE, WHOLE]);
		await end(basia);
	});

	describe(`${path}, left and then moved elsewhere by hand, moves for him too`, () => {
		const to = path.replace('Pics/', 'Keep/');
		const { [path]: text, ...others } = FILES as Record<string, string>;
		const moves = async (basia: Run) => {
			await caughtUp(basia);
			expect([has(basia), has(on.arthur)]).toEqual([{ [to]: text, ...X }, { [to]: text, ...X, ...others }]);
			await end(basia);
		};
		test('in Obsidian', async () => {
			const basia = await chosen(path);
			move(basia.fs.files, path, to);
			basia.engine.fileRenamed(path, to);
			await moves(basia);
		});
		test('by another program', async () => {
			const basia = await chosen(path);
			move(basia.fs.files, path, to);
			basia.engine.fileDeleted(path);
			basia.engine.fileCreated(to, basia.fs.files.get(to)!.bytes.length);
			await moves(basia);
		});
		test('while Obsidian is closed', async () => moves(await whileClosed(await chosen(path), (files) => move(files, path, to))));
	});
}

describe('deleted before she chose', () => {
	const path = 'Pics/plan.png';
	const { [path]: _, ...others } = WHOLE;
	for (const [what, waits] of [['a moment', 0], ['a while', 1000]] as const)
		test(`${what} before: it is deleted for him too`, async () => {
			const basia = await begin();
			basia.fs.files.delete(path);
			basia.engine.fileDeleted(path);
			await Bun.sleep(waits);
			await basia.engine.setDeviceMode('Pics', 'skip');
			await caughtUp(basia);
			await caughtUp(basia);
			expect([has(basia), has(on.arthur)]).toEqual([X, others]);
			await end(basia);
		});

	for (const ended of [false, true])
		test(`with no network${ended ? ', and Obsidian ended before there was one' : ''}: it is deleted for him too`, async () => {
			let basia = await begin();
			basia.unplug();
			basia.fs.files.delete(path);
			basia.engine.fileDeleted(path);
			await basia.engine.idle();
			await basia.engine.setDeviceMode('Pics', 'skip');
			await basia.engine.idle();
			if (ended) basia = await whileClosed(basia, () => {});
			else basia.plugIn();
			await caughtUp(basia);
			expect([has(basia), has(on.arthur)]).toEqual([X, others]);
			await end(basia);
		});

	test('and Oxidian has heard nothing of that yet: nothing is deleted for him', async () => {
		const basia = await begin();
		basia.fs.files.delete(path);
		await basia.engine.setDeviceMode('Pics', 'skip');
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
		await end(basia);
	});
});

describe('a file that another program keeps open', () => {
	const path = 'Pics/plan.png';
	const MINUTE = 60_000;

	test('is tried more and more slowly, at last once an hour, and nothing is written for that', async () => {
		const lock = locked(path);
		const basia = await begin(on.whole, lock.vault);
		// (Until a file is older than this, it's looked into each time.)
		await Bun.sleep(2100);
		await basia.engine.syncNow();
		const clock = clockOf(basia);
		await basia.engine.setDeviceMode('Pics', 'skip');
		basia.power.arm(undefined);
		const at: number[] = [];
		// (A pass a minute, for five hours.)
		for (let minute = 0; minute < 300; minute++) {
			const before = lock.tries;
			await basia.engine.syncNow();
			if (lock.tries > before) at.push(minute);
			clock.ahead += MINUTE;
		}
		expect(at).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183, 243]);
		expect(basia.power.steps.filter((step) => /device-|Pics/.test(step))).toEqual([]);
		lock.letGo();
		clock.ahead += 60 * MINUTE;
		await settle(on, basia);
		expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
		await end(basia);
	}, 60_000);

	const AGAIN: Record<string, (basia: Run, clock: { ahead: number }) => Promise<Run>> = {
		'at the next start': (basia) => whileClosed(basia, () => {}),
		'when that program saves it': async (basia) => {
			basia.fs.put(path, FILES[path]);
			basia.engine.fileChanged(path);
			return basia;
		},
		'when she chooses anew, be it for another folder': async (basia) => {
			await basia.engine.setDeviceMode('Keep', 'demand');
			return basia;
		},
		'when the clock is set back': async (basia, clock) => {
			clock.ahead -= 24 * 60 * MINUTE;
			return basia;
		}
	};
	for (const [when, act] of Object.entries(AGAIN))
		test(`goes at once ${when}, however long it was tried`, async () => {
			const lock = locked(path);
			let basia = await begin(on.whole, lock.vault);
			const clock = clockOf(basia);
			await basia.engine.setDeviceMode('Pics', 'skip');
			for (let minute = 0; minute < 40; minute++) {
				await basia.engine.syncNow();
				clock.ahead += MINUTE;
			}
			lock.letGo();
			await settle(on, basia);
			expect(Object.keys(has(basia))).toEqual(['Keep/x.md', path]);
			basia = await act(basia, clock);
			await settle(on, basia);
			expect([has(basia), has(on.arthur)]).toEqual([X, WHOLE]);
			await end(basia);
		}, 60_000);
});

for (const [what, one, two] of [['notes', 'Pics/one.md', 'Pics/two.md'], ['pictures', 'Pics/one.png', 'Pics/two.png']] as const)
	for (const closed of [false, true])
		test(`two ${what} that are the same, both left as another program had them open: she deletes one by hand${closed ? ' while Obsidian is closed' : ''}, and he keeps both`, async () => {
			await on.world.stop();
			const twins = { [one]: 'the very same in both\n', [two]: 'the very same in both\n' };
			on = await onDemand({ ...X, ...twins });
			// (As a folder that was copied or unpacked has them: one time for both.)
			const { mtime } = on.whole.files.get(one)!;
			on.whole.files.set(two, { ...on.whole.files.get(two)!, mtime });
			(on.whole.data.get(`tree:${two}`) as { mtime: number }).mtime = mtime;
			let basia = await chosen(one, two);
			if (closed) basia = await whileClosed(basia, (files) => files.delete(two));
			else {
				basia.fs.files.delete(two);
				basia.engine.fileDeleted(two);
			}
			await caughtUp(basia);
			await Bun.sleep(3000);
			await caughtUp(basia);
			expect(has(on.arthur)).toEqual({ ...X, ...twins });
			await end(basia);
		}, 30_000);

for (const [net, waits] of [['', 0], ['with no network, ', 0], ['with no network, ', 1500]] as const)
	test(`${net}not on this device, then on it after all: a file that had stayed, and that she deletes then${waits ? ', a while' : ''} before she chooses again, is deleted for him`, async () => {
		const path = 'Pics/plan.png';
		const basia = await begin(on.whole, locked(path).vault);
		if (net) basia.unplug();
		await basia.engine.setDeviceMode('Pics', 'skip');
		await basia.engine.setDeviceMode('Pics', 'keep');
		await basia.engine.idle();
		basia.fs.files.delete(path);
		basia.engine.fileDeleted(path);
		await Bun.sleep(waits);
		await basia.engine.setDeviceMode('Pics', 'skip');
		await basia.engine.idle();
		if (net) basia.plugIn();
		await caughtUp(basia);
		await Bun.sleep(3000);
		await caughtUp(basia);
		const { [path]: _, ...others } = WHOLE;
		expect([has(basia), has(on.arthur)]).toEqual([X, others]);
		await end(basia);
	}, 30_000);

describe('a note that she wrote into with no network, and that stayed for that', () => {
	const path = 'Pics/Plan.md';
	const more = 'A line.\nWritten on the train.\n';
	async function deletedByHand(): Promise<Run> {
		const basia = await begin();
		basia.unplug();
		basia.fs.put(path, more);
		basia.engine.fileChanged(path);
		await basia.engine.idle();
		expect((await basia.engine.setDeviceMode('Pics', 'skip')).kept).toContainEqual({ path, reason: 'unsent' });
		basia.fs.files.delete(path);
		basia.engine.fileDeleted(path);
		await basia.engine.idle();
		await Bun.sleep(600);
		await basia.engine.idle();
		return basia;
	}

	for (const closed of [false, true])
		test(`is deleted by hand${closed ? ', and Obsidian closed' : ''} before there is one: he has the note, and what she wrote`, async () => {
			let basia = await deletedByHand();
			if (closed) basia = await whileClosed(basia, () => {});
			else basia.plugIn();
			await caughtUp(basia);
			await Bun.sleep(3000);
			await caughtUp(basia);
			expect([has(basia), has(on.arthur)]).toEqual([X, { ...WHOLE, [path]: more }]);
			await end(basia);
		}, 30_000);

	test('is deleted by hand, and she wants the folder here after all: both have the note, and what she wrote', async () => {
		const basia = await deletedByHand();
		await basia.engine.setDeviceMode('Pics', 'keep');
		basia.plugIn();
		await caughtUp(basia);
		await Bun.sleep(3000);
		await caughtUp(basia);
		expect([has(basia), has(on.arthur)]).toEqual([{ ...WHOLE, [path]: more }, { ...WHOLE, [path]: more }]);
		await end(basia);
	}, 30_000);
});
