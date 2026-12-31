import { afterEach, describe, expect, test } from 'bun:test';
import { SyncEngine, type MemoryFs, type Ports } from '@oxidian/sync-client';
import { offline, online, sentText, World, type TestDevice } from './harness';

/**
 * Programs save by giving the old file a backup's name, and writing a new one. A backup that a program leaves beside a file with a setting of its own
 * waits until it's shared, whatever its name ends in; so does a copy of such a file as one of another kind. "Share now" shares what is in it then.
 */
type MemoryFile = NonNullable<ReturnType<MemoryFs['files']['get']>>;
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
/** The phone reaches no server. */
let cut = false;
afterEach(() => world.stop());

/** How a file is closed: by its own mark, by its folder's, by a rule that goes by its tag, or by its own property. */
type By = 'mark' | 'folder' | 'tag' | 'property';
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'));
const listed = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted);
const text = (path: string, d = phone) => d.fs.text(path);
const waits = async () => (await laptop.engine.api.heldFiles()).map((f) => f.path).sort();
const has = (d = basia) => [...d.fs.files.keys()].filter((path) => !path.startsWith('.')).sort();

async function start(files: Record<string, string>, closed: Record<string, { text: string; by: By }> = {}): Promise<void> {
	cut = false;
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		fetch: (async (...request: Parameters<typeof fetch>) => {
			if (cut) throw new TypeError('no connection');
			return fetch(...request);
		}) as typeof fetch
	});
	await online(phone);
	const { api } = laptop.engine;
	await api.setRules([{ id: 'tag', filter: 'file.hasTag("shut")', who: 'everyone', level: 'hidden' }]);
	const folders = new Map(Object.entries(closed).map(([path, { by }]) => [folderOf(path), by]));
	for (const folder of folders.keys()) await api.setPathSetting('folder', folder, 'hidden');
	for (const [path, { text }] of Object.entries(closed)) laptop.fs.put(path, text);
	await world.settle(3);
	const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
	for (const [path, { by }] of Object.entries(closed)) if (by === 'mark') await api.setPathSetting('file', ids.get(path)!, 'hidden');
	for (const [folder, by] of folders) if (by !== 'folder') await api.setPathSetting('folder', folder, null);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(3);
}

const made = (path: string) => phone.engine.fileCreated(path, phone.fs.files.get(path)!.bytes.length);
const write = (path: string, words: string, isTold = true) => {
	const isThere = phone.fs.files.has(path);
	phone.fs.put(path, words);
	if (!isTold) return;
	if (isThere) phone.engine.fileChanged(path);
	else made(path);
};
function remove(path: string): MemoryFile {
	const file = phone.fs.files.get(path)!;
	phone.fs.files.delete(path);
	phone.engine.fileDeleted(path, { size: file.bytes.length, mtime: file.mtime });
	return file;
}
async function back(times = 2): Promise<void> {
	cut = false;
	for (let i = 0; i < times; i++) {
		await phone.engine.syncNow();
		await world.settle();
	}
}
/** Obsidian ends on the phone, or is killed, which leaves what the store and the disk hold just then, and is there again. */
async function again(how: 'closed' | 'killed'): Promise<void> {
	const [store, files] = [structuredClone([...phone.store.data]), [...phone.fs.files]];
	await offline(phone);
	if (how === 'killed') {
		for (const [held, was] of [[phone.store.data, store], [phone.fs.files, files]] as [Map<string, unknown>, [string, unknown][]][]) {
			held.clear();
			for (const [key, value] of was) held.set(key, value);
		}
	}
	phone.engine = new SyncEngine((phone.engine as unknown as { ports: Ports }).ports);
	cut = false;
	await online(phone);
}

