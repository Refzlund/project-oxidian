import { afterEach, beforeEach, expect, test } from 'bun:test';
import { OLD, PART, SyncEngine, type Ports, type SocketLike, type SyncProgress } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/**
 * Many files are missing on a person's device, and they're asked whether to delete them for everyone. The question stays until it's
 * answered or the files are back, whatever comes meanwhile.
 */
let world: World;
let pc: TestDevice;
let laptop: TestDevice;
const old = Array.from({ length: 40 }, (_, i) => `Big/${i}.${i % 2 ? 'md' : 'csv'}`);

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC');
	await online(pc);
	for (const path of old) pc.fs.put(path, 'old');
	for (let i = 0; i < 20; i++) pc.fs.put(`Kept/${i}.md`, 'k');
	await world.settle();
});
afterEach(() => world.stop());

const has = (d: TestDevice, paths: string[]) => paths.filter((path) => d.fs.files.has(path)).length;
const lose = (paths: string[], d = pc) => paths.forEach((path) => d.fs.files.delete(path));

/** Obsidian is closed on the PC and opened again: a new engine, over the same store and disk. */
async function closed(meanwhile: () => unknown, settings: Partial<Ports> = {}): Promise<void> {
	if (pc.online) await offline(pc);
	await meanwhile();
	pc.engine = new SyncEngine({ ...(pc.engine as unknown as { ports: Ports }).ports, ...settings });
	await online(pc);
	await world.settle();
}

async function asked(still = old): Promise<void> {
	for (let i = 0; i < 2; i++) {
		await pc.engine.syncNow();
		await world.settle();
		expect([i, pc.engine.progress.state, has(laptop, still)]).toEqual([i, 'paused', still.length]);
	}
}

test('new files from elsewhere and by hand, and a restart: still asked, and nothing goes before the yes', async () => {
	await closed(() => lose(old));
	await asked();
	const added = Array.from({ length: 100 }, (_, i) => `${i % 2 ? 'Big' : 'New'}/more ${i}.md`);
	for (const [i, path] of added.entries()) (i < 60 ? laptop : pc).fs.put(path, 'more');
	await world.settle();
	await asked();
	await closed(() => {});
	await asked();
	for (const d of [pc, laptop]) expect(has(d, added)).toBe(100);

	pc.engine.confirmDeletes();
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, old), has(pc, old), has(laptop, added)]).toEqual(['idle', 0, 0, 100]);
}, 30_000);

test('what others wrote into missing files, before he was asked and after, deletes none of them: those come back', async () => {
	const before = old.slice(0, 6);
	const after = old.slice(6, 12);
	await closed(async () => {
		lose(old);
		for (const path of before) laptop.fs.put(path, 'old, and newer');
		await laptop.engine.syncNow();
	});
	await asked();
	for (const path of after) laptop.fs.put(path, 'old, and newer');
	await world.settle();
	await asked();
	pc.engine.confirmDeletes();
	await world.settle();
	for (const d of [pc, laptop]) {
		for (const path of [...before, ...after]) expect([path, d.fs.text(path)]).toEqual([path, 'old, and newer']);
		expect(has(d, old)).toBe(12);
	}
}, 30_000);

test('one note missing here, with nothing told of it: it goes, but for one that somebody else wrote into meanwhile', async () => {
	const [quiet, theirs] = ['Kept/1.md', 'Kept/2.md'];
	for (const how of ['open', 'closed'] as const) {
		const gone = async () => {
			lose([quiet, theirs]);
			laptop.fs.put(theirs, `k, and newer (${how})`);
			await laptop.engine.syncNow();
		};
		if (how === 'open') await gone();
		else await closed(gone);
		for (let i = 0; i < 2; i++) await world.settle();
		for (const d of [pc, laptop]) expect([how, d.fs.files.has(quiet), d.fs.text(theirs)]).toEqual([how, false, `k, and newer (${how})`]);
		pc.fs.put(quiet, 'k');
		await world.settle();
	}
}, 30_000);

