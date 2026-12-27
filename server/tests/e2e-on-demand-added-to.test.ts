import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '@oxidian/protocol';
import { realClock, type MemoryFs } from '@oxidian/sync-client';
import { DiskFs } from '../../installer/tests/disk-fs';
import { closedAt, LIBRARY, momentsOf, onDemand as library, settle, startFrom, UNFINISHED, wrongIn, type DeviceState, type Files, type OnDemand, type Run } from './closed-midway';
import { online, World, type TestDevice } from './harness';
import { canvas } from './saved-meanwhile';

/**
 * A project folder is on demand on the phone. A program there (one that keeps a log, say) adds a line to a file of which only the empty
 * stand-in is there by then. That line is new, and it's all that the program wrote: the file everybody has must not be replaced by it.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let sam: TestDevice;
/** The phone has no connection. */
let cutOff: boolean;
/** How many days the phone's clock is ahead. */
let days: number;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
	[cutOff, days] = [false, 0];
	world = new World(undefined, true);
	laptop = await world.setup('Kim');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Kim', "Kim's phone", undefined, {
		fetch: ((...request: Parameters<typeof fetch>) => (cutOff ? Promise.reject(new TypeError('Failed to fetch')) : fetch(...request))) as typeof fetch,
		clock: { ...realClock, now: () => Date.now() + days * DAY }
	});
	await online(phone);
	sam = await world.join(await laptop.engine.api.invite('person'), 'Sam', "Sam's laptop", 'Sam');
	await online(sam);
	await world.settle();
});
afterEach(() => world.stop());

/** Every file below `P` on a device's disk, with what it holds. */
const inFolder = (fs: MemoryFs) => Object.fromEntries([...fs.files.keys()].filter((path) => path.startsWith('P/')).sort().map((path) => [path, fs.text(path)]));
/** What is kept apart on a device. */
const keptApart = (fs: MemoryFs) => Object.fromEntries([...fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/')).sort().map((path) => [path.slice('.oxidian/unsaved/'.length), fs.text(path)]));
/** What the person at the phone was told of. */
const told = () => phone.events.filter((e) => ['unsaved', 'conflict', 'error', 'conflict-cap'].includes(e.type)).map((e) => e.value);

/** The laptop has `files`, and on the phone only their stand-ins are left. */
async function onDemand(files: Record<string, string>) {
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle();
	await phone.engine.setDeviceMode('P', 'demand');
	await phone.engine.evictIdle(0);
	expect(Object.values(inFolder(phone.fs)).join('')).toBe('');
	phone.events.length = 0;
}

describe('a line that a program adds to a stand-in', () => {
	const PLACES = { 'a log': 'P/logs/run.log', 'a log in a hidden folder': 'P/.work/run.log', 'a text': 'P/run.txt', 'a table': 'P/run.csv' };
	for (const [what, path] of Object.entries(PLACES))
		for (const closed of [false, true])
			test(`${what}${closed ? ', while Obsidian is closed' : ''}: the file stays as it is for everybody and comes down whole, and the line is kept on the phone`, async () => {
				await onDemand({ [path]: 'line 1\n' });
				if (closed) await phone.engine.stop();
				phone.fs.put(path, 'line 2\n');
				if (closed) await phone.engine.start();
				else phone.engine.fileChanged(path);
				await world.settle();
				for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [path]: 'line 1\n' });
				expect(keptApart(phone.fs)).toEqual({ [path]: 'line 2\n' });
				expect(told()).toEqual([{ path, copy: `.oxidian/unsaved/${path}`, standIn: true }]);
				// From here on the program's lines go on in the whole file, as on any other device.
				phone.fs.put(path, 'line 1\nline 3\n');
				phone.engine.fileChanged(path);
				await world.settle();
				for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [path]: 'line 1\nline 3\n' });
				expect(told().length).toBe(1);
			});

	test('to a note: it goes on in the note, as before', async () => {
		await onDemand({ 'P/run.md': 'line 1\n' });
		phone.fs.put('P/run.md', 'line 2\n');
		phone.engine.fileChanged('P/run.md');
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ 'P/run.md': 'line 1\nline 2\n' });
		expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
	});

	test('to a Private log: nobody else ever hears of the file or of the line', async () => {
		await laptop.engine.api.setPathSetting('folder', 'P', 'hidden');
		await onDemand({ 'P/diary.log': 'line 1\n' });
		phone.fs.put('P/diary.log', 'line 2\n');
		phone.engine.fileChanged('P/diary.log');
		await world.settle(8);
		expect(inFolder(laptop.fs)).toEqual({ 'P/diary.log': 'line 1\n' });
		expect(inFolder(phone.fs)).toEqual({ 'P/diary.log': 'line 1\n' });
		expect(keptApart(phone.fs)).toEqual({ 'P/diary.log': 'line 2\n' });
		expect([...sam.fs.files.keys()].filter((path) => !path.startsWith('.oxidian/'))).toEqual([]);
		expect(sam.events.filter((e) => JSON.stringify(e.value ?? null).includes('diary'))).toEqual([]);
	});

	const WHOLE_AGAIN: [string, string, string][] = [
		['P/cover.png', 'PNG old', 'PNG new'],
		['P/cover.svg', '<svg>\n<path d="M0 0L10 10"/>\n</svg>\n', '<svg>\n<path d="M5 5L90 90L5 90Z"/>\n</svg>\n'],
		['P/page.html', '<html>\n<body>old</body>\n</html>\n', '<html>\n<body>new, and more</body>\n</html>\n']
	];
	for (const [path, old, newer] of WHOLE_AGAIN)
		test(`${path} saved over its stand-in is a new version of it, as before`, async () => {
			await onDemand({ [path]: old });
			phone.fs.put(path, newer);
			phone.engine.fileChanged(path);
			await world.settle();
			for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [path]: newer });
			expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
		});
});