const SHUT: Partial<Record<By, string>> = { tag: '---\ntags: [shut]\n---\n', property: '---\nPrivate: true\n---\n' };
/** A long file, with one line more at each save: `plum <tag>-0` to `plum <tag>-<n>` are in it, which nobody but Arthur may be sent. */
function wordsOf(kind: string, tag: string, by?: By, n = 0): string {
	const lines = [
		...Array.from({ length: 24 }, (_, i) => `line ${i} of ${tag} says that ${tag} keeps ${(i * 7919) % 1009} pears and ${(i * 104729) % 997} figs`),
		...Array.from({ length: n + 1 }, (_, i) => `plum ${tag}-${i} was put in with save ${i}`)
	];
	if (kind === 'canvas') return JSON.stringify({ nodes: lines.map((text, i) => ({ id: `${i}`, type: 'text', text, x: i * 10, y: 0, width: 100, height: 60 })), edges: [] });
	return `${(kind === 'md' && by && SHUT[by]) || ''}${kind === 'csv' ? lines.map((line, i) => `${i},${line},${i * 7}\n`).join('') : `${lines.join('\n')}\n`}`;
}
/** All of it that Basia was ever sent. */
const sent = () => [...new Set(sentText(world, basia).match(/plum [\w-]+/g) ?? [])].sort();
/** Basia was sent none of it, not for a moment. */
const nothingSent = () => expect(sent()).toEqual([]);
const idOf = async (path: string) => (await listed()).find((f) => f.path === path)?.fileId;
const share = async (...paths: string[]) => {
	for (const path of paths) await laptop.engine.api.release((await idOf(path))!);
	await world.settle(2);
};
/** A program gives a file another name, over what is there: told of as one that went and another one. */
function move(from: string, to: string, isTold = true): void {
	const [file, had] = [phone.fs.files.get(from)!, phone.fs.files.has(to)];
	phone.fs.files.delete(from);
	phone.fs.files.set(to, file);
	if (!isTold) return;
	phone.engine.fileDeleted(from, { size: file.bytes.length, mtime: file.mtime });
	if (had) phone.engine.fileChanged(to);
	else made(to);
}
async function rename(from: string, to: string): Promise<void> {
	await phone.fs.rename(from, to);
	phone.engine.fileRenamed(from, to);
}
/** As a plugin from before does it: nothing is said of what a new file may be, nor asked of one that is written over. */
function saysNothing(): void {
	const { mayBe } = (phone.engine as unknown as { ctx: { mayBe: { of: () => Promise<object>; over: () => Promise<string>; elsewhere: () => Promise<string[]> } } }).ctx;
	mayBe.of = async () => ({});
	mayBe.over = async () => 'edit';
	mayBe.elsewhere = async () => [];
}

/** How programs save. */
const ORDERS = ['copied, then written over', 'moved, then written anew', 'written over, then the old one put beside'] as const;

describe('a program leaves the old file beside the new one, at each save', () => {
	const NAMES: Record<string, (name: string, kind: string) => string> = {
		bak: (name) => `${name}.bak`,
		tilde: (name) => `${name}~`,
		old: (name) => `${name}.old.md`,
		swap: (name) => `.${name}.swp`,
		between: (_, kind) => `a.old.${kind}`
	};
	const cells = Object.keys(NAMES).flatMap((as, i) =>
		(['md', 'csv', 'canvas', 'xlsx'] as const).flatMap((kind, k) =>
			(['mark', 'folder', ...(kind === 'md' ? (['tag', 'property'] as const) : [])] as const).map((by, b) => {
				const [dir, name] = [`${kind} ${by} ${as}`, `a.${kind}`];
				return { kind, by, order: ORDERS[(i + k + b) % 3], tag: `${kind}-${by}-${as}`, a: `${dir}/${name}`, backup: `${dir}/${NAMES[as](name, kind)}` };
			})
		)
	);

	for (const how of ['told of', 'found by a look', 'without a connection', 'without one, and Obsidian is killed'] as const)
		test(`${how}: each backup waits, also as it's written over; shared once, others have what was in it then, and nothing of what comes after`, async () => {
			const open = { 'Open/o.md': 'open notes\n', 'Open/o.csv': 'open,1\n' };
			await start(open, Object.fromEntries(cells.map(({ kind, by, tag, a }) => [a, { text: wordsOf(kind, tag, by), by }])));
			nothingSent();
			const isTold = how !== 'found by a look';
			/** Every step for all of them, then the next. */
			async function save(n: number): Promise<void> {
				cut = how.startsWith('without');
				const all = [
					...cells.map(({ a, backup, kind, by, tag, order }) => ({ a, backup, order, words: wordsOf(kind, tag, by, n) })),
					...Object.keys(open).map((a, i) => ({ a, backup: `${a}.bak`, order: ORDERS[i + 1], words: `open, save ${n}\n` }))
				].map((cell) => ({ ...cell, old: text(cell.a)! }));
				for (const { a, backup, order, words, old } of all) {
					if (order === ORDERS[0]) write(backup, old, isTold);
					else if (order === ORDERS[1]) move(a, backup, isTold);
					else write(a, words, isTold);
				}
				await Bun.sleep(30);
				for (const { a, backup, order, words, old } of all) {
					if (order === ORDERS[2]) write(backup, old, isTold);
					else write(a, words, isTold);
				}
				if (cut) await phone.engine.idle();
				if (how.endsWith('killed')) await again('killed');
				await back(2);
				// (Longer than a file that is gone is waited for.)
				await Bun.sleep(1_500);
				await back(1);
				await world.settle(1);
				for (const { a, backup, kind, by, tag } of cells) expect([a, text(a, laptop), text(backup, laptop)]).toEqual([a, wordsOf(kind, tag, by, n), wordsOf(kind, tag, by, n - 1)]);
				const held = await waits();
				// (What says for itself that it's closed, or is by its folder, waits for nothing.)
				for (const { backup, by } of cells) if (by !== 'folder' && !(backup.endsWith('.md') && SHUT[by])) expect(held).toContain(backup);
				expect(held.filter((path) => path.startsWith('Open/') || path.includes('conflict'))).toEqual([]);
				expect([text('Open/o.md', basia), text('Open/o.md.bak', basia), text('Open/o.csv.bak', basia)]).toEqual([`open, save ${n}\n`, n === 1 ? open['Open/o.md'] : `open, save ${n - 1}\n`, n === 1 ? open['Open/o.csv'] : `open, save ${n - 1}\n`]);
			}
			for (const n of [1, 2]) {
				await save(n);
				nothingSent();
			}

			const shared = cells.filter(({ by }) => by === 'mark');
			await share(...shared.map(({ backup }) => backup));
			const asShared = shared.flatMap(({ tag }) => ['0', '1'].map((n) => `plum ${tag}-${n}`)).sort();
			for (const { a, backup, kind, tag } of shared) expect([backup, text(backup, basia), text(a, basia)]).toEqual([backup, wordsOf(kind, tag, 'mark', 1), undefined]);
			for (const n of [3, 4, 5]) {
				await save(n);
				expect(sent()).toEqual(asShared);
			}
			expect(has().filter((path) => !path.startsWith('Open/'))).toEqual([]);
		}, 110_000);
});