for (const ext of ['md', 'csv'])
	for (const times of [1, 2, 3])
		test(`somebody else wrote into a missing file, and the disk refuses to write it ${times}x (.${ext}): it comes, and isn't deleted`, async () => {
			const path = `Kept/x.${ext}`;
			pc.fs.put(path, 'k');
			await world.settle();
			let refused = 0;
			const refuse = <A extends [string, ...unknown[]], R>(write: (...args: A) => Promise<R>) => (...args: A): Promise<R> =>
				args[0].startsWith('Kept/x') && refused < times ? (refused++, Promise.reject(new Error('EBUSY'))) : write(...args);
			const { fs } = pc;
			fs.write = refuse(fs.write.bind(fs)) as typeof fs.write;
			fs.writeText = refuse(fs.writeText.bind(fs)) as typeof fs.writeText;
			fs.rename = refuse(fs.rename.bind(fs)) as typeof fs.rename;
			await closed(async () => {
				lose([path]);
				laptop.fs.put(path, 'k, and newer');
				await laptop.engine.syncNow();
			});
			for (let i = 0; i < 4; i++) {
				await pc.engine.syncNow();
				await world.settle();
				expect([i, laptop.fs.text(path)]).toEqual([i, 'k, and newer']);
			}
			expect([refused, pc.fs.text(path)]).toEqual([times, 'k, and newer']);
		}, 30_000);

test('the files are back: no question any more, and one of them deleted after that goes like any other', async () => {
	await closed(() => lose(old));
	await asked();
	for (const path of old) pc.fs.put(path, 'old');
	// (Told of by Obsidian, and deleted on purpose before anything looked at the whole vault.)
	pc.engine.fileChanged(old[0]);
	await pc.engine.idle();
	await pc.fs.remove(old[0], false);
	pc.engine.fileDeleted(old[0]);
	await pc.engine.idle();
	await laptop.engine.syncNow();
	expect(has(laptop, old)).toBe(39);
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, old), has(pc, old)]).toEqual(['idle', 39, 39]);
}, 30_000);

test('a yes is for the files he was asked about: many that went missing since are asked about anew, a few go along', async () => {
	const more = Array.from({ length: 60 }, (_, i) => `Drive/${i}.csv`);
	for (const path of more) pc.fs.put(path, 'x');
	await world.settle();
	await closed(() => lose([...old, ...more.slice(0, 25)]));
	await asked([...old, ...more.slice(0, 25)]);
	lose(['Kept/0.md']);
	pc.engine.confirmDeletes();
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, [...old, ...more]), has(laptop, ['Kept/0.md'])]).toEqual(['idle', 35, 0]);

	await closed(() => lose(more.slice(25, 58)));
	await asked(more.slice(25, 58));
	for (let i = 0; i < 60; i++) pc.fs.put(`Other/${i}.csv`, 'y');
	await world.settle();
	lose(Array.from({ length: 60 }, (_, i) => `Other/${i}.csv`));
	pc.engine.confirmDeletes();
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, more), has(laptop, Array.from({ length: 60 }, (_, i) => `Other/${i}.csv`))]).toEqual(['paused', 2, 60]);
	await asked(Array.from({ length: 60 }, (_, i) => `Other/${i}.csv`));
}, 30_000);

test('the folder is excluded while he is asked, and taken in again later: he is still asked', async () => {
	await closed(() => lose(old));
	await asked();
	await closed(() => {}, { exclusions: ['Big'] });
	for (let i = 0; i < 60; i++) laptop.fs.put(`New/${i}.md`, 'more');
	await world.settle();
	expect(has(laptop, old)).toBe(40);
	// (What is missing elsewhere isn't held up by files that sync leaves alone.)
	lose(['Kept/0.md']);
	await world.settle();
	expect(has(laptop, ['Kept/0.md'])).toBe(0);
	await closed(() => {}, { exclusions: [] });
	await asked();
}, 30_000);

test('a yes that was cut short: the rest is asked about again, and not deleted by itself', async () => {
	const { ports } = pc.engine as unknown as { ports: Ports };
	let cut = false;
	let deletes = 0;
	const fetch: Ports['fetch'] = (url, init) => {
		if (cut && String(init?.body).includes('"op":"delete"') && ++deletes > 10) return Promise.reject(new TypeError('no network'));
		return ports.fetch(url, init);
	};
	await closed(() => lose(old), { fetch });
	await asked();
	cut = true;
	pc.engine.confirmDeletes();
	await pc.engine.idle();
	await laptop.engine.syncNow();
	cut = false;
	const left = has(laptop, old);
	expect([left > 20, left < 40]).toEqual([true, true]);
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, old)]).toEqual(['paused', left]);
	pc.engine.confirmDeletes();
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, old)]).toEqual(['idle', 0]);
}, 30_000);

