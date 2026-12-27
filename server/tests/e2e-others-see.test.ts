import { afterEach, beforeEach, expect, test } from 'bun:test';
import { LIMITS, type OthersSee } from '@oxidian/protocol';
import { SyncEngine, type Ports } from '@oxidian/sync-client';
import { offline, online, randomBytes, until, World, type TestDevice } from './harness';

/**
 * `SyncEngine.othersSee`, held against what the other two really get. "Nobody" (false) has one ground only: the folder is closed,
 * and it's still where the server has it. Whatever else keeps a file private today is `unknown`.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

beforeEach(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	for (const d of [basia, carl]) await online(d);
	await world.settle();
});
afterEach(() => world.stop());

/** As the plugin asks: right after a look at everything. A folder ends in `/`. */
async function see(path: string, device = arthur): Promise<OthersSee> {
	await device.engine.flush({ waitMs: 0 });
	return now(path, device);
}
const now = async (path: string, device = arthur): Promise<OthersSee> => (await device.engine.othersSee([{ path, folder: path.endsWith('/') }])).get(path) ?? 'unknown';
const got = (path: string) => [basia, carl].some((d) => d.fs.files.has(path));
const bytes = (text: string) => new TextEncoder().encode(text);
const hide = (filter: string, who: 'everyone' | string[] = 'everyone') => ({ id: '', filter, who, level: 'hidden' as const });

async function start(settings: Partial<Ports>): Promise<void> {
	await arthur.engine.stop();
	arthur.engine = new SyncEngine({ ...(arthur.engine as unknown as { ports: Ports }).ports, ...settings });
	await online(arthur);
	await world.settle();
}

test('nobody, in a folder that is closed as a whole: and so it is, whatever a file there says', async () => {
	const { api } = arthur.engine;
	await api.setPathSetting('folder', 'Journal', 'hidden');
	await api.setRules([hide('file.inFolder("Closed")')]);
	const closed = ['Journal', 'journal/Deep', 'Closed', 'closed/Deep/er', '.scratch', '.scratch/deep', '.trash'];
	for (const folder of closed) {
		expect([folder, await see(`${folder}/`), await see(`${folder}/a.md`), await see(`${folder}/new/b.md`)]).toEqual([folder, false, false, false]);
	}
	arthur.fs.put('Shown.md', '![[p.png]]');
	for (const folder of closed) {
		arthur.fs.put(`${folder}/a.md`, '---\nPrivate: false\ntags: [open, shared]\n---\ntext #open');
		arthur.fs.put(`${folder}/p.png`, bytes(folder));
	}
	await world.settle();
	for (const folder of closed)
		for (const name of ['a.md', 'p.png']) expect([folder, name, got(`${folder}/${name}`), await see(`${folder}/${name}`)]).toEqual([folder, name, false, false]);
});

test('a rule that keeps out only some of the people, or only some of the files there: never nobody', async () => {
	const { api } = arthur.engine;
	for (const rule of [
		hide('file.inFolder("X")', [basia.info.personId]),
		hide('file.inFolder("X") && !file.hasTag("open")'),
		hide('file.inFolder("X") && !file.inFolder("X/Out")'),
		hide('file.inFolder("X") && file.ext != "pdf"'),
		hide('!file.hasTag("open")'),
		hide('file.folder == "X"'),
		hide('file.inFolder("X") && status != "open"'),
		{ ...hide('file.inFolder("X")'), level: 'read' as const }
	]) {
		await api.setRules([rule]);
		for (const path of ['X/', 'X/a.md']) expect([rule.filter, path, await see(path)]).not.toEqual([rule.filter, path, false]);
	}
	// The part that is left out is somebody else's, and what is beside it isn't.
	await api.setRules([hide('file.inFolder("X") && !file.inFolder("X/Out")')]);
	expect([await see('X/'), await see('X/In/'), await see('X/Out/')]).toEqual(['unknown', false, true]);
});

