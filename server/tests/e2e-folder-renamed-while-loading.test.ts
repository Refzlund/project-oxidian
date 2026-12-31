import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom, MemoryFs, MemoryStore } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, World, type TestDevice } from './harness';
import { WatchedNet } from './saved-meanwhile';

/**
 * A folder renamed on a device while files come down into it: those that land after that are at the folder's old name. They go along to
 * the new one, as the files they are, whoever made them, and nobody is told that one of them was deleted.
 */
let world: World;
let ada: TestDevice;
let device: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const [OLD, NEW] = ['Work/Old', 'Work/New'];
const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
type Who = 'a person’s device' | 'an agent’s machine';
const WHO: Who[] = ['a person’s device', 'an agent’s machine'];

/** Ada's vault with `files` (and one elsewhere), on her laptop alone. */
async function vault(files: Record<string, string>): Promise<void> {
	world = new World();
	net = new WatchedNet();
	ada = await world.setup('Ada');
	await online(ada);
	await add({ 'Beside.txt': 'beside\n', ...files });
}
async function add(files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) ada.fs.put(path, text);
	await ada.engine.syncNow();
	await ada.engine.syncNow();
	world.server.advance(31_000);
}
/** Changes files on the laptop while the device is off: the first it hears of them is the log, once it's `online`. Returns what is there. */
async function meanwhile(files: Record<string, string>): Promise<Record<string, string>> {
	await offline(device);
	await add(files);
	return there();
}
/** A disk that tells of each file before it's written. */
class TellingDisk extends MemoryFs {
	onWrite: (() => Promise<void>) | null = null;
	override async write(...args: Parameters<MemoryFs['write']>): Promise<string | null> {
		await this.onWrite?.();
		return super.write(...args);
	}
	override async replaceText(...args: Parameters<MemoryFs['replaceText']>): Promise<boolean> {
		await this.onWrite?.();
		return super.replaceText(...args);
	}
}
/** The device on which the folder is renamed: a second one of Ada's, or a machine that keeps `Work`. */
async function joins(who: Who, busy = true, { fs, fetch = net.fetch }: { fs?: MemoryFs; fetch?: typeof globalThis.fetch } = {}): Promise<void> {
	if (who === WHO[0]) {
		device = await world.join(await ada.engine.api.invite('device'), 'Ada', 'Ada’s phone', undefined, { fetch, fs });
		await online(device);
	} else {
		device = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), [], { fetch, fs, agent: { deleteBrake } });
		await device.engine.setDeviceMode('Work', 'keep');
	}
	if (!busy) await world.settle(2);
}
/** Files of the old and the new folder on the server, path → id. */
const there = async () => Object.fromEntries((await ada.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith('Work/')).map((f) => [f.path, f.fileId]).sort());
const texts = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith('Work/')).sort().map((p) => [p, d.fs.text(p)!]));
const moved = <T>(files: Record<string, T>, from = OLD, to = NEW) => Object.fromEntries(Object.entries(files).map(([p, x]) => [p.startsWith(`${from}/`) ? to + p.slice(from.length) : p, x] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
const inOld = () => [...(world.devices[1]?.fs.files.keys() ?? [])].filter((p) => p.startsWith(`${OLD}/`));

/** Renames a folder, and tells of it: of the folder, as an agent’s program does, and as Obsidian does of each file in it too. */
async function rename(who: Who, from = OLD, to = NEW): Promise<void> {
	const here = [...device.fs.files.keys()].filter((p) => p.startsWith(`${from}/`));
	for (const p of here) await device.fs.rename(p, to + p.slice(from.length));
	device.engine.folderRenamed(from, to);
	if (who === WHO[0]) for (const p of here) device.engine.fileRenamed(p, to + p.slice(from.length));
}
/** Does something here once, as soon as the log was read and before anything of it is written. */
function asTheLogComes(does: () => Promise<void>): () => boolean {
	let done = false;
	net.onAnswer = async (url) => {
		if (done || !url.includes('/changes?')) return;
		done = true;
		await does();
	};
	return () => done;
}
async function settled(): Promise<void> {
	await world.settle(5);
	expect(texts(ada)).toEqual(texts(device));
	expect(device.events.filter((e) => ['conflict', 'error', 'refused'].includes(e.type))).toEqual([]);
}

for (const who of WHO)
	for (const ext of ['md', 'csv'])
		describe(`on ${who}, .${ext}`, () => {
			const [old, more, deep] = [`${OLD}/old.${ext}`, `${OLD}/more.${ext}`, `${OLD}/In it/deep.${ext}`];

			// Many come with one answer. An older server gives one with each.
			for (const many of [false, true])
				test(`its first sync${many ? ', many files with one answer' : ''}: every file is there under the new name, and is the file it was`, async () => {
					const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${OLD}/${i % 3 ? '' : 'In it/'}${i}.${ext}`, `number ${i}\n`]));
					await vault({ ...files, 'Work/beside.md': 'beside\n' });
					const was = await there();
					let had = 0;
					const fs = new TellingDisk();
					const once = async (from: number) => {
						if (had || inOld().length < from) return;
						had = inOld().length;
						await rename(who);
					};
					if (many) fs.onWrite = () => once(10);
					else net.onAnswer = () => once(1);
					const older = async (url: string, init?: RequestInit) => (/\/(notes\/states|chunks\/bundle)$/.test(url) ? Response.json({ error: 'not-found' }, { status: 404 }) : net.fetch(url, init));
					await joins(who, true, { fs, fetch: many ? net.fetch : (older as typeof fetch) });
					await settled();
					expect(had).toBeGreaterThan(0);
					expect(had).toBeLessThan(30);
					expect(await there()).toEqual(moved(was));
					expect(texts(device)).toEqual(moved({ ...files, 'Work/beside.md': 'beside\n' }));
				}, 60_000);

			test('new files, and a change of one that is there', async () => {
				await vault({ [old]: 'old\n' });
				await joins(who, false);
				const was = await meanwhile({ [old]: 'old, and more\n', [more]: 'more\n', [deep]: 'deep\n' });
				const went = asTheLogComes(() => rename(who));
				await online(device);
				await settled();
				expect(went()).toBe(true);
				expect(await there()).toEqual(moved(was));
				expect(texts(device)).toEqual(moved({ [old]: 'old, and more\n', [more]: 'more\n', [deep]: 'deep\n' }));
			}, 60_000);

			test('the folder that one is in is renamed', async () => {
				await vault({ [deep]: 'deep\n', [old]: 'old\n' });
				await joins(who, false);
				const was = await meanwhile({ [`${OLD}/In it/new.${ext}`]: 'new\n' });
				const went = asTheLogComes(async () => {
					await rename(who);
					await rename(who, NEW, 'Work/Newer');
				});
				await online(device);
				await settled();
				expect(went()).toBe(true);
				expect(await there()).toEqual(moved(was, OLD, 'Work/Newer'));
			}, 60_000);

			test('one file renamed while its new version comes down: it is one file, with that version', async () => {
				await vault({ [old]: 'old\n', [more]: 'more\n' });
				await joins(who, false);
				const was = await meanwhile({ [old]: 'old, and more\n' });
				const went = asTheLogComes(async () => {
					await device.fs.rename(old, `${OLD}/other.${ext}`);
					device.engine.fileRenamed(old, `${OLD}/other.${ext}`);
				});
				await online(device);
				await settled();
				expect(went()).toBe(true);
				expect(await there()).toEqual({ [more]: was[more], [`${OLD}/other.${ext}`]: was[old] });
				expect(texts(device)).toEqual({ [more]: 'more\n', [`${OLD}/other.${ext}`]: 'old, and more\n' });
			}, 60_000);

			// (On an agent's machine a folder with none of its files left in it is where it was: see `endMoves`.)
			test.skipIf(who !== WHO[0])('one moved back to where the folder was stays there, and one deleted in the new folder goes', async () => {
				await vault({ [old]: 'old\n', [more]: 'more\n', [`${OLD}/last.${ext}`]: 'last\n' });
				await joins(who, false);
				const was = await meanwhile({ [deep]: 'deep\n' });
				const went = asTheLogComes(async () => {
					await rename(who);
					await device.fs.rename(`${NEW}/old.${ext}`, old);
					device.engine.fileRenamed(`${NEW}/old.${ext}`, old);
					device.fs.files.delete(`${NEW}/more.${ext}`);
					device.engine.fileDeleted(`${NEW}/more.${ext}`);
				});
				await online(device);
				await settled();
				expect(went()).toBe(true);
				expect(await there()).toEqual({ [old]: was[old], [`${NEW}/last.${ext}`]: was[`${OLD}/last.${ext}`], [`${NEW}/In it/deep.${ext}`]: was[deep] });
			}, 60_000);

			test('one put back at the old name by another program meanwhile goes along, as the file it was', async () => {
				await vault({ [old]: 'old\n', [more]: 'more\n' });
				await joins(who, false);
				const was = await meanwhile({ 'Beside.txt': 'beside, and more\n' });
				const went = asTheLogComes(async () => {
					await rename(who);
					// (Told as Obsidian tells of what others do on the disk.)
					await device.fs.rename(`${NEW}/old.${ext}`, old);
					device.engine.fileDeleted(`${NEW}/old.${ext}`);
					device.engine.fileCreated(old, 4);
				});
				await online(device);
				await settled();
				expect(went()).toBe(true);
				expect(await there()).toEqual(moved(was));
			}, 60_000);

			/** Twelve files come down at the old name after the folder is renamed. As soon as the first one is known here, `does` is called with it. */
			async function lateOne(does: (path: string) => Promise<void>): Promise<{ was: Record<string, string>; path: string }> {
				await vault({ [old]: 'old\n' });
				await joins(who, false);
				const was = await meanwhile(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${OLD}/${i}.${ext}`, `number ${i}\n`])));
				const went = asTheLogComes(() => rename(who));
				let path: string | undefined;
				const { store } = device;
				const set = store.set.bind(store);
				store.set = async (key, value) => {
					await set(key, value);
					if (path || !went() || !key.startsWith(`tree:${OLD}/`) || key === `tree:${old}`) return;
					path = key.slice('tree:'.length);
					await does(path);
				};
				await online(device);
				await settled();
				expect(path).toBeDefined();
				return { was, path: path! };
			}

			test('a late one that is moved on from the old name is where it was moved', async () => {
				const { was, path } = await lateOne(async (path) => {
					await device.fs.rename(path, `Work/Else.${ext}`);
					device.engine.fileRenamed(path, `Work/Else.${ext}`);
				});
				const { [path]: id, ...others } = was;
				expect(await there()).toEqual({ ...moved(others), [`Work/Else.${ext}`]: id });
			}, 60_000);

			test('another file has the new name of a late one by then: each keeps its own text', async () => {
				const { was, path } = await lateOne(async (path) => {
					const taken = path.replace(OLD, NEW);
					device.fs.put(taken, 'another one\n');
					device.engine.fileCreated(taken, 12);
				});
				const now = await there();
				const byId = Object.fromEntries(Object.entries(now).map(([p, id]) => [id, ada.fs.text(p)]));
				for (const id of Object.values(was)) expect(byId[id]).not.toContain('another');
				expect(byId[was[path]]).toBe(`number ${/(\d+)\./.exec(path)![1]}\n`);
				expect(Object.values(byId).filter((text) => text === 'another one\n')).toHaveLength(1);
				expect(Object.keys(now)).toHaveLength(14);
			}, 60_000);

			test('the server is out of reach when it is told of the folder: they go along later', async () => {
				await vault({ [old]: 'old\n' });
				await joins(who, false);
				const was = await meanwhile(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${OLD}/${i}.${ext}`, `number ${i}\n`])));
				const went = asTheLogComes(() => rename(who));
				let refused = 0;
				net.onCommit = async () => {
					if (refused++ < 2) throw new TypeError('no connection');
				};
				await online(device);
				await world.settle(6);
				expect([went(), refused > 1]).toEqual([true, true]);
				expect(await there()).toEqual(moved(was));
				expect(texts(ada)).toEqual(texts(device));
			}, 60_000);
		});

for (const ext of ['md', 'csv']) {
	test(`one (.${ext}) written to at the old name once it had come goes along with that`, async () => {
		await vault({ [`${OLD}/old.${ext}`]: 'old\n' });
		await joins(WHO[0], false);
		const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${OLD}/${i}.${ext}`, `number ${i}\n`]));
		const was = await meanwhile(files);
		let [went, written]: [boolean, string | undefined] = [false, undefined];
		net.onAnswer = async (url) => {
			if (!went && url.includes('/changes?')) {
				went = true;
				await rename(WHO[0]);
			} else if (went && !written && (written = inOld()[0])) {
				device.fs.put(written, `${files[written]}and more\n`);
				device.engine.fileChanged(written);
			}
		};
		await online(device);
		await settled();
		expect(written).toBeDefined();
		expect(await there()).toEqual(moved(was));
		expect(texts(device)).toEqual(moved({ [`${OLD}/old.${ext}`]: 'old\n', ...files, [written!]: `${files[written!]}and more\n` }));
	}, 60_000);

	test(`one (.${ext}) deleted in the new folder goes, and another made at its old name is a file of its own`, async () => {
		const [old, more] = [`${OLD}/old.${ext}`, `${OLD}/more.${ext}`];
		await vault({ [old]: 'old\n', [more]: 'more\n' });
		await joins(WHO[0], false);
		const was = await meanwhile({ 'Beside.txt': 'beside, and more\n' });
		const went = asTheLogComes(async () => {
			await rename(WHO[0]);
			device.fs.files.delete(`${NEW}/more.${ext}`);
			device.engine.fileDeleted(`${NEW}/more.${ext}`);
			device.fs.put(more, 'another one\n');
			device.engine.fileCreated(more, 12);
		});
		await online(device);
		await settled();
		expect(went()).toBe(true);
		expect(await there()).toEqual({ [`${NEW}/old.${ext}`]: was[old], [more]: expect.any(String) });
		expect((await there())[more]).not.toBe(was[more]);
		expect(texts(ada)).toEqual({ [`${NEW}/old.${ext}`]: 'old\n', [more]: 'another one\n' });
	}, 60_000);

	test(`a folder (.${ext}) with all the device has is renamed as it looks at them: each is there once`, async () => {
		await vault({ [`${OLD}/old.${ext}`]: 'old\n', [`${OLD}/more.${ext}`]: 'more\n' });
		await joins(WHO[0], false);
		await ada.fs.remove('Beside.txt', false);
		await ada.engine.syncNow();
		await world.settle(2);
		const was = await meanwhile({});
		const went = asTheLogComes(() => rename(WHO[0]));
		await online(device);
		await settled();
		expect(went()).toBe(true);
		expect(await there()).toEqual(moved(was));
	}, 60_000);
}

