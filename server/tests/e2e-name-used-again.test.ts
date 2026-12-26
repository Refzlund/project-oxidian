import { afterEach, describe, expect, test } from 'bun:test';
import type { LogEntry } from '@oxidian/protocol';
import { SyncEngine, type ByteHash, type MemoryFs, type Ports, type SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * A name that a deleted file had is given to another file: by a rename, or to a new one. Without a connection it ends for everybody as it
 * would have with one: each file is the one it was, and what was deleted is gone.
 */
type MemoryFile = NonNullable<ReturnType<MemoryFs['files']['get']>>;
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
/** The phone reaches no server, or it takes this long to answer (ms). */
let cut = false;
let slow = 0;
/** What the phone hears at once by, when something changes. */
let line: WebSocket;
/** The server takes the phone's next rename, and the connection goes before it can say so. */
let unheard = false;
/** The server fails over what the phone asks of it here. */
let fails: (url: string, body: string) => boolean = () => false;
/** What happens on the phone as it asks something of the server. */
let during: (url: string, body: string) => unknown = () => {};
/** What the phone hears of the log, in place of what the server says. */
let told: (entries: LogEntry[]) => LogEntry[] = (entries) => entries;
afterEach(() => world.stop());

/**
 * @param hers - files of Basia's
 * @param demand - folders that are on demand on the phone, from before the files come: it has stand-ins of them
 * @returns everybody's devices, with an agent's machine that sees `On` and `Off` when that is asked for
 */
async function start(files: Record<string, string>, { others = 40, agent = false, hers = {} as Record<string, string>, demand = [] as string[] } = {}): Promise<TestDevice[]> {
	[cut, slow, unheard, fails, during, told] = [false, 0, false, () => false, () => {}, (entries) => entries];
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		fetch: (async (...request: Parameters<typeof fetch>) => {
			if (cut) throw new TypeError('no connection');
			if (slow) await Bun.sleep(slow);
			const [url, body] = [String(request[0]), String(request[1]?.body)];
			if (fails(url, body)) return new Response('{"error":"server-error"}', { status: 500 });
			await during(url, body);
			if (cut) throw new TypeError('no connection');
			const answer = await fetch(...request);
			if (answer.ok && url.includes('/changes?')) {
				const page = (await answer.json()) as { entries: LogEntry[] };
				return Response.json({ ...page, entries: told(page.entries) });
			}
			if (!unheard || !String(request[1]?.body).includes('"rename"')) return answer;
			cut = true;
			throw new TypeError('no connection');
		}) as typeof fetch,
		socket: (url) => (line = new WebSocket(url)) as unknown as SocketLike
	});
	await online(phone);
	const all = [laptop, basia, phone];
	if (agent) {
		const made = await makeAgent(laptop, 'Claude', [{ path: 'On', level: 'edit' }, { path: 'Off', level: 'edit' }]);
		all.push(await joinAgent(world, made, ['On', 'Off']));
	}
	for (const top of demand) await phone.engine.setDeviceMode(top, 'demand');
	for (let i = 0; i < others; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	for (const [path, text] of Object.entries(hers)) basia.fs.put(path, text);
	await world.settle(3);
	const standIns = Object.keys(files).filter((path) => demand.some((top) => path.startsWith(`${top}/`)));
	expect(phone.engine.placeholders().sort()).toEqual(standIns.sort());
	return all;
}

// ── What is done on the phone, as Obsidian tells of it ──
const move = async (from: string, to: string) => (await phone.fs.rename(from, to), phone.engine.fileRenamed(from, to));
const make = (path: string, text: string) => (phone.fs.put(path, text), phone.engine.fileCreated(path, text.length));
const edit = (path: string, text: string) => (phone.fs.put(path, text), phone.engine.fileChanged(path));
function remove(path: string): MemoryFile {
	const file = phone.fs.files.get(path)!;
	phone.fs.files.delete(path);
	phone.engine.fileDeleted(path, { size: file.bytes.length, mtime: file.mtime });
	return file;
}
/** Out of the trash again. */
const restore = (path: string, file: MemoryFile) => (phone.fs.files.set(path, file), phone.engine.fileCreated(path, file.bytes.length));
/** The look at a stand-in that is gone comes a moment later: it may turn up elsewhere. */
async function looked(): Promise<void> {
	await phone.engine.idle();
	await Bun.sleep(1_200);
	await phone.engine.idle();
}
/** @param late - a file that came down as the folder was renamed, so it's at the old name still */
async function moveFolder(from: string, to: string, late?: string): Promise<void> {
	const here = [...phone.fs.files.keys()].filter((p) => p.startsWith(`${from}/`) && p !== late);
	for (const p of here) await phone.fs.rename(p, to + p.slice(from.length));
	phone.engine.folderRenamed(from, to);
	for (const p of here) phone.engine.fileRenamed(p, to + p.slice(from.length));
}

/** The connection is back, and everybody has heard of everything. */
async function back(): Promise<void> {
	[cut, slow] = [false, 0];
	for (let i = 0; i < 2; i++) {
		await phone.engine.syncNow();
		await world.settle();
	}
}
/** Obsidian is closed on the phone and opened again, with a new engine over the same store and disk. */
async function closed(meanwhile: () => unknown = () => {}): Promise<void> {
	await offline(phone);
	await meanwhile();
	phone.engine = new SyncEngine((phone.engine as unknown as { ports: Ports }).ports);
}

/** Obsidian is killed on the phone in this moment, and is there again with what the store and the disk hold now. */
async function killed(): Promise<void> {
	const [store, files] = [structuredClone([...phone.store.data]), [...phone.fs.files]];
	cut = true;
	await closed(() => {
		phone.store.data.clear();
		phone.fs.files.clear();
		for (const [key, value] of store) phone.store.data.set(key, value);
		for (const [path, file] of files) phone.fs.files.set(path, file);
	});
}

/** Obsidian is opened there with the connection back. */
async function opened(): Promise<void> {
	cut = false;
	await online(phone);
	await back();
}

const listed = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && !f.path.startsWith('Other/') && !f.path.startsWith('.'));
/** The files with a setting of their own, by name. */
async function ofItsOwn(): Promise<string[]> {
	const has = new Set((await laptop.engine.api.pathSettings()).flatMap((s) => (s.kind === 'file' ? [s.target] : [])));
	return (await listed()).flatMap((f) => (has.has(f.fileId) ? [f.path] : [])).sort();
}
/** Every file of the server's, by the id it had when that was asked for first ('new' for one made since). */
async function known(): Promise<() => Promise<Record<string, string>>> {
	const was = new Map((await listed()).map((f) => [f.fileId, f.path]));
	return async () => Object.fromEntries((await listed()).map((f) => [f.path, was.get(f.fileId) ?? 'new'] as const).sort(([a], [b]) => a.localeCompare(b)));
}
const texts = (d: TestDevice, part = '') => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith(part) && !p.startsWith('Other/') && !p.startsWith('.')).sort().map((p) => [p.slice(part.length), d.fs.text(p)]));

/** One thing a person does: renames, deletes or makes a file or folder of these names. */
type Step = ['mv', string, string] | ['rm', string] | ['new', string];

/** Every chain of up to `length` steps, from two known files, in which a deleted one's name is another's after. */
function chains(length: number, names = ['A', 'B', 'C'], known = ['A', 'B']): Step[][] {
	const out: Step[][] = [];
	const go = (at: string[], steps: Step[], free: string[], used: boolean) => {
		if (used) out.push(steps);
		if (steps.length === length) return;
		const to = names.filter((name) => !at.includes(name));
		for (const x of at) for (const y of to) go(at.map((z) => (z === x ? y : z)), [...steps, ['mv', x, y]], free, used || free.includes(y));
		for (const x of at) go(at.filter((z) => z !== x), [...steps, ['rm', x]], [...free, x], used);
		if (!steps.some(([what]) => what === 'new')) for (const y of to) go([...at, y], [...steps, ['new', y]], free, used || free.includes(y));
	};
	go(known, [], [], false);
	return out;
}

/** The name that A was deleted at, where a new file that was made at another one has it at the end. (A has a setting of its own, below.) */
function givenItsName(steps: Step[]): string | null {
	const at = new Map([['A', 'A'], ['B', 'B']]);
	let [place, born] = ['', ''];
	for (const [what, a, b] of steps) {
		if (what === 'new') {
			at.set(a, 'new');
			born = a;
		} else {
			if (what === 'mv') at.set(b, at.get(a)!);
			else if (at.get(a) === 'A') place = a;
			at.delete(a);
		}
	}
	return at.get(place) === 'new' && born !== place ? place : null;
}

/**
 * Where a new file is at the end that was made before A was deleted. In a folder it has the name of A's file, so without a connection it seems to be
 * that one. With one, others have it by then, unless both are told of within a second.
 */
function madeBeforeAWent(steps: Step[]): string | null {
	const at = new Map([['A', 'A'], ['B', 'B']]);
	let went = false;
	for (const [what, a, b] of steps) {
		if (what === 'new') at.set(a, 'new');
		else if (what === 'mv') at.set(b, at.get(a)!);
		else if (at.get(a) === 'A') went = [...at.values()].includes('new');
		if (what !== 'new') at.delete(a);
	}
	return went ? ([...at].find(([, which]) => which === 'new')?.[0] ?? null) : null;
}

describe('every short chain of renames, deletes and a new file ends without a connection as it does with one', () => {
	const all = chains(3);
	for (const kind of ['files', 'folders', 'files on demand'] as const)
		for (const ended of [false, true])
			test(`${kind}${ended ? ', Obsidian closed before the connection is back' : ''}`, async () => {
				const mine = all.filter((_, i) => i % (kind === 'files' ? 1 : 3) === (ended ? 1 : 0) % (kind === 'files' ? 1 : 3));
				// (Each chain with names and words of its own: one says nothing of another.)
				const own = (top: string, i: number) => ` ${top}${i}`;
				const path = (top: string, i: number, name: string) => `${top}/${i}/${name}${kind === 'folders' ? '/f' : ''}${own(top, i)}.${i % 2 ? 'md' : 'txt'}`;
				const files: Record<string, string> = {};
				for (const top of ['On', 'Off']) for (const i of mine.keys()) for (const name of ['A', 'B']) files[path(top, i, name)] = `---\nk: ${i}\n---\n${i} ${name}${own(top, i)}\n`;
				const everybody = await start(files, { others: mine.length * 5, agent: true, demand: kind === 'files on demand' ? ['On', 'Off'] : [] });
				// (As vaults are: some of the files have a setting of their own.)
				for (const { path: at, fileId } of await listed()) if (/\/A\b/.test(at)) await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
				// (Files kept whole and stand-ins, in every mix.)
				if (kind === 'files on demand')
					for (const top of ['On', 'Off'])
						for (const i of mine.keys()) for (const [j, name] of ['A', 'B'].entries()) if ((i >> (j + 1)) & 1) await phone.engine.downloadNow(path(top, i, name));
				await world.settle(3);
				const now = await known();

				const run = async (top: string) => {
					for (let n = 0; n < 3; n++) {
						for (const [i, steps] of mine.entries()) {
							const [what, a, b] = steps[n] ?? [];
							if (what === 'mv' && kind === 'folders') await moveFolder(`${top}/${i}/${a}`, `${top}/${i}/${b}`);
							else if (what === 'mv') await move(path(top, i, a), path(top, i, b!));
							else if (what === 'rm') remove(path(top, i, a!));
							else if (what === 'new') make(path(top, i, a!), `${i} made anew${own(top, i)}\n`);
						}
						await phone.engine.idle();
						// (A stand-in that is gone may turn up elsewhere: that is waited for.)
						if (kind === 'files on demand') await looked();
					}
				};
				await run('On');
				await world.settle(3);
				cut = true;
				await run('Off');
				if (ended) {
					await closed();
					cut = false;
					await online(phone);
				}
				await back();

				const ids = await now();
				const result = (top: string, i: number) => {
					const inIt = `${top}/${i}/`;
					const which = Object.entries(ids).filter(([p]) => p.startsWith(inIt)).map(([p, id]) => [p.slice(inIt.length), id.slice(inIt.length)]);
					const has = everybody.map((d) => (d === phone && kind === 'files on demand' ? Object.keys(texts(d, inIt)) : texts(d, inIt)));
					return JSON.parse(JSON.stringify({ which, texts: has }).replaceAll(own(top, i), '')) as { which: string[][]; texts: unknown[] };
				};
				for (const [i, steps] of mine.entries()) {
					const [off, on] = [result('Off', i), result('On', i)];
					const given = givenItsName(steps) ?? (kind === 'folders' ? madeBeforeAWent(steps) : null);
					if (given) {
						// (It's told of by its last name only, and waits to be shared. With a connection it was there before it had that one.)
						const file = path('', i, given).slice(`/${i}/`.length).replaceAll(own('', i), '');
						const others = everybody.flatMap((d, n) => (d === laptop || d === phone ? [] : [n]));
						expect([steps, others.map((n) => file in (off.texts[n] as object))]).toEqual([steps, others.map(() => false)]);
						for (const one of [off, on]) for (const n of others) one.texts[n] = Object.entries(one.texts[n] as object).filter(([p]) => p !== file);
					}
					expect([steps, off]).toEqual([steps, on]);
				}
			}, 120_000);
});