describe('around it', () => {
	const PATH = 'P/run.log';

	test('without a connection the line waits in the stand-in, with what comes after it, and one copy is made', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		cutOff = true;
		for (const text of ['line 2\n', 'line 2\nline 3\n']) {
			phone.fs.put(PATH, text);
			phone.engine.fileChanged(PATH);
			await phone.engine.syncNow();
			expect(phone.fs.text(PATH)).toBe(text);
		}
		expect(keptApart(phone.fs)).toEqual({});
		cutOff = false;
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: 'line 1\n' });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\nline 3\n' });
	});

	test('opened while the line is in it: the whole file comes, and no copy goes to anybody', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		phone.fs.put(PATH, 'line 2\n');
		expect(await phone.engine.downloadNow(PATH)).toBe(true);
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: 'line 1\n' });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\n' });
		expect(told()).toEqual([{ path: PATH, copy: `.oxidian/unsaved/${PATH}`, standIn: true }]);
	});

	test('a line that comes as the whole file is on its way is kept too', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		const file = phone.engine.api.file.bind(phone.engine.api);
		phone.engine.api.file = async (fileId) => {
			const answer = await file(fileId);
			phone.fs.put(PATH, 'line 2\n');
			return answer;
		};
		expect(await phone.engine.downloadNow(PATH)).toBe(true);
		phone.engine.api.file = file;
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: 'line 1\n' });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\n' });
	});

	test('changed by somebody else meanwhile: the newest comes down, and theirs is not touched', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		await phone.engine.stop();
		phone.online = false;
		phone.fs.put(PATH, 'line 2\n');
		sam.fs.put(PATH, 'line 1\nhers\n');
		sam.engine.fileChanged(PATH);
		await world.settle();
		await online(phone);
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: 'line 1\nhers\n' });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\n' });
	});

	test('the very file put back from a backup is that file: nothing is kept apart', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		phone.fs.put(PATH, 'line 1\n');
		phone.engine.fileChanged(PATH);
		await world.settle();
		expect(phone.engine.placeholderOf(PATH)).toBeNull();
		expect([inFolder(phone.fs), keptApart(phone.fs), told()]).toEqual([{ [PATH]: 'line 1\n' }, {}, []]);
	});

	test('time and again: each line is kept under a name of its own', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		for (const text of ['line 2\n', 'line 3\n', 'line 2\n']) {
			phone.fs.put(PATH, text);
			phone.engine.fileChanged(PATH);
			await world.settle(2);
			await phone.engine.evictIdle(0);
			expect(phone.fs.text(PATH)).toBe('');
		}
		// (The very same line too: the program may go on writing in that file, wherever it is by then.)
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\n', 'P/run 2.log': 'line 3\n', 'P/run 3.log': 'line 2\n' });
		expect(told().map((e) => (e as { copy: string }).copy)).toEqual([`.oxidian/unsaved/${PATH}`, '.oxidian/unsaved/P/run 2.log', '.oxidian/unsaved/P/run 3.log']);
		expect(inFolder(laptop.fs)).toEqual({ [PATH]: 'line 1\n' });
	});

	test('a file that a program writes in stays whole, however long nobody opened it', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await world.settle();
		let text = 'line 1\n';
		for (days = 0; days < 10; days++) {
			await phone.engine.evictIdle(7 * DAY);
			expect(phone.fs.text(PATH)).toBe(text);
			text += `day ${days}\n`;
			phone.fs.put(PATH, text);
			phone.engine.fileChanged(PATH);
			await world.settle(2);
		}
		expect(inFolder(laptop.fs)).toEqual({ [PATH]: text });
		expect(told().length).toBe(1);
		// Once the program writes no more, it is cleared as any other.
		days += 8;
		await phone.engine.evictIdle(7 * DAY);
		expect(phone.fs.text(PATH)).toBe('');
		// And when it writes again, that too counts as using it.
		phone.fs.put(PATH, 'late\n');
		phone.engine.fileChanged(PATH);
		await world.settle(2);
		await phone.engine.evictIdle(7 * DAY);
		expect(phone.fs.text(PATH)).toBe(text);
	});

	test('only a change of a file on demand is written down as its use', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		laptop.fs.put('own.log', 'line 1\n');
		await world.settle();
		const used = () => Object.keys((phone.store.data.get('device-used') ?? {}) as Record<string, number>).sort();
		const before = used();
		for (const [path, text] of [['own.log', 'line 1\nline 2\n'], ['P/new.log', 'line 1\n']] as const) {
			phone.fs.put(path, text);
			phone.engine.fileChanged(path);
			await phone.engine.idle();
			expect(phone.engine.fileIdOf(path)).not.toBeNull();
		}
		expect(used()).toEqual(before);
	});

	for (const [path, old, newer] of [['P/list.txt', 'milk\n', 'eggs\n'], ['P/board.canvas', '{"nodes":[]}', '{"nodes":[{"id":"a"}]}'], ['P/cover.png', 'PNG old', 'PNG new']] as const)
		test(`an earlier version of ${path} brought back while only the stand-in is here: everybody has it, and nothing is kept apart`, async () => {
			laptop.fs.put(path, old);
			await world.settle();
			await onDemand({ [path]: newer });
			const id = phone.engine.fileIdOf(path)!;
			const oldest = (await phone.engine.api.versions(id)).versions.at(-1)!.version;
			expect(await phone.engine.restoreVersion(id, oldest)).toBe(path);
			await world.settle();
			for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [path]: old });
			expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
		});

	test('the vault has all the conflict copies it may have: a stand-in waits for none', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		for (let i = 0; i < LIMITS.conflictsInVault; i++) laptop.fs.put(`Old/${i} (conflict Kim 2026-01-02 0304).txt`, `${i}`);
		await world.settle();
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await world.settle();
		expect([inFolder(phone.fs), keptApart(phone.fs)]).toEqual([{ [PATH]: 'line 1\n' }, { [PATH]: 'line 2\n' }]);
	}, 60_000);
});