const readOnly = { id: '', filter: 'file.inFolder("Big")', who: 'everyone' as const, level: 'read' as const };

/** Basia, with files of her own beside those of `Big`, and her Obsidian closed and opened again with some of them missing. */
async function withBasia(own: number): Promise<{ basia: TestDevice; hers: string[]; again: (missing: string[], meanwhile?: () => Promise<unknown>) => Promise<void> }> {
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const hers = Array.from({ length: own }, (_, i) => `Hers/${i}.md`);
	for (const path of hers) basia.fs.put(path, 'hers');
	await world.settle();
	expect(has(basia, old)).toBe(40);
	const again = async (missing: string[], meanwhile?: () => Promise<unknown>) => {
		await offline(basia);
		await meanwhile?.();
		lose(missing, basia);
		basia.engine = new SyncEngine({ ...(basia.engine as unknown as { ports: Ports }).ports });
		await online(basia);
		await world.settle();
	};
	return { basia, hers, again };
}

test('files a person may only read: asked about like all others, and after a yes the vault keeps them and no question is left', async () => {
	await laptop.engine.api.setRules([readOnly]);
	const { basia, hers, again } = await withBasia(30);
	// (Her own alone are no large part of what she has.)
	await again([...old, ...hers.slice(0, 25)]);
	expect([basia.engine.progress.state, has(laptop, old), has(laptop, hers)]).toEqual(['paused', 40, 30]);
	basia.engine.confirmDeletes();
	await world.settle();
	expect([basia.engine.progress.state === 'paused', has(laptop, old), has(laptop, hers)]).toEqual([false, 40, 5]);
	// What she deletes from now on goes as ever, and a large part of what is left is asked about.
	const more = Array.from({ length: 60 }, (_, i) => `More/${i}.csv`);
	for (const path of more) basia.fs.put(path, 'x');
	await world.settle();
	lose(['Hers/29.md'], basia);
	await world.settle();
	expect(has(laptop, ['Hers/29.md'])).toBe(0);
	lose(more, basia);
	await world.settle();
	expect([basia.engine.progress.state, has(laptop, more)]).toEqual(['paused', 60]);
}, 30_000);

test('files a person could only read, and may edit by now though her device has not heard: she is asked', async () => {
	await laptop.engine.api.setRules([readOnly]);
	const { basia, again } = await withBasia(5);
	await again(old, async () => {
		await laptop.engine.api.setRules([]);
		world.server.advance(31_000);
	});
	expect([basia.engine.progress.state, has(laptop, old)]).toEqual(['paused', 40]);
	basia.engine.confirmDeletes();
	await world.settle();
	expect(has(laptop, old)).toBe(0);
}, 30_000);

test('the whole folder is emptied while a note is open, which closes then: nothing is deleted, and all of it comes down again', async () => {
	const live = (await pc.engine.openNote('Kept/1.md'))!;
	live.text.insert(live.text.length, ' and more');
	lose([...pc.fs.files.keys()]);
	live.close();
	await world.settle();
	for (const d of [pc, laptop]) {
		expect([has(d, old), has(d, Array.from({ length: 20 }, (_, i) => `Kept/${i}.md`))]).toEqual([40, 20]);
		expect(d.fs.text('Kept/1.md')).toBe('k and more');
	}
}, 30_000);

test('a vault of three notes, all of them open, and all their files gone at once: they come down again', async () => {
	const small = new World();
	try {
		const one = await small.setup('Arthur');
		await online(one);
		const two = await small.join(await one.engine.api.invite('device'), 'Arthur', 'PC');
		await online(two);
		const notes = ['A.md', 'B.md', 'C.md'];
		for (const path of notes) one.fs.put(path, 'text');
		await small.settle();
		const open = await Promise.all(notes.map((path) => two.engine.openNote(path)));
		lose([...two.fs.files.keys()], two);
		for (const live of open) live!.close();
		await small.settle();
		for (const d of [one, two]) expect(has(d, notes)).toBe(3);
	} finally {
		await small.stop();
	}
}, 30_000);