describe('something at the name of a deleted file', () => {
	for (const ext of ['md', 'csv']) {
		const [A, B] = [`A.${ext}`, `B.${ext}`];

		for (const connected of [true, false])
			test(`(${ext}) taken away and put back in one go, as programs save, ${connected ? 'with' : 'without'} a connection: it's the file it was`, async () => {
				await start({ [A]: 'a\n', [B]: 'b\n' });
				const now = await known();
				cut = !connected;
				remove(B);
				make(B, 'b, and more\n');
				// The other way: written beside it, then renamed to its name.
				make(`A~.${ext}`, 'a, and more\n');
				remove(A);
				await move(`A~.${ext}`, A);
				await phone.engine.idle();
				await back();
				expect(await now()).toEqual({ [A]: A, [B]: B });
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'a, and more\n', [B]: 'b, and more\n' });
			}, 30_000);

		// (A delete is counted with what else goes in that moment before it goes itself, about 300 ms: that is the span of a save.)
		for (const [wait, which] of [[30, 'the file it was'], [900, 'another']] as const)
			test(`(${ext}) made ${wait} ms after it was deleted: it's ${which}, without a connection as with one`, async () => {
				await start({ [`On/${B}`]: 'b\n', [`Off/${B}`]: 'b\n' });
				const now = await known();
				for (const top of ['On', 'Off']) {
					// (Nothing else is told of just before: what comes close together is looked at together, a moment later.)
					await Bun.sleep(100);
					cut = top === 'Off';
					remove(`${top}/${B}`);
					await Bun.sleep(wait);
					make(`${top}/${B}`, 'made anew\n');
					await phone.engine.idle();
				}
				await back();
				const id = (path: string) => (which === 'another' ? 'new' : path);
				expect(await now()).toEqual({ [`On/${B}`]: id(`On/${B}`), [`Off/${B}`]: id(`Off/${B}`) });
				for (const d of [laptop, basia, phone]) expect([texts(d, 'On/'), texts(d, 'Off/')]).toEqual([{ [B]: 'made anew\n' }, { [B]: 'made anew\n' }]);
			}, 30_000);

		test(`(${ext}) put back as it was, out of the trash: it was never deleted`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n' });
			const now = await known();
			cut = true;
			const file = remove(B);
			await phone.engine.idle();
			restore(B, file);
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [A]: A, [B]: B });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'a\n', [B]: 'b\n' });
		}, 30_000);

		for (const ended of [false, true])
			test(`(${ext}) written into, deleted, and out of the trash again${ended ? ' while Obsidian was closed' : ''}: it was never deleted, and has what was written`, async () => {
				await start({ [A]: 'a\n', [B]: 'b\n' });
				const now = await known();
				cut = true;
				edit(B, 'b\nwritten offline\n');
				await phone.engine.idle();
				const file = remove(B);
				await phone.engine.idle();
				if (ended) {
					await closed(() => phone.fs.files.set(B, file));
					await opened();
				} else {
					restore(B, file);
					await phone.engine.idle();
				}
				await back();
				expect(await now()).toEqual({ [A]: A, [B]: B });
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'a\n', [B]: 'b\nwritten offline\n' });
			}, 30_000);

		for (const how of ['at once', 'while sync is busy', 'without a connection'] as const)
			test(`(${ext}) another renamed to it in the same moment, ${how}: each is the file it was`, async () => {
				await start({ [A]: 'a\n', [B]: 'b\n', 'C/x.md': 'c\n', 'D/x.md': 'd\n' });
				const now = await known();
				cut = how === 'without a connection';
				slow = how === 'while sync is busy' ? 400 : 0;
				for (let i = 0; slow && i < 3; i++) {
					phone.fs.put(`Busy ${i}.txt`, `${i}`);
					phone.engine.fileCreated(`Busy ${i}.txt`, 1);
				}
				remove(B);
				await move(A, B);
				remove('D/x.md');
				await moveFolder('C', 'D');
				await phone.engine.idle();
				await back();
				const { 'Busy 0.txt': _0, 'Busy 1.txt': _1, 'Busy 2.txt': _2, ...rest } = await now();
				expect(rest).toEqual({ [B]: A, 'D/x.md': 'C/x.md' });
				for (const d of [laptop, basia, phone]) expect([d.fs.text(B), d.fs.text('D/x.md')]).toEqual(['a\n', 'c\n']);
			}, 30_000);

		test(`(${ext}) a new one that was there for a while, renamed to it in the moment it's deleted: a file of its own`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n' });
			const now = await known();
			cut = true;
			make(`Untitled.${ext}`, 'made\n');
			make(`Untitled 1.${ext}`, 'made too\n');
			await phone.engine.idle();
			await move(`Untitled 1.${ext}`, `Draft.${ext}`);
			await Bun.sleep(2_100);
			remove(A);
			await move(`Untitled.${ext}`, A);
			remove(B);
			await move(`Draft.${ext}`, B);
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [A]: 'new', [B]: 'new' });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'made\n', [B]: 'made too\n' });
		}, 30_000);

		test(`(${ext}) made while the server gives no answer to the delete: a file of its own`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n' });
			const now = await known();
			slow = 1_500;
			remove(B);
			await Bun.sleep(700);
			make(B, 'made anew\n');
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [A]: A, [B]: 'new' });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'a\n', [B]: 'made anew\n' });
		}, 30_000);

		describe(`(${ext}) others have written into the deleted one meanwhile`, () => {
			for (const ended of [false, true])
				test(`another has its name: both stay, each the file it was${ended ? ', Obsidian closed in between' : ''}`, async () => {
					await start({ [A]: 'a\n', [B]: 'b\n' });
					const now = await known();
					cut = true;
					remove(B);
					await phone.engine.idle();
					await move(A, B);
					await phone.engine.idle();
					laptop.fs.put(B, 'b\nwritten on the laptop\n');
					await laptop.engine.syncNow();
					if (ended) {
						await closed();
						await online(phone);
					}
					await back();
					expect(await now()).toEqual({ [B]: B, [`B 2.${ext}`]: A });
					for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [B]: 'b\nwritten on the laptop\n', [`B 2.${ext}`]: 'a\n' });
				}, 30_000);

			test('a new one has its name: both stay', async () => {
				await start({ [A]: 'a\n', [B]: 'b\n' });
				const now = await known();
				cut = true;
				remove(B);
				await phone.engine.idle();
				make(B, 'made anew\n');
				await phone.engine.idle();
				laptop.fs.put(B, 'b\nwritten on the laptop\n');
				await laptop.engine.syncNow();
				await back();
				expect(Object.values(await now()).sort()).toEqual([A, B, 'new']);
				for (const d of [laptop, basia, phone]) {
					expect(d.fs.text(B)).toBe('b\nwritten on the laptop\n');
					expect(Object.values(texts(d)).sort()).toEqual(['a\n', 'b\nwritten on the laptop\n', 'made anew\n']);
				}
			}, 30_000);

			test('nothing has its name: it comes back', async () => {
				await start({ [A]: 'a\n', [B]: 'b\n' });
				const now = await known();
				cut = true;
				remove(B);
				await phone.engine.idle();
				laptop.fs.put(B, 'b\nwritten on the laptop\n');
				await laptop.engine.syncNow();
				await back();
				expect(await now()).toEqual({ [A]: A, [B]: B });
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'a\n', [B]: 'b\nwritten on the laptop\n' });
			}, 30_000);
		});

		test(`(${ext}) others renamed or deleted it meanwhile: the one that has its name keeps it`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n', [`C.${ext}`]: 'c\n', [`D.${ext}`]: 'd\n' });
			const now = await known();
			cut = true;
			remove(B);
			remove(`D.${ext}`);
			await phone.engine.idle();
			await move(A, B);
			await move(`C.${ext}`, `D.${ext}`);
			await phone.engine.idle();
			await laptop.fs.rename(B, `E.${ext}`);
			laptop.engine.fileRenamed(B, `E.${ext}`);
			laptop.fs.files.delete(`D.${ext}`);
			laptop.engine.fileDeleted(`D.${ext}`);
			await laptop.engine.syncNow();
			await back();
			expect(await now()).toEqual({ [B]: A, [`D.${ext}`]: `C.${ext}`, [`E.${ext}`]: B });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [B]: 'a\n', [`D.${ext}`]: 'c\n', [`E.${ext}`]: 'b\n' });
		}, 30_000);

		test(`(${ext}) the server took a rename of it and its answer was lost, and it was deleted then: it is gone, and the new one stays`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n' });
			const now = await known();
			unheard = true;
			await move(A, `C.${ext}`);
			await until(() => cut);
			await phone.engine.idle();
			remove(`C.${ext}`);
			await phone.engine.idle();
			make(A, 'made anew\n');
			await phone.engine.idle();
			unheard = false;
			await closed();
			await opened();
			expect(await now()).toEqual({ [A]: 'new', [B]: B });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: 'made anew\n', [B]: 'b\n' });
		}, 30_000);
	}

	describe('a stand-in of a file on demand', () => {
		for (const ext of ['md', 'csv']) {
			const [A, B, C] = [`A.${ext}`, `S/B.${ext}`, 'S/C.md'];

			for (const ended of [false, true])
				test(`(${ext}) out of the trash again${ended ? ' while Obsidian was closed' : ''}: it was never deleted, and everybody has its text`, async () => {
					await start({ [B]: '---\nk: 1\n---\nthe text of B\n', [C]: 'c\n' }, { demand: ['S'] });
					const now = await known();
					cut = true;
					const file = remove(B);
					await looked();
					if (ended) {
						await closed(() => phone.fs.files.set(B, file));
						await opened();
					} else restore(B, file);
					await looked();
					await back();
					expect(await now()).toEqual({ [B]: B, [C]: C });
					for (const d of [laptop, basia]) expect(texts(d)).toEqual({ [B]: '---\nk: 1\n---\nthe text of B\n', [C]: 'c\n' });
					expect(phone.engine.placeholders().sort()).toEqual([B, C]);
				}, 30_000);

			for (const words of [false, true])
				test(`(${ext}) deleted, and its name given to a file kept whole${words ? '; written into elsewhere meanwhile: both stay' : ': it is gone'}`, async () => {
					await start({ [A]: 'a\n', [B]: 'b\n', [C]: 'c\n' }, { demand: ['S'] });
					const now = await known();
					cut = true;
					remove(B);
					await looked();
					await move(A, B);
					await phone.engine.idle();
					if (words) laptop.fs.put(B, 'b\nwritten on the laptop\n');
					await laptop.engine.syncNow();
					await back();
					expect(await now()).toEqual(words ? { [B]: B, [C]: C, [`S/B 2.${ext}`]: A } : { [B]: A, [C]: C });
					for (const d of [laptop, basia]) expect(texts(d)).toEqual(words ? { [B]: 'b\nwritten on the laptop\n', [`S/B 2.${ext}`]: 'a\n', [C]: 'c\n' } : { [B]: 'a\n', [C]: 'c\n' });
				}, 30_000);
		}

		test('deleted, and a new one made there, written into just as the connection is back: a file of its own', async () => {
			await start({ 'S/B.md': 'b\n' }, { demand: ['S'] });
			const now = await known();
			cut = true;
			remove('S/B.md');
			await looked();
			make('S/B.md', 'made anew\n');
			await phone.engine.idle();
			cut = false;
			edit('S/B.md', 'made anew, and more\n');
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ 'S/B.md': 'new' });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'S/B.md': 'made anew, and more\n' });
		}, 30_000);

		test('deleted, and a new one made there while more are being deleted, so that nothing has looked at any of them yet: a file of its own', async () => {
			const stay = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S/Stays ${i}.csv`, `${i}\n`]));
			await start({ ...stay, ...Object.fromEntries(['B.md', 'B.csv', '1.csv', '2.csv', '3.csv', '4.csv'].map((name) => [`S/${name}`, `${name}\n`])) }, { others: 80, demand: ['S'] });
			const now = await known();
			cut = true;
			remove('S/B.md');
			remove('S/B.csv');
			for (const n of [1, 2, 3, 4]) {
				await Bun.sleep(600);
				remove(`S/${n}.csv`);
			}
			for (const name of ['S/B.md', 'S/B.csv']) make(name, 'made anew\n');
			await looked();
			await back();
			expect(await now()).toEqual({ ...Object.fromEntries(Object.keys(stay).map((path) => [path, path])), 'S/B.csv': 'new', 'S/B.md': 'new' });
			for (const d of [laptop, basia]) expect(texts(d)).toEqual({ ...stay, 'S/B.csv': 'made anew\n', 'S/B.md': 'made anew\n' });
		}, 30_000);

		test('a property of it changed, deleted, and out of the trash again: it has the change and its text', async () => {
			await start({ 'S/B.md': '---\nk: 1\n---\nthe text of B\n' }, { demand: ['S'] });
			const now = await known();
			cut = true;
			edit('S/B.md', '---\nk: 2\n---\n');
			await phone.engine.idle();
			const file = remove('S/B.md');
			await looked();
			restore('S/B.md', file);
			await looked();
			await back();
			expect(await now()).toEqual({ 'S/B.md': 'S/B.md' });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'S/B.md': '---\nk: 2\n---\nthe text of B\n' });
		}, 30_000);

		for (const first of [false, true])
			test(`moved to the name of a deleted note that is written into elsewhere meanwhile: both stay${first ? ', also when another one moves as the connection is back' : ''}`, async () => {
				await start({ 'S/A.md': '---\nk: a\n---\na\n', 'S/B.md': 'b\n', 'S/C.md': 'c\n' }, { demand: ['S'] });
				const now = await known();
				cut = true;
				remove('S/B.md');
				await looked();
				await move('S/A.md', 'S/B.md');
				await phone.engine.idle();
				laptop.fs.put('S/B.md', 'b\nwritten on the laptop\n');
				await laptop.engine.syncNow();
				if (first) {
					cut = false;
					await move('S/C.md', 'S/D.md');
					await phone.engine.idle();
				}
				await back();
				expect(Object.values(await now()).sort()).toEqual(['S/A.md', 'S/B.md', 'S/C.md']);
				for (const d of [laptop, basia]) expect(Object.values(texts(d)).sort()).toEqual(['---\nk: a\n---\na\n', 'b\nwritten on the laptop\n', 'c\n']);
			}, 30_000);
	});

	// What a file is known by when it's back: where it was when it was deleted, which isn't always where the server has it, nor has it that name alone.
	for (const ended of [false, true])
		test(`put back where it was, with other files at its names before and since${ended ? '; Obsidian closed before the connection is back' : ''}`, async () => {
			const cases: { standIns: string; steps: string; want: Record<string, string> }[] = [
				{ standIns: '', steps: 'mv B C, rm C, back C', want: { A: 'A', C: 'B' } },
				{ standIns: 'B', steps: 'mv B C, rm C, back C', want: { A: 'A', C: 'B' } },
				{ standIns: '', steps: 'mv A D, rm B, rm D, new D, mv D B, rm B, back B', want: { B: 'B' } },
				{ standIns: 'AB', steps: 'rm A, mv B A, mv A C, back A', want: { A: 'A', C: 'B' } },
				{ standIns: 'B', steps: 'rm A, mv B A, mv A C, back A', want: { A: 'A', C: 'B' } },
				// (The moves that wait would say that this one is at C.)
				{ standIns: '', steps: 'rm A, mv B A, mv A C, back A', want: { A: 'A', C: 'B' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B D, back B, mv D A', want: { B: 'B', A: 'A' } },
				{ standIns: 'A', steps: 'rm A, mv B A, mv A C, back A', want: { A: 'A', C: 'B' } },
				{ standIns: '', steps: 'mv B C, rm C, mv A C, mv C D, new A, back C', want: { A: 'new', C: 'B', D: 'A' } },
				{ standIns: '', steps: 'mv B C, rm C, mv A C, mv C D, back C', want: { C: 'B', D: 'A' } },
				{ standIns: '', steps: 'mv B C, rm C, new B, back C', want: { A: 'A', B: 'new', C: 'B' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, mv B A, mv C B', want: { A: 'B', B: 'A' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, mv B D', want: { C: 'A', D: 'B' } },
				{ standIns: '', steps: 'mv A C, rm C, new C, mv C A, mv B C', want: { A: 'new, C', C: 'B' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, edit B', want: { B: 'B, edited', C: 'A' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, edit B, mv B A, mv C B', want: { A: 'B, edited', B: 'A' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, rm B, new B', want: { B: 'new', C: 'A' } },
				{ standIns: '', steps: 'rm B, mv A B, mv B C, back B, rm B, back B', want: { B: 'B', C: 'A' } },
				{ standIns: 'B', steps: 'mv A D, rm D, mv B A, rm A, back D, back A', want: { A: 'B', D: 'A' } },
				{ standIns: 'B', steps: 'mv A D, rm D, mv B A, rm A, back D, back A, mv D B', want: { A: 'B', B: 'A' } },
				{ standIns: 'B', steps: 'mv B C, mv A B, mv B D, mv C A, mv A B, mv D A', want: { A: 'A', B: 'B' } },
				{ standIns: 'B', steps: 'mv B C, rm C, mv A B', want: { B: 'A' } },
				{ standIns: 'B', steps: 'mv B C, rm C, new B', want: { A: 'A', B: 'new' } },
				{ standIns: 'B', steps: 'mv B C, rm C, new C', want: { A: 'A', C: 'new' } },
				{ standIns: 'A', steps: 'mv B D, rm D, mv A B, back D, mv D C', want: { B: 'A', C: 'B' } },
				{ standIns: 'B', steps: 'mv A D, mv D C, mv B D', want: { C: 'A', D: 'B' } },
				{ standIns: 'B', steps: 'mv B C, mv A B', want: { B: 'A', C: 'B' } },
				{ standIns: 'A', steps: 'mv A D, mv B C, mv C A, mv D B', want: { A: 'B', B: 'A' } },
				{ standIns: 'A', steps: 'mv A D, mv B A, mv D B, rm A, rm B, new D', want: { D: 'new' } },
				{ standIns: 'A', steps: 'mv A D, mv B A, mv D B, new D', want: { A: 'B', B: 'A', D: 'new' } }
			];
			const all = ['md', 'csv'].flatMap((ext) => cases.map((one, i) => ({ ...one, at: (name: string) => `${ext}${i}/${name}.${ext}` })));
			const files = Object.fromEntries(all.flatMap(({ at }) => ['A', 'B'].map((name) => [at(name), `---\nk: ${at(name)}\n---\n${at(name)}\n`])));
			await start(files, { others: 80, demand: [...new Set(all.map(({ at }) => at('').split('/')[0]))] });
			for (const { at, standIns } of all) for (const name of ['A', 'B']) if (!standIns.includes(name)) await phone.engine.downloadNow(at(name));
			await world.settle();
			const now = await known();
			cut = true;
			const trash = new Map<string, MemoryFile>();
			for (let n = 0; n < 7; n++) {
				for (const { at, steps } of all) {
					const [what, a, b] = steps.split(', ')[n]?.split(' ') ?? [];
					if (what === 'mv') await move(at(a), at(b));
					// (Back comes the one that was deleted there first.)
					else if (what === 'rm') trash.set(at(a), [trash.get(at(a)), remove(at(a))].find(Boolean)!);
					else if (what === 'new') make(at(a), `${at(a)} made anew\n`);
					else if (what === 'edit') edit(at(a), `${phone.fs.text(at(a))}edited\n`);
					else if (what === 'back') restore(at(a), trash.get(at(a))!);
				}
				await looked();
			}
			// (Each stand-in is known where it is, without a connection too.)
			expect(phone.engine.placeholders().filter((path) => !phone.fs.files.has(path))).toEqual([]);
			if (ended) {
				await closed();
				await opened();
			}
			await back();
			const ids = await now();
			for (const { at, steps, want } of all) {
				const inIt = at('').split('/')[0] + '/';
				const got = Object.fromEntries(Object.entries(ids).filter(([path]) => path.startsWith(inIt)));
				expect([steps, got]).toEqual([steps, Object.fromEntries(Object.entries(want).map(([name, id]) => [at(name), id.startsWith('new') ? 'new' : at(id[0])]))]);
				for (const [name, id] of Object.entries(want)) {
					// (Of a new one that has another name since, with where it was made.)
					const text = id.startsWith('new') ? `${at(id.split(', ')[1] ?? name)} made anew\n` : `${files[at(id[0])]}${id.endsWith('edited') ? 'edited\n' : ''}`;
					expect([steps, laptop.fs.text(at(name))]).toEqual([steps, text]);
				}
				expect([steps, Object.keys(texts(phone, inIt))]).toEqual([steps, Object.keys(texts(laptop, inIt))]);
			}
			expect(phone.engine.progress.state).toBe('idle');
		}, 60_000);

	describe('what is said of the one that was deleted holds up nothing else', () => {
		/** Whether anything still goes up from the phone and comes down to it. */
		const goesOn = async () => {
			make('From the phone.md', 'from the phone\n');
			laptop.fs.put('From the laptop.md', 'from the laptop\n');
			await laptop.engine.syncNow();
			await phone.engine.idle();
			await back();
			return [laptop.fs.files.has('From the phone.md'), phone.fs.files.has('From the laptop.md')];
		};

		test('written into here and deleted, and read-only by the time the connection is back: it stays, and the other is beside it', async () => {
			await start({ 'A.md': 'a\n' }, { hers: { 'B.md': 'b\n' } });
			const now = await known();
			cut = true;
			edit('B.md', 'b\nwritten on the phone\n');
			await phone.engine.idle();
			remove('B.md');
			await phone.engine.idle();
			await move('A.md', 'B.md');
			await phone.engine.idle();
			await basia.engine.api.setRules([{ id: 'ro', filter: 'file.name == "B.md" || file.name == "B"', who: 'everyone', level: 'read' }]);
			await back();
			expect(await goesOn()).toEqual([true, true]);
			expect(await now()).toMatchObject({ 'B.md': 'B.md', 'B 2.md': 'A.md' });
			for (const d of [laptop, basia, phone]) expect([d.fs.text('B.md'), d.fs.text('B 2.md')]).toEqual(['b\n', 'a\n']);
		}, 30_000);

		test('written into here and deleted, and read-only by then, with nothing at its name: it stays, and sync goes on', async () => {
			await start({ 'A.md': 'a\n' }, { hers: { 'B.md': 'b\n' } });
			const now = await known();
			cut = true;
			edit('B.md', 'b\nwritten on the phone\n');
			await phone.engine.idle();
			remove('B.md');
			await phone.engine.idle();
			await basia.engine.api.setRules([{ id: 'ro', filter: 'file.name == "B.md" || file.name == "B"', who: 'everyone', level: 'read' }]);
			await back();
			expect(await goesOn()).toEqual([true, true]);
			expect(await now()).toMatchObject({ 'A.md': 'A.md', 'B.md': 'B.md' });
			for (const d of [laptop, basia]) expect(d.fs.text('B.md')).toBe('b\n');
			// Nothing of what was refused is left to be sent again.
			expect(phone.engine.progress.incomplete.failed).toBe(0);
		}, 30_000);

		test('the server fails over it each time: after a few tries the rest goes on, and once the server can, it is gone', async () => {
			await start({ 'A.md': 'a\n', 'B.md': 'b\n' });
			const now = await known();
			const id = (await listed()).find((f) => f.path === 'B.md')!.fileId;
			cut = true;
			remove('B.md');
			await phone.engine.idle();
			await move('A.md', 'B.md');
			await phone.engine.idle();
			fails = (url, body) => url.includes(id) || (body.includes(id) && body.includes('delete'));
			await back();
			await phone.engine.syncNow();
			expect(await goesOn()).toEqual([true, true]);
			expect(await now()).toMatchObject({ 'B.md': 'B.md', 'B 2.md': 'A.md' });
			fails = () => false;
			await back();
			expect(await now()).toEqual({ 'B 2.md': 'A.md', 'From the laptop.md': 'new', 'From the phone.md': 'new' });
		}, 30_000);
	});

	for (const ext of ['md', 'csv']) {
		const [A, B, C] = ['A', 'B', 'C'].map((name) => `${name}.${ext}`);

		for (const how of ['another', 'a new one'] as const)
			test(`(${ext}) saved by a program, renamed with that save still on its way, and its name given to ${how}: it was never deleted`, async () => {
				await start({ [A]: 'a\n', [B]: 'b\n' });
				const now = await known();
				slow = 1_500;
				remove(B);
				make(B, 'b, and more\n');
				await Bun.sleep(2_300);
				await move(B, C);
				await Bun.sleep(50);
				if (how === 'another') await move(A, B);
				else make(B, 'made anew\n');
				await phone.engine.idle();
				await back();
				const want = how === 'another' ? { [B]: 'a\n', [C]: 'b, and more\n' } : { [A]: 'a\n', [B]: 'made anew\n', [C]: 'b, and more\n' };
				expect(await now()).toEqual(how === 'another' ? { [B]: A, [C]: B } : { [A]: A, [B]: 'new', [C]: B });
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(want);
			}, 30_000);

		test(`(${ext}) saved by a program and renamed at once, which is told of a moment later: it was never deleted`, async () => {
			await start({ [A]: 'a\n', [B]: 'b\n' });
			const now = await known();
			cut = true;
			remove(B);
			make(B, 'b, and more\n');
			await phone.fs.rename(B, C);
			await phone.engine.idle();
			phone.engine.fileRenamed(B, C);
			await phone.engine.idle();
			await move(A, B);
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [B]: A, [C]: B });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [B]: 'a\n', [C]: 'b, and more\n' });
		}, 30_000);

		test(`(${ext}) a new one deleted while it was on its way to the server, and its name given to another: each is the file it was`, async () => {
			await start({ [A]: 'a\n' });
			const now = await known();
			slow = 400;
			make(B, 'made and deleted\n');
			// (Until the server is told of it: from there on it has it.)
			const { commit } = phone.engine.api;
			const told = new Promise<void>((resolve) => {
				phone.engine.api.commit = (...given: Parameters<typeof commit>) => {
					if (JSON.stringify(given[0]).includes(B)) resolve();
					return commit(...given);
				};
			});
			await told;
			remove(B);
			await move(A, B);
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [B]: A });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [B]: 'a\n' });
		}, 30_000);

		test(`(${ext}) at the old name of a renamed folder, as it came down just then, and written into: at the next start it's the file it was`, async () => {
			const [x, y] = [`F/x.${ext}`, `F/y.${ext}`];
			await start({ [x]: 'x\n', [y]: 'y\n' });
			const now = await known();
			cut = true;
			await moveFolder('F', 'G', x);
			await phone.engine.idle();
			edit(x, 'x\nwritten here\n');
			await phone.engine.idle();
			await closed();
			await opened();
			expect(Object.values(await now()).sort()).toEqual([x, y]);
			for (const d of [laptop, basia, phone]) expect(Object.values(texts(d)).sort()).toEqual(['x\nwritten here\n', 'y\n']);
		}, 30_000);

		test(`(${ext}) out of a folder that was renamed before: it goes along there, and comes back into the new one when others changed it`, async () => {
			const [x, y] = [`F/x.${ext}`, `F/y.${ext}`];
			await start({ [x]: 'x\n', [y]: 'y\n' });
			const now = await known();
			cut = true;
			await moveFolder('F', 'G');
			await phone.engine.idle();
			remove(`G/x.${ext}`);
			await phone.engine.idle();
			laptop.fs.put(x, 'x\nwritten on the laptop\n');
			await laptop.engine.syncNow();
			await back();
			expect(await now()).toEqual({ [`G/x.${ext}`]: x, [`G/y.${ext}`]: y });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [`G/x.${ext}`]: 'x\nwritten on the laptop\n', [`G/y.${ext}`]: 'y\n' });
		}, 30_000);
	}

	test('renamed, with the answer to that lost, and deleted then; another is given that name: it has it', async () => {
		await start({ 'A.md': 'a\n', 'C.md': 'c\n' });
		const now = await known();
		unheard = true;
		await move('A.md', 'B.md');
		await until(() => cut);
		await phone.engine.idle();
		remove('B.md');
		await phone.engine.idle();
		await move('C.md', 'B.md');
		await phone.engine.idle();
		unheard = false;
		await back();
		expect(await now()).toEqual({ 'B.md': 'C.md' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'B.md': 'c\n' });
	}, 30_000);

	test('its name spelled otherwise, where that is one name: by another while sync is busy, or by a new one', async () => {
		await start({ 'Plan.md': 'plan\n', 'x.md': 'x\n', 'List.md': 'list\n' });
		const now = await known();
		slow = 400;
		make('Busy.txt', 'busy');
		remove('Plan.md');
		await Bun.sleep(100);
		await move('x.md', 'plan.md');
		await phone.engine.idle();
		[cut, slow] = [true, 0];
		remove('List.md');
		await phone.engine.idle();
		make('list.md', 'made anew\n');
		await phone.engine.idle();
		cut = false;
		edit('list.md', 'made anew, and more\n');
		await phone.engine.idle();
		await back();
		expect(await now()).toEqual({ 'Busy.txt': 'new', 'list.md': 'new', 'plan.md': 'x.md' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'Busy.txt': 'busy', 'list.md': 'made anew, and more\n', 'plan.md': 'x\n' });
	}, 30_000);

	test('deleted while Obsidian was closed, and its name given to another, or to a new one, before the connection is back', async () => {
		await start({ 'A.md': 'a\n', 'B.md': 'b\n', 'C.csv': 'c\n', 'D.md': 'd\n' });
		const now = await known();
		cut = true;
		await closed(() => ['B.md', 'C.csv'].forEach((path) => phone.fs.files.delete(path)));
		await online(phone);
		await move('A.md', 'B.md');
		make('New.csv', 'made anew\n');
		await phone.engine.idle();
		await move('New.csv', 'C.csv');
		await phone.engine.idle();
		await back();
		expect(await now()).toEqual({ 'B.md': 'A.md', 'C.csv': 'new', 'D.md': 'D.md' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'B.md': 'a\n', 'C.csv': 'made anew\n', 'D.md': 'd\n' });
	}, 30_000);

	test('an empty note deleted, and a new empty one made there and written into later: a note of its own', async () => {
		await start({ 'Untitled.md': '' });
		const now = await known();
		cut = true;
		remove('Untitled.md');
		await phone.engine.idle();
		make('Untitled.md', '');
		await phone.engine.idle();
		phone.fs.put('Untitled.md', 'milk, eggs\n');
		phone.engine.fileChanged('Untitled.md');
		await phone.engine.idle();
		await back();
		expect(await now()).toEqual({ 'Untitled.md': 'new' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'Untitled.md': 'milk, eggs\n' });
	}, 30_000);

	test('moves that were waiting when Oxidian was updated, as an older one wrote them down', async () => {
		const files = Object.fromEntries(['1', '2', '3', '4'].flatMap((n) => ['A', 'B'].map((name) => [`${n}/${name}.${Number(n) % 2 ? 'md' : 'csv'}`, `${n} ${name}\n`])));
		await start({ ...files, 'F/x.md': 'f\n', 'G/x.md': 'g\n' });
		const now = await known();
		const at = (n: number, name: string) => `${n}/${name}.${n % 2 ? 'md' : 'csv'}`;
		cut = true;
		for (const n of [1, 2]) {
			remove(at(n, 'B'));
			await phone.engine.idle();
			await move(at(n, 'A'), at(n, 'B'));
		}
		for (const n of [3, 4]) {
			await move(at(n, 'A'), at(n, 'C'));
			make(at(n, 'A'), 'made anew\n');
			await phone.engine.idle();
			remove(at(n, 'C'));
		}
		remove('G/x.md');
		await phone.engine.idle();
		await moveFolder('F', 'G');
		await phone.engine.idle();
		await closed(async () => {
			// (It had a deleted file among all the others, with nothing that said so.)
			const left = await phone.store.keys('left:');
			expect(left).toHaveLength(5);
			for (const key of left) {
				const { deletedHere: _, ...rec } = (await phone.store.get<{ deletedHere?: unknown; path: string; fileId: string }>(key))!;
				expect(await phone.store.get('tree:' + rec.path)).toBeUndefined();
				await phone.store.set('tree:' + rec.path, rec);
				await phone.store.set('fid:' + rec.fileId, rec.path);
				await phone.store.delete(key);
			}
		});
		await opened();
		expect(await now()).toEqual({
			...Object.fromEntries([1, 2].map((n) => [at(n, 'B'), at(n, 'A')])),
			...Object.fromEntries([3, 4].flatMap((n) => [[at(n, 'A'), 'new'], [at(n, 'B'), at(n, 'B')]])),
			'G/x.md': 'F/x.md'
		});
		for (const d of [laptop, basia, phone]) expect([d.fs.text(at(1, 'B')), d.fs.text(at(3, 'A')), d.fs.text('G/x.md')]).toEqual(['1 A\n', 'made anew\n', 'f\n']);
	}, 30_000);

	test('Obsidian ended in the moment that a rename was written down for the server: it was renamed once, and is the file it was', async () => {
		const files = Object.fromEntries(['1', '2', '3'].flatMap((n) => ['A.md', 'B.csv'].map((name) => [`${n}/${name}`, `${n} ${name}\n`])));
		await start(files);
		const now = await known();
		cut = true;
		for (const path of Object.keys(files)) await move(path, path.replace(/[AB]\./, 'C.'));
		await phone.engine.idle();
		await closed(async () => {
			// 1: the note of its turn to come is there still. 2: so it was found by an older version, which wrote it down again. 3: by this one.
			const owed = (await phone.store.get<{ from: string; to: string; file?: true; key?: string }[]>('folder-moves'))!;
			const [first, second, third] = ['1/', '2/', '3/'].map((top) => owed.filter((m) => m.from.startsWith(top)));
			const plain = ({ from, to, file }: (typeof owed)[number]) => ({ from, to, file });
			await phone.store.set('folder-moves', [...second.flatMap((m) => [plain(m), plain(m)]), ...third, ...first]);
			for (const m of [...third, ...first]) if (m.key) await phone.store.set(m.key, plain(m));
			const last = first.at(-1)!;
			if (!last.key) await phone.store.set('move-coming:000000001-1', plain(last));
		});
		await opened();
		expect(await now()).toEqual(Object.fromEntries(Object.keys(files).map((path) => [path.replace(/[AB]\./, 'C.'), path])));
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace(/[AB]\./, 'C.'), text])));
	}, 30_000);

	test('Obsidian ended in the moment that a stand-in was renamed and one just like it deleted: each is the file it was', async () => {
		await start({ 'S/A.md': 'a\n', 'S/B.md': 'b\n', 'S/A.csv': 'a\n', 'S/B.csv': 'b\n' }, { others: 80, demand: ['S'] });
		const now = await known();
		await closed(async () => {
			for (const [n, ext] of ['md', 'csv'].entries()) {
				const [A, B, C] = ['A', 'B', 'C'].map((name) => `S/${name}.${ext}`);
				for (const path of [A, B]) {
					phone.fs.files.get(path)!.mtime = 1_000;
					await phone.store.set(`tree:${path}`, { ...(await phone.store.get<object>(`tree:${path}`))!, mtime: 1_000 });
				}
				phone.fs.files.delete(A);
				await phone.fs.rename(B, C);
				await phone.store.set(`move-coming:00000000${n}-1`, { from: B, to: C, file: true });
			}
		});
		await opened();
		expect(await now()).toEqual({ 'S/C.csv': 'S/B.csv', 'S/C.md': 'S/B.md' });
		for (const d of [laptop, basia]) expect(texts(d)).toEqual({ 'S/C.csv': 'b\n', 'S/C.md': 'b\n' });
	}, 30_000);

	test('a rename that an older version wrote down twice, and the file written into after: it is the file it was', async () => {
		await start({ 'A.md': 'a\n', 'B2.csv': 'b\n' });
		const now = await known();
		cut = true;
		await move('A.md', 'B.md');
		await move('B2.csv', 'C.csv');
		await phone.engine.idle();
		edit('B.md', 'a\nwritten here\n');
		edit('C.csv', 'b\nwritten here\n');
		await phone.engine.idle();
		await closed(async () => {
			const owed = (await phone.store.get<{ from: string; to: string; file?: true }[]>('folder-moves'))!;
			await phone.store.set('folder-moves', owed.flatMap(({ from, to, file }) => [{ from, to, file }, { from, to, file }]));
		});
		await opened();
		expect(await now()).toEqual({ 'B.md': 'A.md', 'C.csv': 'B2.csv' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'B.md': 'a\nwritten here\n', 'C.csv': 'b\nwritten here\n' });
	}, 30_000);

	describe('many are missing, and the person is asked about them', () => {
		// (Half of the vault: a few that she deletes herself are no question, with a connection or without.)
		const old = Array.from({ length: 24 }, (_, i) => `Big/${i}.${i % 2 ? 'md' : 'csv'}`);
		const files = { ...Object.fromEntries(old.map((path) => [path, `the text of ${path}\n`])), 'Big/stays.md': 'stays\n' };

		for (const ended of [false, true])
			test(`put back from a backup${ended ? ' while Obsidian was closed' : ''}, with other times: nobody is asked any more, and they are the files they were`, async () => {
				await start(files, { others: 10 });
				const now = await known();
				cut = true;
				for (const path of old) remove(path);
				await phone.engine.idle();
				cut = false;
				await phone.engine.syncNow();
				expect(phone.engine.progress.state).toBe('paused');
				await Bun.sleep(30);
				if (ended) {
					await closed(() => old.forEach((path) => phone.fs.put(path, `the text of ${path}\n`)));
					await opened();
				} else for (const path of old) make(path, `the text of ${path}\n`);
				await phone.engine.idle();
				await back();
				edit(old[3], 'written after\n');
				edit(old[4], 'written after\n');
				await phone.engine.idle();
				await back();
				expect(phone.engine.progress.state).toBe('idle');
				phone.engine.confirmDeletes();
				await back();
				expect(await now()).toEqual(Object.fromEntries(Object.keys(files).sort((a, b) => a.localeCompare(b)).map((path) => [path, path])));
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ ...files, [old[3]]: 'written after\n', [old[4]]: 'written after\n' });
			}, 30_000);

		for (const first of ['deleted', 'renamed'] as const)
			test(`their folder is renamed ${first === 'renamed' ? 'before they are deleted' : 'while the question is open'}: they stay with the rest of it until the answer`, async () => {
				await start(files, { others: 10 });
				const now = await known();
				const inNew = (path: string) => path.replace('Big/', 'New/');
				cut = true;
				if (first === 'renamed') {
					await moveFolder('Big', 'New');
					await phone.engine.idle();
				}
				for (const path of old) remove(first === 'renamed' ? inNew(path) : path);
				await phone.engine.idle();
				cut = false;
				await phone.engine.syncNow();
				expect(phone.engine.progress.state).toBe('paused');
				if (first === 'deleted') {
					await moveFolder('Big', 'New');
					await phone.engine.idle();
				}
				await world.settle();
				expect(await now()).toEqual(Object.fromEntries(Object.keys(files).map((path) => [inNew(path), path] as const).sort(([a], [b]) => a.localeCompare(b))));
				expect(phone.engine.progress.state).toBe('paused');
				phone.engine.confirmDeletes();
				await back();
				expect(await now()).toEqual({ 'New/stays.md': 'Big/stays.md' });
			}, 30_000);
	});

	for (const ext of ['md', 'csv'])
		for (const ended of [false, true])
			test(`(${ext}) one with a setting of its own is deleted, and something made where it was: that waits to be shared, one that is much the same is marked again, and the same text is the same file${ended ? ', also when Obsidian was closed meanwhile' : ''}`, async () => {
				const text = 'line one\nline two\nline three\n';
				const at = (folder: string, name: string) => `${folder}/${name}.${ext}`;
				const own = ['Recovered', 'Recovered older', 'Slow save', 'Another text', 'Passed', 'Renamed', 'S', 'Both'].map((folder) => at(folder, `Mine, ${folder}`));
				own.push(at('S', 'Mine, moved'), at('Next', 'Mine, next'));
				const others = [at('Passed', 'Draft'), at('Plain', 'Plan')];
				const all = await start(Object.fromEntries([...own, ...others].map((path) => [path, `${path}\n${text}`])), { others: 80, demand: ['S'] });
				for (const { path, fileId } of await listed()) if (own.includes(path)) await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
				await world.settle(3);
				const now = await known();
				const has = () => all.map((d) => Object.keys(texts(d)).filter((path) => path.includes('/Mine')));
				const had = has();

				cut = true;
				const older = (path: string) => `${path}\nline one\n`;
				for (const path of [...own.slice(0, 5), own[9]]) remove(path);
				await Bun.sleep(300);
				make(own[2], `${own[2]}\n${text}and saved\n`);
				await phone.engine.idle();
				make(own[0], `${own[0]}\n${text}`);
				make(own[1], older(own[1]));
				make(own[3], 'something else\n');
				// (Made there, and given another name before the server knows of it.)
				make(own[9], 'a new one\n');
				await phone.engine.idle();
				await move(own[9], at('Next', 'Mine, by its next name'));
				await move(at('Passed', 'Draft'), own[4]);
				await phone.engine.idle();
				await move(own[4], at('Passed', 'Draft 2'));
				await phone.engine.idle();
				make(own[4], older(own[4]));
				await move(own[5], at('Renamed', 'Mine too'));
				remove(at('Renamed', 'Mine too'));
				await phone.engine.idle();
				make(at('Renamed', 'Mine too'), older(own[5]));
				remove(own[6]);
				remove(own[7]);
				await move(own[8], at('S', 'Mine, by its new name'));
				remove(at('S', 'Mine, by its new name'));
				remove(at('Plain', 'Plan'));
				await looked();
				make(own[6], older(own[6]));
				make(own[7], 'line one, written anew\n');
				make(at('S', 'Mine, by its new name'), older(own[8]));
				laptop.fs.put(own[7], `${own[7]}\n${text}written on the laptop\n`);
				laptop.engine.fileChanged(own[7]);
				await laptop.engine.idle();
				make(at('Plain', 'Plan'), 'made anew\n');
				await phone.engine.idle();
				if (ended) {
					await closed();
					await opened();
				}
				await back();

				const [moved, renamed, renamed2] = [at('Passed', 'Draft 2'), at('Renamed', 'Mine too'), at('S', 'Mine, by its new name')];
				const ids = await now();
				// (Where the laptop wrote into it meanwhile, that is what has the name. The other is beside it.)
				const copy = Object.keys(ids).find((path) => path.startsWith('Both/') && path !== own[7])!;
				const made = [own[1], own[3], own[4], own[6], renamed, renamed2, copy, at('Next', 'Mine, by its next name')];
				// (Of the ones that went together, the one that was made again while they were still counted was saved.)
				expect(ids).toEqual({ ...Object.fromEntries(made.map((path) => [path, 'new'])), [own[0]]: own[0], [own[2]]: own[2], [own[7]]: own[7], [moved]: at('Passed', 'Draft'), [at('Plain', 'Plan')]: 'new' });
				// (An older one of it, at the name it had when it went, has that setting again: marked-again.ts.)
				const again = [own[1], own[4], own[6], renamed];
				expect((await laptop.engine.api.heldFiles()).map((f) => f.path).sort()).toEqual(made.filter((path) => !again.includes(path)).sort());
				expect((await ofItsOwn()).filter((path) => made.includes(path))).toEqual([...again].sort());
				expect([laptop.fs.text(own[7]), laptop.fs.text(copy)]).toEqual([`${own[7]}\n${text}written on the laptop\n`, 'line one, written anew\n']);
				expect(has()).toEqual(had.map((paths) => (paths.length ? [...made, own[0], own[2], own[7]].sort() : [])));
				expect([0, 1, 2, 3, 4].map((n) => laptop.fs.text(own[n]))).toEqual([`${own[0]}\n${text}`, older(own[1]), `${own[2]}\n${text}and saved\n`, 'something else\n', older(own[4])]);
				expect([laptop.fs.text(renamed), laptop.fs.text(own[6]), laptop.fs.text(renamed2), laptop.fs.text(moved)]).toEqual([older(own[5]), older(own[6]), older(own[8]), `${at('Passed', 'Draft')}\n${text}`]);
				expect(phone.engine.progress.state).toBe('idle');
			}, 60_000);

	for (const [ext, isAlike] of [['md', false], ['csv', false], ['md', true], ['csv', true]] as const)
		test(`(${ext}) moved and deleted, another at its old name since${isAlike ? ' whose text is much like it' : ''}, and Obsidian is killed before that delete is looked at: the other has that name`, async () => {
			const [A, B, D] = [`A.${ext}`, `B.${ext}`, `D.${ext}`];
			const text = `the text of b${isAlike ? ', in words that both of them have, as files that were made alike do' : ''}\n`;
			await start({ [A]: isAlike ? text.replace('of b', 'of the first') : 'a\n', [B]: text });
			const now = await known();
			cut = true;
			await move(A, D);
			await phone.engine.idle();
			await move(B, A);
			await phone.engine.idle();
			remove(D);
			await killed();
			await opened();
			await back();
			expect(await now()).toEqual({ [A]: B });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [A]: text });
		}, 30_000);

	for (const ext of ['md', 'csv'])
		test(`(${ext}) one with a setting of its own is deleted with a connection, and made again: with the same text it is marked again, and with another it waits to be shared`, async () => {
			const text = 'line one\nline two, long enough to be told from others\n';
			const own = ['The same', 'Another'].map((name) => `${name}.${ext}`);
			await start({ ...Object.fromEntries(own.map((path) => [path, `${path}\n${text}`])), 'Open.md': 'open\n' });
			for (const { path, fileId } of await listed()) if (own.includes(path)) await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
			await world.settle(3);
			for (const path of own) remove(path);
			await phone.engine.idle();
			await Bun.sleep(300);
			make(own[0], `${own[0]}\n${text}`);
			make(own[1], 'another text\n');
			await phone.engine.idle();
			await world.settle(3);
			expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toEqual([own[1]]);
			expect(await ofItsOwn()).toEqual([own[0]]);
			expect(texts(basia)).toEqual({ 'Open.md': 'open\n' });
		}, 30_000);

	for (const ext of ['md', 'csv'])
		test(`(${ext}) one with a setting of its own had another name when it was deleted: what is made at that one waits, however late the server hears of it, and so does its text elsewhere`, async () => {
			const [B, C, D] = [`B.${ext}`, `C.${ext}`, `D.${ext}`];
			const text = 'a line of its own words\nand another one of them, as long as notes are\n';
			await start({ [B]: text });
			await laptop.engine.api.setPathSetting('file', (await listed())[0].fileId, 'hidden');
			await world.settle(3);
			const now = await known();
			cut = true;
			await move(B, C);
			remove(C);
			await phone.engine.idle();
			make(C, 'an older one\n');
			make(D, `${text}written into since\n`);
			await phone.engine.idle();
			// (Looked at before anything else has told that there is a connection again.)
			cut = false;
			make(B, 'made anew\n');
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual({ [B]: 'new', [C]: 'new', [D]: 'new' });
			// (Each was sent once, as what it is.)
			expect((await listed()).map((f) => f.version)).toEqual([1, 1, 1]);
			for (const d of [laptop, phone]) expect(texts(d)).toEqual({ [B]: 'made anew\n', [C]: 'an older one\n', [D]: `${text}written into since\n` });
			// (So does the one at the name that the server knew.)
			expect((await laptop.engine.api.heldFiles()).map((f) => f.path).sort()).toEqual([B, C, D]);
			expect(texts(basia)).toEqual({});
		}, 30_000);

	test('a folder renamed and a file of it deleted, with new ones at both of its names, one of them looked at first: each is sent once, as what it is', async () => {
		await start({ 'Plans/a.md': 'the text of a\n', 'Plans/b.md': 'the text of b\n', 'Plans/c.csv': 'the text of c\n' });
		const now = await known();
		cut = true;
		await moveFolder('Plans', 'Ideas');
		await phone.engine.idle();
		for (const name of ['a.md', 'c.csv']) {
			remove(`Ideas/${name}`);
			await phone.engine.idle();
			make(`Ideas/${name}`, `made in Ideas, ${name}\n`);
			await phone.engine.idle();
		}
		cut = false;
		for (const name of ['a.md', 'c.csv']) make(`Plans/${name}`, `made in Plans, ${name}\n`);
		await phone.engine.idle();
		await back();
		const names = ['Ideas/a.md', 'Ideas/c.csv', 'Plans/a.md', 'Plans/c.csv'];
		expect(await now()).toEqual({ 'Ideas/b.md': 'Plans/b.md', ...Object.fromEntries(names.map((path) => [path, 'new'])) });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'Ideas/b.md': 'the text of b\n', ...Object.fromEntries(names.map((path) => [path, `made in ${path.replace('/', ', ')}\n`])) });
		expect((await listed()).filter((f) => names.includes(f.path)).map((f) => f.version)).toEqual([1, 1, 1, 1]);
	}, 30_000);

	/** Another program moves a file: Obsidian tells of a delete and of a new file, or of nothing while it's closed. */
	const movedByProgram = async (from: string, to: string, isTold: boolean) => {
		const file = phone.fs.files.get(from)!;
		phone.fs.files.delete(from);
		phone.fs.files.set(to, file);
		if (!isTold) return;
		phone.engine.fileDeleted(from, { size: file.bytes.length, mtime: file.mtime });
		phone.engine.fileCreated(to, file.bytes.length);
		await phone.engine.idle();
	};

	for (const isTold of [true, false])
		test(`another program moves files without a connection${isTold ? '' : ', while Obsidian is closed'}, and their names are given to others: each is the one it was`, async () => {
			const words = (name: string) => `this is the text of ${name}${', and more of it'.repeat(name.charCodeAt(0) - 64)}\n`;
			const all = ['md', 'csv'].flatMap((ext) => ['A', 'B', 'C'].map((name) => `${name}.${ext}`));
			await start(Object.fromEntries(all.map((path) => [path, words(path)])));
			const now = await known();
			cut = true;
			const go = async () => {
				for (const ext of ['md', 'csv']) for (const name of ['B', 'C']) await movedByProgram(`${name}.${ext}`, `Elsewhere/${name}.${ext}`, isTold);
			};
			if (isTold) await go();
			else {
				await closed(go);
				await online(phone).catch(() => {});
			}
			for (const ext of ['md', 'csv']) {
				await move(`A.${ext}`, `B.${ext}`);
				if (isTold) make(`C.${ext}`, `made anew, ${ext}\n`);
			}
			await phone.engine.idle();
			await back();
			const want = ['md', 'csv'].flatMap((ext) => [[`B.${ext}`, `A.${ext}`], ...(isTold ? [[`C.${ext}`, 'new']] : []), ...['B', 'C'].map((name) => [`Elsewhere/${name}.${ext}`, `${name}.${ext}`])]);
			expect(await now()).toEqual(Object.fromEntries(want));
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(Object.fromEntries(want.map(([path, id]) => [path, id === 'new' ? `made anew, ${path.slice(2)}\n` : words(id)])));
			expect(phone.engine.progress.state).toBe('idle');
		}, 30_000);

	test('another program moves files without a connection, and others write into them meanwhile: they are the files they were, with those words', async () => {
		// (No two of one length: at one time as well, nothing tells them apart.)
		const words = (path: string) => `this is the text of ${path}${', and more of it'.repeat(all.indexOf(path))}\n`;
		const [moved, others] = [['A.md', 'A.csv', 'B.md', 'B.csv'], ['C.md', 'C.csv']];
		const all = [...moved, ...others];
		await start(Object.fromEntries(all.map((path) => [path, words(path)])));
		const now = await known();
		cut = true;
		for (const path of moved) {
			await movedByProgram(path, `Elsewhere/${path}`, true);
			laptop.fs.put(path, `${words(path)}written there\n`);
		}
		// (The names of two are another's since.)
		for (const path of others) await move(path, path.replace('C', 'B'));
		await phone.engine.idle();
		await world.settle();
		await back();
		expect(await now()).toEqual(Object.fromEntries([...moved.map((path) => [`Elsewhere/${path}`, path]), ...others.map((path) => [path.replace('C', 'B'), path])]));
		for (const d of [laptop, basia, phone])
			expect(texts(d)).toEqual(Object.fromEntries([...moved.map((path) => [`Elsewhere/${path}`, `${words(path)}written there\n`]), ...others.map((path) => [path.replace('C', 'B'), words(path)])]));
	}, 30_000);

	test('written into without a connection, and moved by another program then, to the name of a deleted one: it is the file it was, with those words', async () => {
		const all = ['md', 'csv'].flatMap((ext) => [`A.${ext}`, `B.${ext}`]);
		await start(Object.fromEntries(all.map((path) => [path, `the text of ${path}\n`])));
		const now = await known();
		cut = true;
		for (const ext of ['md', 'csv']) {
			edit(`A.${ext}`, `the text of A, ${ext}, written into\n`);
			await phone.engine.idle();
			remove(`B.${ext}`);
			await phone.engine.idle();
			await movedByProgram(`A.${ext}`, `B.${ext}`, true);
		}
		await back();
		expect(await now()).toEqual({ 'B.csv': 'A.csv', 'B.md': 'A.md' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'B.csv': 'the text of A, csv, written into\n', 'B.md': 'the text of A, md, written into\n' });
	}, 30_000);

	test('stand-ins moved without a connection, their names given to others, and written into elsewhere meanwhile: each has its name and its words', async () => {
		const [notes, files] = [['On/A.md', 'Off/B.md'], ['On/A.csv', 'Off/B.csv']];
		await start(Object.fromEntries([...notes, ...files].map((path) => [path, `the text of ${path}\n`])), { demand: ['On'] });
		const now = await known();
		cut = true;
		for (const [on, off] of [notes, files]) {
			await move(on, on.replace('A', 'C'));
			await move(off, on);
			await phone.engine.idle();
			laptop.fs.put(on, `the text of ${on}\nwritten there\n`);
		}
		await world.settle();
		await back();
		expect(await now()).toEqual({ 'On/A.csv': 'Off/B.csv', 'On/A.md': 'Off/B.md', 'On/C.csv': 'On/A.csv', 'On/C.md': 'On/A.md' });
		for (const path of ['On/C.csv', 'On/C.md']) await phone.engine.downloadNow(path);
		for (const d of [laptop, basia, phone])
			expect(texts(d)).toEqual(Object.fromEntries(['csv', 'md'].flatMap((ext) => [[`On/A.${ext}`, `the text of Off/B.${ext}\n`], [`On/C.${ext}`, `the text of On/A.${ext}\nwritten there\n`]]).sort()));
	}, 30_000);

	for (const what of ['deletes it', 'closes it'])
		test(`another program moves a file without a connection, and its owner ${what} meanwhile: ${what === 'deletes it' ? 'it comes back where it is' : 'it goes beside the vault'}`, async () => {
			const all = ['A.csv', 'A.md'];
			await start({}, { hers: Object.fromEntries(all.map((path) => [path, `the text of ${path}\n`])) });
			const now = await known();
			const theirs = await listed();
			cut = true;
			for (const path of all) await movedByProgram(path, `Elsewhere/${path}`, true);
			for (const { path, fileId } of theirs) {
				if (what === 'closes it') await basia.engine.api.setPathSetting('file', fileId, 'hidden');
				else {
					basia.fs.files.delete(path);
					basia.engine.fileDeleted(path);
				}
			}
			await world.settle(3);
			await back();
			const moved = what === 'deletes it' ? all.map((path) => `Elsewhere/${path}`) : [];
			expect(await now()).toEqual(Object.fromEntries(moved.map((path) => [path, 'new'])));
			for (const d of [laptop, phone]) expect(texts(d)).toEqual(Object.fromEntries(moved.map((path) => [path, `the text of ${path.slice(10)}\n`])));
			expect([...phone.fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/'))).toHaveLength(what === 'deletes it' ? 0 : 2);
		}, 30_000);

	for (const what of ['others write into it', 'its owner closes it'])
		test(`another program moves a file away and it's moved back without a connection, and ${what} meanwhile: it is that file`, async () => {
			const all = ['md', 'csv'].flatMap((ext) => [`A.${ext}`, `B.${ext}`]);
			const words = (path: string) => `this is the text of ${path}${path.startsWith('A') ? ', and more of it' : ''}\n`;
			await start({}, { hers: Object.fromEntries(all.map((path) => [path, words(path)])) });
			const now = await known();
			const theirs = await listed();
			cut = true;
			for (const ext of ['md', 'csv']) {
				remove(`A.${ext}`);
				await phone.engine.idle();
				await movedByProgram(`B.${ext}`, `A.${ext}`, true);
				await move(`A.${ext}`, `B.${ext}`);
				await phone.engine.idle();
			}
			const isClosed = what === 'its owner closes it';
			for (const { path, fileId } of theirs.filter((f) => f.path.startsWith('B'))) {
				if (isClosed) await basia.engine.api.setPathSetting('file', fileId, 'hidden');
				else basia.fs.put(path, `${words(path)}written there\n`);
			}
			await world.settle(3);
			await back();
			expect(await now()).toEqual(isClosed ? {} : { 'B.csv': 'B.csv', 'B.md': 'B.md' });
			for (const d of [laptop, phone, basia]) {
				const want = isClosed && d !== basia ? [] : ['B.csv', 'B.md'].map((path) => [path, `${words(path)}${isClosed ? '' : 'written there\n'}`]);
				expect(texts(d)).toEqual(Object.fromEntries(want));
			}
		}, 30_000);

	test('another program moves two files on from the same name, one after the other, without a connection: each is the one it was', async () => {
		const words = (path: string) => `this is the text of ${path}${path.startsWith('A') ? ', and more of it' : ''}\n`;
		const all = ['md', 'csv'].flatMap((ext) => [`A.${ext}`, `B.${ext}`]);
		await start(Object.fromEntries(all.map((path) => [path, words(path)])));
		const now = await known();
		cut = true;
		for (const ext of ['md', 'csv'])
			for (const [name, to] of [['A', 'D'], ['B', 'E']]) {
				await move(`${name}.${ext}`, `C.${ext}`);
				await movedByProgram(`C.${ext}`, `${to}.${ext}`, true);
			}
		await back();
		const want = ['md', 'csv'].flatMap((ext) => [[`D.${ext}`, `A.${ext}`], [`E.${ext}`, `B.${ext}`]]);
		expect(await now()).toEqual(Object.fromEntries(want));
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(Object.fromEntries(want.map(([path, id]) => [path, words(id)])));
	}, 30_000);

	test('another program renames a folder without a connection, told of file by file: it is that folder, and so are its files', async () => {
		const inIt = ['a.md', 'b.csv', 'deep/c.md'];
		await start(Object.fromEntries([...inIt.map((name) => [`Plans/${name}`, `this is ${name}\n`]), ['Open/x.md', 'x\n']]));
		await laptop.engine.api.setPathSetting('folder', 'Plans', 'hidden');
		await world.settle(3);
		const now = await known();
		cut = true;
		for (const name of inIt) await movedByProgram(`Plans/${name}`, `Ideas/${name}`, true);
		await back();
		expect(await now()).toEqual({ ...Object.fromEntries(inIt.map((name) => [`Ideas/${name}`, `Plans/${name}`])), 'Open/x.md': 'Open/x.md' });
		expect(await laptop.engine.api.pathSettings()).toMatchObject([{ kind: 'folder', target: 'Ideas', level: 'hidden' }]);
		make('Ideas/later.md', 'made there later\n');
		await phone.engine.idle();
		await world.settle();
		expect(texts(basia)).toEqual({ 'Open/x.md': 'x\n' });
	}, 30_000);

	for (const ext of ['md', 'csv'])
		test(`(${ext}) one with a setting of its own is deleted, another made where it was and one from its text elsewhere, and Obsidian closed then: both wait`, async () => {
			const [A, X] = [`Mine/A.${ext}`, `Mine/X.${ext}`];
			const text = 'a line of its own words\nand another one of them, as long as notes are\n';
			await start({ [A]: text, [`Mine/B.${ext}`]: 'the text of b\n' });
			await laptop.engine.api.setPathSetting('file', (await listed()).find((f) => f.path === A)!.fileId, 'hidden');
			await world.settle(3);
			cut = true;
			remove(A);
			await phone.engine.idle();
			make(A, 'made anew\n');
			make(X, `${text}written into since\n`);
			await phone.engine.idle();
			await closed();
			await opened();
			expect((await laptop.engine.api.heldFiles()).map((f) => f.path).sort()).toEqual([A, X]);
			expect(Object.keys(texts(basia))).toEqual([`Mine/B.${ext}`]);
		}, 30_000);

	for (const [ext, ended] of [['md', false], ['csv', false], ['md', true]] as const)
		test(`(${ext}) one with a setting of its own is deleted here and elsewhere, and something made where it was${ended ? ', and Obsidian closed then' : ''}: that waits to be shared`, async () => {
			const [A, B, C] = [`Mine/A.${ext}`, `Mine/B.${ext}`, `Mine/C.${ext}`];
			await start({ [A]: 'the text of a\n', [B]: 'the text of b\n' });
			await laptop.engine.api.setPathSetting('file', (await listed()).find((f) => f.path === A)!.fileId, 'hidden');
			await world.settle(3);
			const now = await known();
			cut = true;
			remove(A);
			await phone.engine.idle();
			make(A, 'made anew\n');
			await phone.engine.idle();
			make(C, 'nothing to do with it\n');
			laptop.fs.files.delete(A);
			laptop.engine.fileDeleted(A);
			await world.settle(3);
			if (ended) await closed();
			await (ended ? opened() : back());
			expect(await now()).toEqual({ [A]: 'new', [B]: B, [C]: 'new' });
			expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toEqual([A]);
			expect(Object.keys(texts(basia))).toEqual([B, C]);
			expect(phone.fs.text(A)).toBe('made anew\n');
		}, 30_000);

	test('a file with a setting of its own is deleted without a connection: a new one that has nothing of it waits for nobody', async () => {
		// (Of a kind whose text nobody compares.)
		await start({ 'Lists/Mine.xlsx': 'one;two;three\nfour;five;six\n', 'Lists/Trip.xlsx': 'where;when\n' }, { demand: [] });
		await laptop.engine.api.setPathSetting('file', (await listed()).find((f) => f.path === 'Lists/Mine.xlsx')!.fileId, 'hidden');
		await world.settle(3);
		for (const ended of [false, true]) {
			cut = true;
			if (!ended) remove('Lists/Mine.xlsx');
			await phone.engine.idle();
			const name = `Lists/${ended ? 'Second' : 'First'} other.xlsx`;
			make(name, `${name};is;about;something;else\n`);
			await phone.engine.idle();
			if (ended) {
				await closed();
				await opened();
			}
			await back();
			expect(Object.keys(texts(basia))).toContain(name);
		}
		expect(await laptop.engine.api.heldFiles()).toEqual([]);
	}, 30_000);

	test('one that an access made, and that still waits to be shared, is deleted: what is made where it was waits too', async () => {
		await start({ 'Mine/plan.md': 'plan\n', 'Open/trip.md': 'trip\n' });
		await laptop.engine.api.setPathSetting('folder', 'Mine', 'hidden');
		const made = await makeAgent(laptop, 'Claude', ['Mine', 'Open'].map((path) => ({ path, level: 'edit' as const })), { includePrivate: true });
		const agent = await joinAgent(world, made, ['Mine', 'Open']);
		await agent.engine.syncNow();
		const work = ['Open/report.md', 'Open/cells.csv'];
		for (const path of work) agent.fs.put(path, 'its work\n');
		await agent.engine.syncNow();
		await world.settle(3);
		const held = async () => (await laptop.engine.api.heldFiles()).map((f) => f.path).sort();
		expect(await held()).toEqual([...work].sort());
		const now = await known();
		cut = true;
		for (const path of work) remove(path);
		await phone.engine.idle();
		for (const path of work) make(path, 'its work, by hand\n');
		await phone.engine.idle();
		await back();
		expect(await now()).toMatchObject(Object.fromEntries(work.map((path) => [path, 'new'])));
		expect(work.map((path) => laptop.fs.text(path))).toEqual(['its work, by hand\n', 'its work, by hand\n']);
		expect(await held()).toEqual([...work].sort());
		expect(texts(basia, 'Open/')).toEqual({ 'trip.md': 'trip\n' });
	}, 30_000);

	for (const when of ['before the connection is back', 'while the person is asked', 'while Obsidian is closed', 'in a renamed folder', 'under new names on demand', 'in a vault with little else'] as const)
		test(`a folder's files deleted, and newer copies put in their place ${when}: nothing is missing, and everybody has the newer ones`, async () => {
			// (So many of a vault are asked about at once, with a connection or without.)
			const alone = when === 'in a vault with little else' || when === 'while the person is asked';
			const standIns = when === 'under new names on demand';
			// (No other file has a text of these: written in one moment, it would be the missing one, moved.)
			const old = Object.fromEntries(Array.from({ length: alone ? 24 : 12 }, (_, i) => [`Big/${i}.${i % 2 ? 'md' : 'csv'}`, `${i} in a folder\n`]));
			await start(old, { others: alone ? 10 : 40, demand: standIns ? ['Big'] : [] });
			const now = await known();
			cut = true;
			const top = when === 'in a renamed folder' ? 'Large' : 'Big';
			if (top === 'Large') await moveFolder('Big', 'Large');
			const paths = Object.keys(old).map((path) => path.replace('Big', top).replace(/(\d+)/, standIns ? 'New $1' : '$1'));
			if (standIns) for (const [i, path] of Object.keys(old).entries()) await move(path, paths[i]);
			for (const path of paths) remove(path);
			await (standIns ? looked() : phone.engine.idle());
			if (when === 'while the person is asked') {
				cut = false;
				await phone.engine.syncNow();
				expect(phone.engine.progress.state).toBe('paused');
			}
			phone.events.length = 0;
			// (Nor for a moment.)
			let asked = 0;
			const { store } = phone;
			const set = store.set.bind(store);
			store.set = (key, value, ...sure) => (key === 'held-deletes' && (value as string[]).length && asked++, set(key, value, ...sure));
			// (Some are the same as ever: those are the files they were. Asked about, all of them are: nothing that the question names goes before the answer.)
			const newer = Object.fromEntries(paths.map((path, i) => [path, i < 4 ? `${i} in a folder\n` : `${i}, the newer one\n`]));
			const same = standIns ? 0 : alone ? paths.length : 4;
			if (when === 'while Obsidian is closed') {
				await closed(() => Object.entries(newer).forEach(([path, text]) => phone.fs.put(path, text)));
				for (const type of ['paused'] as const) phone.engine.on(type, (value) => phone.events.push({ type, value }));
				await opened();
			} else {
				for (const [path, text] of Object.entries(newer)) make(path, text);
				await phone.engine.idle();
			}
			await back();
			expect([phone.events.filter((e) => e.type === 'paused'), alone || asked === 0]).toEqual([[], true]);
			expect(phone.engine.progress.state).toBe('idle');
			expect(await now()).toEqual(Object.fromEntries(paths.map((path, i) => [path, i < same ? path.replace(top, 'Big') : 'new'] as const).sort(([a], [b]) => a.localeCompare(b))));
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(newer);
		}, 30_000);

	test('many are missing, and a program asks about one of them: it hears that the delete waits for the person', async () => {
		const old = Array.from({ length: 24 }, (_, i) => `Big/${i}.${i % 2 ? 'md' : 'csv'}`);
		await start(Object.fromEntries(old.map((path) => [path, `${path}\n`])), { others: 10 });
		cut = true;
		for (const path of old) remove(path);
		await phone.engine.idle();
		cut = false;
		await phone.engine.syncNow();
		const answers = async () => [...(await phone.engine.atServer(['Big/2.csv', 'Big/3.md'], () => new Bun.CryptoHasher('sha256') as unknown as ByteHash)).values()];
		const waits = { state: 'refused', reason: 'deletes-paused' } as const;
		expect(await answers()).toEqual([waits, waits]);
		await closed();
		await opened();
		expect(await answers()).toEqual([waits, waits]);
	}, 30_000);

	test("somebody else's were deleted here, and are only theirs by the time the connection is back: nobody is asked about those", async () => {
		const hers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Hers/${i}.${i % 2 ? 'md' : 'csv'}`, `${i}\n`]));
		await start({ 'A.md': 'a\n' }, { hers });
		cut = true;
		for (const path of Object.keys(hers)) remove(path);
		await phone.engine.idle();
		phone.events.length = 0;
		await basia.engine.api.setPathSetting('folder', 'Hers', 'hidden');
		await world.settle();
		await back();
		expect([phone.engine.progress.state, phone.events.filter((e) => e.type === 'paused')]).toEqual(['idle', []]);
		expect(texts(basia)).toEqual({ ...hers, 'A.md': 'a\n' });
		expect(texts(phone)).toEqual({ 'A.md': 'a\n' });
	}, 30_000);

	for (const ext of ['md', 'csv'])
		test(`(${ext}) deleted, and another given its name, while an edit of it is being read: that text is the other's`, async () => {
			const [A, B] = [`A.${ext}`, `B.${ext}`];
			await start({ [A]: 'text of A\n', [B]: 'text of B\n' });
			const now = await known();
			let swapped = false;
			const swap = () => {
				if (swapped) return;
				swapped = true;
				remove(B);
				void move(A, B);
			};
			// (Of the same size and time, so that nothing about the file says that it's another.)
			const { readText } = phone.fs;
			if (ext === 'md') phone.fs.readText = async (path) => (path === B && swap(), readText.call(phone.fs, path));
			else during = (url) => void (url.endsWith('chunks/missing') && swap());
			// (Its delete doesn't get through for a while: so what it holds meanwhile can be seen.)
			fails = (_, body) => body.includes('"op":"delete"');
			edit(B, 'edit of B\n');
			phone.fs.files.get(A)!.mtime = phone.fs.files.get(B)!.mtime;
			await phone.engine.idle();
			phone.fs.readText = readText;
			expect(swapped).toBe(true);
			await world.settle();
			expect((await now())[B]).toBe(B);
			expect(laptop.fs.text(B)).not.toBe('text of A\n');
			fails = () => false;
			await back();
			// (The other didn't wait for that, and stays where it went.)
			expect(await now()).toEqual({ [`B 2.${ext}`]: A });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [`B 2.${ext}`]: 'text of A\n' });
		}, 30_000);

	for (const kind of ['files', 'files on demand'])
		test(`(${kind}) deleted, another given its name, and that one deleted too, all in one go: what is made there later is a third`, async () => {
			const all = ['md', 'csv'].map((ext) => ['A', 'B'].map((name) => `S/${name}.${ext}`));
			await start(Object.fromEntries(all.flat().map((path) => [path, `${path}\n`])), { demand: kind === 'files' ? [] : ['S'] });
			for (const [A] of kind === 'files' ? [] : all) await phone.engine.downloadNow(A);
			const now = await known();
			cut = true;
			for (const [A, B] of all) {
				remove(A);
				await move(B, A);
				remove(A);
			}
			await looked();
			await Bun.sleep(1_000);
			for (const [A] of all) make(A, `${A}, made anew\n`);
			await phone.engine.idle();
			await back();
			expect(await now()).toEqual(Object.fromEntries(all.map(([A]) => [A, 'new'])));
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(Object.fromEntries(all.map(([A]) => [A, `${A}, made anew\n`])));
		}, 30_000);

	for (const ext of ['md', 'csv'])
		for (const what of ['the answers to all of the renames are lost', 'it is written into elsewhere meanwhile'])
			test(`(${ext}) put back once another had its name and moved on, and ${what}: it's there, once, by its own name`, async () => {
				const at = (folder: string, name: string) => `${folder}/${name}.${ext}`;
				const folders = ['Back', 'Older'];
				const texts0 = Object.fromEntries([...folders, 'S'].flatMap((f) => ['A', 'B'].map((name) => [at(f, name), `${f} ${name}\n`])));
				await start(texts0, { demand: ['S'] });
				await phone.engine.downloadNow(at('S', 'B'));
				const now = await known();
				cut = true;
				const files = new Map<string, MemoryFile>();
				for (const f of folders) {
					await move(at(f, 'B'), at(f, 'C'));
					files.set(f, remove(at(f, 'C')));
					await phone.engine.idle();
					await move(at(f, 'A'), at(f, 'C'));
					await phone.engine.idle();
					await move(at(f, 'C'), at(f, 'D'));
					await phone.engine.idle();
				}
				// (A stand-in's record goes along with its moves at once: here it has that name already.)
				await move(at('S', 'B'), at('S', 'C'));
				const own = remove(at('S', 'C'));
				await phone.engine.idle();
				await move(at('S', 'A'), at('S', 'B'));
				await phone.engine.idle();
				restore(at('S', 'C'), own);
				restore(at('Back', 'C'), files.get('Back')!);
				make(at('Older', 'C'), 'an older one\n');
				await phone.engine.idle();
				const lost = what.startsWith('the answers');
				if (lost) {
					for (let i = 0; i < 10; i++) {
						[unheard, cut] = [true, false];
						await phone.engine.syncNow().catch(() => {});
					}
					unheard = false;
				} else {
					for (const f of ['Back', 'S']) {
						laptop.fs.put(at(f, 'B'), `${f} B\nwritten on the laptop\n`);
						laptop.engine.fileChanged(at(f, 'B'));
					}
					await laptop.engine.idle();
				}
				await back();
				await phone.engine.downloadNow(at('S', 'B'));
				expect(await now()).toEqual({ [at('Back', 'C')]: at('Back', 'B'), [at('Older', 'C')]: 'new', ...Object.fromEntries(folders.map((f) => [at(f, 'D'), at(f, 'A')])), [at('S', 'B')]: at('S', 'A'), [at('S', 'C')]: at('S', 'B') });
				const more = lost ? '' : 'written on the laptop\n';
				const want = { [at('Back', 'C')]: `Back B\n${more}`, [at('Back', 'D')]: 'Back A\n', [at('Older', 'C')]: 'an older one\n', [at('Older', 'D')]: 'Older A\n', [at('S', 'B')]: 'S A\n', [at('S', 'C')]: `S B\n${more}` };
				for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(want);
				expect(phone.engine.progress.state).toBe('idle');
			}, 60_000);

	test('the free name beside a taken one is never that of a file which was deleted too, and which the server has still', async () => {
		await start({ 'A.csv': 'a\n', 'B.csv': 'b\n', 'B 2.csv': 'b2\n' });
		const now = await known();
		cut = true;
		remove('B.csv');
		remove('B 2.csv');
		await phone.engine.idle();
		await move('A.csv', 'B.csv');
		await phone.engine.idle();
		laptop.fs.put('B.csv', 'written on the laptop\n');
		laptop.engine.fileChanged('B.csv');
		await laptop.engine.idle();
		await back();
		expect(await now()).toEqual({ 'B.csv': 'B.csv', 'B 3.csv': 'A.csv' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'B.csv': 'written on the laptop\n', 'B 3.csv': 'a\n' });
	}, 30_000);

	test('notes written into here and deleted, Obsidian closed then, and others wrote into them meanwhile: each comes back, with both', async () => {
		const [names, plain] = ['Both', 'Plain'].map((top) => Array.from({ length: 24 }, (_, i) => `${top}${i}/note.md`));
		await start(Object.fromEntries([...names, ...plain].map((name) => [name, `first ${name}\nsecond\nthird\n`])), { others: 700 });
		const now = await known();
		cut = true;
		line.close();
		for (const name of names) edit(name, `${phone.fs.text(name)}on the phone\n`);
		await looked();
		for (const name of [...names, ...plain]) remove(name);
		await looked();
		for (const name of names) laptop.fs.put(name, `on the laptop\n${laptop.fs.text(name)}`);
		await laptop.engine.syncNow();
		await closed();
		// (Slow enough that the words come once the deletes have their turn in the queue already.)
		during = (url) => (url.includes('/notes/') ? Bun.sleep(300) : 0);
		await opened();
		expect(await now()).toEqual(Object.fromEntries(names.map((name) => [name, name] as const).sort(([x], [y]) => x.localeCompare(y))));
		const both = Object.fromEntries(names.map((name) => [name, `on the laptop\nfirst ${name}\nsecond\nthird\non the phone\n`]));
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual(both);
	}, 60_000);

	test('Obsidian is killed as one that may only be read comes back: it comes at the next start', async () => {
		await start({ 'A.csv': 'a\n' }, { hers: { 'B.csv': 'b\n' } });
		cut = true;
		remove('B.csv');
		await phone.engine.idle();
		make('B.csv', 'made anew\n');
		await phone.engine.idle();
		await basia.engine.api.setRules([{ id: 'ro', filter: 'file.name == "B.csv" || file.name == "B"', who: 'everyone', level: 'read' }]);
		await world.settle();
		// (In the moment that nothing is known of it here any more.)
		let end: Promise<void> | null = null;
		const { store } = phone;
		const drop = store.delete.bind(store);
		store.delete = async (key) => {
			await drop(key);
			if (key.startsWith('left:')) end ??= killed();
		};
		cut = false;
		await phone.engine.syncNow();
		store.delete = drop;
		expect(end).not.toBeNull();
		await end;
		// (And what had its name goes before that, so that nothing else tells of it.)
		phone.fs.files.delete('B.csv');
		await opened();
		expect(texts(phone)).toEqual({ 'A.csv': 'a\n', 'B.csv': 'b\n' });
	}, 30_000);

	test('an older line of the log about one that was deleted here says nothing: it is gone', async () => {
		await start({ 'A.csv': 'a\n', 'B.csv': 'b\n' });
		edit('B.csv', 'b, second\n');
		await phone.engine.idle();
		await world.settle();
		const now = await known();
		cut = true;
		remove('B.csv');
		await phone.engine.idle();
		await move('A.csv', 'C.csv');
		await phone.engine.idle();
		laptop.fs.put('New.csv', 'new\n');
		laptop.engine.fileCreated('New.csv', 4);
		await laptop.engine.idle();
		const file = (await listed()).find((f) => f.path === 'B.csv')!;
		let heard = 0;
		told = (entries) => (entries.length ? (heard++, [{ ...entries[0], action: 'put', file: { ...file, version: file.version - 1 } } as LogEntry, ...entries]) : entries);
		await back();
		expect(heard).toBeGreaterThan(0);
		expect(await now()).toEqual({ 'C.csv': 'A.csv', 'New.csv': 'new' });
	}, 30_000);

	for (const ext of ['md', 'csv'])
		test(`(${ext}) deleted while the server gives no answer, a new one made there, and Obsidian is killed then: a file of its own`, async () => {
			const B = `B.${ext}`;
			await start({ [B]: 'b\n' });
			const now = await known();
			let answer = () => {};
			during = () => new Promise<void>((resolve) => (answer = resolve));
			remove(B);
			await Bun.sleep(2_100);
			make(B, 'made anew\n');
			await Bun.sleep(100);
			const ends = killed();
			during = () => {};
			answer();
			await ends;
			await opened();
			expect(await now()).toEqual({ [B]: 'new' });
			for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ [B]: 'made anew\n' });
		}, 30_000);

	test("on an agent's machine: deleted, and another given its name in a later command: it has that name", async () => {
		const text = (name: string) => `the text of ${name}, long enough to be told from others\n`;
		await start(Object.fromEntries(['A', 'B', 'C'].map((name) => [`Work/${name}.md`, text(name)])));
		let away = false;
		const made = await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]);
		const agent = await joinAgent(world, made, ['Work'], {
			fetch: (async (...request: Parameters<typeof fetch>) => {
				if (away) throw new TypeError('no connection');
				return fetch(...request);
			}) as typeof fetch
		});
		await agent.engine.syncNow();
		away = true;
		agent.fs.files.delete('Work/B.md');
		agent.engine.fileDeleted('Work/B.md');
		await agent.engine.idle();
		await agent.fs.rename('Work/A.md', 'Work/B.md');
		agent.engine.fileRenamed('Work/A.md', 'Work/B.md');
		await agent.fs.rename('Work/C.md', 'Work/D.md');
		agent.engine.fileRenamed('Work/C.md', 'Work/D.md');
		await agent.engine.idle();
		laptop.fs.put('Work/D.md', text('D'));
		laptop.engine.fileCreated('Work/D.md', 10);
		await laptop.engine.idle();
		away = false;
		for (let i = 0; i < 3; i++) {
			await agent.engine.flush({ waitMs: 0 });
			await world.settle();
		}
		// (The laptop's was there first.)
		for (const d of [laptop, basia, agent]) expect(Object.values(texts(d)).sort()).toEqual([text('A'), text('C'), text('D')]);
		expect(agent.fs.text('Work/B.md')).toBe(text('A'));
		expect([agent.fs.text('Work/D.md'), Object.keys(texts(agent)).length]).toEqual([text('C'), 3]);
	}, 30_000);

	test('many are missing and the person is asked about them: one of them keeps its name until they answered, and the other goes beside it', async () => {
		const old = Array.from({ length: 24 }, (_, i) => `Big/${i}.md`);
		await start({ ...Object.fromEntries(old.map((path) => [path, `${path}\n`])), 'A.md': 'a\n' }, { others: 10 });
		const now = await known();
		cut = true;
		for (const path of old) remove(path);
		await phone.engine.idle();
		cut = false;
		await phone.engine.syncNow();
		expect(phone.engine.progress.state).toBe('paused');
		await move('A.md', 'Big/3.md');
		make('Big/4.md', 'made anew\n');
		await phone.engine.idle();
		await world.settle();
		// (What is made anew is an edit: she needn't answer for that one any more.)
		expect([phone.engine.progress.state, (await now())['Big/3.md'], (await now())['Big/3 2.md'], (await now())['Big/4.md']]).toEqual(['paused', 'Big/3.md', 'A.md', 'Big/4.md']);
		// (Nor does it wait for a whole pass.)
		make('Big/5.md', 'made anew\n');
		await phone.engine.idle();
		expect([(await now())['Big/5.md'], (await now())['Big/6.md']]).toEqual(['Big/5.md', 'Big/6.md']);
		phone.engine.confirmDeletes();
		await back();
		expect(await now()).toEqual({ 'Big/3 2.md': 'A.md', 'Big/4.md': 'Big/4.md', 'Big/5.md': 'Big/5.md' });
		for (const d of [laptop, basia, phone]) expect(texts(d)).toEqual({ 'Big/3 2.md': 'a\n', 'Big/4.md': 'made anew\n', 'Big/5.md': 'made anew\n' });
	}, 30_000);
});