for (const who of WHO)
	test(`on ${who}: a large file is still coming down`, async () => {
		const large = Array.from({ length: 60_000 }, (_, i) => `row ${i * 7919}`).join('\n');
		await vault({ [`${OLD}/small.csv`]: 'small\n' });
		await joins(who, false);
		const was = await meanwhile({ [`${OLD}/large.csv`]: large });
		let went = false;
		net.watch(async (n) => {
			if (went || n < 3) return;
			went = true;
			await rename(who);
		});
		await online(device);
		await settled();
		expect(went).toBe(true);
		expect(await there()).toEqual(moved(was));
		expect(texts(device)[`${NEW}/large.csv`]).toBe(large);
	}, 60_000);

for (const ext of ['md', 'csv'])
	test(`files kept on demand (.${ext}) go along too`, async () => {
		await vault({ [`${OLD}/old.${ext}`]: 'old\n' });
		await joins(WHO[0], false);
		await device.engine.setDeviceMode('Work', 'demand');
		const was = await meanwhile({ [`${OLD}/new.${ext}`]: 'new\n' });
		const went = asTheLogComes(() => rename(WHO[0]));
		await online(device);
		await world.settle(5);
		expect(went()).toBe(true);
		expect(await there()).toEqual(moved(was));
		expect(texts(ada)).toEqual(moved({ [`${OLD}/new.${ext}`]: 'new\n', [`${OLD}/old.${ext}`]: 'old\n' }));
		expect(Object.keys(texts(device))).toEqual(Object.keys(texts(ada)));
	}, 60_000);

