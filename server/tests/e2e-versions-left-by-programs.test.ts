import { expect, setDefaultTimeout, test } from 'bun:test';
import { online, sentText, type TestDevice } from './harness';
import { onServer, TellingPc } from './telling-obsidian';

/**
 * A program saves a file by giving the old one another name, a new one each time, and writing the new one where it was. What it leaves of a file with a setting
 * of its own waits until its person shares it: whatever the name is, whatever kind of file it is, and however this device comes to know of it.
 */
setDefaultTimeout(110_000);

const KINDS = ['md', 'csv', 'xlsx', 'png'];
/** The names that it gives the old one, by how often it saved before. */
const NAMES: Record<string, (n: number, kind: string) => string> = {
	tilde: (n, kind) => `plan.${kind}~${n}`,
	before: (n, kind) => `plan (before ${n}).${kind}`,
	time: (n, kind) => `2026-12-25 10.30.${n} plan.${kind}`,
	folder: (n, kind) => `Backup ${n}/plan.${kind}`,
	other: (n) => `x${n}7f3.tmp`
};
interface Cell {
	kind: string;
	name: string;
	dir: string;
	tag: string;
	/** Where the file is. By a setting of its folder, it's in a folder further in, and the old ones are left outside of that. */
	at: string;
}
const CELLS = KINDS.flatMap((kind) => [...Object.keys(NAMES).map((name) => ({ name, inner: '' })), { name: 'before', inner: 'Inner/' }].map(({ name, inner }): Cell => ({ kind, name, dir: `${kind} ${name}${inner && ' in'}`, tag: `${kind}-${name}${inner && '-in'}`, at: `${kind} ${name}${inner && ' in'}/${inner}plan.${kind}` })));
/** A long file, one line longer with each save. */
function words({ tag, kind }: Pick<Cell, 'tag' | 'kind'>, n: number): string {
	const lines = [...Array.from({ length: 30 }, (_, i) => `line ${i} of ${tag} keeps ${(i * 7919) % 1009} pears and ${(i * 104729) % 997} figs`), ...Array.from({ length: n + 1 }, (_, i) => `plum ${tag}-${i} was put in with save ${i}`)];
	return lines.map((line, i) => (kind === 'csv' ? `${i},${line},${i}\n` : `${line}\n`)).join('');
}

type Told = 'only that the file changed' | 'the file first, then what is left of it' | 'as it happens' | 'nothing, and a look finds it' | 'nothing, as Obsidian is closed' | 'only that the file changed, without a connection' | 'only that the file changed, without a connection, and Obsidian is killed';
const ALL: Told[] = ['only that the file changed', 'the file first, then what is left of it', 'as it happens', 'nothing, and a look finds it', 'nothing, as Obsidian is closed', 'only that the file changed, without a connection', 'only that the file changed, without a connection, and Obsidian is killed'];