test('everybody, where nothing is closed: said before the file is there, while it waits, and after', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	for (const path of ['Work/', 'Journals/', 'New.md', 'Work/.scratch/']) expect([path, await see(path)]).toEqual([path, true]);
	arthur.fs.put('Work/just.md', 'text');
	expect([await see('Work/just.md'), got('Work/just.md')]).toEqual([true, false]);
	await world.settle();
	expect([await see('Work/just.md'), got('Work/just.md')]).toEqual([true, true]);
	// Somebody else's file, and a folder somebody else closed for theirs.
	expect(await see('Work/just.md', basia)).toBe(true);
	await basia.engine.api.setPathSetting('folder', 'Work', 'hidden');
	expect([await see('Work/', basia), await see('Work/just.md', basia), await see('Work/')]).toEqual([false, true, true]);
	expect(await see('Journal/', basia)).toBe(true);
});

test('what is private by its own words, or by the notes that show it, is unknown', async () => {
	arthur.fs.put('Work/own.md', '---\nPrivate: true\n---\nmine');
	arthur.fs.put('Pics/p.png', bytes('PICTURE'));
	arthur.fs.put('Diary.md', '---\nPrivate: true\n---\n![[p.png]]');
	await world.settle();
	expect([got('Work/own.md'), got('Pics/p.png')]).toEqual([false, false]);
	expect([await see('Work/own.md'), await see('Pics/p.png')]).toEqual(['unknown', 'unknown']);
	const { fileId } = (await arthur.engine.api.snapshot()).files.find((f) => f.path === 'Work/own.md')!;
	await arthur.engine.api.setPathSetting('file', fileId, 'hidden');
	expect(await see('Work/own.md')).toBe('unknown');
	// A note that shows it is written here, and the server doesn't know.
	arthur.fs.put('Shown.md', '![[p.png]]');
	expect(await now('Pics/p.png')).toBe('unknown');
	await world.settle();
	expect([got('Pics/p.png'), await see('Pics/p.png')]).toEqual([true, true]);
});

test('deletes that wait for the person keep the folder they are in unsure, and no other one', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	const paths = Array.from({ length: 30 }, (_, i) => `Diary/${i}.md`);
	for (const p of [...paths, 'Journal/a.md']) arthur.fs.put(p, p);
	arthur.fs.put('stays.txt', 'x');
	await world.settle();
	const all = async () => [await see('Diary/'), await see('Diary/3.md'), await see('Diary/new/'), await see('Journal/'), await see('Journal/new.md')];
	expect(await all()).toEqual([false, false, false, false, false]);
	for (const p of paths) await arthur.fs.remove(p, false);
	expect(await all()).toEqual(['unknown', 'unknown', 'unknown', false, false]);
	// One of them there again: the others wait still.
	arthur.fs.put('Diary/3.md', 'Diary/3.md');
	expect([await see('Diary/'), await see('Journal/')]).toEqual(['unknown', false]);
	arthur.engine.confirmDeletes();
	await world.settle();
	expect([await see('Diary/'), await see('Journal/')]).toEqual([false, false]);
});

test('files that wait to be sent anywhere, however long, keep no folder unsure', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	arthur.fs.put('Journal/a.md', 'mine');
	await world.settle();
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	for (const path of ['Work/1.md', 'Work/2.md', 'Journal/b.md']) {
		arthur.fs.put(path, path);
		arthur.engine.fileChanged(path);
	}
	expect([await now('Journal/'), await now('Journal/new.md')]).toEqual([false, false]);
	go();
	await world.settle();
	expect([got('Journal/b.md'), got('Work/1.md')]).toEqual([false, true]);
});

