import { beforeEach, describe, expect, test } from 'bun:test';
import { closedAt, momentsOf, onDemand, settle, startFrom, stateOf, steppedVault, type DeviceState, type MakeVault, type Moment, type OnDemand, type Run } from './closed-midway';
import * as kill from './kill-at-every-step';
import { canvas } from './saved-meanwhile';

/**
 * "Not on this device" removes Basia's copies for good, not to the trash. Obsidian may end in between, and what is at such a
 * path by the next start may be another program's new work: that goes up first. And nothing of it is ever a deletion: Arthur keeps his files.
 *
 * Of what an older Oxidian was removing as it ended, only the path is known. As it was then, such a file goes; and with anything else in it, it's kept
 * on her device alone, beside the vault: nobody gets an old one back, or a copy.
 */

const FILES = { 'Pics/Plan.md': 'A line.\n', 'Pics/plan.canvas': canvas({ a: 'one' }), 'Pics/plan.png': 'not really a picture' } as const;
const PATHS = Object.keys(FILES) as (keyof typeof FILES)[];
const SAVED = { 'Pics/Plan.md': 'A line.\nSaved since.\n', 'Pics/plan.canvas': canvas({ a: 'one', b: 'saved since' }), 'Pics/plan.png': 'another picture, saved since' } as const;

/** One of each kind in a folder that she keeps. */
const KEPT = { 'Pics/Plan.md': 'Keep/Other.md', 'Pics/plan.canvas': 'Keep/other.canvas', 'Pics/plan.png': 'Keep/other.png' } as const;
const OTHERS = { 'Keep/Other.md': 'Other lines.\n', 'Keep/other.canvas': canvas({ z: 'other' }), 'Keep/other.png': 'quite another picture' } as const;

let on: OnDemand;
beforeEach(async () => {
	on = await onDemand({ ...FILES, ...OTHERS });
}, 60_000);

const chooses = (run: Run) => run.engine.setDeviceMode('Pics', 'skip');
async function end(run: Run): Promise<void> {
	await run.engine.stop();
	await on.world.stop();
}
async function again(state: DeviceState, vault?: MakeVault): Promise<Run> {
	const run = startFrom(state, on.pairing, vault);
	await run.ready;
	await settle(on, run);
	return run;
}
const hers = (run: Pick<Run, 'fs'>) => [...run.fs.files.keys()].filter((p) => p.startsWith('Pics/')).sort();
const his = () => Object.fromEntries([...on.arthur.fs.files.keys()].filter((p) => p.startsWith('Pics/')).map((p) => [p, on.arthur.fs.text(p)]));
/**
 * The changes her device makes from its choice being kept on, each a moment Obsidian may end at: those that every run makes, and
 * of a file what is named by its path. (Between them it drops what it knows of the file, by an id that is another in each world.)
 */
async function moments(): Promise<Moment[]> {
	const run = startFrom(on.whole, on.pairing);
	await run.ready;
	run.power.arm(undefined);
	await chooses(run);
	await run.engine.idle();
	const all = momentsOf(run.power.steps).filter((m) => m !== null);
	await run.engine.stop();
	// (After the last one there's nothing left to interrupt.)
	return all.filter((m) => /^((un)?store device-|unstore tree:|remove )/.test(m.what)).slice(0, -1);
}
const saves = (state: DeviceState, path: keyof typeof FILES) => state.files.set(path, { bytes: new TextEncoder().encode(SAVED[path]), mtime: Date.now() + 5_000 });

test('all of them go, and he keeps his', async () => {
	const run = startFrom(on.whole, on.pairing);
	await run.ready;
	await chooses(run);
	await settle(on, run);
	expect([hers(run), his()]).toEqual([[], FILES]);
	await end(run);
});