describe('a program that had read the whole file saves it over the stand-in', () => {
	const PATH = 'P/list.csv';
	const ROWS = ['name,pieces', 'milk,1', 'eggs,12', 'bread,2', 'salt,1'];
	const table = (...rows: string[]) => rows.map((row) => `${row}\n`).join('');
	const WHOLE = table(...ROWS);

	/** What everybody has once `text` was saved over the stand-in, and what is kept apart. */
	async function saved(text: string, whole = WHOLE) {
		await onDemand({ [PATH]: whole });
		phone.fs.put(PATH, text);
		phone.engine.fileChanged(PATH);
		await world.settle();
		expect(inFolder(phone.fs)).toEqual(inFolder(laptop.fs));
		expect(inFolder(sam.fs)).toEqual(inFolder(laptop.fs));
		return { all: laptop.fs.text(PATH), apart: Object.values(keptApart(phone.fs)), told: told().length };
	}

	const EDITS: [string, string][] = [
		['with a row more at the end', `${WHOLE}rice,1\n`],
		['with a row more in the middle', WHOLE.replace('eggs', 'rice,1\neggs')],
		['with a word changed in the middle', WHOLE.replace('eggs,12', 'eggs,6')],
		['written anew, with a row changed and one more', `${WHOLE.replace('bread,2', 'bread,1')}rice,1\n`]
	];
	for (const [what, text] of EDITS)
		test(`${what}: it is an edit like any other, for everybody`, async () => {
			expect(await saved(text)).toEqual({ all: text, apart: [], told: 0 });
			// And from there on it merges: the file is known as everybody has it.
			expect(phone.store.data.get(`base:${phone.engine.fileIdOf(PATH)}`)).toBe(text);
		});

	test('while it comes down as she opens it: an edit too', async () => {
		await onDemand({ [PATH]: WHOLE });
		const file = phone.engine.api.file.bind(phone.engine.api);
		phone.engine.api.file = async (fileId) => {
			const answer = await file(fileId);
			phone.fs.put(PATH, `${WHOLE}rice,1\n`);
			return answer;
		};
		expect(await phone.engine.downloadNow(PATH)).toBe(true);
		phone.engine.api.file = file;
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: `${WHOLE}rice,1\n` });
		expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
	});

	test('a table of its own is kept apart', async () => {
		const own = table('name,pieces', 'soap,1', 'eggs,12', 'towels,2');
		expect(await saved(own)).toEqual({ all: WHOLE, apart: [own], told: 1 });
	});

	test('a file of more than a megabyte with a line more: an edit; with another beginning: kept apart', async () => {
		const large = 'A line of a log that is long by now.\n'.repeat(30_000);
		expect(large.length).toBeGreaterThan(1024 * 1024);
		expect(await saved(`${large}more\n`, large)).toEqual({ all: `${large}more\n`, apart: [], told: 0 });
		await phone.engine.evictIdle(0);
		expect(phone.fs.text(PATH)).toBe('');
		const other = `B${large.slice(1)}more\nand more\n`;
		phone.fs.put(PATH, other);
		phone.engine.fileChanged(PATH);
		await world.settle();
		expect(laptop.fs.text(PATH)).toBe(`${large}more\n`);
		expect(Object.values(keptApart(phone.fs))).toEqual([other]);
	}, 30_000);

	const LONGER = `${WHOLE}${table('rice,3', 'oats,2', 'tea,1', 'soap,4', 'jam,2')}`;

	for (const [clock, hours] of [['', 0], [', with a clock that is an hour behind', -1]] as const)
		test(`as it was before somebody else changed it${clock}: their change stays, and what the program saved is kept apart`, async () => {
			await onDemand({ [PATH]: LONGER });
			const theirs = LONGER.replace('salt,1', 'salt,2');
			await Bun.sleep(5);
			sam.fs.put(PATH, theirs);
			sam.fs.files.get(PATH)!.mtime += hours * (DAY / 24);
			sam.engine.fileChanged(PATH);
			await world.settle();
			const text = LONGER.replace('eggs,12', 'eggs,6');
			phone.fs.put(PATH, text);
			phone.engine.fileChanged(PATH);
			await world.settle();
			for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: theirs });
			expect(keptApart(phone.fs)).toEqual({ [PATH]: text });
		});

	test('and only its name was changed meanwhile, by somebody else: an edit too', async () => {
		await onDemand({ [PATH]: LONGER });
		const NEW = 'P/shopping.csv';
		await sam.engine.idle();
		await sam.fs.rename(PATH, NEW);
		sam.engine.fileRenamed(PATH, NEW);
		await world.settle();
		const text = LONGER.replace('eggs,12', 'eggs,6');
		phone.fs.put(NEW, text);
		phone.engine.fileChanged(NEW);
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [NEW]: text });
		expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
	});

	test('and somebody else changes another row right before it goes up: everybody has both', async () => {
		await onDemand({ [PATH]: LONGER });
		const { api } = phone.engine;
		const commit = api.commit.bind(api);
		api.commit = async (ops, ...rest) => {
			api.commit = commit;
			sam.fs.put(PATH, LONGER.replace('jam,2', 'jam,3'));
			sam.engine.fileChanged(PATH);
			await sam.engine.idle();
			return commit(ops, ...rest);
		};
		phone.fs.put(PATH, LONGER.replace('eggs,12', 'eggs,6'));
		phone.engine.fileChanged(PATH);
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: LONGER.replace('eggs,12', 'eggs,6').replace('jam,2', 'jam,3') });
		expect([keptApart(phone.fs), told()]).toEqual([{}, []]);
	});
});