for (const forgotten of [1, 50, 59])
	test(`Obsidian ends as an emptied folder is fetched again, with ${forgotten} of 60 files forgotten: all of them come at the next start`, async () => {
		const { store } = (pc.engine as unknown as { ports: Ports & { store: { data: Map<string, unknown> } } }).ports;
		const remove = store.delete.bind(store);
		const synced = () => [...pc.fs.files.keys()].filter((path) => /^(Big|Kept)\//.test(path));
		let ended: Map<string, unknown> | null = null;
		const all = () => (pc.engine as unknown as { tree: { size: number } }).tree.size;
		await closed(() => {
			lose(synced());
			store.delete = async (key) => {
				await remove(key);
				if (!ended && all() === 60 - forgotten) ended = structuredClone(store.data);
			};
		});
		expect(ended).not.toBeNull();
		await closed(() => {
			store.delete = remove;
			store.data.clear();
			for (const [key, value] of ended!) store.data.set(key, value);
			lose(synced());
		});
		for (const d of [pc, laptop]) expect([has(d, old), [...d.fs.files.keys()].filter((path) => path.startsWith('Kept/')).length]).toEqual([40, 20]);
	}, 30_000);

/** A network over which everything goes but, while `cut`, what was written in notes. */
function editsStay(): { cut: boolean; ports: Partial<Ports> } {
	const net = { cut: false, ports: {} as Partial<Ports> };
	net.ports.fetch = ((url: string, init?: RequestInit) => (net.cut && init?.method === 'POST' && /\/notes\/(?!heads|texts)/.test(url) ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	net.ports.socket = () => {
		const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
		setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
		return s;
	};
	return net;
}

for (const how of ['at once', 'once the disk lets it be written'] as const)
	test(`the whole folder is emptied while an edit of a note hasn’t left yet: that note comes back with it, ${how}`, async () => {
		const net = editsStay();
		await closed(() => {}, net.ports);
		net.cut = true;
		pc.fs.put('Kept/1.md', 'k, and more');
		await pc.engine.syncNow();
		expect(laptop.fs.text('Kept/1.md')).toBe('k');
		const { writeText } = pc.fs;
		if (how !== 'at once') pc.fs.writeText = (path, text) => (path === 'Kept/1.md' ? Promise.reject(new Error('EACCES')) : writeText.call(pc.fs, path, text));
		await closed(() => lose([...pc.fs.files.keys()].filter((path) => /^(Big|Kept)\//.test(path))));
		// The edit is still here alone, and in the file again as soon as that can be.
		expect(pc.fs.text('Kept/1.md')).toBe(how === 'at once' ? 'k, and more' : undefined);
		// The network is back first: with its file still missing, the note is no delete, at the next start either.
		net.cut = false;
		for (let i = 0; i < 2; i++) await closed(() => {});
		expect([has(pc, old), has(laptop, old), laptop.fs.text('Kept/1.md')]).toEqual([40, 40, 'k, and more']);
		pc.fs.writeText = writeText;
		await closed(() => {});
		for (const d of [pc, laptop]) expect([d.fs.text('Kept/1.md'), [...d.fs.files.keys()].filter((path) => path.startsWith('Kept/')).length]).toEqual(['k, and more', 20]);
	}, 30_000);

for (const event of ['before the next start', 'at the next start'] as const)
	test(`the whole folder is emptied while an open note has an edit that hasn’t left yet, and Obsidian tells of that file only later, ${event}: it's no delete, and comes back with the edit`, async () => {
		const net = editsStay();
		await closed(() => {}, net.ports);
		const live = (await pc.engine.openNote('Kept/1.md'))!;
		net.cut = true;
		live.text.insert(live.text.length, ', and more');
		lose([...pc.fs.files.keys()].filter((path) => /^(Big|Kept)\//.test(path)));
		await pc.engine.syncNow();
		expect([has(pc, old), pc.fs.files.has('Kept/1.md')]).toEqual([40, false]);
		if (event === 'before the next start') {
			pc.engine.fileDeleted('Kept/1.md');
			await pc.engine.idle();
		} else {
			await offline(pc);
			pc.engine = new SyncEngine((pc.engine as unknown as { ports: Ports }).ports);
			const on = online(pc);
			pc.engine.fileDeleted('Kept/1.md');
			await on;
		}
		await world.settle();
		expect(laptop.fs.text('Kept/1.md')).toBe('k');
		live.close();
		net.cut = false;
		for (let i = 0; i < 2; i++) await closed(() => {});
		for (const d of [pc, laptop]) expect(d.fs.text('Kept/1.md')).toBe('k, and more');
	}, 30_000);

test('a small vault is emptied twice while an open note has an edit that hasn’t left yet: nothing is deleted, and all of it comes down again', async () => {
	const small = new World();
	try {
		const one = await small.setup('Arthur');
		await online(one);
		const two = await small.join(await one.engine.api.invite('device'), 'Arthur', 'PC');
		const net = editsStay();
		two.engine = new SyncEngine({ ...(two.engine as unknown as { ports: Ports }).ports, ...net.ports });
		await online(two);
		const notes = Array.from({ length: 6 }, (_, i) => `Notes/${i}.md`);
		for (const path of notes) one.fs.put(path, 'k');
		await small.settle();
		const live = (await two.engine.openNote(notes[0]))!;
		net.cut = true;
		live.text.insert(1, ', and more');
		for (let i = 0; i < 2; i++) {
			lose(notes, two);
			for (let j = 0; j < 2; j++) await two.engine.syncNow();
			expect([i, has(two, notes)]).toEqual([i, 5]);
		}
		net.cut = false;
		live.close();
		await small.settle();
		for (const d of [one, two]) expect([has(d, notes), d.fs.text(notes[0])]).toEqual([6, 'k, and more']);
	} finally {
		await small.stop();
	}
}, 30_000);

test('he brings them back: they come down as the vault has them by now, and what he put back himself stays', async () => {
	await closed(() => lose(old));
	await asked();
	await laptop.fs.rename(old[0], 'Moved.csv');
	laptop.engine.fileRenamed(old[0], 'Moved.csv');
	laptop.fs.put(old[1], 'old, and newer');
	await laptop.fs.remove(old[2], false);
	laptop.engine.fileDeleted(old[2]);
	await laptop.engine.syncNow();
	pc.fs.put(old[3], 'mine');
	await pc.engine.bringBack();
	await world.settle();
	expect(pc.engine.progress.state).toBe('idle');
	for (const d of [pc, laptop]) {
		expect([d.fs.text('Moved.csv'), d.fs.text(old[1]), d.fs.files.has(old[2]), d.fs.text(old[3])]).toEqual(['old', 'old, and newer', false, 'mine']);
		expect(has(d, old)).toBe(38);
	}
	// Answered: a delete of one of them after that is a delete.
	await pc.fs.remove(old[5], false);
	pc.engine.fileDeleted(old[5]);
	await world.settle();
	expect(has(laptop, old)).toBe(37);
}, 30_000);

test('while they come down again, the progress says so and how many are left, and not that it\'s paused', async () => {
	await closed(() => lose(old));
	await asked();
	const seen: SyncProgress[] = [];
	const write = pc.fs.write.bind(pc.fs);
	pc.fs.write = (async (...args: Parameters<typeof write>) => {
		seen.push(pc.engine.progress);
		return write(...args);
	}) as typeof write;
	await pc.engine.bringBack();
	expect(has(pc, old)).toBe(40);
	expect(new Set(seen.map((p) => `${p.state} ${p.comingBack} ${p.pull?.total}`))).toEqual(new Set(['syncing true 40']));
	expect(seen.at(-1)!.pull!.done).toBeGreaterThan(seen[0].pull!.done);
	await world.settle();
	expect([pc.engine.progress.state, pc.engine.progress.comingBack]).toEqual(['idle', undefined]);
}, 30_000);

test('he brings them back while their folder is excluded: they stay in the vault, the server isn\'t asked for its list at every pass, and he is asked once it syncs', async () => {
	const { ports } = pc.engine as unknown as { ports: Ports };
	let lists = 0;
	const fetch: Ports['fetch'] = (url, init) => {
		if (/\/snapshot\b/.test(url)) lists++;
		return ports.fetch(url, init);
	};
	await closed(() => lose(old));
	await asked();
	await closed(() => {}, { fetch, exclusions: ['Big'] });
	await pc.engine.bringBack();
	await pc.engine.idle();
	lists = 0;
	for (let i = 0; i < 3; i++) await pc.engine.syncNow();
	expect([lists, has(laptop, old)]).toEqual([0, 40]);
	await closed(() => {}, { exclusions: [] });
	await asked();
	await pc.engine.bringBack();
	await world.settle();
	expect([has(pc, old), has(laptop, old), pc.engine.progress.state]).toEqual([40, 40, 'idle']);
}, 30_000);

test('he brings them back with no connection, and closes Obsidian: nothing is deleted, and they come later', async () => {
	const { ports } = pc.engine as unknown as { ports: Ports };
	let cut = false;
	const fetch: Ports['fetch'] = (url, init) => (cut ? Promise.reject(new TypeError('no network')) : ports.fetch(url, init));
	await closed(() => lose(old), { fetch });
	await asked();
	cut = true;
	await pc.engine.bringBack();
	await pc.engine.idle();
	expect([has(pc, old), has(laptop, old)]).toEqual([0, 40]);
	await closed(() => (cut = false));
	expect([pc.engine.progress.state, has(pc, old), has(laptop, old)]).toEqual(['idle', 40, 40]);
}, 30_000);

test("he brings them back, and two can't be written here: that's said of those two, at the next start too, and they come once they can be", async () => {
	const refused = new Set([old[0], old[1]]);
	const refuse = <A extends [string, ...unknown[]], R>(write: (...args: A) => Promise<R>) => (...args: A): Promise<R> => (refused.has(args[0]) ? Promise.reject(new Error('EACCES')) : write(...args));
	const { fs } = pc;
	fs.write = refuse(fs.write.bind(fs)) as typeof fs.write;
	fs.writeText = refuse(fs.writeText.bind(fs));
	fs.replaceText = refuse(fs.replaceText.bind(fs));
	const { ports } = pc.engine as unknown as { ports: Ports };
	let lists = 0;
	const fetch: Ports['fetch'] = (url, init) => {
		if (/\/snapshot\b/.test(url)) lists++;
		return ports.fetch(url, init);
	};
	const left = () => {
		const { state, incomplete } = pc.engine.progress;
		return [state, has(pc, old), has(laptop, old), incomplete.failed, incomplete.sample.map(({ path }) => path).sort()];
	};
	await closed(() => lose(old), { fetch });
	await asked();
	expect(await pc.engine.bringBack()).toEqual({ notKept: 0 });
	await pc.engine.idle();
	expect(left()).toEqual(['incomplete', 38, 40, 2, [...refused].sort()]);
	lists = 0;
	for (let i = 0; i < 3; i++) await pc.engine.syncNow();
	expect([lists, ...left()]).toEqual([0, 'incomplete', 38, 40, 2, [...refused].sort()]);
	await closed(() => {});
	expect(left()).toEqual(['incomplete', 38, 40, 2, [...refused].sort()]);
	refused.clear();
	await world.settle();
	expect(left()).toEqual(['idle', 40, 40, 0, []]);
}, 30_000);

test("he brings back files of a folder that he chose not to keep on this device: the vault has them, and he's told that they don't come", async () => {
	await pc.engine.setDeviceMode('Off', 'skip');
	const off = old.map((path) => path.replace('Big', 'Off'));
	for (const [i, path] of old.entries()) {
		await pc.fs.rename(path, off[i]);
		pc.engine.fileRenamed(path, off[i]);
	}
	await world.settle();
	expect([has(pc, off), has(laptop, off)]).toEqual([40, 40]);
	await closed(() => lose(off));
	await asked(off);
	expect(await pc.engine.bringBack()).toEqual({ notKept: 40 });
	await world.settle();
	expect([pc.engine.progress.state, has(pc, off), has(laptop, off)]).toEqual(['idle', 0, 40]);
}, 30_000);

test('more goes missing before he brings them back, with nothing told of it: that comes back too, and what he moved meanwhile stays where it is', async () => {
	await closed(() => lose(old));
	await asked();
	const more = ['Kept/0.md', 'Kept/1.md', 'Kept/2.md'];
	lose(more);
	// (All of them of the same size and time: only its name says which one was moved.)
	pc.fs.files.set('Else/3.md', pc.fs.files.get('Kept/3.md')!);
	lose(['Kept/3.md']);
	await pc.engine.bringBack();
	await world.settle();
	for (const d of [pc, laptop]) expect([has(d, old), has(d, more), has(d, ['Kept/3.md']), has(d, ['Else/3.md'])]).toEqual([40, 3, 0, 1]);
	expect(pc.engine.progress.state).toBe('idle');
}, 30_000);

test('one of the missing files was moved and renamed, and could be any of them by its size and time: all of them come back, and the moved one stays', async () => {
	await closed(() => lose(old));
	await asked();
	const { mtime } = pc.fs.files.get('Kept/7.md')!;
	const alike = ['Kept/7.md', 'Kept/8.md', 'Kept/9.md'];
	for (const path of alike) pc.fs.files.get(path)!.mtime = mtime;
	await pc.engine.syncNow();
	pc.fs.files.set('Else/renamed.md', { ...pc.fs.files.get('Kept/9.md')! });
	lose(alike);
	await pc.engine.bringBack();
	await world.settle();
	for (const d of [pc, laptop]) expect([has(d, old), has(d, alike), has(d, ['Else/renamed.md'])]).toEqual([40, 3, 1]);
}, 30_000);

test('he brings them back while a write that was cut short left his own edit beside its place: that is put back, and not the vault’s text over it', async () => {
	await closed(() => lose(old));
	await asked();
	lose(['Kept/5.md']);
	pc.fs.put('Kept/5.md' + OLD, 'mine');
	pc.fs.put('Kept/5.md' + PART, 'half');
	await pc.engine.bringBack();
	await world.settle();
	for (const d of [pc, laptop]) expect([has(d, old), d.fs.text('Kept/5.md')]).toEqual([40, 'mine']);
	expect([...pc.fs.files.keys()].filter((path) => path.endsWith(OLD) || path.endsWith(PART))).toEqual([]);
}, 30_000);

test('they are put back while he is asked: the question ends by itself, and that is told', async () => {
	await closed(() => lose(old));
	const states: string[] = [];
	pc.engine.on('status', ({ state }) => states.push(state));
	await asked();
	expect(states.at(-1)).toBe('paused');
	for (const path of old) pc.fs.put(path, 'old');
	for (const path of old) pc.engine.fileCreated(path, 3);
	await world.settle();
	expect([states.at(-1), pc.engine.progress.state, has(laptop, old)]).toEqual(['idle', 'idle', 40]);
}, 30_000);

test('he brings them back, and the network ends after some of them: the rest comes later, and he isn’t asked again', async () => {
	const { ports } = pc.engine as unknown as { ports: Ports };
	const net = { left: Infinity };
	// (From a server that gives one file with each request: all of these small ones would come with a single one.)
	const older = () => Response.json({ error: 'not-found' }, { status: 404 });
	const answer = async (url: string, init?: RequestInit) => (/\/(notes\/states|chunks\/bundle)$/.test(url) ? older() : ports.fetch(url, init));
	await closed(() => {}, { fetch: (url, init) => (net.left-- <= 0 ? Promise.reject(new TypeError('no network')) : answer(url, init)) });
	for (const after of [1, 2, 10, 35]) {
		net.left = Infinity;
		await closed(() => lose(old));
		await asked();
		net.left = after;
		await pc.engine.bringBack();
		await pc.engine.syncNow();
		expect([after, has(laptop, old), has(pc, old) < 40, pc.engine.progress.state === 'paused']).toEqual([after, 40, true, false]);
		net.left = Infinity;
		await world.settle();
		expect([after, has(laptop, old), has(pc, old), pc.engine.progress.state]).toEqual([after, 40, 40, 'idle']);
	}
}, 60_000);

test('he brings them back, and Obsidian ends after some of what it writes down: all of them come at the next start, or he is asked again', async () => {
	const { ports } = pc.engine as unknown as { ports: Ports };
	for (const ends of [0, 1, 2, 3, 5, 20, 45, 60, 120]) {
		const state = { armed: false, dead: false, written: 0 };
		const ending = <T extends object>(of: T, counted: string[], stopped: string[]): T =>
			new Proxy(of, {
				get(target, key) {
					const was = Reflect.get(target, key, target) as unknown;
					if (typeof was !== 'function') return was;
					return (...args: unknown[]) => {
						if (state.armed && counted.includes(String(key)) && state.written++ === ends) state.dead = true;
						if (state.dead && stopped.includes(String(key))) return Promise.reject(new Error('ended'));
						return (was as (...a: unknown[]) => unknown).apply(target, args);
					};
				}
			});
		await closed(() => lose(old), {
			store: ending(ports.store, ['set', 'delete'], ['get', 'set', 'delete', 'keys']),
			fs: ending(ports.fs, [], ['list', 'write', 'writeText', 'replaceText', 'rename', 'remove']),
			fetch: (url, init) => (state.dead ? Promise.reject(new TypeError('ended')) : ports.fetch(url, init))
		});
		expect([ends, pc.engine.progress.state]).toEqual([ends, 'paused']);
		state.armed = true;
		await Promise.race([pc.engine.bringBack().catch(() => {}), Bun.sleep(1500)]);
		await Promise.race([pc.engine.idle().catch(() => {}), Bun.sleep(500)]);
		state.dead = true;
		await Promise.race([pc.engine.stop().catch(() => {}), Bun.sleep(300)]);
		pc.online = false;
		await closed(() => {}, { store: ports.store, fs: ports.fs, fetch: ports.fetch });
		// (Before anything was written down, it's as if he hadn't answered.)
		if (ends === 0) {
			expect(pc.engine.progress.state).toBe('paused');
			await pc.engine.bringBack();
			await world.settle();
		}
		expect([ends, has(laptop, old), has(pc, old), pc.engine.progress.state]).toEqual([ends, 40, 40, 'idle']);
	}
}, 120_000);

test('she brings back a folder without a network, and may no longer see it by the time it could come: nothing of it does, and the vault keeps it', async () => {
	const { basia, again } = await withBasia(5);
	const { ports } = basia.engine as unknown as { ports: Ports };
	const net = { cut: false };
	await offline(basia);
	basia.engine = new SyncEngine({ ...ports, fetch: (url, init) => (net.cut ? Promise.reject(new TypeError('no network')) : ports.fetch(url, init)) });
	await online(basia);
	await again(old);
	expect(basia.engine.progress.state).toBe('paused');
	net.cut = true;
	await basia.engine.bringBack();
	await laptop.engine.api.setRules([{ id: '', filter: 'file.inFolder("Big")', who: 'everyone', level: 'hidden' }]);
	world.server.advance(31_000);
	net.cut = false;
	await world.settle();
	expect([basia.engine.progress.state, has(basia, old), has(laptop, old)]).toEqual(['idle', 0, 40]);
}, 30_000);

test('a yes when the files are back already allows nothing: what goes missing after it is asked about', async () => {
	await closed(() => lose(old));
	await asked();
	for (const path of old) pc.fs.put(path, 'old');
	await world.settle();
	pc.engine.confirmDeletes();
	lose(old);
	await world.settle();
	await asked();
}, 30_000);

test('files that were sent, and lost before their own upload was read back: counted and asked about, not deleted by the log', async () => {
	const { store } = (pc.engine as unknown as { ports: Ports }).ports;
	const before = (await store.get<number>('position'))!;
	const sent = Array.from({ length: 60 }, (_, i) => `Sent/${i}.csv`);
	for (const path of sent) pc.fs.put(path, 'sent');
	await world.settle();
	expect(has(laptop, sent)).toBe(60);
	await offline(pc);
	await store.set('position', before);
	await closed(() => lose([...sent, ...old]));
	await asked([...sent, ...old]);
}, 30_000);
for (const known of [false, true])
	test(`he brings back files kept in the cloud, and a new file has the name of one of them${known ? ', which the vault has already' : ''}: that one comes back too`, async () => {
		for (const folder of ['Big', 'Kept']) await pc.engine.setDeviceMode(folder, 'demand');
		const cloud = Array.from({ length: 45 }, (_, i) => `Big/In the cloud/film ${i}.${i % 3 ? 'md' : 'csv'}`);
		for (const path of cloud) laptop.fs.put(path, `text of ${path}`);
		await world.settle();
		await closed(() => lose([...old, ...cloud]));
		await asked([...old, ...cloud]);
		const mine = 'Else/film 6.csv';
		pc.fs.put(mine, 'something else, with a name that one of them has');
		if (known) {
			pc.engine.fileCreated(mine, 9);
			await world.settle(2);
		}
		await pc.engine.bringBack();
		await world.settle();
		for (const d of [pc, laptop]) expect([has(d, cloud), has(d, old), has(d, [mine])]).toEqual([45, 40, 1]);
		expect(pc.engine.progress.state).toBe('idle');
	}, 60_000);