test('Obsidian ends at any step: they are gone soon after the next start, or she never chose, and he keeps his', async () => {
	const wrong: string[] = [];
	const all = await moments();
	expect(all.length).toBeGreaterThan(6);
	for (const moment of all) {
		const basia = await again(await closedAt(on.whole, on.pairing, chooses, moment));
		const chosen = basia.engine.deviceModeOf('Pics') === 'skip';
		if (hers(basia).length !== (chosen ? 0 : PATHS.length) || !Bun.deepEquals(his(), { ...FILES })) wrong.push(`after ${moment.what} (${moment.nth}): ${chosen ? 'chosen' : 'not chosen'}, hers ${hers(basia)}, his ${JSON.stringify(his())}`);
		await basia.engine.stop();
	}
	expect(wrong).toEqual([]);
	await on.world.stop();
}, 60_000);

for (const path of PATHS)
	test(`Obsidian ends at any step, and another program saves ${path} before the next start: what it saved is there for him`, async () => {
		const wrong: string[] = [];
		const all = await moments();
		await on.world.stop();
		for (const moment of all) {
			on = await onDemand({ ...FILES });
			const left = await closedAt(on.whole, on.pairing, chooses, moment);
			saves(left, path);
			const basia = await again(left);
			const anywhere = Object.values(his());
			if (!anywhere.includes(SAVED[path]) || PATHS.some((p) => !(p in his()))) wrong.push(`after ${moment.what} (${moment.nth}): ${JSON.stringify(his())}, hers ${hers(basia)}`);
			await end(basia);
		}
		expect(wrong).toEqual([]);
	}, 90_000);

for (const path of PATHS)
	test(`${path}, saved by another program after it was looked at, stays until that has gone up, and he gets it`, async () => {
		let looks = 0;
		const basia = startFrom(on.whole, on.pairing, (disk, power, engine) => {
			const vault = steppedVault(disk, power, engine);
			return Object.assign(vault, {
				async stat(at: string) {
					const was = await disk.stat(at);
					if (at === path && looks >= 0 && ++looks === 1) disk.files.set(path, { bytes: new TextEncoder().encode(SAVED[path]), mtime: Date.now() + 5_000 });
					return was;
				}
			});
		});
		looks = -1;
		await basia.ready;
		// (Until a file is older than this, it's looked into as well.)
		await Bun.sleep(2100);
		await settle(on, basia);
		looks = 0;
		expect((await chooses(basia)).kept).toEqual([{ path, reason: 'unsent' }]);
		expect(hers(basia)).toEqual([path]);
		await settle(on, basia);
		expect([hers(basia), his()]).toEqual([[], { ...FILES, [path]: SAVED[path] }]);
		await end(basia);
	});