for (const ext of ['md', 'csv'])
	test(`a late one (.${ext}) that somebody may only read stays as it is in the vault, and is there once`, async () => {
		const path = `${OLD}/new.${ext}`;
		await vault({ [`${OLD}/old.${ext}`]: 'old\n' });
		await ada.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Work")', who: 'everyone', level: 'read' }]);
		device = await world.join(await ada.engine.api.invite('person'), 'Basia', 'Basia’s laptop', 'Basia', { fetch: net.fetch });
		await online(device);
		await world.settle(3);
		const was = await meanwhile({ [path]: 'new\n' });
		const went = asTheLogComes(() => rename(WHO[0]));
		await online(device);
		await world.settle(5);
		expect(went()).toBe(true);
		expect((await there())[path]).toBe(was[path]);
		expect(Object.values(texts(ada)).filter((text) => text === 'new\n')).toHaveLength(1);
		expect(device.fs.text(path)).toBe('new\n');
	}, 60_000);

for (const ext of ['md', 'csv'])
	for (const what of ['a folder', 'a file'])
		test(`Obsidian ends during a first sync, just after ${what} (.${ext}) was renamed: at the next start it is still known what went where`, async () => {
			const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${OLD}/${i}.${ext}`, `number ${i}\n`]));
			await vault({ ...files, 'Work/beside.md': 'beside\n' });
			const was = await there();
			const keys = keysFrom(await generateKeys());
			const info = await claimInvite(fetch, world.server.url, world.vault, { code: await ada.engine.api.invite('device'), deviceName: 'Ada’s phone' }, keys);
			const [fs, store] = [new MemoryFs(), new MemoryStore()];
			// From then on nothing it does reaches the server, and what it had is what it starts with again.
			let [ended, had, one]: [boolean, number, string] = [false, 0, ''];
			const first = await world.joined('Ada', info, keys, {
				fetch: (async (...request: Parameters<typeof fetch>) => {
					if (ended) throw new TypeError('no connection');
					const answer = await fetch(...request);
					const here = inOld().filter((p) => first.engine.fileIdOf(p));
					if (ended || here.length < 5) return answer;
					device = first;
					[had, one] = [here.length, here[0]];
					if (what === 'a folder') await rename(WHO[0]);
					else {
						await device.fs.rename(one, `Work/Else.${ext}`);
						device.engine.fileRenamed(one, `Work/Else.${ext}`);
					}
					for (const [path, file] of first.fs.files) fs.files.set(path, file);
					for (const [key, value] of structuredClone(first.store.data)) store.data.set(key, value);
					ended = true;
					throw new TypeError('no connection');
				}) as typeof fetch
			});
			await online(first);
			await first.engine.idle();
			await offline(first);
			expect(had).toBeGreaterThan(0);
			expect(had).toBeLessThan(30);

			device = await world.joined('Ada', info, keys, { fs, store });
			await online(device);
			await settled();
			const now = await there();
			expect(Object.values(now).sort()).toEqual(Object.values(was).sort());
			expect(Object.keys(now).filter((p) => p.startsWith(`${NEW}/`) || p.startsWith('Work/Else')).length).toBeGreaterThanOrEqual(what === 'a folder' ? had : 1);
			if (what === 'a file') expect(now[`Work/Else.${ext}`]).toBe(was[one]);
			expect([...store.data.keys()].filter((key) => key.startsWith('move-coming:'))).toEqual([]);
		}, 60_000);