/** All of the files are there, with their settings, and Basia is too. */
async function started(r: TellingPc, cells: readonly Cell[]): Promise<{ basia: TestDevice; ids: Record<string, string> }> {
	await r.start();
	const basia = await r.world.join(await r.laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const { api } = r.laptop.engine;
	await r.fill(Object.fromEntries(cells.map(({ at }) => [at, 'the first words\n'])));
	const ids = await onServer(r.laptop);
	for (const { at } of cells) await (at.includes('/Inner/') ? api.setPathSetting('folder', at.slice(0, at.lastIndexOf('/')), 'hidden') : api.setPathSetting('file', ids[at], 'hidden'));
	await r.fill(Object.fromEntries(cells.map((cell) => [cell.at, words(cell, 0)])));
	await online(basia);
	await r.world.settle();
	return { basia, ids };
}

/** Runs a program that saves all of them three times, and says what is there after it and what was to be. */
async function afterSaves(told: Told, isQuick: boolean): Promise<[is: unknown, expected: unknown][]> {
	const r = new TellingPc();
	try {
		const { basia, ids } = await started(r, CELLS);
		const { api } = r.laptop.engine;
		const { fs } = r.pc;
		const [hears, isCut] = [!told.startsWith('nothing'), told.includes('without')];
		const left = ({ dir, name, kind }: Cell, n: number) => `${dir}/${NAMES[name](n, kind)}`;
		const save = async (n: number) => {
			const { engine } = r.pc;
			const isFirst = told !== ALL[1];
			const tellOfOld = () => CELLS.forEach((cell) => engine.fileCreated(left(cell, n), fs.files.get(left(cell, n))!.bytes.length));
			for (const cell of CELLS) {
				fs.files.set(left(cell, n), fs.files.get(cell.at)!);
				fs.files.delete(cell.at);
				if (told === 'as it happens') engine.fileDeleted(cell.at);
			}
			if (hears && isFirst) tellOfOld();
			await Bun.sleep(12);
			for (const cell of CELLS) {
				fs.put(cell.at, words(cell, n));
				if (told === 'as it happens') engine.fileCreated(cell.at, words(cell, n).length);
				else if (hears) engine.fileChanged(cell.at);
			}
			await Bun.sleep(12);
			if (hears && !isFirst) tellOfOld();
		};
		const saves = async () => {
			for (const n of [1, 2, 3]) {
				await save(n);
				if (isQuick) await Bun.sleep(40);
				else if (told === ALL[3]) await r.pc.engine.syncNow();
				else if (told !== ALL[4]) await r.waited();
			}
		};
		if (told === ALL[4]) await r.opened(saves);
		else {
			r.cut = isCut;
			await saves();
			if (told === ALL[6]) await r.killed(() => void (r.cut = false));
			r.cut = false;
		}
		for (let i = 0; i < 2; i++) {
			await r.pc.engine.syncNow();
			await r.waited();
		}

		const now = await onServer(r.laptop);
		const versions = CELLS.flatMap((cell) => [1, 2, 3].map((n): [string, string] => [left(cell, n), words(cell, n - 1)])).sort();
		return [
			[[...new Set(sentText(r.world, basia).match(/plum [\w-]+/g) ?? [])], []],
			[CELLS.map(({ at }) => [at, now[at], r.laptop.fs.text(at)]), CELLS.map((cell) => [cell.at, ids[cell.at], words(cell, 3)])],
			[(await api.heldFiles()).map((f) => f.path).sort(), versions.map(([path]) => path)],
			[versions.map(([path]) => [path, r.laptop.fs.text(path)]), versions]
		];
	} finally {
		await r.world.stop();
	}
}

for (const isQuick of [false, true])
	test(`each save leaves the one before under a new name, ${isQuick ? 'three of them at once' : 'one after the other'}: all of them wait`, async () => {
		for (const [told, found] of await Promise.all(ALL.map(async (told) => [told, await afterSaves(told, isQuick)] as const))) for (const [is, expected] of found) expect([told, is]).toEqual([told, expected]);
	});

test('once shared it is with the others; and what else is new beside a file that is being saved goes out', async () => {
	const r = new TellingPc();
	try {
		const cells = CELLS.filter(({ name, at }) => name === 'before' && !at.includes('/Inner/'));
		const { basia } = await started(r, cells);
		const { api } = r.laptop.engine;
		const { fs } = r.pc;
		// Unlike it, and older than all of this.
		const before = Date.now() - 86_400_000;
		const old = cells.map(({ dir, kind }) => `${dir}/quarter.${kind}`);
		for (const path of old) fs.put(path, `what the quarter brought, in ${path}, says nothing of any other file\n`);
		for (const path of old) fs.files.get(path)!.mtime = before;
		for (const cell of cells) {
			fs.files.set(`${cell.dir}/plan (before).${cell.kind}`, fs.files.get(cell.at)!);
			fs.put(cell.at, words(cell, 1));
			r.pc.engine.fileCreated(`${cell.dir}/plan (before).${cell.kind}`, 99);
			r.pc.engine.fileChanged(cell.at);
		}
		for (const path of old) r.pc.engine.fileCreated(path, 99);
		await Bun.sleep(20);
		// Made after it by himself: one like it but for a line, as from a template, and one in no way like it.
		const later = cells.flatMap(({ dir, kind }) => [`${dir}/another plan.${kind}`, `${dir}/${kind}.${kind}`]);
		for (const [i, path] of later.entries()) r.make(path, i % 2 ? `of ${path} alone, and long enough to be one\n` : words({ ...cells[i >> 1], tag: 'template' }, 0), true);
		await r.waited();
		const held = async () => (await api.heldFiles()).map((f) => f.path).sort();
		const waits = cells.map(({ dir, kind }) => `${dir}/plan (before).${kind}`).sort();
		expect(await held()).toEqual(waits);
		expect([...basia.fs.files.keys()].filter((path) => !path.startsWith('.')).sort()).toEqual([...old, ...later].sort());

		const now = await onServer(r.laptop);
		for (const path of waits) await api.release(now[path]);
		await r.world.settle();
		expect([await held(), waits.map((path) => basia.fs.text(path))]).toEqual([[], waits.map((path) => words(cells.find(({ dir }) => path.startsWith(dir))!, 0))]);
	} finally {
		await r.world.stop();
	}
});