describe('by its name, whatever is in it and whatever its device says', () => {
	const CLOSED = { 'In/a.md': 'mark', 'In/b.xlsx': 'mark', 'In/c.md': 'tag', 'In/d.csv': 'mark', 'In/Makefile': 'mark' } as const;
	const closed = () => Object.fromEntries(Object.entries(CLOSED).map(([path, by]) => [path, { text: wordsOf(path.slice(5), path.slice(3, 4), by), by }]));

	test('backups, swap files and locks of a closed file wait, also empty ones; those of an open file and files with other names don’t', async () => {
		await start({ 'In/open.md': 'open\n', 'In/d.txt': 'open too\n' }, closed());
		saysNothing();
		const theirs = ['a.md.bak', 'a.md~', 'A.md.old', 'a.md.2026-12-25', 'a.md.tmp', '.a.md.swp', '#a.md#', 'a.bak', 'a.old', 'a.backup', '~$b.xlsx', '.~lock.b.xlsx#', 'b.xlsx.old.md', 'a.old.md', 'b.bak.xlsx', 'Backup of b.xlk', 'c.md.bak', 'c.bak', 'Makefile~', 'Makefile.bak'];
		const others = ['ba.md', 'Work a.md', 'a.csv', 'open.md.bak', 'open.bak', 'e.md.bak', 'd.bak', 'Makefile.md', 'a.mdx'];
		for (const [i, name] of [...theirs, ...others].entries()) write(`In/${name}`, `words of ${i} that no other file has, never sent before\n`);
		write('In/a.md.empty', '');
		write('Else/a.md.bak', 'in another folder, and of another file\n');
		await back(2);
		await world.settle(2);
		expect(await waits()).toEqual([...theirs, 'a.md.empty'].map((name) => `In/${name}`).sort());
		expect(has().filter((path) => path.startsWith('In/'))).toEqual([...others, 'open.md', 'd.txt'].map((name) => `In/${name}`).sort());
		expect(has()).toContain('Else/a.md.bak');
		// What comes into one of them later waits with it, from another device too.
		write('In/a.md.empty', wordsOf('md', 'late'));
		laptop.fs.put('In/a.md.bak', wordsOf('md', 'of-the-laptop'));
		await laptop.engine.syncNow();
		await back(2);
		await world.settle(2);
		expect(await waits()).toHaveLength(theirs.length + 1);
		nothingSent();
	});

	test('of one that went from there within the hour as well, not of one that went long ago', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' }, 'In/b.csv': { text: wordsOf('csv', 'b'), by: 'mark' } });
		saysNothing();
		for (const path of ['In/a.md', 'In/b.csv']) remove(path);
		await back(2);
		for (const path of ['In/a.md.bak', 'In/b.bak']) write(path, `never sent before, ${path}\n`);
		await back(2);
		expect(await waits()).toEqual(['In/a.md.bak', 'In/b.bak']);
		world.server.advance(61 * 60_000);
		write('In/a.md.old', 'of whoever is called that now\n');
		await back(2);
		await world.settle(2);
		expect(await waits()).toEqual(['In/a.md.bak', 'In/b.bak']);
		expect(has()).toEqual(['In/a.md.old', 'x.md']);
	});

	test('told of a moment before the new file that it’s a backup of', async () => {
		await start({ 'x.md': 'x\n' });
		saysNothing();
		for (const [path, by] of [['In/n.md', 'tag'], ['In/p.md', 'property'], ['In/open.md', undefined]] as const) {
			const words = by ? wordsOf('md', by, by) : 'open, and new\n';
			write(`${path}.bak`, words);
			await phone.engine.idle();
			write(path, words);
			await phone.engine.idle();
		}
		await back(2);
		await world.settle(2);
		nothingSent();
		expect(await waits()).toEqual(['In/n.md.bak', 'In/p.md.bak']);
		expect(has()).toEqual(['In/open.md', 'In/open.md.bak', 'x.md']);
	});

	const KINDS = ['md', 'csv', 'xlsx'];
	const NAMED = KINDS.flatMap((kind) => [[`In/a.${kind}`, `In/a.${kind}.bak`], [`In/b.${kind}`, `In/b.old.${kind}`]].map(([a, backup]) => ({ kind, a, backup, tag: `${kind}-${a[3]}` })));
	const theirs = (some = NAMED) => Object.fromEntries(some.map(({ kind, a, tag }) => [a, { text: wordsOf(kind, tag), by: 'mark' as const }]));
	/** A program copies each file beside itself, and writes on in it. */
	async function save(n: number, tags = (tag: string) => tag, some = NAMED): Promise<void> {
		for (const { a, backup } of some) write(backup, text(a)!);
		await Bun.sleep(20);
		for (const { kind, a, tag } of some) write(a, wordsOf(kind, tags(tag), undefined, n));
		await back(2);
		await world.settle(2);
	}

	for (const isOld of [false, true])
		test(`others have a backup from before: it goes on without them from the next save on${isOld ? ', also with a plugin from before' : ''}`, async () => {
			// (What is written in a note comes from an older plugin like what is typed there.)
			const some = isOld ? NAMED.filter(({ backup }) => !backup.endsWith('.md')) : NAMED;
			await start(Object.fromEntries(some.flatMap(({ kind, a, backup, tag }) => [[a, wordsOf(kind, tag)], [backup, wordsOf(kind, tag)]])));
			if (isOld) saysNothing();
			for (const { a } of some) await laptop.engine.api.setPathSetting('file', (await idOf(a))!, 'hidden');
			await world.settle(2);
			const had = sent();
			expect(has()).toEqual(some.map(({ backup }) => backup).sort());
			// The same once more is no change.
			const ids = await Promise.all(some.map(({ backup }) => idOf(backup)));
			for (const { a, backup } of some) write(backup, text(a)!);
			await back(2);
			// (Nor where a device sends it all the same.)
			for (const { path, fileId, version, hash, size, mtime } of (await listed()).filter((f) => f.path.endsWith('.bak'))) {
				const chunks = [{ hash: new Bun.CryptoHasher('sha256').update(text(path)!).digest('hex'), size }];
				expect(await phone.engine.api.commit([{ op: 'put', path, fileId, base: version, hash, size, mtime, chunks }])).toMatchObject([{ ok: true, fileId }]);
			}
			await back(1);
			expect([await Promise.all(some.map(({ backup }) => idOf(backup))), await waits()]).toEqual([ids, []]);
			for (const n of [1, 2, 3]) await save(n, undefined, some);
			expect(sent()).toEqual(had);
			expect([has(), await waits()]).toEqual([[], some.map(({ backup }) => backup).sort()]);
			for (const { kind, backup, tag } of some) expect(text(backup, laptop)).toBe(wordsOf(kind, tag, undefined, 2));
		});

	// (Kind by kind: once five files went within a minute, a device waits seconds before it tells of any, `MANY_GO` in engine.ts.)
	for (const kind of KINDS)
		test(`its file is deleted, and another one gets that name: what is shared stays as it was, and nothing of the other one is in it (${kind})`, async () => {
			const some = NAMED.filter((named) => named.kind === kind);
			await start({ 'x.md': 'x\n' }, theirs(some));
			await save(1, undefined, some);
			const backups = some.map(({ backup }) => backup).sort();
			await share(...backups);
			const shared = sent();
			expect(shared).toEqual(some.map(({ tag }) => `plum ${tag}-0`).sort());
			for (const { a } of some) remove(a);
			await back(2);
			world.server.advance(3 * 24 * 60 * 60_000);
			await world.settle(2);
			expect(has()).toEqual([...backups, 'x.md'].sort());
			await laptop.engine.api.setPathSetting('folder', 'In', 'hidden');
			for (const { a, tag } of some) write(a, wordsOf(kind, `other-${tag}`));
			await back(2);
			for (const { a } of some) await laptop.engine.api.setPathSetting('file', (await idOf(a))!, 'hidden');
			await laptop.engine.api.setPathSetting('folder', 'In', null);
			await back(2);
			for (const n of [1, 2]) await save(n, (tag) => `other-${tag}`, some);
			expect(sent()).toEqual(shared);
			expect(await waits()).toEqual(backups);
		});

	test('a new file that is given such a name waits as if it had been made there', async () => {
		await start({ 'In/open.md': 'open\n' }, theirs());
		saysNothing();
		const given = [...NAMED.filter(({ kind }) => kind !== 'md').map(({ backup, kind, tag }) => [backup, wordsOf(kind, `new-${tag}`)]), ['In/a.md.bak', wordsOf('txt', 'new-note')], ['In/open.md.bak', 'open, and new\n']];
		for (const [i, [, words]] of given.entries()) write(`In/tmp47${i}`, words);
		await phone.engine.idle();
		await phone.engine.syncNow();
		for (const [i, [to]] of given.entries()) await rename(`In/tmp47${i}`, to);
		await back(2);
		await world.settle(2);
		nothingSent();
		expect(await waits()).toEqual(given.slice(0, -1).map(([to]) => to).sort());
		expect(has()).toEqual(['In/open.md', 'In/open.md.bak']);
	});

	test('beside many files in a folder that is called alike', async () => {
		await start(Object.fromEntries(Array.from({ length: 110 }, (_, i) => [`In/a.assets/${i}.txt`, `${i}\n`])), { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' } });
		saysNothing();
		write('In/a.bak', wordsOf('md', 'fresh'));
		await back(2);
		await world.settle(2);
		expect(await waits()).toEqual(['In/a.bak']);
		nothingSent();
	});

	test('its person is told once for each file, also of a lock that is made anew each time, and of backups with the time in their names', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' }, 'In/b.xlsx': { text: wordsOf('xlsx', 'b'), by: 'mark' } });
		let told = 0;
		phone.engine.on('waits-to-be-shared', () => void told++);
		const seen: number[] = [];
		for (const n of [1, 2, 3]) {
			write('In/~$b.xlsx', `the lock of Arthur, ${n}\n`);
			await back(1);
			remove('In/~$b.xlsx');
			await back(1);
			seen.push(told);
		}
		for (const n of [1, 2, 3]) {
			write(`In/a.md.2026-12-25_10${n}`, wordsOf('txt', `a${n}`));
			await back(1);
			seen.push(told);
		}
		expect(seen).toEqual([1, 1, 1, 2, 2, 2]);
		expect(await waits()).toHaveLength(3);
	});

	for (const how of ['told of', 'found as Obsidian starts'] as const)
		test(`new notes with new PDFs in them, and what was marked in those, ${how}: nothing waits; beside a closed PDF it does`, async () => {
			const marked = (pdf: string, words: string) => `---\noxidian-pdf: ${pdf}\n---\n${words}\n`;
			await start({}, { 'Q/shut.pdf': { text: wordsOf('pdf', 'pdf'), by: 'mark' } });
			const isTold = how === 'told of';
			const files = ['Q/shut.pdf.annotations.md'];
			write(files[0], marked('shut.pdf', 'plum quoted'), isTold);
			// (One that no note shows, and is marked later.)
			write('P/alone.pdf', 'pdf alone, with bytes enough to say which one it is\n', isTold);
			if (isTold) await phone.engine.syncNow();
			for (let i = 0; i < 12; i++) {
				write(`P/n${i}.md`, `read ![[in${i}.pdf]]\n`, isTold);
				write(`P/in${i}.pdf`, `pdf ${i}, with bytes enough to say which one it is\n`, isTold);
				write(`P/in${i}.pdf.annotations.md`, marked(`in${i}.pdf`, `marked ${i}`), isTold);
				write(`P/in${i}.pdf.annotations 51-100.md`, marked(`in${i}.pdf`, `marked further on, ${i}`), isTold);
			}
			if (!isTold) await again('closed');
			else await phone.engine.syncNow();
			for (let i = 0; i < 12; i++) write(`P/in${i}.pdf.bak`, `an older pdf ${i}, with bytes enough to say which one it is\n`);
			await back(4);
			write('P/alone.pdf.annotations.md', marked('alone.pdf', 'marked alone'));
			// More is marked in them while they're new.
			for (let i = 0; i < 12; i++) write(`P/in${i}.pdf.annotations.md`, marked(`in${i}.pdf`, `marked ${i}, and more`));
			await back(4);
			// (The one alone waits for its owner, who is told of it.)
			expect(await waits()).toEqual(isTold ? ['P/alone.pdf', ...files] : files);
			expect(has().includes('P/alone.pdf')).toBe(!isTold);
			expect(has().filter((path) => /^P\/(n|in)\d/.test(path) && !path.endsWith('.bak'))).toHaveLength(48);
			expect(has()).toContain('P/alone.pdf.annotations.md');
			for (let i = 0; i < 12; i++) expect(text(`P/in${i}.pdf.annotations.md`, basia)).toContain('and more');
			nothingSent();
		});

	test('a note that is one and was shared is open in an editor: what is typed goes to others, what a program puts there waits', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' } });
		write('In/a.old.md', 'an older one, as it was\n');
		await back(2);
		expect(await waits()).toEqual(['In/a.old.md']);
		await share('In/a.old.md');
		const fileId = await idOf('In/a.old.md');
		const live = (await phone.engine.openNote('In/a.old.md'))!;
		// (As every view does once it shows the note.)
		live.onClosed(() => {});
		live.text.insert(0, 'typed: ');
		phone.fs.put('In/a.old.md', 'typed: an older one, as it was\n');
		phone.engine.fileChanged('In/a.old.md');
		await back(2);
		expect([text('In/a.old.md', basia), await idOf('In/a.old.md'), await waits()]).toEqual(['typed: an older one, as it was\n', fileId, []]);
		const [was, words] = [text('In/a.old.md')!, wordsOf('md', 'a')];
		phone.fs.put('In/a.old.md', words);
		phone.engine.fileChanged('In/a.old.md');
		expect(await phone.engine.mayTakeIn(live.fileId, words, was)).toBe(false);
		live.release();
		await back(3);
		nothingSent();
		expect([await waits(), text('In/a.old.md', laptop)]).toEqual([['In/a.old.md'], words]);
	});

	test('it’s one file however often it’s written over, and its person is told of it once', async () => {
		const kinds = ['md', 'csv', 'xlsx'];
		await start({ 'x.md': 'x\n' }, Object.fromEntries(kinds.map((kind) => [`In/a.${kind}`, { text: wordsOf(kind, kind), by: 'mark' as const }])));
		let told = 0;
		phone.engine.on('waits-to-be-shared', () => void told++);
		const its = async () => (await listed()).filter((f) => f.path.endsWith('.bak')).map((f) => [f.path, f.fileId]).sort();
		const seen: unknown[] = [];
		for (const n of [1, 2, 3]) {
			for (const kind of kinds) {
				write(`In/a.${kind}.bak`, text(`In/a.${kind}`)!);
				write(`In/a.${kind}`, wordsOf(kind, kind, undefined, n));
			}
			await back(2);
			await world.settle(2);
			seen.push(await its(), told);
		}
		expect(await waits()).toEqual(['In/a.csv.bak', 'In/a.md.bak', 'In/a.xlsx.bak']);
		expect(seen.slice(2)).toEqual([seen[0], seen[1], seen[0], seen[1]]);
		expect(told).toBeGreaterThan(0);
		nothingSent();
	});

	test('a plugin gives the file itself the backup’s name: the one made anew under its own waits', async () => {
		await start({ 'In/open.md': 'open\n' }, { 'In/a.csv': { text: wordsOf('csv', 'a'), by: 'mark' }, 'In/b.xlsx': { text: wordsOf('xlsx', 'b'), by: 'mark' } });
		for (const path of ['In/a.csv', 'In/b.xlsx', 'In/open.md']) {
			await phone.fs.rename(path, `${path}.bak`);
			phone.engine.fileRenamed(path, `${path}.bak`);
		}
		await phone.engine.idle();
		await back(1);
		for (const path of ['In/a.csv', 'In/b.xlsx']) write(path, wordsOf(path.slice(5), `next-${path.slice(3, 4)}`));
		write('In/open.md', 'open, the next\n');
		await back(2);
		await world.settle(2);
		nothingSent();
		expect(await waits()).toEqual(['In/a.csv', 'In/b.xlsx']);
		expect(has()).toContain('In/open.md');
		// It's no backup itself: shared, it's a file like any other.
		await share('In/a.csv');
		write('In/a.csv', wordsOf('csv', 'next-a', undefined, 1));
		await back(2);
		expect([await waits(), text('In/a.csv', basia)]).toEqual([['In/b.xlsx'], wordsOf('csv', 'next-a', undefined, 1)]);
	});

	test('somebody else’s file has that name already: it stays theirs, as it is', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' } });
		// (One that is kept from Basia alone, by what it says.)
		await laptop.engine.api.setRules([{ id: 'basia', filter: 'file.hasTag("shut")', who: [basia.info.personId], level: 'hidden' }]);
		const forBasia = wordsOf('md', 'b', 'tag');
		laptop.fs.put('In/b.md', forBasia);
		await world.settle(3);
		for (const name of ['a.md.bak', 'a.old.md', 'b.md.bak']) basia.fs.put(`In/${name}`, 'of Basia\n');
		await world.settle(3);
		for (const name of ['a.md.bak', 'a.old.md']) write(`In/${name}`, wordsOf('md', 'a'));
		write('In/b.md.bak', forBasia);
		await back(3);
		nothingSent();
		for (const name of ['a.md.bak', 'a.old.md', 'b.md.bak']) expect([name, text(`In/${name}`, basia)]).toEqual([name, 'of Basia\n']);
		// What the program wrote is on this device alone, or a file of its own, which waits.
		expect([...phone.fs.files.keys()].filter((path) => phone.fs.text(path) === wordsOf('md', 'a')).sort()).toEqual(['.oxidian/unsaved/In/a.md.bak', 'In/a.md', 'In/a.old 2.md']);
		expect(await waits()).toEqual(['In/a.old 2.md']);
	});

	test('beside somebody else’s file that its owner can’t see, it says nothing', async () => {
		await start({ 'x.md': 'x\n' });
		await basia.engine.api.setPathSetting('folder', 'Hers', 'hidden');
		basia.fs.put('Hers/a.md', 'hers alone\n');
		await world.settle(2);
		write('Hers/a.md.bak', 'of Arthur, who knows of no such file\n');
		await back(2);
		await world.settle(2);
		expect(await waits()).toEqual([]);
		expect(text('Hers/a.md.bak', basia)).toBe('of Arthur, who knows of no such file\n');
	});
});