describe('a program that keeps the file open', () => {
	const PATH = 'P/run.log';

	test('on a disk that has it stay where it is meanwhile: nothing is told or copied, and the file is fetched now and then only, until the program lets go', async () => {
		const whole = 'an earlier line\n'.repeat(100);
		await onDemand({ [PATH]: whole });
		let isOpen = true;
		const { rename } = phone.fs;
		phone.fs.rename = async (from, to) => {
			if (isOpen && from === PATH) throw new Error('EPERM: operation not permitted');
			return rename.call(phone.fs, from, to);
		};
		let fetched = 0;
		const getChunk = phone.engine.api.getChunk.bind(phone.engine.api);
		phone.engine.api.getChunk = (hash) => (fetched++, getChunk(hash));
		let text = '';
		const errors = () => phone.events.filter((e) => e.type === 'error').length;
		for (let i = 2; i < 14; i++) {
			phone.fs.put(PATH, (text += `line ${i}\n`));
			phone.engine.fileChanged(PATH);
			await phone.engine.syncNow();
		}
		expect([fetched, errors(), told().length, keptApart(phone.fs)]).toEqual([1, 1, 1, {}]);
		// It isn't said to be synced meanwhile.
		expect(phone.engine.progress.incomplete.sample.map(({ path }) => path)).toEqual([PATH]);

		for (let minute = 1; minute <= 60; minute++) {
			days = minute / (24 * 60);
			await phone.engine.syncNow();
		}
		// (After 1, 3, 7, 15, 31 and 61 minutes.)
		expect([fetched, errors(), keptApart(phone.fs)]).toEqual([6, 6, {}]);
		expect(phone.fs.text(PATH)).toBe(text);

		isOpen = false;
		days += 1 / 24;
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: whole });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: text });
		expect(phone.events.filter((e) => e.type === 'unsaved').length).toBe(1);
		expect(phone.engine.progress.incomplete.failed).toBe(0);
	}, 30_000);

	test('and the folder is kept whole again, on a disk that has the file stay where it is: tried at once, and then now and then only, while others work', async () => {
		await onDemand({ [PATH]: 'an earlier line\n'.repeat(100) });
		const { rename } = phone.fs;
		phone.fs.rename = async (from, to) => (from === PATH ? Promise.reject(new Error('EPERM: operation not permitted')) : rename.call(phone.fs, from, to));
		let fetched = 0;
		const getChunk = phone.engine.api.getChunk.bind(phone.engine.api);
		phone.engine.api.getChunk = (hash) => (fetched++, getChunk(hash));
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await phone.engine.syncNow();
		await phone.engine.setDeviceMode('P', 'keep');
		for (let i = 0; i < 5; i++) {
			laptop.fs.put('Other.md', `text ${i}\n`);
			laptop.engine.fileChanged('Other.md');
			await laptop.engine.syncNow();
			await phone.engine.syncNow();
		}
		expect([fetched, phone.fs.text(PATH)]).toEqual([2, 'line 2\n']);
		phone.fs.rename = rename;
		// (Chosen once more, it isn't waited for.)
		await phone.engine.setDeviceMode('P', 'keep');
		await world.settle();
		expect([phone.fs.text(PATH), keptApart(phone.fs)]).toEqual(['an earlier line\n'.repeat(100), { [PATH]: 'line 2\n' }]);
	}, 30_000);

	test('on a disk that is full as the whole file is to take the place it left: it is on demand as before, and nobody loses it', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		const { write } = phone.fs;
		phone.fs.write = async (path, pieces, where) => {
			if (path !== PATH) return write.call(phone.fs, path, pieces, where);
			await where?.();
			throw new Error('ENOSPC: no space left on device');
		};
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await world.settle();
		expect([laptop.fs.text(PATH), keptApart(phone.fs)]).toEqual(['line 1\n', { [PATH]: 'line 2\n' }]);
		phone.fs.write = write;
		await world.settle();
		expect(phone.fs.text(PATH)).toBe('');
		expect(await phone.engine.downloadNow(PATH)).toBe(true);
		await world.settle();
		for (const device of [laptop, phone, sam]) expect(inFolder(device.fs)).toEqual({ [PATH]: 'line 1\n' });
		expect(keptApart(phone.fs)).toEqual({ [PATH]: 'line 2\n' });
		expect(phone.events.filter((e) => e.type === 'unsaved').length).toBe(1);
	});

	test('opened by her meanwhile, it is tried at once', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		const { rename } = phone.fs;
		phone.fs.rename = async () => Promise.reject(new Error('EPERM: operation not permitted'));
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await phone.engine.syncNow();
		phone.fs.rename = rename;
		expect(await phone.engine.downloadNow(PATH)).toBe(true);
		expect([inFolder(phone.fs), keptApart(phone.fs)]).toEqual([{ [PATH]: 'line 1\n' }, { [PATH]: 'line 2\n' }]);
	});

	test('without a connection nothing is put off: it comes down with the first look after', async () => {
		await onDemand({ [PATH]: 'line 1\n' });
		cutOff = true;
		phone.fs.put(PATH, 'line 2\n');
		phone.engine.fileChanged(PATH);
		await phone.engine.syncNow();
		cutOff = false;
		await world.settle();
		expect([inFolder(phone.fs), keptApart(phone.fs)]).toEqual([{ [PATH]: 'line 1\n' }, { [PATH]: 'line 2\n' }]);
	});

	test('in a real folder: every line it writes after is kept, also those it writes where the file is by then', async () => {
		const LIST = 'Library/list.txt';
		const root = await mkdtemp(join(tmpdir(), 'added-to-'));
		const on = await library();
		let run: Run | undefined;
		try {
			const disk = new DiskFs(root);
			for (const [path, { bytes }] of on.freed.files) await disk.write(path, (async function* () { yield bytes; })());
			const at = join(root, 'Library', 'list.txt');
			run = startFrom(on.freed, on.pairing, () => disk);
			await run.ready;
			const program = await open(at, 'a');
			let lines = '';
			for (let i = 2; i < 6; i++) {
				await program.appendFile(`line ${i}\n`);
				lines += `line ${i}\n`;
				run.engine.fileChanged(LIST);
				await run.engine.syncNow();
			}
			await program.close();
			expect(await disk.readText(LIST)).toBe(LIBRARY[LIST]);
			expect(await disk.readText(`.oxidian/unsaved/${LIST}`)).toBe(lines);
			// Opened anew, the program goes on in the whole file.
			await appendFile(at, 'bread\n');
			run.engine.fileChanged(LIST);
			await settle(on, run);
			expect(on.arthur.fs.text(LIST)).toBe(`${LIBRARY[LIST]}bread\n`);
			expect(run.events.filter((e) => e.type !== 'unsaved')).toEqual([]);
		} finally {
			await run?.engine.stop();
			await on.world.stop();
			await rm(root, { recursive: true, force: true });
		}
	}, 30_000);
});