for (const folder of ['Mine', 'Mine/.own', '.scratch']) {
	test(`a file past the limit of conflict copies keeps no folder unsure, also while another device writes beside it: ${folder}`, async () => {
		const file = `${folder}/code/state.json`;
		const top = `${folder.split('/')[0]}/`;
		await arthur.engine.api.setPathSetting('folder', 'Mine', 'hidden');
		const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		let seed = 1;
		arthur.fs.put(file, randomBytes(3000, seed++));
		arthur.fs.put(`${folder}/plan.md`, 'plan');
		await world.settle();
		for (let i = 0; i <= LIMITS.conflictsPerFileDay; i++) {
			await offline(arthur);
			phone.fs.put(file, randomBytes(3000, seed++));
			await world.settle();
			arthur.fs.put(file, randomBytes(3000, seed++));
			await online(arthur);
			await world.settle();
		}
		expect(arthur.engine.progress.conflictCap?.paths).toEqual([file]);
		const asked = [top, `${folder}/`, `${folder}/code/`, `${folder}/new/x.md`, `${folder}/plan.md`, file];
		const said: unknown[] = [];
		for (const path of asked) said.push([path, await now(path)]);
		expect(said).toEqual(asked.map((path) => [path, false]));

		let going = true;
		const writes = (async () => {
			let i = 0;
			for (; going; i++) {
				phone.fs.put(`${folder}/live-${i % 7}.md`, `text ${i}`);
				phone.fs.put(`${folder}/code/${i}.bin`, randomBytes(500, 1000 + i));
				// (The disk of these tests tells nobody of a write.)
				await phone.engine.syncNow();
				await Bun.sleep(25);
			}
			return i;
		})();
		const answers: OthersSee[] = [];
		const here = () => [...arthur.fs.files.keys()].filter((path) => path.startsWith(`${folder}/code/`)).length;
		const before = here();
		for (let i = 0; i < 40; i++) {
			answers.push(await now(top));
			await Bun.sleep(15);
		}
		// They came in while the questions were asked.
		expect(here() - before).toBeGreaterThan(5);
		going = false;
		await writes;
		expect(answers.filter((answer) => answer !== false)).toEqual([]);
		await world.settle();
		expect([...basia.fs.files.keys(), ...carl.fs.files.keys()].filter((path) => path.startsWith(top))).toEqual([]);
	});
}