describe('by what it holds, whatever its name', () => {
	for (const how of ['with a connection', 'without a connection', 'without one, and Obsidian is killed'] as const)
		test(`what a file held before a line was added to it, elsewhere as another kind of file, ${how}, at each save`, async () => {
			const PLACES = [(dir: string, kind: string) => `${dir}/backup/a.${kind}${kind === 'md' ? '~' : '.md'}`, (dir: string, kind: string) => `${dir}/a_old.${kind === 'md' ? 'txt' : 'md'}`, (dir: string, kind: string, n: number) => `Else/${dir} ${n}.${kind === 'md' ? 'bak' : 'md'}`];
			const cells = ['md', 'csv', 'xlsx'].flatMap((kind) => PLACES.flatMap((place, p) => ORDERS.map((order, o) => ({ kind, order, place, tag: `${kind}-${p}${o}`, dir: `${kind}${p}${o}`, a: `${kind}${p}${o}/a.${kind}` }))));
			await start({ 'x.md': 'x\n' }, Object.fromEntries(cells.map(({ a, kind, tag }) => [a, { text: wordsOf(kind, tag), by: 'mark' as const }])));
			for (const n of [1, 2, 3]) {
				cut = how.startsWith('without');
				const olds = new Map(cells.map(({ a }) => [a, text(a)!]));
				for (const { a, dir, kind, order, place, tag } of cells) {
					if (order === ORDERS[0]) write(place(dir, kind, n), olds.get(a)!);
					else if (order === ORDERS[1]) move(a, place(dir, kind, n));
					else write(a, wordsOf(kind, tag, undefined, n));
				}
				await Bun.sleep(30);
				for (const { a, dir, kind, order, place, tag } of cells) {
					if (order === ORDERS[2]) write(place(dir, kind, n), olds.get(a)!);
					else write(a, wordsOf(kind, tag, undefined, n));
				}
				if (cut) await phone.engine.idle();
				if (how.endsWith('killed')) await again('killed');
				await back(2);
				await Bun.sleep(1_200);
				await back(1);
				nothingSent();
			}
			const held = await waits();
			for (const { dir, kind, place } of cells) expect(held).toContain(place(dir, kind, 3));
			for (const { a, dir, kind, place, tag } of cells) expect([a, text(a, laptop), text(place(dir, kind, 3), laptop)]).toEqual([a, wordsOf(kind, tag, undefined, 3), wordsOf(kind, tag, undefined, 2)]);
		}, 110_000);

	test('a copy of what was written without a connection, before more was', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/a.md': { text: wordsOf('md', 'a'), by: 'mark' } });
		cut = true;
		for (const n of [1, 2]) {
			write('In/a.md', wordsOf('md', 'a', undefined, n));
			await phone.engine.idle();
			if (n === 1) write('Else/a.2026.txt', text('In/a.md')!);
			await phone.engine.idle();
		}
		await back(3);
		nothingSent();
		expect(await waits()).toEqual(['Else/a.2026.txt']);
	});

	/** Words with line ends of another kind, and a mark before them, as programs write them. */
	const marked = (words: string) => `\uFEFF${words.replaceAll('\n', '\r\n')}`;

	for (const how of ['open', 'closed'] as const)
		test(`a note’s text in a file of another kind, and another file’s in a note${how === 'open' ? '' : ', while Obsidian is closed'}`, async () => {
			const of = { a: wordsOf('md', 'a'), tag: wordsOf('md', 'tag', 'tag'), marked: marked(wordsOf('md', 'marked')), csv: wordsOf('csv', 'csv'), xlsx: wordsOf('xlsx', 'xlsx'), gone: wordsOf('md', 'gone'), before: wordsOf('md', 'before') };
			await start({ 'Open/o.md': 'open to all, and long enough to say what it is\n', 'Open/o.csv': 'open;to;all;and;long;enough;to;say;what;it;is\n' }, {
				'In/a.md': { text: of.a, by: 'mark' },
				'In/tag.md': { text: of.tag, by: 'tag' },
				'In/marked.md': { text: of.marked, by: 'mark' },
				'In/t.csv': { text: of.csv, by: 'mark' },
				'In/x.xlsx': { text: of.xlsx, by: 'mark' },
				'In/gone.md': { text: of.gone, by: 'mark' },
				'In/before.md': { text: of.before, by: 'mark' }
			});
			phone.fs.put('In/before.md', wordsOf('md', 'since'));
			phone.engine.fileChanged('In/before.md');
			await back(1);
			const make = how === 'open' ? write : (path: string, words: string) => phone.fs.put(path, words);
			if (how === 'closed') await offline(phone);
			if (how === 'open') remove('In/gone.md');
			else phone.fs.files.delete('In/gone.md');
			const copies = { 'Else/1.txt': of.a, 'Else/2.dat': of.tag, 'Else/3.txt': of.marked, 'Else/4.md': of.csv, 'Else/5.md': of.xlsx, 'Else/6.txt': of.gone };
			for (const [path, words] of Object.entries(copies)) make(path, words);
			// (What one held before it was written anew is known as long as Obsidian is open, and by the server for an hour.)
			if (how === 'open') make('Else/7.txt', of.before);
			const open = { 'Else/open.txt': text('Open/o.md')!, 'Else/open.md': text('Open/o.csv')!, 'Else/as long.txt': wordsOf('md', 'z').replaceAll('plum', 'pear') };
			for (const [path, words] of Object.entries(open)) make(path, words);
			if (how === 'closed') await again('closed');
			await back(2);
			await world.settle(2);
			nothingSent();
			expect(await waits()).toEqual([...Object.keys(copies), ...(how === 'open' ? ['Else/7.txt'] : [])].sort());
			expect(has()).toEqual([...Object.keys(open), 'Open/o.csv', 'Open/o.md'].sort());
		});
});