/** The same on a disk that takes a file's place step by step, for the moments at which Obsidian may end. */
describe('Obsidian ends', () => {
	const LIST = 'Library/list.txt';
	const free = (run: Run) => run.engine.evictIdle(0);
	let on: OnDemand;
	beforeEach(async () => {
		on = await library();
	});
	afterEach(() => on.world.stop());

	/** `state` with `text` in the list, as a program leaves it while Obsidian is closed. */
	const written = (state: DeviceState, text: string): DeviceState => ({ ...state, files: new Map(state.files).set(LIST, { bytes: new TextEncoder().encode(text), mtime: state.files.get(LIST)!.mtime + 5000 }) });

	/** Obsidian starts again on `state`. @returns what is wrong then, for either person, and what is kept apart */
	async function next(state: DeviceState, files: Files = LIBRARY) {
		const run = startFrom(state, on.pairing);
		await run.ready;
		await settle(on, run);
		await run.engine.stop();
		return { wrong: wrongIn(on, run, files), kept: keptApart(run.fs), told: run.events.filter((e) => e.type === 'unsaved').length };
	}

	test('at any step of the whole file coming down: it is whole for everybody at the next start, the line is kept once, and she is told', async () => {
		const from = written(on.freed, 'bread\n');
		const run = startFrom(from, on.pairing);
		run.power.arm();
		await run.ready;
		await run.engine.idle();
		run.end();
		// (Of other files only the records of those looked at again, while they are new: how many there are depends on how long this took.)
		const moments = momentsOf(run.power.steps).filter((m) => !m || !/Notes\/|fid:|store (position|edit|device-)|tree:(?!Library\/list)/.test(m.what));
		expect(moments.map((m) => m?.what)).toContain(`move ${LIST}`);
		// (She is told as the line is moved. Ended before the whole file is recorded, that may have been too short to be read: once more.)
		const recorded = moments.findIndex((m, i) => m?.what === `store tree:${LIST}` && moments.slice(0, i).some((before) => before?.what === `rename ${LIST}`));
		const toldBefore = (moment: (typeof moments)[number]) => moments.indexOf(moment) >= recorded;
		for (const moment of moments) expect([moment, await next(await closedAt(from, on.pairing, null, moment))]).toEqual([moment, { wrong: [], kept: { [LIST]: 'bread\n' }, told: toldBefore(moment) ? 0 : 1 }]);
	}, 120_000);

	test('as the file has just been emptied, and a program adds a line before the next start: the line is kept, and the file is whole', async () => {
		const left = await closedAt(on.whole, on.pairing, free, { what: `rename ${LIST}` });
		expect(left.files.get(LIST)!.bytes.length).toBe(0);
		expect(await next(written(left, 'bread\n'))).toEqual({ wrong: [], kept: { [LIST]: 'bread\n' }, told: 1 });
	}, 30_000);

	test('as the file is about to be emptied, and a program adds a line before the next start: it goes on in the file, for everybody', async () => {
		const left = await closedAt(on.whole, on.pairing, free, { what: `write ${LIST}${UNFINISHED}` });
		const more = `${LIBRARY[LIST]}bread\n`;
		expect(await next(written(left, more), { ...LIBRARY, [LIST]: more })).toEqual({ wrong: [], kept: {}, told: 0 });
	}, 30_000);

	const LONG = 'milk\neggs\nbread\nsalt\nrice\n';
	const CHANGED = LONG.replace('bread', 'butter');

	test('as the file is about to be emptied, and a word in the middle of it is changed before the next start: everybody has that', async () => {
		await on.world.stop();
		on = await library({ ...LIBRARY, [LIST]: LONG });
		const left = await closedAt(on.whole, on.pairing, free, { what: `write ${LIST}${UNFINISHED}` });
		// (Somebody else's change of another line meanwhile stays: it's an edit of the text that was here.)
		on.arthur.fs.put(LIST, LONG.replace('rice', 'pasta'));
		await on.arthur.engine.syncNow();
		expect(await next(written(left, CHANGED), { ...LIBRARY, [LIST]: CHANGED.replace('rice', 'pasta') })).toEqual({ wrong: [], kept: {}, told: 0 });
	}, 30_000);

	for (const [what, text] of [['a line is added', `${LONG}more\n`], ['a word is changed too', `${CHANGED}more\n`]])
		test(`as the whole file has just taken the place of its stand-in, and ${what} before the next start: everybody has that`, async () => {
			await on.world.stop();
			on = await library({ ...LIBRARY, [LIST]: LONG });
			const left = await closedAt(on.freed, on.pairing, (run) => run.engine.downloadNow(LIST), { what: `rename ${LIST}` });
			expect(new TextDecoder().decode(left.files.get(LIST)!.bytes)).toBe(LONG);
			expect(await next(written(left, text), { ...LIBRARY, [LIST]: text })).toEqual({ wrong: [], kept: {}, told: 0 });
		}, 30_000);

	test('as the whole file is to take the place of its stand-in, after somebody else changed it: what a program saves then, as it was before, takes nothing of theirs out', async () => {
		await on.world.stop();
		const before = `${LONG}oats\ntea\nsoap\njam\n`;
		on = await library({ ...LIBRARY, [LIST]: before });
		const [theirs, hers] = [before.replace('rice', 'pasta'), before.replace('bread', 'butter')];
		on.arthur.fs.put(LIST, theirs);
		await on.arthur.engine.syncNow();
		const left = await closedAt(written(on.freed, 'more\n'), on.pairing, null, { what: `move ${LIST}` });
		expect(left.files.has(LIST)).toBe(false);
		const run = startFrom(left, on.pairing);
		await run.ready;
		await settle(on, run);
		expect([run.fs.text(LIST), run.engine.placeholderOf(LIST) !== null]).toEqual(['', true]);
		run.fs.put(LIST, hers);
		run.engine.fileChanged(LIST);
		await settle(on, run);
		expect([on.arthur.fs.text(LIST), run.fs.text(LIST)]).toEqual([theirs, theirs]);
		expect(Object.values(keptApart(run.fs)).sort()).toEqual([hers, 'more\n'].sort());
		await run.engine.stop();
	}, 30_000);

	test('as a large text is about to be emptied, which nobody touches: nothing of it is fetched', async () => {
		await on.world.stop();
		const files = { ...LIBRARY, [LIST]: 'A line of a list that is long by now.\n'.repeat(30_000) };
		on = await library(files);
		const left = await closedAt(on.whole, on.pairing, free, { what: `write ${LIST}${UNFINISHED}` });
		const run = startFrom(left, on.pairing);
		run.offline = true;
		await run.engine.syncNow().catch(() => {});
		// (It is known to be here, also without a connection.)
		expect(run.engine.placeholderOf(LIST)).toBeNull();
		run.events.length = 0;
		run.offline = false;
		run.engine.nudge();
		await run.ready;
		await settle(on, run);
		expect([run.chunks, wrongIn(on, run, files), run.events]).toEqual([0, [], []]);
		await run.engine.stop();
	}, 30_000);

	test('as a canvas is about to be emptied, and half of it is changed before the next start, another card by somebody else: everybody has both', async () => {
		const BOARD = 'Library/board.canvas';
		await on.world.stop();
		on = await library({ ...LIBRARY, [BOARD]: canvas({ a: '1', b: '2', c: '3', d: '4', e: '5', f: '6' }) });
		const left = await closedAt(on.whole, on.pairing, free, { what: `write ${BOARD}${UNFINISHED}` });
		on.arthur.fs.put(BOARD, canvas({ a: '1', b: '2', c: '3', d: '4', e: '5', f: 'his' }));
		await on.arthur.engine.syncNow();
		left.files.set(BOARD, { bytes: new TextEncoder().encode(canvas({ a: 'hers', b: 'hers', c: 'hers', d: '4', e: '5', f: '6' })), mtime: left.files.get(BOARD)!.mtime + 5000 });
		expect(await next(left, { ...LIBRARY, [BOARD]: canvas({ a: 'hers', b: 'hers', c: 'hers', d: '4', e: '5', f: 'his' }) })).toEqual({ wrong: [], kept: {}, told: 0 });
	}, 30_000);
});