/** A vault in which another program has `paths` open, so that it can't be removed until `letGo`. */
function locked(...paths: string[]): { vault: MakeVault; letGo: () => void } {
	let held = true;
	return {
		vault: (disk, power, engine) => {
			const vault = steppedVault(disk, power, engine);
			const { remove } = vault;
			return Object.assign(vault, {
				async remove(at: string, trash: boolean) {
					if (held && paths.includes(at)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
					await remove.call(vault, at, trash);
				}
			});
		},
		letGo: () => (held = false)
	};
}

describe('another program has the file open', () => {
	const path = 'Pics/plan.png';

	test('as she chooses: she is told so, it goes once that lets go of it, and he keeps his', async () => {
		const lock = locked(path);
		const basia = startFrom(on.whole, on.pairing, lock.vault);
		await basia.ready;
		expect((await chooses(basia)).kept).toEqual([{ path, reason: 'locked' }]);
		expect([hers(basia), his()]).toEqual([[path], FILES]);
		lock.letGo();
		await settle(on, basia);
		expect([hers(basia), his()]).toEqual([[], FILES]);
		await end(basia);
	});

	test('so that it cannot even be looked at as she chooses: she is told so, it goes once that lets go of it, and he keeps his', async () => {
		let held = false;
		const basia = startFrom(on.whole, on.pairing, (disk, power, engine) => {
			const vault = steppedVault(disk, power, engine);
			return Object.assign(vault, {
				async stat(at: string) {
					if (held && at === path) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
					return disk.stat(at);
				}
			});
		});
		await basia.ready;
		held = true;
		const { removed, kept } = await chooses(basia);
		expect([removed.includes(path), kept, hers(basia)]).toEqual([false, [{ path, reason: 'locked' }], [path]]);
		held = false;
		await settle(on, basia);
		expect([hers(basia), his()]).toEqual([[], FILES]);
		await end(basia);
	});

	test('and an older Oxidian ended as it was removing it: sync starts all the same, and it goes later', async () => {
		const lock = locked(path);
		const basia = startFrom(await leftBehind(path), on.pairing, lock.vault);
		await basia.ready;
		on.arthur.fs.put('Notes/new.md', 'His new note.\n');
		await settle(on, basia);
		expect([hers(basia), his(), basia.fs.text('Notes/new.md')]).toEqual([[path], FILES, 'His new note.\n']);
		lock.letGo();
		await settle(on, basia);
		expect([hers(basia), his()]).toEqual([[], FILES]);
		await end(basia);
	});
});

test('the power goes, and with it what was written last: a file already taken away is not deleted for him', async () => {
	const path = 'Pics/plan.png';
	const left = await closedAt(on.whole, on.pairing, chooses, { what: `remove ${path}` });
	// The disk has the file's going, and not that its record went.
	for (const [key, value] of on.whole.data) if (!left.data.has(key) && (key === `tree:${path}` || value === path)) left.data.set(key, value);
	expect([left.files.has(path), left.data.has(`tree:${path}`)]).toEqual([false, true]);
	const basia = await again(left);
	expect([hers(basia), his()]).toEqual([[], FILES]);
	await end(basia);
});

/** Her device as an older Oxidian left it that ended while it removed `path`: off its list of files, and still on the disk. */
async function leftBehind(path: string, from = on.whole): Promise<DeviceState> {
	const left = await closedAt(from, on.pairing, chooses, { what: 'store device-modes' });
	const rec = left.data.get(`tree:${path}`) as { fileId: string };
	for (const [key, value] of [...left.data]) if (key === `tree:${path}` || value === path) left.data.delete(key);
	left.data.set('device-removing', [path]);
	expect([left.files.has(path), left.data.get('device-to-remove')]).toEqual([true, expect.arrayContaining([rec.fileId])]);
	return left;
}
/** What her device keeps beside the vault. */
const beside = (run: Pick<Run, 'fs'>) => Object.fromEntries([...run.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/')).map((p) => [p.slice('.oxidian/unsaved/'.length), run.fs.text(p)]));
/** Starts it, and says of what she is told that it's kept there. */
async function toldOf(state: DeviceState, run = startFrom(state, on.pairing)): Promise<{ basia: Run; told: string[] }> {
	const told: string[] = [];
	run.engine.on('kept-aside', ({ path, copy }) => told.push(`${path} in ${copy}`));
	await run.ready;
	await settle(on, run);
	await Bun.sleep(1200);
	await settle(on, run);
	return { basia: run, told };
}

for (const path of PATHS)
	describe(`an older Oxidian ended as it was removing ${path}`, () => {
		const { [path]: _, ...others } = FILES as Record<string, string>;

		test('and it ends again at any step of the next start: it goes, and he has what he had', async () => {
			const wrong: string[] = [];
			for await (const { run, at } of kill.killedAtEveryStep(await leftBehind(path), on.pairing)) {
				const basia = await again(kill.stateOf(run));
				if (hers(basia).length || Object.keys(beside(basia)).length || !Bun.deepEquals(his(), { ...FILES })) wrong.push(`${at}: hers ${hers(basia)}, beside ${JSON.stringify(beside(basia))}, his ${JSON.stringify(his())}`);
				await basia.engine.stop();
			}
			expect(wrong).toEqual([]);
			await on.world.stop();
		}, 90_000);

		test('changed by another program since: that is kept beside her vault, she is told, and he has what he had', async () => {
			const left = await leftBehind(path);
			saves(left, path);
			const { basia, told } = await toldOf(left);
			expect([hers(basia), beside(basia), told, his()]).toEqual([[], { [path]: SAVED[path] }, [`${path} in .oxidian/unsaved/${path}`], FILES]);
			await end(basia);
		});

		test('and another program saves it right before it goes: what was saved is kept beside her vault, and she is told', async () => {
			let isSaved = false;
			const run = startFrom(await leftBehind(path), on.pairing, (disk, power, engine) => {
				const vault = steppedVault(disk, power, engine);
				return Object.assign(vault, {
					async readText(at: string) {
						const text = await disk.readText(at);
						// (Nothing but the look at what it is reads it before that.)
						if (at === path && !isSaved) disk.files.set(path, { bytes: new TextEncoder().encode(SAVED[path]), mtime: Date.now() + 5_000 });
						isSaved ||= at === path;
						return text;
					}
				});
			});
			const { basia, told } = await toldOf(on.whole, run);
			expect([isSaved, hers(basia), beside(basia), told, his()]).toEqual([true, [], { [path]: SAVED[path] }, [`${path} in .oxidian/unsaved/${path}`], FILES]);
			await end(basia);
		});

		test('and he deleted it since: it stays deleted', async () => {
			const left = await leftBehind(path);
			on.arthur.fs.files.delete(path);
			on.arthur.engine.fileDeleted(path);
			await on.world.settle(3);
			await Bun.sleep(1200);
			await on.world.settle(3);
			const { basia } = await toldOf(left);
			// (What a picture was that nobody has any more is known nowhere: hers is kept, in case.)
			expect([hers(basia), beside(basia), his()]).toEqual([[], path === 'Pics/plan.png' ? { [path]: FILES[path] } : {}, others]);
			await end(basia);
		});

		test('and he moved it since: it is where he has it, and nowhere else', async () => {
			const left = await leftBehind(path);
			const to = path.replace('Pics/', 'Pics/Moved/');
			on.arthur.fs.files.set(to, on.arthur.fs.files.get(path)!);
			on.arthur.fs.files.delete(path);
			on.arthur.engine.fileRenamed(path, to);
			await on.world.settle(3);
			const { basia, told } = await toldOf(left);
			expect([hers(basia), told, his()]).toEqual([[], [], { ...others, [to]: FILES[path] }]);
			await end(basia);
		});

		for (const isOpen of [false, true])
			test(`and he deleted it since and moved another there, which she has too: hers moves along${isOpen ? ', once the program that has the old one open lets go of it' : ''}`, async () => {
				const left = await leftBehind(path);
				const { fs, engine } = on.arthur;
				fs.files.delete(path);
				engine.fileDeleted(path);
				await on.world.settle(3);
				await Bun.sleep(1200);
				await on.world.settle(3);
				const from = KEPT[path];
				fs.files.set(path, fs.files.get(from)!);
				fs.files.delete(from);
				engine.fileRenamed(from, path);
				await on.world.settle(3);
				const lock = locked(path);
				if (!isOpen) lock.letGo();
				const run = startFrom(left, on.pairing, lock.vault);
				await run.ready;
				await settle(on, run);
				// (What a picture was that he deleted is known nowhere: hers is kept, and that isn't refused here.)
				if (isOpen && path !== 'Pics/plan.png') expect([run.fs.text(path), run.fs.text(from)]).toEqual([FILES[path], OTHERS[from]]);
				lock.letGo();
				await settle(on, run);
				const now = { ...FILES, [path]: OTHERS[from] };
				expect([run.fs.text(path), run.fs.files.has(from), his()]).toEqual([OTHERS[from], false, now]);
				await end(run);
			}, 30_000);

		test('and he changed it since: he has his, and nobody a copy of the old one', async () => {
			const left = await leftBehind(path);
			on.arthur.fs.put(path, SAVED[path]);
			on.arthur.engine.fileChanged(path);
			await on.world.settle(3);
			const { basia } = await toldOf(left);
			expect([hers(basia), his()]).toEqual([[], { ...FILES, [path]: SAVED[path] }]);
			// (What a picture was before is known nowhere: hers is kept, in case.)
			expect(beside(basia)).toEqual(path === 'Pics/plan.png' ? { [path]: FILES[path] } : {});
			await end(basia);
		});

		test('and he changed it since, and another program has hers open at the next start: it goes once that lets go of it, and until then nobody gets a copy', async () => {
			const left = await leftBehind(path);
			on.arthur.fs.put(path, SAVED[path]);
			on.arthur.engine.fileChanged(path);
			await on.world.settle(3);
			const now = { ...FILES, [path]: SAVED[path] };
			const lock = locked(path);
			const run = startFrom(left, on.pairing, lock.vault);
			await run.ready;
			run.engine.fileChanged(path);
			await settle(on, run);
			// (What a picture was before is known nowhere: hers is kept, and that isn't refused here.)
			const isKnown = path !== 'Pics/plan.png';
			expect([hers(run), his()]).toEqual([isKnown ? [path] : [], now]);
			lock.letGo();
			await settle(on, run);
			expect([hers(run), beside(run), his()]).toEqual([[], isKnown ? {} : { [path]: FILES[path] }, now]);
			await end(run);
		});

		test('with no network at the next start, it waits, and nothing of it goes up once there is one', async () => {
			const left = await leftBehind(path);
			const run = startFrom(left, on.pairing);
			run.unplug();
			await Bun.sleep(1500);
			run.engine.fileChanged(path);
			await Bun.sleep(200);
			expect(hers(run)).toContain(path);
			run.plugIn();
			const { basia, told } = await toldOf(left, run);
			expect([hers(basia), told, his()]).toEqual([[], [], FILES]);
			await end(basia);
		});

		test('it was a stand-in: it goes, and nobody gets a copy', async () => {
			const first = startFrom(on.whole, on.pairing);
			await first.ready;
			await first.engine.setDeviceMode('Pics', 'demand');
			await first.engine.evictIdle(0);
			await settle(on, first);
			const freed = stateOf(first);
			await first.engine.stop();
			const left = await leftBehind(path, freed);
			expect(new TextDecoder().decode(left.files.get(path)!.bytes)).toBe('');
			const { basia, told } = await toldOf(left);
			expect([hers(basia), told, his()]).toEqual([[], [], FILES]);
			await end(basia);
		});

		test('and she wants the folder here again before that is settled: it comes down, and he has what he had', async () => {
			const left = await leftBehind(path);
			on.arthur.fs.put(path, SAVED[path]);
			on.arthur.engine.fileChanged(path);
			await on.world.settle(3);
			const run = startFrom(left, on.pairing);
			run.unplug();
			await run.engine.setDeviceMode('Pics', 'keep').catch(() => {});
			run.plugIn();
			const { basia } = await toldOf(left, run);
			const now = { ...FILES, [path]: SAVED[path] };
			expect([Object.fromEntries(hers(basia).map((p) => [p, basia.fs.text(p)])), his()]).toEqual([now, now]);
			await end(basia);
		});
	});

test('an older Oxidian ended as it was removing a large folder, and a program has some of it open for long: the server is asked about it once, or once by each pass while it does not answer', async () => {
	const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Pics/${i}.png`, `picture ${i}`]));
	await on.world.stop();
	on = await onDemand({ ...FILES, ...many });
	const open = Object.keys(many).slice(0, 3);
	const left = await closedAt(on.whole, on.pairing, chooses, { what: 'store device-modes' });
	for (const path of [...PATHS, ...Object.keys(many)]) {
		if (!open.includes(path)) left.files.delete(path);
		for (const [key, value] of [...left.data]) if (key === `tree:${path}` || value === path) left.data.delete(key);
	}
	left.data.set('device-removing', open);
	const lock = locked(...open);
	const run = startFrom(left, on.pairing, lock.vault);
	const { api } = run.engine;
	const { file, snapshot } = api;
	let asked = 0;
	let answers = false;
	const counts =
		<A extends unknown[], T>(ask: (...of: A) => Promise<T>) =>
		(...of: A) => {
			asked++;
			return answers ? ask(...of) : Promise.reject(new Error('The server fails.'));
		};
	Object.assign(api, { file: counts(file), snapshot: counts(snapshot) });
	/** How often it's asked in each of three passes. */
	const passes = async () => {
		const each: number[] = [];
		for (let i = 0; i < 3; i++) {
			const before = asked;
			await run.engine.syncNow();
			each.push(asked - before);
		}
		return each;
	};
	await run.ready;
	expect([await passes(), hers(run)]).toEqual([[1, 1, 1], [...open].sort()]);
	answers = true;
	expect([await passes(), hers(run)]).toEqual([[1, 0, 0], [...open].sort()]);
	lock.letGo();
	expect([await passes(), hers(run), beside(run), his()]).toEqual([[0, 0, 0], [], {}, { ...FILES, ...many }]);
	await end(run);
}, 30_000);

test('an older Oxidian ended as it was removing a file that it had put on its list again: it leaves, and deleted by hand it is not deleted for him', async () => {
	const path = 'Pics/plan.png';
	const left = await closedAt(on.whole, on.pairing, chooses, { what: 'store device-modes' });
	left.data.set('device-removing', [path]);
	left.data.set('device-to-remove', []);
	for (const p of PATHS) if (p !== path) left.files.delete(p);
	for (const p of PATHS) for (const [key, value] of [...left.data]) if (p !== path && (key === `tree:${p}` || value === p)) left.data.delete(key);
	const lock = locked(path);
	const basia = await again(left, lock.vault);
	expect([hers(basia), his()]).toEqual([[path], FILES]);
	basia.fs.files.delete(path);
	basia.engine.fileDeleted(path);
	await settle(on, basia);
	await Bun.sleep(3000);
	await settle(on, basia);
	expect([hers(basia), his()]).toEqual([[], FILES]);
	await end(basia);
}, 30_000);

test('an older Oxidian ended as it was removing a file, and the folder is a Git repository by now: the file stays there, as it is', async () => {
	const path = 'Pics/plan.png';
	const left = await leftBehind(path);
	left.files.set('Pics/.git/HEAD', { bytes: new TextEncoder().encode('ref: refs/heads/main\n'), mtime: Date.now() });
	const { basia, told } = await toldOf(left);
	expect([basia.fs.text(path), told, his()]).toEqual([FILES[path], [], FILES]);
	await end(basia);
});

describe('a Private file of hers that was being removed as Obsidian ended, and that another program changed since', () => {
	const words = 'plum for his birthday, a surprise, and he knows nothing of it\n';
	for (const [what, path, text, marks] of [
		['a note that says so itself', 'Pics/gift.md', `---\nprivate: true\n---\n${words}`, false],
		['a file marked so', 'Pics/gift.txt', words, true]
	] as const)
		for (const before of [false, true])
			test(`${what}${before ? ', left by an older Oxidian: it is kept on her device' : ': what was saved goes up'}, and he sees none of it`, async () => {
				const made = startFrom(on.whole, on.pairing);
				await made.ready;
				made.fs.put('Pics/none.txt', 'for all\n');
				if (marks) await made.engine.api.setPathSetting('folder', 'Pics', 'hidden');
				made.fs.put(path, text);
				await settle(on, made);
				if (marks) {
					await made.engine.api.setPathSetting('file', made.engine.fileIdOf(path)!, 'hidden');
					await made.engine.api.setPathSetting('folder', 'Pics', null);
					await settle(on, made);
				}
				await made.engine.stop();
				on.whole = { files: new Map(made.fs.files), data: structuredClone(made.store.data) };
				expect(his()).toEqual({ ...FILES, 'Pics/none.txt': 'for all\n' });

				const left = before ? await leftBehind(path) : await closedAt(on.whole, on.pairing, chooses, { what: 'store device-modes' });
				left.files.set(path, { bytes: new TextEncoder().encode(`${text}and more\n`), mtime: Date.now() + 5_000 });
				const { basia } = await toldOf(left);
				expect([hers(basia), beside(basia), his()]).toEqual([[], before ? { [path]: `${text}and more\n` } : {}, { ...FILES, 'Pics/none.txt': 'for all\n' }]);
				await basia.engine.setDeviceMode('Pics', 'keep');
				await settle(on, basia);
				expect(basia.fs.text(path)).toBe(before ? text : `${text}and more\n`);
				expect(JSON.stringify(his())).not.toContain('plum');
				await end(basia);
			}, 30_000);
});