for (const [what, from, to] of [
	['it', 'Diary', 'Old'],
	['the folder it is in', 'Mine', 'Theirs/Mine']
] as const)
	test(`a closed folder is unsure from the moment another program moves ${what} away, also with a new one in its place`, async () => {
		const folder = from === 'Mine' ? 'Mine/Diary' : 'Diary';
		await arthur.engine.api.setPathSetting('folder', from, 'hidden');
		for (const name of ['a.md', 'b.md', 'c.png']) arthur.fs.put(`${folder}/${name}`, `${folder} ${name}`);
		await world.settle();
		expect(await now(`${folder}/`)).toBe(false);
		// (Nothing tells of it, and no look comes in between.)
		for (const path of [...arthur.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) {
			arthur.fs.files.set(to + path.slice(from.length), arthur.fs.files.get(path)!);
			arthur.fs.files.delete(path);
		}
		expect([await now(`${folder}/`), await now(`${folder}/deeper/`), await now(`${folder}/new.md`)]).toEqual(['unknown', 'unknown', 'unknown']);
		for (const name of ['a.md', 'b.md', 'c.png']) arthur.fs.put(`${folder}/${name}`, 'a new one of the same name');
		expect([await now(`${folder}/`), await now(`${folder}/new.md`)]).toEqual(['unknown', 'unknown']);
		await world.settle();
		// (The mark went along with the folder.)
		expect([await see(`${folder}/`), got(`${folder}/a.md`)]).toEqual([true, true]);
	});

test('moves into a folder, out of it or above it keep it unsure until the server has them; one elsewhere does not', async () => {
	for (const folder of ['Diary', 'Safe']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
	for (const path of ['Diary/a.md', 'Safe/b.md', 'Work/c.md', 'Work/d.md']) arthur.fs.put(path, path);
	await world.settle();
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	await arthur.fs.rename('Work/c.md', 'Diary/c.md');
	arthur.engine.fileRenamed('Work/c.md', 'Diary/c.md');
	expect([await now('Diary/'), await now('Diary/c.md'), await now('Safe/')]).toEqual(['unknown', 'unknown', false]);
	go();
	await world.settle();
	expect([await now('Diary/'), await now('Diary/c.md'), await now('Safe/')]).toEqual([false, false, false]);
});

test('a file of a closed folder that another device moved out of it keeps that folder unsure, before this one has read of it', async () => {
	for (const folder of ['Diary', 'Safe']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	for (const path of ['Diary/plan.md', 'Diary/other.md', 'Safe/b.md', 'Work/x.md']) arthur.fs.put(path, path);
	await world.settle();
	const hold = () => {
		let go!: () => void;
		const busy = new Promise<void>((resolve) => (go = resolve));
		(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
		return go;
	};
	let go = hold();
	await phone.fs.rename('Diary/plan.md', 'Work/plan.md');
	phone.engine.fileRenamed('Diary/plan.md', 'Work/plan.md');
	await phone.engine.syncNow();
	expect([await now('Diary/'), await now('Safe/')]).toEqual(['unknown', false]);
	go();
	await world.settle();
	expect([await now('Diary/'), await now('Safe/')]).toEqual([false, false]);

	// Whole folders, one after the other: the open one makes room for the closed one.
	go = hold();
	await phone.engine.syncNow();
	for (const [from, to] of [['Work', 'Work2'], ['Diary', 'Work']] as const) {
		for (const path of [...phone.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) await phone.fs.rename(path, to + path.slice(from.length));
		phone.engine.folderRenamed(from, to);
	}
	await phone.engine.syncNow();
	expect([await now('Work/'), await now('Diary/'), await now('Safe/')]).toEqual(['unknown', true, false]);
	go();
	await world.settle();
	expect([await now('Work/'), await now('Safe/')]).toEqual([false, false]);
});

for (const [n, over] of [[3, 1], [10, 1], [10, 9]] as const)
	for (const told of [true, false])
		test(`a closed folder is unsure once another program has begun to move it file by file: ${over} of ${n} gone, ${told ? 'told of' : 'not told of'}`, async () => {
			await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
			const files = Array.from({ length: n }, (_, i) => `Diary/${i}.md`);
			for (const path of files) arthur.fs.put(path, `${path} text`);
			await world.settle();
			const moves = (path: string) => {
				arthur.fs.files.set(path.replace('Diary', 'Old'), arthur.fs.files.get(path)!);
				arthur.fs.files.delete(path);
				if (told) arthur.engine.fileDeleted(path);
			};
			for (const path of files.slice(0, over)) moves(path);
			expect(await now('Diary/')).toBe('unknown');
			for (const path of files.slice(over)) moves(path);
			await world.settle();
			expect([await see('Diary/'), await see('Old/')]).toEqual([true, false]);
		});

test('a hidden folder that another program moves away keeps its mark: what is written there after that is closed', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Work/.own', 'hidden');
	for (const path of ['Work/a.md', 'Work/.own/x.md', 'Work/.own/y.md']) arthur.fs.put(path, `${path} text`);
	await world.settle();
	for (const name of ['x.md', 'y.md']) {
		arthur.fs.files.set(`Work/open/${name}`, arthur.fs.files.get(`Work/.own/${name}`)!);
		arthur.fs.files.delete(`Work/.own/${name}`);
	}
	expect(await now('Work/.own/')).toBe(false);
	(arthur.engine as unknown as { queuePass(): void }).queuePass();
	arthur.fs.put('Work/.own/new.md', 'mine');
	await world.settle();
	expect([await now('Work/.own/'), got('Work/.own/new.md')]).toEqual([false, false]);
});

for (const when of ['before', 'after', 'while'] as const)
	test(`a folder that is moved just ${when} the server answers is unsure`, async () => {
		await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		arthur.fs.put('Diary/a.md', 'x');
		await world.settle();
		const move = async () => {
			await arthur.fs.rename('Diary/a.md', 'Old/a.md');
			arthur.engine.folderRenamed('Diary', 'Old');
		};
		const { api } = arthur.engine;
		const ask = api.othersSee;
		let go: (() => void) | undefined;
		if (when === 'before') {
			// (The move waits as it's asked. By the time the answer is there it's over, and a new folder has the name.)
			const busy = new Promise<void>((resolve) => (go = resolve));
			(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
			arthur.fs.put('Diary/stays.md', 'y');
			await move();
		}
		api.othersSee = async (...asked) => {
			const answer = await ask(...asked);
			if (when !== 'before') await move();
			if (when !== 'after') {
				go?.();
				await world.settle();
				arthur.fs.put('Diary/new.md', 'z');
				await world.settle();
			}
			return answer;
		};
		expect(await now('Diary/')).toBe('unknown');
		api.othersSee = ask;
		await world.settle();
	});

for (const during of ['othersSee', 'changes'] as const)
	for (const [who, asked] of [
		['another program', 'Diary/'],
		['another device', 'Diary/'],
		['another device', 'Diary/New/'],
		['another device', 'Empty/']
	] as const)
		test(`a folder that ${who} moves, and that is dealt with here while the server is asked (${during}), is unsure: ${asked}`, async () => {
			for (const folder of ['Diary', 'Empty']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
			for (const path of ['Diary/a.md', 'Diary/b.md']) arthur.fs.put(path, path);
			const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
			await online(phone);
			await world.settle();
			const api = arthur.engine.api as unknown as Record<typeof during, (...asked: unknown[]) => Promise<unknown>>;
			const ask = api[during];
			let isMoved = false;
			api[during] = async (...asked) => {
				if (isMoved) return ask(...asked);
				isMoved = true;
				const answer = await ask(...asked);
				const device = who === 'another device' ? phone : arthur;
				for (const name of ['a.md', 'b.md']) {
					device.fs.files.set(`Old/${name}`, device.fs.files.get(`Diary/${name}`)!);
					device.fs.files.delete(`Diary/${name}`);
				}
				if (device === phone) {
					phone.engine.folderRenamed('Diary', 'Old');
					phone.engine.folderRenamed('Empty', 'Was empty');
				}
				await world.settle();
				expect(arthur.fs.files.has('Old/a.md')).toBe(true);
				return answer;
			};
			expect(await now(asked)).toBe('unknown');
			expect(isMoved).toBe(true);
			expect([await now(asked), await now('Old/')]).toEqual([true, false]);
		});

for (const when of ['before', 'while'] as const)
	test(`a closed folder with nothing in it that is moved ${when} the server is asked, and made anew, is unsure`, async () => {
		await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		await world.settle();
		expect(await now('Diary/')).toBe(false);
		let go: (() => void) | undefined;
		if (when === 'before') {
			const busy = new Promise<void>((resolve) => (go = resolve));
			(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
			arthur.engine.folderRenamed('Diary', 'Old');
		}
		const { api } = arthur.engine;
		const ask = api.othersSee;
		api.othersSee = async (...asked) => {
			const answer = await ask(...asked);
			if (when === 'while') arthur.engine.folderRenamed('Diary', 'Old');
			go?.();
			await world.settle();
			return answer;
		};
		expect(await now('Diary/')).toBe('unknown');
		api.othersSee = ask;
		expect([await now('Diary/'), await now('Old/')]).toEqual([true, false]);
	});

test('the only note of a closed folder is open and written in: the folder is closed all day, but not with another text in its place', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	arthur.fs.put('Journal/today.md', 'Up');
	await world.settle();
	const open = (await arthur.engine.openNote('Journal/today.md'))!;
	open.text.insert(2, ' early');
	await arthur.fs.writeText('Journal/today.md', 'Up early');
	arthur.engine.fileChanged('Journal/today.md');
	await world.settle();
	expect([await now('Journal/'), await now('Journal/New/')]).toEqual([false, false]);
	open.text.insert(8, ', and out');
	expect(await now('Journal/')).toBe('unknown');
	arthur.fs.files.set('Journal/today.md', { bytes: bytes('another file'), mtime: 5 } as never);
	expect(await now('Journal/')).toBe('unknown');
	open.close();
	await world.settle();
});

test('a file that another device only gave another name in its folder keeps no folder unsure but one that it left', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	for (const path of ['Diary/a.md', 'Diary/b.md', 'Diary/In/c.md', 'Diary/In/d.md']) arthur.fs.put(path, path);
	await world.settle();
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	for (const [from, to] of [['Diary/a.md', 'Diary/a new name.md'], ['Diary/In/c.md', 'Diary/c.md']] as const) {
		await phone.fs.rename(from, to);
		phone.engine.fileRenamed(from, to);
	}
	await phone.engine.syncNow();
	expect([await now('Diary/'), await now('Diary/In/')]).toEqual([false, 'unknown']);
	go();
	await world.settle();
});

for (const [what, asked] of [
	['a file of it', 'Diary/'],
	['the folder above it', 'Diary/New/'],
	['a folder in which this device knows nothing', 'Far/'],
	['a folder in which this device knows nothing, and reads of it by itself just then', 'Far/']
] as const)
	for (const nth of [1, 2] as const)
		test(`another device moves ${what} while the server is asked for the ${nth === 1 ? 'first' : 'second'} time, and this one is busy: unsure for this once`, async () => {
			for (const folder of ['Diary', 'Far']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
			const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
			await online(phone);
			for (const path of ['Diary/plan.md', 'Diary/other.md', 'Work/x.md']) arthur.fs.put(path, path);
			await world.settle();
			let go!: () => void;
			const busy = new Promise<void>((resolve) => (go = resolve));
			(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
			phone.fs.put('Far/new.md', 'made on the phone');
			await phone.engine.syncNow();

			const { api } = arthur.engine;
			const ask = api.othersSee;
			let times = 0;
			api.othersSee = async (...a) => {
				const answer = await ask(...a);
				if (++times !== nth) return answer;
				if (what === 'a file of it') {
					await phone.fs.rename('Diary/plan.md', 'Work/plan.md');
					phone.engine.fileRenamed('Diary/plan.md', 'Work/plan.md');
				} else {
					const from = asked.split('/')[0];
					for (const path of [...phone.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) await phone.fs.rename(path, `Old${path.slice(from.length)}`);
					phone.engine.folderRenamed(from, 'Old');
				}
				await phone.engine.syncNow();
				if (what.includes('by itself')) {
					go();
					await world.settle();
				}
				return answer;
			};
			expect(await now(asked)).toBe('unknown');
			api.othersSee = ask;
			expect(times).toBe(2);
			go();
			await world.settle();
			expect(await now(asked)).toBe(what === 'a file of it' ? false : true);
		});

test('a file that a look has only just found missing keeps its folder unsure', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	for (const name of ['a', 'b', 'c']) arthur.fs.put(`Diary/${name}.md`, name);
	await world.settle();
	const engine = arthur.engine as unknown as { sendUnseenMoves(...a: unknown[]): Promise<boolean>; queuePass(): void };
	const send = engine.sendUnseenMoves.bind(engine);
	let go!: () => void;
	const waits = new Promise<void>((resolve) => (go = resolve));
	let isThere = false;
	engine.sendUnseenMoves = async (...a) => ((isThere = true), await waits, send(...a));
	arthur.fs.files.delete('Diary/a.md');
	engine.queuePass();
	await until(() => isThere);
	arthur.fs.files.set('Diary/a.md', { ...arthur.fs.files.get('Diary/b.md')! });
	expect(await now('Diary/')).toBe('unknown');
	go();
	await world.settle();
});

test('a file that another device moved to where this one syncs nothing keeps its old folder here unsure, after a restart as well', async () => {
	await start({ exclusions: ['Kept'] });
	for (const folder of ['Diary', 'Safe']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	for (const path of ['Diary/plan.md', 'Diary/other.md', 'Safe/b.md']) arthur.fs.put(path, path);
	await world.settle();
	const move = async (from: string, to: string) => {
		await phone.fs.rename(from, to);
		phone.engine.fileRenamed(from, to);
		await world.settle();
	};
	await move('Diary/plan.md', 'Kept/plan.md');
	expect([await see('Diary/'), await see('Safe/')]).toEqual(['unknown', false]);
	await start({});
	expect([await see('Diary/'), await see('Safe/')]).toEqual(['unknown', false]);
	await move('Kept/plan.md', 'Diary/plan.md');
	expect([await see('Diary/'), await see('Safe/')]).toEqual([false, false]);
});

test('what could not be done here yet, or a log without an end, keeps it unsure; what others put in the log does not', async () => {
	for (const folder of ['Diary', 'Safe']) await arthur.engine.api.setPathSetting('folder', folder, 'hidden');
	for (const path of ['Diary/a.md', 'Safe/b.md']) arthur.fs.put(path, path);
	await world.settle();
	const engine = arthur.engine as unknown as { tree: { get(path: string): { fileId: string } }; retryRemote: Map<string, string>; readAhead: { to: number }; position: number };
	const { fileId } = engine.tree.get('Diary/a.md');
	engine.retryRemote.set(fileId, 'Work/a.md');
	expect([await now('Diary/'), await now('Safe/')]).toEqual(['unknown', false]);
	engine.retryRemote.delete(fileId);

	const { api } = arthur.engine;
	const read = api.changes;
	const from: number[] = [];
	// (Read on from where the last question got to, a few pages for each.)
	api.changes = async (since) => (from.push(since), { entries: [], next: since + 500, more: true });
	expect([await now('Diary/'), await now('Diary/')]).toEqual(['unknown', 'unknown']);
	expect([from.length, new Set(from).size]).toEqual([20, 20]);
	api.changes = read;
	engine.readAhead.to = -1;
	expect(await now('Diary/')).toBe(false);
});

test('before the first look at everything nothing is sure, and after a move that Obsidian was closed for neither', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	await arthur.engine.api.setPathSetting('folder', 'Safe', 'hidden');
	arthur.fs.put('Diary/a.md', 'x');
	arthur.fs.put('Safe/b.md', 'y');
	await world.settle();
	await arthur.engine.stop();
	arthur.fs.files.set('Old/a.md', arthur.fs.files.get('Diary/a.md')!);
	arthur.fs.files.delete('Diary/a.md');
	arthur.engine = new SyncEngine((arthur.engine as unknown as { ports: Ports }).ports);
	expect(await now('Diary/')).toBe('unknown');
	let look!: () => void;
	const list = arthur.fs.list.bind(arthur.fs);
	const waits = new Promise<void>((resolve) => (look = resolve));
	arthur.fs.list = async () => (await waits, list());
	const started = online(arthur);
	await until(() => (arthur.engine as unknown as { passing: boolean }).passing);
	expect([await now('Diary/'), await now('Safe/')]).toEqual(['unknown', 'unknown']);
	look();
	await started;
	await world.settle();
	expect([await now('Diary/'), await now('Old/'), await now('Safe/')]).toEqual([true, false, false]);
});

test('a folder that is not kept on this device, or that never leaves it: unknown', async () => {
	arthur.fs.put('Off/plan.md', '---\nPrivate: true\n---\nold');
	arthur.fs.put('Off/table.csv', 'x');
	await world.settle();
	await arthur.engine.setDeviceMode('Off', 'skip');
	await world.settle();
	expect([await see('Off/'), await see('Off/plan.md'), await see('Off/never.md')]).toEqual(['unknown', 'unknown', 'unknown']);
	await arthur.engine.api.setPathSetting('folder', 'Code', 'hidden');
	expect(await see('Code/')).toBe(false);
	arthur.fs.put('Code/.git/config', 'x');
	expect([await see('Code/'), await see('Code/new.ts')]).toEqual(['unknown', 'unknown']);
	await start({ exclusions: ['Code', 'Kept'], deviceFiles: ['Mine only'] });
	for (const path of ['Code/', 'Kept/', 'Kept/a.md', 'Mine only/', 'Mine only/a.md', 'node_modules/x.js']) expect([path, await see(path)]).toEqual([path, 'unknown']);
});

test('the settings folder is everybody’s in part: never nobody', async () => {
	await arthur.engine.api.setRules([hide('file.inFolder("")')]);
	for (const device of [arthur, basia])
		for (const path of ['.obsidian/', '.obsidian/plugins/tasks/', '.obsidian/plugins/tasks/data.json', '.obsidian/snippets/a.css']) expect([path, await see(path, device)]).toEqual([path, 'unknown']);
	expect(await see('any.md')).toBe(false);
});

test('a closed folder that was moved here, and the server does not know yet: its old place is not sure', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	arthur.fs.put('Diary/a.md', 'x');
	await world.settle();
	expect(await see('Diary/')).toBe(false);
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	await arthur.fs.rename('Diary/a.md', 'Old/a.md');
	arthur.engine.folderRenamed('Diary', 'Old');
	expect(await now('Diary/')).toBe('unknown');
	go();
	await world.settle();
	expect([await see('Diary/'), await see('Old/')]).toEqual([true, false]);
	arthur.fs.put('Diary/new.md', 'text');
	await world.settle();
	expect([got('Diary/new.md'), got('Old/a.md')]).toEqual([true, false]);
});

test('a server from before the question, or none at all: unknown', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	expect(await see('Journal/')).toBe(false);
	const { api } = arthur.engine;
	const { othersSee } = api;
	for (const answer of [() => Promise.reject(new Error('404')), async () => new Uint8Array(), async () => ({ files: { Journal: false } }), async () => ({ folders: { Journal: { seen: false } } })]) {
		api.othersSee = answer as never;
		expect(await now('Journal/')).toBe('unknown');
	}
	api.othersSee = othersSee;
	expect(await now('Journal/')).toBe(false);
});

test('nobody means nobody who joins later, too: alone in the vault, or with a rule for each of the others, only a closed folder is', async () => {
	const { api } = arthur.engine;
	await api.setRules([hide('file.inFolder("Named")', [basia.info.personId, carl.info.personId]), hide('file.inFolder("Closed")')]);
	await api.setPathSetting('folder', 'Journal', 'hidden');
	const invitation = await api.invite('person');
	expect([await see('Named/'), await see('Closed/'), await see('Journal/')]).toEqual(['unknown', false, false]);
	for (const d of [basia, carl]) await api.removePerson(d.info.personId);
	const folders: [string, OthersSee][] = [['Named', 'unknown'], ['Work', 'unknown'], ['Closed', false], ['Journal', false], ['.scratch', false]];
	for (const [folder, says] of folders) {
		expect([folder, await see(`${folder}/`), await see(`${folder}/a.md`)]).toEqual([folder, says, says]);
		arthur.fs.put(`${folder}/a.md`, 'text');
	}
	await world.settle();
	const dora = await world.join(invitation, 'Dora', "Dora's laptop", 'Dora');
	await online(dora);
	await world.settle();
	expect(folders.filter(([folder]) => dora.fs.files.has(`${folder}/a.md`)).map(([folder]) => folder)).toEqual(['Named', 'Work']);
});

test('whatever a question asks, the server reads little for it', async () => {
	const { api } = arthur.engine;
	for (let i = 0; i < 40; i++) {
		arthur.fs.put(`Pics/${i}.png`, bytes(`picture ${i}`));
		arthur.fs.put(`Pics/${i}.md`, `---\nPrivate: true\n---\n![[${i}.png]]`);
	}
	await world.settle();
	const { sharing } = world.server.core(world.vault) as unknown as { sharing: { sql: { all(q: string, ...p: unknown[]): unknown[] } } };
	const { all } = sharing.sql;
	const asked: string[] = [];
	sharing.sql.all = (q, ...p) => {
		asked.push(q);
		return all(q, ...p);
	};
	try {
		const pictures = Array.from({ length: 40 }, (_, i) => `Pics/${i}.png`);
		expect(new Set(Object.values((await api.othersSee(pictures, [])).files))).toEqual(new Set<OthersSee>(['unknown']));
		expect(asked.length).toBeGreaterThan(30);
		expect(asked.length).toBeLessThan(200);
		// None that goes through the whole list of files.
		expect(asked.filter((q) => / FROM files\b/.test(q) && !/ WHERE (path_key|file_id) = \?| WHERE log_due /.test(q))).toEqual([]);
	} finally {
		sharing.sql.all = all;
	}
});

test('a question in a vault of very many people: past the rows it may read, unknown', async () => {
	const { people } = world.server.core(world.vault) as unknown as { people: { others(person: string): string[] } };
	const others = people.others.bind(people);
	people.others = (person) => [...others(person), ...Array.from({ length: 97 }, (_, i) => `nobody${i}`)];
	const paths = Array.from({ length: 200 }, (_, i) => `.scratch/${i}.md`);
	const { files } = await arthur.engine.api.othersSee(paths, []);
	expect([files['.scratch/0.md'], files['.scratch/99.md'], files['.scratch/100.md'], files['.scratch/199.md']]).toEqual([false, false, 'unknown', 'unknown']);
});
