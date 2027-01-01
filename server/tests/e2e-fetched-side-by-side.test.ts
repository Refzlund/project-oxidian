import { afterEach, describe, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { MemoryStore } from '@oxidian/sync-client';
import { add, deviceOf, Disk, filesOn, laptopWith, machineOf, Net, some, undated, waiting } from './fetching';
import { offline, online, randomBytes, until, type JoinOptions, type TestDevice, type World } from './harness';

/*
	A folder that a device keeps from now on comes down from the server's list, several files at once. What it ends with is what one after
	the other would have ended with, whatever is there already, fails, or is cut off in between.
*/
let last: { world: World };
afterEach(() => last.world.stop());

describe('a folder asked for', () => {
	test('comes down several files at once, a file that is listed twice once', async () => {
		const files = some('Work', 24);
		const { laptop } = (last = await laptopWith(files));
		const [net, fs] = [new Net(), new Disk()];
		net.list = (all) => all.flatMap((f) => (/00[45]/.test(f.path) ? [f, f] : [f]));
		const agent = await machineOf(laptop, net, { fs });
		expect((await add(agent, 'Work')).sort()).toEqual(Object.keys(files).sort());
		expect(net.most).toBe(4);
		expect(fs.met).toEqual([]);
		expect(net.asked.length).toBe(24);
		expect(filesOn(agent)).toEqual(files);
		expect(waiting(agent)).toEqual([]);
	});

	test('two files whose names this disk can’t tell apart are never written at once', async () => {
		const ends = [];
		for (const transfers of [1, 4]) {
			const { laptop } = (last = await laptopWith(some('Work', 12), true));
			const [net, fs] = [new Net(), new Disk(undefined, true)];
			// (The server has no two such names. A list from a moment when one of them was being renamed may.)
			net.list = (all) => all.map((f) => (f.path === 'Work/006.txt' ? { ...f, path: 'Work/004.TXT' } : f)).sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
			const agent = await machineOf(laptop, net, { fs, transfers });
			await add(agent, 'Work');
			expect(fs.met).toEqual([]);
			ends.push({ texts: Object.values(filesOn(agent)).sort(), waiting: waiting(agent) });
			await last.world.stop();
		}
		expect(ends[1]).toEqual(ends[0]);
	});

	test('cut off halfway: hardly anything more is asked for, and the next pass fetches just the rest', async () => {
		const files = { ...some('Work/a', 45), ...some('Work/b', 15) };
		const { laptop } = (last = await laptopWith(files));
		const net = new Net();
		const agent = await machineOf(laptop, net);
		// (Only once the first twenty are through, however long that takes: one that ends well begins the count of failures anew.)
		net.instead = async (_, nth) => {
			if (nth <= 20) return;
			await until(() => agent.engine.progress.pull!.done >= 20, 10_000);
			net.always = () => {
				throw new Error('no route to host');
			};
			throw new Error('no route to host');
		};
		const came = await add(agent, 'Work/a', 'Work/b');
		expect(came.length).toBe(20);
		expect(Object.keys(filesOn(agent)).length).toBe(20);
		// It stops at the eighth failure in a row, with three other files on their way at most, as four go at once.
		expect(net.asked.length).toBeGreaterThanOrEqual(20 + 8);
		expect(net.asked.length).toBeLessThanOrEqual(20 + 8 + 3);
		// (Also the folder that nothing was asked for of.)
		expect(waiting(agent)).toEqual(['Work/a', 'Work/b']);
		// Nothing that is still to come is taken for deleted, nor for a failure of its own.
		expect(agent.engine.progress.incomplete.failed).toBe(0);

		net.instead = net.always = () => {};
		net.asked.length = 0;
		await agent.engine.syncNow();
		expect(net.asked.length).toBe(40);
		expect(filesOn(agent)).toEqual(files);
		expect(waiting(agent)).toEqual([]);
		await last.world.settle(2);
		expect(filesOn(laptop)).toEqual(files);
	});

	for (const [what, fails] of [
		['the server fails over', () => new Response('', { status: 500 })],
		[
			'never get through',
			() => {
				throw new Error('connection reset');
			}
		]
	] as const)
		test(`many files in a row that ${what}: each pass brings all others, wherever those stand in the list`, async () => {
			const files = some('Work', 60);
			const { laptop } = (last = await laptopWith(files));
			const net = new Net();
			const agent = await machineOf(laptop, net);
			const failing = new Set<string>();
			net.instead = (asked) => {
				if (failing.size < 20) failing.add(asked);
				if (failing.has(asked)) return fails();
			};
			// The question whether the server is in reach. (One that doesn't know it, or refuses it, is.)
			let questions = 0;
			net.always = (url) => {
				if (url.endsWith('/device') && ++questions % 2) return Response.json({ error: 'not-found' }, { status: 404 });
			};
			const came = await add(agent, 'Work');
			// (One for each eight in a row, and none for those that fail while it's on its way.)
			expect(questions).toBe(2);
			expect([came.length, Object.keys(filesOn(agent)).length, net.asked.length]).toEqual([40, 40, 60]);
			// As with each that fails for a reason which isn't its own: it doesn't count as failed, and stays asked for.
			await agent.engine.idle();
			expect([agent.engine.progress.incomplete.failed, waiting(agent)]).toEqual([0, ['Work']]);
			net.asked.length = 0;
			await agent.engine.syncNow();
			expect(net.asked.sort()).toEqual([...failing].sort());
			net.instead = () => {};
			await agent.engine.syncNow();
			expect([filesOn(agent), waiting(agent)]).toEqual([files, []]);
		});

	test('a server that fails over whatever it’s asked is left alone after a few', async () => {
		const { laptop } = (last = await laptopWith(some('Work', 60)));
		const net = new Net();
		const agent = await machineOf(laptop, net);
		net.instead = () => {
			net.always = () => new Response('', { status: 503 });
			return new Response('', { status: 503 });
		};
		expect(await add(agent, 'Work')).toEqual([]);
		expect(net.asked.length).toBeLessThanOrEqual(8 + 3);
		expect(waiting(agent)).toEqual(['Work']);
	});

	test('over the server’s request limit it asks for nothing more, and comes down once that is over', async () => {
		const files = some('Work', 40);
		const { laptop } = (last = await laptopWith(files));
		const net = new Net();
		const agent = await machineOf(laptop, net);
		net.instead = (_, nth) => (nth > 10 ? Response.json({ error: 'rate-limited' }, { status: 429 }) : undefined);
		expect((await add(agent, 'Work')).length).toBe(10);
		// (The one that was refused, and those under way with it.)
		expect(net.asked.length).toBeLessThanOrEqual(10 + 4);
		expect(waiting(agent)).toEqual(['Work']);
		net.instead = () => {};
		await agent.engine.syncNow();
		expect(filesOn(agent)).toEqual(files);
	});

	test('files that the disk refuses, or the server fails over, here and there keep no other from coming', async () => {
		const files = some('Work', 100);
		const { laptop } = (last = await laptopWith(files));
		const [net, fs] = [new Net(), new Disk()];
		const agent = await machineOf(laptop, net, { fs });
		fs.refuses = 'Work/002.txt';
		const failing = (await laptop.engine.api.snapshot()).files.filter((f) => /Work\/..3\.md/.test(f.path));
		net.instead = (asked) => (failing.some((f) => asked === `notes/${f.fileId}`) ? new Response('', { status: 500 }) : undefined);
		const others = Object.fromEntries(Object.entries(files).filter(([path]) => path !== fs.refuses && !failing.some((f) => f.path === path)));
		expect(failing.length).toBe(10);
		expect((await add(agent, 'Work')).sort()).toEqual(Object.keys(others).sort());
		expect(filesOn(agent)).toEqual(others);
		expect(agent.engine.progress.incomplete.sample).toEqual([{ path: 'Work/002.txt', message: 'locked by another program' }]);

		fs.refuses = null;
		net.instead = () => {};
		await agent.engine.syncNow();
		expect(filesOn(agent)).toEqual(files);
	});

	test('large files hold no more bytes under way at once than they may, all of them together', async () => {
		const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Work/${i}.png`, randomBytes(10_000, i + 1)]));
		const { laptop } = (last = await laptopWith(files));
		const net = new Net();
		net.ms = () => 20;
		const agent = await machineOf(laptop, net, { transferBytes: 25_000 });
		expect((await add(agent, 'Work')).length).toBe(12);
		expect(net.most).toBe(2);
	});

	test('sync stopped in between begins no further file, and the next start fetches the rest', async () => {
		const files = some('Work', 60);
		const { laptop } = (last = await laptopWith(files));
		const net = new Net();
		const agent = await machineOf(laptop, net);
		net.ms = () => 20;
		const added = add(agent, 'Work');
		while (net.asked.length < 12) await Bun.sleep(5);
		await offline(agent);
		await added;
		expect(net.asked.length).toBeLessThan(24);
		expect(waiting(agent)).toEqual(['Work']);
		net.ms = () => 0;
		await online(agent);
		await agent.engine.syncNow();
		expect(filesOn(agent)).toEqual(files);
		expect(waiting(agent)).toEqual([]);
	});

	test('its own store failing for one file is said, and all of it is asked for again', async () => {
		const files = some('Work', 20);
		const { laptop } = (last = await laptopWith(files));
		const store = new (class extends MemoryStore {
			isFull = false;
			override async set(key: string, value: unknown): Promise<void> {
				if (this.isFull && (key === 'tree:Work/006.txt' || key === 'retry-remote')) throw new Error('the disk is full');
				return super.set(key, value);
			}
		})();
		const net = new Net();
		const agent = await machineOf(laptop, net, { store });
		store.isFull = true;
		await expect(add(agent, 'Work')).rejects.toThrow('the disk is full');
		// (The seventh, those before it, and what was under way with it.)
		expect(net.asked.length).toBeLessThanOrEqual(7 + 4);
		expect(waiting(agent)).toEqual(['Work']);
		store.isFull = false;
		await agent.engine.syncNow();
		expect(filesOn(agent)).toEqual(files);
	});
});

describe('the server’s list tells of what the log hasn’t told this device yet', () => {
	/** Moved in the vault, and sent. */
	const moves = async (d: TestDevice, from: string, to: string) => {
		await d.fs.rename(from, to);
		d.engine.fileRenamed(from, to);
		await d.engine.syncNow();
	};

	for (const [goes, folder] of [
		['to a folder that is kept', 'Else'],
		['to a folder that isn’t', 'Out']
	])
		for (const [place, other] of [
			['at its place', 'e'],
			['at its place in other letters, on a disk that takes them for one name', 'E']
		])
			test(`others moved a file that is here ${goes}, and put another ${place}: nothing is written over the first, and both are where the vault has them`, async () => {
				const theirs = Object.fromEntries(['txt', 'md'].map((ext) => [`Work/Else/e.${ext}`, `the first ${ext}\n`]));
				const { laptop, world } = (last = await laptopWith({ ...some('Work/In', 5), ...theirs, 'Work/Out/o.txt': 'o\n' }, true));
				const d = await deviceOf(laptop, new Net(), { fs: new Disk(undefined, true) });
				await add(d, 'Work/Else');
				for (const ext of ['txt', 'md']) await moves(laptop, `Work/Else/e.${ext}`, `Work/In/e.${ext}`);
				await world.settle(1);
				const { api } = d.engine;
				const { changes } = api;
				api.changes = () => Promise.reject(new SyncError('network'));
				for (const ext of ['txt', 'md']) {
					await moves(laptop, `Work/In/e.${ext}`, `Work/${folder}/e.${ext}`);
					laptop.fs.put(`Work/In/${other}.${ext}`, `another ${ext}\n`);
					laptop.engine.fileChanged(`Work/In/${other}.${ext}`);
					await laptop.engine.syncNow();
				}
				expect((await add(d, 'Work/In')).sort()).toEqual(Object.keys(some('Work/In', 5)).sort());
				expect(filesOn(d)).toEqual({ ...some('Work/In', 5), 'Work/In/e.txt': 'the first txt\n', 'Work/In/e.md': 'the first md\n' });
				expect(waiting(d)).toEqual(['Work/In']);

				api.changes = changes;
				await d.engine.syncNow();
				await world.settle(2);
				const all = { ...some('Work/In', 5), [`Work/${folder}/e.txt`]: 'the first txt\n', [`Work/${folder}/e.md`]: 'the first md\n', [`Work/In/${other}.txt`]: 'another txt\n', [`Work/In/${other}.md`]: 'another md\n' };
				expect(filesOn(d)).toEqual(all);
				expect(filesOn(laptop)).toEqual({ ...all, 'Work/Out/o.txt': 'o\n' });
				expect(waiting(d)).toEqual([]);
			});
});

describe('a file stayed here as others moved it to where nothing syncs', () => {
	for (const person of [false, true])
		test(`${person ? 'a person’s device' : 'an agent’s machine'}, which knows that by the log: another one at its place comes with the folder`, async () => {
			const { laptop, world } = (last = await laptopWith({ ...some('Work/In', 5), 'Work/Else/e.md': 'the first\n' }));
			const d = await (person ? deviceOf : machineOf)(laptop, new Net(), { agent: { exclusions: ['Work/Shut'] } } as JoinOptions);
			await add(d, 'Work/Else');
			const moves = async (from: string, to: string) => {
				await laptop.fs.rename(from, to);
				laptop.engine.fileRenamed(from, to);
				await laptop.engine.syncNow();
				await d.engine.syncNow();
			};
			await moves('Work/Else/e.md', 'Work/In/e.md');
			await moves('Work/In/e.md', 'Work/Shut/e.md');
			laptop.fs.put('Work/In/e.md', 'another\n');
			laptop.engine.fileChanged('Work/In/e.md');
			await world.settle(2);
			expect(filesOn(d)).toEqual({ 'Work/In/e.md': 'the first\n' });
			await add(d, 'Work/In');
			// (The one that stayed makes way.)
			expect(undated(filesOn(d))).toEqual({ ...some('Work/In', 5), 'Work/In/e.md': 'another\n', [`Work/In/e (conflict ${person ? 'Ada' : 'Claude'}).md`]: 'the first\n' });
			expect(waiting(d)).toEqual([]);
		});
});

describe('the same as one after the other', () => {
	/** Numbers by chance that are the same each time. */
	function chance(seed: number): (below: number) => number {
		return (below) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return Math.floor((seed / 0x7fffffff) * below);
		};
	}

	/** What a device ends with, and says, that fetched a vault of many kinds of files into a folder that holds some already. */
	async function endOf(seed: number, transfers: number, person: boolean, together = false) {
		const pick = chance(seed);
		const [files, here]: Record<string, string | Uint8Array>[] = [{}, {}];
		for (let i = 0; i < 230; i++) {
			const folder = ['Work', 'Work/a', 'Work/a/deep', 'Work/B', 'Work/repo', 'Work/not here', 'Work/not here/but this'][pick(7)];
			const path = `${folder}/${i}.${['md', 'txt', 'png', 'canvas'][pick(4)]}`;
			const text = path.endsWith('.canvas') ? `{"nodes":[],"edges":[],"n":${i}}` : `${path}\n${'words '.repeat(pick(60))}\n`;
			files[path] = path.endsWith('.png') ? randomBytes(1 + pick(90_000), i + 1) : text;
			// Here already: the same, or something else of that name.
			if (pick(6) === 0) here[path] = pick(2) ? files[path] : `${text}\nwritten here\n`;
		}
		// Two files with one content share their pieces.
		files['Work/a/twin.png'] = files['Work/twin.png'] = randomBytes(70_000, 7);

		const { laptop } = (last = await laptopWith(files, true));
		const [net, fs] = [new Net(together), new Disk(undefined, true)];
		net.ms = () => Math.random() * 6;
		const without = ['Work/not here'];
		const d = await (person ? deviceOf : machineOf)(laptop, net, { fs, transfers });
		fs.put('Work/repo/.git/HEAD', 'ref: refs/heads/main\n');
		for (const [path, content] of Object.entries(here)) fs.put(path, content);
		await d.engine.setDeviceMode('Work/not here/but this', 'keep');
		net.asked.length = 0;
		const { downloaded } = await d.engine.setDeviceMode('Work', 'keep', without);
		const at = { downloaded, most: net.most, met: fs.met, asked: net.asked.length };
		await last.world.settle(2);
		const records = Object.fromEntries([...d.store.data].filter(([key]) => key.startsWith('tree:')).map(([key, value]) => [key, (({ kind, hash, size }) => ({ kind, hash, size }))(value as { kind: string; hash: string; size: number })]));
		const conflicts = d.events.filter((e) => e.type === 'conflict').map((e) => (e.value as { path: string }).path).sort();
		const end = { files: undated(filesOn(d)), vault: undated(filesOn(laptop)), records: undated(records), conflicts, waiting: waiting(d), failed: d.engine.progress.incomplete.failed };
		await last.world.stop();
		return { ...at, end };
	}

	for (const person of [false, true])
		for (const seed of [1, 2])
			test(`${person ? 'a person’s device' : 'an agent’s machine'}, mix ${seed}`, async () => {
				const one = await endOf(seed, 1, person);
				const many = await endOf(seed, 8, person);
				expect(many.end).toEqual(one.end);
				expect(many.downloaded).toEqual(one.downloaded);
				expect(many.asked).toBe(one.asked);
				expect(one.most).toBe(1);
				// How many are under way at the same moment goes by chance here. Never more than it may, and not one after the other.
				expect(many.most).toBeGreaterThan(1);
				expect(many.most).toBeLessThanOrEqual(8);
				expect(many.met).toEqual([]);
				// And with a server that gives many files with one request.
				const together = await endOf(seed, 8, person, true);
				expect(together.end).toEqual(one.end);
				expect(together.downloaded).toEqual(one.downloaded);
				expect(together.asked).toBeLessThan(one.asked / 3);
				expect(together.met).toEqual([]);
				expect(Object.keys(one.end.files).length).toBeGreaterThan(150);
				expect(one.end.conflicts.length).toBeGreaterThan(3);
			}, 120_000);
});
