import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { online, sentText, until, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf } from './kill-at-every-step';
import { all, comesBack, deletes, endsNow, HERS, leaves, newObsidian, olderServer, saves, startedOn, tab, vaultWith, world, type Vault } from './gone-meanwhile';
import { canvas } from './saved-meanwhile';

/** What was deleted elsewhere and comes back with what Arthur wrote in it offline is as closed as it was. */
// Well past what each takes, for a busy computer.
setDefaultTimeout(60_000);
afterEach(() => world?.stop());

describe('a Private one that comes back stays closed to her', () => {
	const SECRET = 'the zebra plan';
	const CLOSED: Record<string, { path: string; text: string; mark(d: TestDevice, path: string): Promise<unknown> }> = {
		'by its own property': { path: 'Diary.md', text: `---\nprivate: true\n---\n${SECRET}\n`, mark: async () => {} },
		'by a mark on it': { path: 'Diary.md', text: `${SECRET}\n`, mark: (d, path) => d.engine.api.setPathSetting('file', d.engine.fileIdOf(path)!, 'hidden') },
		'by a mark on its folder': { path: 'Mine/Diary.md', text: `${SECRET}\n`, mark: (d) => d.engine.api.setPathSetting('folder', 'Mine', 'hidden') }
	};
	for (const [how, { path, text, mark }] of Object.entries(CLOSED))
		for (const open of [true, false])
			test(`${how}${open ? ', typed in an open tab' : ''}`, async () => {
				const vault = await vaultWith({});
				const { laptop, phone, basia } = vault;
				// Closed before there is anything in it, so nothing of it ever went to her.
				saves(laptop, path, text.replace(SECRET, ''));
				await laptop.engine.syncNow();
				await mark(laptop, path);
				saves(laptop, path, text);
				await world.settle(4);
				expect([phone.fs.text(path), basia.fs.text(path)]).toEqual([text, how === 'by its own property' ? undefined : basia.fs.text(path)]);
				expect(sentText(world, basia)).not.toContain('zebra');

				const at = open ? await tab(laptop, path) : null;
				await leaves(vault);
				if (at) at.type(`${text}and its zebra end\n`);
				else saves(laptop, path, `${text}and its zebra end\n`);
				await laptop.engine.idle();
				deletes(phone, path);
				await world.settle(2);
				await comesBack(vault, 'connected again');
				expect(laptop.fs.text(path)).toBe(`${text}and its zebra end\n`);
				expect(basia.fs.text(path)).toBeUndefined();
				expect(sentText(world, basia)).not.toContain('zebra');
			});
});

const PATHS = { 'Diary.md': ['zebra\n', 'zebra\nand more\n'], 'Board.canvas': [canvas({ a: 'zebra' }), canvas({ a: 'zebra', b: 'more' })], 'data.csv': ['zebra,1\n', 'zebra,1\nmore,2\n'] } as const;
type Path = keyof typeof PATHS;
const hides = (d: TestDevice, path: string) => d.engine.api.setPathSetting('file', d.engine.fileIdOf(path)!, 'hidden');

/** `path` is Arthur's alone; he changes it offline, and it is deleted on his phone. */
async function goneThere(path: Path): Promise<Vault> {
	const vault = await vaultWith({});
	await isHis(vault.laptop, path);
	expect(vault.phone.fs.text(path)).toBe(PATHS[path][0]);
	await leaves(vault);
	saves(vault.laptop, path, PATHS[path][1]);
	await vault.laptop.engine.idle();
	deletes(vault.phone, path);
	await world.settle(2);
	return vault;
}

/** He makes it, and marks it Private before there is anything in it. */
async function isHis(d: TestDevice, path: Path): Promise<void> {
	saves(d, path, path.endsWith('canvas') ? canvas({}) : '-\n');
	await d.engine.syncNow();
	await hides(d, path);
	saves(d, path, PATHS[path][0]);
	await world.settle(4);
}

describe('it was open to her as he left, and is made Private and then deleted on his phone', () => {
	const WAYS: Record<string, (d: TestDevice, path: string) => Promise<unknown>> = {
		'by its own property': async (d, path) => saves(d, path, `---\nprivate: true\n---\n${d.fs.text(path)}`),
		'by a mark on it': hides,
		'by a mark on its folder': (d) => d.engine.api.setPathSetting('folder', 'Mine', 'hidden')
	};
	for (const [how, mark] of Object.entries(WAYS))
		test(`${how}: what he wrote meanwhile stays his`, async () => {
			const path = 'Mine/Plan.md';
			const vault = await vaultWith({ [path]: 'one\n' });
			const { laptop, phone, basia } = vault;
			await leaves(vault);
			saves(laptop, path, 'one\nzebra\n');
			await laptop.engine.idle();
			await mark(phone, path);
			await world.settle(4);
			expect(basia.fs.text(path)).toBeUndefined();
			deletes(phone, path);
			await world.settle(3);
			await comesBack(vault, 'connected again');
			expect(all(vault, path)).toEqual(['one\nzebra\n', 'one\nzebra\n', undefined]);
			expect(sentText(world, basia)).not.toContain('zebra');
		});
});

describe('somebody else closes their file to him while he writes in it without a connection: his words stay with him alone', () => {
	const HERE = 'Hers/Plan';
	const CLOSES: Record<string, (d: TestDevice, path: string) => Promise<unknown>> = {
		'by its own property': async (d, path) => saves(d, path, `---\nprivate: true\n---\n${d.fs.text(path)}zebra\n`),
		'by a mark on it': hides,
		'by a mark on its folder': (d) => d.engine.api.setPathSetting('folder', 'Hers', 'hidden'),
		'by deleting it, once it is Private': async (d, path) => {
			await hides(d, path);
			await d.engine.syncNow();
			deletes(d, path);
		}
	};
	/** He is back, and only his own copy has what he wrote; none of `path` is left. */
	async function isKept(vault: Vault, how: 'connected again' | 'started again', path: string, text: string): Promise<void> {
		await comesBack(vault, how);
		const { laptop, phone, basia } = vault;
		const kept = [...laptop.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/'));
		expect([kept, laptop.fs.text(kept[0]), laptop.fs.text(path)]).toEqual([[`.oxidian/unsaved/${path}`], text, undefined]);
		expect(vault.said.filter((line) => line.includes(' is in '))).toEqual([`${path} is in .oxidian/unsaved/${path}`]);
		for (const d of [phone, basia]) expect(sentText(world, d)).not.toContain(HERS);
		expect(sentText(world, laptop)).not.toContain('zebra');
	}

	for (const [how, close] of Object.entries(CLOSES))
		for (const back of ['connected again', 'started again'] as const)
			test(`${how}; ${back}`, async () => {
				const path = `${HERE}.md`;
				const vault = await vaultWith({});
				const { laptop, basia } = vault;
				saves(basia, path, 'one\n');
				await world.settle(3);
				await leaves(vault);
				saves(laptop, path, `one\n${HERS}\n`);
				await laptop.engine.idle();
				await close(basia, path);
				await world.settle(3);
				await isKept(vault, back, path, `one\n${HERS}\n`);
			});

	test('typed in an open tab, the last of it not saved yet', async () => {
		const path = `${HERE}.md`;
		const vault = await vaultWith({});
		saves(vault.basia, path, 'one\n');
		await world.settle(3);
		const open = await tab(vault.laptop, path);
		await leaves(vault);
		open.type(`one\n${HERS}\n`);
		await hides(vault.basia, path);
		await world.settle(2);
		await isKept(vault, 'connected again', path, `one\n${HERS}\n`);
	});

	test('a canvas', async () => {
		const path = `${HERE}.canvas`;
		const vault = await vaultWith({});
		saves(vault.basia, path, canvas({ a: 'one' }));
		await world.settle(3);
		await leaves(vault);
		saves(vault.laptop, path, canvas({ a: 'one', b: HERS }));
		await vault.laptop.engine.idle();
		await hides(vault.basia, path);
		await world.settle(2);
		await isKept(vault, 'connected again', path, canvas({ a: 'one', b: HERS }));
	});

	for (const back of ['connected again', 'started again'] as const)
		test(`she has what he typed, and his connection went before the server said so; ${back}: nothing is kept, and nothing said of it`, async () => {
			const path = `${HERE}.md`;
			const vault = await vaultWith({});
			const { laptop, basia, said } = vault;
			saves(basia, path, 'one\n');
			await world.settle(3);
			(laptop.engine as unknown as { notes: { markEveryMs: number } }).notes.markEveryMs = 30_000;
			const open = await tab(laptop, path);
			for (const text of ['one\nand him\n', 'one\nand him, twice\n']) {
				open.type(text);
				open.save();
				await until(async () => {
					await basia.engine.syncNow();
					return basia.fs.text(path) === text;
				}, 20_000);
			}
			await leaves(vault);
			await hides(basia, path);
			await world.settle(2);
			await comesBack(vault, back);
			expect([...vault.laptop.fs.files.keys()].filter((p) => p.startsWith('Hers') || p.startsWith('.oxidian/unsaved'))).toEqual([]);
			expect(said.filter((line) => line.includes(' is in '))).toEqual([]);
		});

	test('what he wrote there before is hers as well, and one he only read: nothing is kept, and nothing said of it', async () => {
		const vault = await vaultWith({});
		const { laptop, basia, said } = vault;
		for (const path of ['Hers/Read.md', 'Hers/Written.md', 'Hers/Offline.md']) saves(basia, path, 'one\n');
		await world.settle(3);
		saves(laptop, 'Hers/Written.md', 'one\nand him\n');
		// (Written without a connection, but they had it before she closed it.)
		await leaves(vault);
		saves(laptop, 'Hers/Offline.md', 'one\nand him, offline\n');
		await laptop.engine.idle();
		await comesBack(vault, 'connected again');
		expect(['Written', 'Offline'].map((name) => basia.fs.text(`Hers/${name}.md`))).toEqual(['one\nand him\n', 'one\nand him, offline\n']);
		await leaves(vault);
		await basia.engine.api.setPathSetting('folder', 'Hers', 'hidden');
		await world.settle(2);
		await comesBack(vault, 'started again');
		expect([...vault.laptop.fs.files.keys()].filter((p) => p.startsWith('Hers') || p.startsWith('.oxidian/unsaved'))).toEqual([]);
		expect(said.filter((line) => line.includes(' is in '))).toEqual([]);
	});
});

describe('the server is from before a file could come back: nothing does by itself, and his words are kept beside the vault', () => {
	/** Nothing of it is in anybody's vault; he has `copies` of it, by the names they are kept under, and is told where. */
	function isBeside({ laptop, phone, basia, said }: Vault, path: string, copies: Record<string, string>): void {
		const names = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => !['Rest.md', '.oxidian/folder-id'].includes(p));
		expect(names(laptop).sort()).toEqual(Object.keys(copies).sort());
		expect([...names(phone), ...names(basia)]).toEqual([]);
		for (const [copy, text] of Object.entries(copies)) expect(laptop.fs.text(copy)).toBe(text);
		expect(said.filter((line) => line.startsWith('deleted, ')).map((line) => line.split(' is in ')[1]).sort()).toEqual(Object.keys(copies).sort());
		expect(said.filter((line) => line.startsWith('stays'))).toEqual([]);
		expect(laptop.engine.fileIdOf(path)).toBeNull();
		expect(sentText(world, basia)).not.toContain('zebra');
	}

	for (const path of Object.keys(PATHS) as Path[])
		for (const [how, isAsked] of [['connected again', true], ['started again', false]] as const)
			test(`${path}, Private by a mark on it alone; ${how}${isAsked ? '' : ', and the server doesn’t know the question either'}`, async () => {
				const vault = await goneThere(path);
				olderServer(vault, isAsked);
				await comesBack(vault, how);
				isBeside(vault, path, { [`.oxidian/unsaved/${path}`]: PATHS[path][1] });
				// (And that's all. Another of that name waits, for the one that he marked is among the deleted ones still.)
				vault.net.answer = null;
				saves(vault.laptop, path, 'for all');
				await world.settle(4);
				expect(all(vault, path)).toEqual(['for all', 'for all', undefined]);
			});

	test('one that all have: what he wrote is kept beside too, and what he only had open, or it had answered for, goes', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n', 'Open.md': 'open\n', 'Seen.md': 'one\n' });
		const { laptop, basia } = vault;
		await tab(laptop, 'Open.md');
		saves(laptop, 'Seen.md', 'one\nseen by her\n');
		await world.settle(3);
		expect(basia.fs.text('Seen.md')).toBe('one\nseen by her\n');
		await leaves(vault);
		saves(laptop, 'Plan.md', `one\n${HERS}\n`);
		await laptop.engine.idle();
		deletes(basia, 'Plan.md', 'Open.md', 'Seen.md');
		await world.settle(2);
		olderServer(vault);
		await comesBack(vault, 'connected again');
		isBeside(vault, 'Plan.md', { '.oxidian/unsaved/Plan.md': `one\n${HERS}\n` });
	});

	test('his tab and another program wrote on the same line: both are kept beside', async () => {
		const vault = await vaultWith({});
		const { laptop, phone } = vault;
		await isHis(laptop, 'Diary.md');
		const open = await tab(laptop, 'Diary.md');
		await leaves(vault);
		open.type('zebra, typed\n');
		laptop.fs.put('Diary.md', 'zebra, by a program\n');
		deletes(phone, 'Diary.md');
		await world.settle(2);
		olderServer(vault);
		await comesBack(vault, 'connected again');
		const kept = [...laptop.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/'));
		expect(kept.map((p) => laptop.fs.text(p)).sort()).toEqual(['zebra, by a program\n', 'zebra, typed\n']);
		isBeside(vault, 'Diary.md', Object.fromEntries(kept.map((p) => [p, laptop.fs.text(p)!])));
	});

	test('Obsidian ends before one goes back up, and the server is an older one at the next start', async () => {
		const vault = await goneThere('Diary.md');
		const { laptop, phone, basia, net } = vault;
		await laptop.engine.stop();
		const run = startFrom(stateOf(laptop), pairingOf(laptop), { kill: { what: 'delete tree:Diary.md', nth: 1 } });
		await run.done();
		run.kill();
		expect(run.fs.text('Diary.md')).toBe(PATHS['Diary.md'][1]);
		// (Several new files go up together.)
		for (const i of [1, 2, 3]) run.fs.put(`New ${i}.md`, `new ${i}\n`);
		net.down = false;
		olderServer(vault);
		const next = startFrom(stateOf(run), pairingOf(laptop), { ports: net.ports });
		await next.done();
		await next.engine.syncNow();
		await next.engine.stop();
		await world.settle(2);
		expect([next.fs.text('Diary.md'), next.fs.text('.oxidian/unsaved/Diary.md')]).toEqual([undefined, PATHS['Diary.md'][1]]);
		expect(phone.fs.text('New 3.md')).toBe('new 3\n');
		for (const d of [phone, basia]) expect(sentText(world, d)).not.toContain('and more');
	});

	test('a whole file is marked, Obsidian ends before it goes up, and the server is an older one at the next start', async () => {
		const vault = await goneThere('data.csv');
		const { laptop, phone, basia, net } = vault;
		await laptop.engine.stop();
		// (As a copy of it has no record either.)
		const state = stateOf(laptop);
		state.files.set('data copy.csv', state.files.get('data.csv')!);
		state.files.delete('data.csv');
		state.data.set('was:data copy.csv', laptop.engine.fileIdOf('data.csv'));
		net.down = false;
		olderServer(vault);
		const next = startFrom(state, pairingOf(laptop), { ports: net.ports });
		await next.done();
		await next.engine.syncNow();
		await next.engine.stop();
		await world.settle(2);
		expect([next.fs.text('data copy.csv'), next.fs.text('.oxidian/unsaved/data copy.csv')]).toEqual([undefined, PATHS['data.csv'][1]]);
		for (const d of [phone, basia]) expect(sentText(world, d)).not.toContain('more,2');
	});

	for (const isOpen of [false, true])
		test(`another program moved a file over it${isOpen ? ' in his open tab, as a second pane was opening' : ''}: that is no word of his in it, and stays where it is`, async () => {
			const vault = await vaultWith({ 'Plan.md': 'one\n', 'Other.md': 'another file\n' });
			const { laptop, basia, said } = vault;
			if (isOpen) {
				await tab(laptop, 'Plan.md');
				// (Nothing of it is bound yet, so nobody tells it to let go.)
				await laptop.engine.openNote('Plan.md');
			}
			await leaves(vault);
			laptop.fs.files.delete('Other.md');
			laptop.fs.put('Plan.md', 'another file\n');
			if (isOpen) expect(await laptop.engine.mayTakeIn(laptop.engine.fileIdOf('Plan.md')!, 'another file\n', 'one\n')).toBe(false);
			deletes(basia, 'Plan.md');
			await world.settle(2);
			olderServer(vault);
			await comesBack(vault, 'connected again');
			expect(all(vault, 'Plan.md')).toEqual(Array(3).fill('another file\n'));
			expect(all(vault, 'Other.md')).toEqual([undefined, undefined, undefined]);
			expect(said).toEqual([]);
		});

	test('one of his own settings, and of a plugin, comes back as ever', async () => {
		const [hidden, code] = ['.smart/index.json', '.obsidian/snippets/a.css'];
		const vault = await vaultWith({ [hidden]: '{"a":1}', [code]: 'a {}' });
		const { laptop, phone } = vault;
		expect([phone.fs.text(hidden), phone.fs.text(code)]).toEqual(['{"a":1}', 'a {}']);
		await leaves(vault);
		saves(laptop, hidden, '{"a":2}');
		saves(laptop, code, 'a { b: c }');
		await laptop.engine.idle();
		deletes(phone, hidden, code);
		await world.settle(2);
		olderServer(vault);
		await comesBack(vault, 'connected again');
		for (const d of [laptop, phone]) expect([d.fs.text(hidden), d.fs.text(code)]).toEqual(['{"a":2}', 'a { b: c }']);
	});
});

describe('a file that is Private by a mark on it alone, as nothing in it and in its folder says so', () => {
	/** She got nothing of it, and he is told what waits for him. */
	async function staysHis({ laptop, basia }: Vault, ...paths: string[]): Promise<void> {
		expect([...basia.fs.files.keys()].filter((p) => !['Rest.md', '.oxidian/folder-id'].includes(p) && !paths.includes(p))).toEqual([]);
		expect(sentText(world, basia)).not.toContain('zebra');
		const held = (await laptop.engine.api.held()).files;
		expect(held.map((f) => laptop.fs.files.has(f.path) && ['was-closed', 'held'].includes(f.reason))).toEqual([true]);
	}

	for (const path of Object.keys(PATHS) as Path[])
		// (After forty days what is written down of deleted files is gone: the mark on it still says so.)
		for (const [later, days] of [['at once', 0], ['three days later', 3], ['forty days later', 40]] as const)
			test(`${path}, back ${later}: it waits for his "Share now"`, async () => {
				const vault = await goneThere(path);
				if (days) {
					world.server.advance(days * 24 * 60 * 60_000);
					await world.settle(2);
				}
				await comesBack(vault, 'connected again');
				expect([vault.laptop, vault.phone].map((d) => d.fs.text(path))).toEqual([PATHS[path][1], PATHS[path][1]]);
				await staysHis(vault);
			});

	test('and she has made one of that name by then: his is kept beside it, and waits', async () => {
		const vault = await goneThere('Diary.md');
		vault.basia.fs.put('Diary.md', 'for all\n');
		vault.basia.engine.fileCreated('Diary.md', 8);
		await world.settle(3);
		await comesBack(vault, 'connected again');
		expect(vault.basia.fs.text('Diary.md')).toBe('for all\n');
		const beside = [...vault.laptop.fs.files.keys()].filter((p) => p.startsWith('Diary (conflict'));
		expect(beside.map((p) => vault.laptop.fs.text(p))).toEqual([PATHS['Diary.md'][1]]);
		await staysHis(vault, 'Diary.md');
	});

	test('Obsidian was killed with it open, and there are two of it at the next start: she gets neither', async () => {
		const vault = await vaultWith({});
		const { laptop, phone, basia } = vault;
		await isHis(laptop, 'Diary.md');
		const open = await tab(laptop, 'Diary.md');
		await leaves(vault);
		open.type('zebra\nan earlier save\n');
		open.save();
		open.type(`zebra\nan earlier save\n${HERS}\n`);
		const state = await endsNow(laptop);
		await laptop.engine.stop();
		deletes(phone, 'Diary.md');
		await world.settle(2);
		const next = await startedOn(state, laptop);
		expect(next.fs.text('Diary.md')).toBe(`zebra\nan earlier save\n${HERS}\n`);
		expect([...next.fs.files.keys()].filter((p) => p.startsWith('Diary ('))).toHaveLength(1);
		expect([...basia.fs.files.keys()].filter((p) => p.startsWith('Diary'))).toEqual([]);
		expect(sentText(world, basia)).not.toContain('zebra');
	});

	for (const [path, how] of [['Diary.md', 'once it is back, he deletes it himself'], ['Board.canvas', 'once it is back, he deletes it himself'], ['Diary.md', 'it went, as his phone had seen all of it, from his open tab too']] as const)
		test(`${path}: ${how}, and makes one of that name hours later: it waits, for the one that he marked is among the deleted ones still`, async () => {
			let vault: Vault;
			if (how.startsWith('once')) {
				vault = await goneThere(path);
				await comesBack(vault, 'connected again');
				await staysHis(vault);
				// (Nothing tells of it: the next look finds it missing.)
				vault.laptop.fs.files.delete(path);
			} else {
				vault = await vaultWith({});
				await isHis(vault.laptop, path);
				await tab(vault.laptop, path);
				deletes(vault.phone, path);
				await world.settle(3);
				expect(vault.laptop.fs.text(path)).toBeUndefined();
			}
			const { laptop, basia } = vault;
			await laptop.engine.syncNow();
			world.server.advance(3 * 60 * 60_000);
			const sent: string[] = [];
			vault.net.answer = async (url, init) => {
				if (url.pathname.endsWith('/commit')) sent.push(init!.body as string);
				return null;
			};
			saves(laptop, path, path.endsWith('canvas') ? canvas({ a: 'for all' }) : 'for all\n');
			await world.settle(4);
			expect(sent.join()).toContain(path);
			expect(sent.join()).not.toContain('"was"');
			expect((await laptop.engine.api.heldFiles()).map((held) => held.path)).toEqual([path]);
			expect(basia.fs.text(path)).toBeUndefined();
		});

	test('and once more, before he shared it: what only waited for him, by no mark, waits again', async () => {
		const vault = await goneThere('Diary.md');
		const { laptop, phone } = vault;
		await comesBack(vault, 'connected again');
		await staysHis(vault);
		await leaves(vault);
		saves(laptop, 'Diary.md', 'zebra\nand more\nand once more\n');
		await laptop.engine.idle();
		deletes(phone, 'Diary.md');
		await world.settle(2);
		world.server.advance(3 * 60 * 60_000);
		await comesBack(vault, 'connected again');
		expect(laptop.fs.text('Diary.md')).toBe('zebra\nand more\nand once more\n');
		await staysHis(vault);
	});

	for (const isTaken of [false, true])
		test(`somebody else's note, which a rule of theirs keeps from a third: that one doesn't get it as his either${isTaken ? ', nor its copy beside a new one' : ''}`, async () => {
			const vault = await vaultWith({});
			const { laptop, basia } = vault;
			const cem = await world.join(await laptop.engine.api.invite('person'), 'Cem', "Cem's laptop", 'Cem');
			await online(cem);
			await basia.engine.api.setRules([{ id: 'r1', filter: 'file.path == "Hers.md"', who: [cem.info.personId], level: 'hidden' }]);
			saves(basia, 'Hers.md', 'zebra\n');
			await world.settle(4);
			expect([laptop.fs.text('Hers.md'), cem.fs.text('Hers.md')]).toEqual(['zebra\n', undefined]);
			await leaves(vault);
			saves(laptop, 'Hers.md', 'zebra\nand him\n');
			await laptop.engine.idle();
			deletes(basia, 'Hers.md');
			await world.settle(2);
			if (isTaken) saves(basia, 'Hers.md', 'anew\n');
			await world.settle(2);
			await comesBack(vault, 'connected again');
			const his = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => d.fs.text(p) === 'zebra\nand him\n').length;
			expect([laptop, basia, cem].map(his)).toEqual([1, 1, 0]);
			expect(basia.fs.text('Hers.md')).toBe(isTaken ? 'anew\n' : 'zebra\nand him\n');
			expect(sentText(world, cem)).not.toContain('zebra');
		});
});

describe('he gave it another name without a connection, and it was deleted or closed to him meanwhile', () => {
	const ZEBRA = 'the zebra plan, and enough words that say which one this is\n';
	/** Its name, the one he gives it, and the folder that he renames for that. */
	const NAMES: Record<string, { from: string; to: string; folder?: [string, string] }> = {
		'a note': { from: 'Diary.md', to: 'Thoughts.md' },
		'a whole file': { from: 'data.csv', to: 'numbers.csv' },
		'the folder it is in': { from: 'Work/Diary.md', to: 'Job/Diary.md', folder: ['Work', 'Job'] }
	};
	type Name = (typeof NAMES)[string];

	async function renames({ laptop }: Vault, { from, to, folder }: Name): Promise<void> {
		await laptop.fs.rename(from, to);
		if (folder) laptop.engine.folderRenamed(...folder);
		else laptop.engine.fileRenamed(from, to);
		await laptop.engine.idle();
	}

	/** Everything a device has, but for what each has. */
	const names = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => !['Rest.md', '.oxidian/folder-id'].includes(p)).sort();
	const later = async (hours: number) => {
		world.server.advance(hours * 60 * 60_000);
		await world.settle(2);
	};

	/** His own, Private by a mark on it alone; he is away, and it has its other name. */
	async function his(name: Name): Promise<Vault> {
		const vault = await vaultWith({});
		const { laptop, basia } = vault;
		saves(laptop, name.from, '-\n');
		await laptop.engine.syncNow();
		await hides(laptop, name.from);
		saves(laptop, name.from, ZEBRA);
		await world.settle(4);
		expect([vault.phone.fs.text(name.from), sentText(world, basia).includes('zebra')]).toEqual([ZEBRA, false]);
		await leaves(vault);
		return vault;
	}

	/** Basia's, which a rule of hers keeps from Cem. */
	async function hers(name: Name): Promise<Vault & { cem: TestDevice }> {
		const vault = await vaultWith({});
		const { laptop, basia } = vault;
		const cem = await world.join(await laptop.engine.api.invite('person'), 'Cem', "Cem's laptop", 'Cem');
		await online(cem);
		await basia.engine.api.setRules([{ id: 'r1', filter: `file.name == "${name.from.split('/').at(-1)}"`, who: [cem.info.personId], level: 'hidden' }]);
		saves(basia, name.from, ZEBRA);
		await world.settle(4);
		expect([laptop, cem].map((d) => d.fs.text(name.from))).toEqual([ZEBRA, undefined]);
		return { ...vault, cem };
	}

	/** Only he has it, beside his vault, and he is told where; it is hers as it was. */
	function onlyBeside({ laptop, phone, basia, cem, said }: Vault & { cem: TestDevice }, { from, to }: Name, text: string): void {
		const copy = `.oxidian/unsaved/${to}`;
		expect([names(laptop), names(phone), names(basia), names(cem)]).toEqual([[copy], [], [from], []]);
		expect([laptop.fs.text(copy), basia.fs.text(from)]).toEqual([text, ZEBRA]);
		expect(said.filter((line) => line.includes(' is in '))).toEqual([`${to} is in ${copy}`]);
		expect(sentText(world, cem)).not.toContain('zebra');
		expect(sentText(world, phone)).not.toContain('and him');
	}

	for (const [what, name] of Object.entries(NAMES))
		for (const edited of [false, true]) {
			for (const hours of [0.6, 2, 72])
				test(`${what}, ${edited ? 'and wrote in it' : 'nothing else'}; deleted on his phone, back after ${hours} h: it is there by its new name, and waits for him`, async () => {
					const vault = await his(name);
					const { laptop, phone, basia, said } = vault;
					await renames(vault, name);
					const text = edited ? `${ZEBRA}and more\n` : ZEBRA;
					if (edited) saves(laptop, name.to, text);
					await laptop.engine.idle();
					deletes(phone, name.from);
					await later(hours);
					await comesBack(vault, 'connected again');
					expect([names(laptop), names(phone), names(basia)]).toEqual([[name.to], [name.to], []]);
					expect([laptop.fs.text(name.to), phone.fs.text(name.to)]).toEqual([text, text]);
					expect(sentText(world, basia)).not.toContain('zebra');
					expect((await laptop.engine.api.held()).files.map((f) => f.path)).toEqual([name.to]);
					expect(said).toEqual(name.to.endsWith('.md') ? [`stays ${name.to}`] : []);
				});

			test(`${what}, ${edited ? 'and wrote in it' : 'nothing else'}; Basia closed it to him: it is his alone, beside his vault`, async () => {
				const vault = await hers(name);
				const { laptop, basia } = vault;
				await leaves(vault);
				await renames(vault, name);
				const text = edited ? `${ZEBRA}and him\n` : ZEBRA;
				if (edited) saves(laptop, name.to, text);
				await laptop.engine.idle();
				await hides(basia, name.from);
				await later(2);
				await comesBack(vault, 'connected again');
				onlyBeside(vault, name, text);
			});
		}

	for (const what of ['a note', 'a whole file'])
		test(`${what}, deleted on his phone, and the server is from before a file could come back: it is beside his vault`, async () => {
			const name = NAMES[what];
			const vault = await his(name);
			const { laptop, phone, basia, said } = vault;
			await renames(vault, name);
			deletes(phone, name.from);
			await later(2);
			olderServer(vault);
			await comesBack(vault, 'connected again');
			const copy = `.oxidian/unsaved/${name.to}`;
			expect([names(laptop), names(phone), names(basia)]).toEqual([[copy], [], []]);
			expect([laptop.fs.text(copy), said]).toEqual([ZEBRA, [`deleted, ${name.to} is in ${copy}`]]);
			expect(sentText(world, basia)).not.toContain('zebra');
		});

	for (const gone of ['deleted', 'closed'] as const)
		test(`what he typed last in its open tab goes along; ${gone}`, async () => {
			const name = NAMES['a note'];
			const vault = gone === 'deleted' ? { ...(await his(name)), cem: null } : await hers(name);
			const { laptop, phone, basia, said } = vault;
			if (gone === 'deleted') await comesBack(vault, 'connected again');
			const open = await tab(laptop, name.from);
			const reasons: string[] = [];
			open.note.onClosed((reason) => reasons.push(reason));
			await leaves(vault);
			await renames(vault, name);
			open.type(`${ZEBRA}and him\n`);
			if (gone === 'deleted') deletes(phone, name.from);
			else await hides(basia, name.from);
			await later(2);
			await comesBack(vault, 'connected again');
			if (vault.cem) onlyBeside({ ...vault, cem: vault.cem }, name, `${ZEBRA}and him\n`);
			else {
				expect([laptop, phone, basia].map((d) => d.fs.text(name.to))).toEqual([`${ZEBRA}and him\n`, `${ZEBRA}and him\n`, undefined]);
				expect(said).toEqual([`stays ${name.to}`]);
			}
			expect(reasons).toEqual([gone === 'deleted' ? 'deleted-there' : 'hidden']);
		});

	test('another program has the renamed file as he is back: nobody gets it meanwhile, and it goes beside his vault once that is done', async () => {
		const name = NAMES['a note'];
		const vault = await hers(name);
		const { laptop, basia } = vault;
		await leaves(vault);
		await renames(vault, name);
		await hides(basia, name.from);
		await later(2);
		const rename = laptop.fs.rename.bind(laptop.fs);
		let locked = 0;
		laptop.fs.rename = async (from, to) => {
			if (from === name.to && locked >= 0 && ++locked) throw new Error('EBUSY: resource busy or locked');
			return rename(from, to);
		};
		await comesBack(vault, 'connected again');
		expect([locked > 0, names(laptop), sentText(world, vault.cem).includes('zebra')]).toEqual([true, [name.to], false]);
		locked = -1;
		await world.settle(4);
		onlyBeside(vault, name, ZEBRA);
	});

	test('he made another file by its old name since: that one stays, and is with all', async () => {
		const name = NAMES['a whole file'];
		const vault = await hers(name);
		const { laptop, phone, basia } = vault;
		await leaves(vault);
		await renames(vault, name);
		saves(laptop, name.from, 'made anew\n');
		await laptop.engine.idle();
		await hides(basia, name.from);
		await later(2);
		await comesBack(vault, 'connected again');
		expect(laptop.fs.text(`.oxidian/unsaved/${name.to}`)).toBe(ZEBRA);
		const anew = names(laptop).filter((p) => laptop.fs.text(p) === 'made anew\n');
		expect(anew).toHaveLength(1);
		expect(phone.fs.text(anew[0])).toBe('made anew\n');
		expect(sentText(world, vault.cem)).not.toContain('zebra');
	});

	for (const gone of ['deleted', 'closed'] as const)
		for (const from of ['Lib/Diary.md', 'Lib/data.csv'])
			test(`${from}, which is on his laptop on demand only, and was never opened; ${gone}: it goes`, async () => {
				const name = { from, to: from.replace(/\w+\./, 'Other.') };
				const vault = await vaultWith({});
				const { laptop, phone, basia, said } = vault;
				await laptop.engine.setDeviceMode('Lib', 'demand');
				saves(basia, from, ZEBRA);
				await world.settle(4);
				expect(laptop.engine.placeholderOf(from)).not.toBeNull();
				await leaves(vault);
				await renames(vault, name);
				if (gone === 'deleted') deletes(basia, from);
				else await hides(basia, from);
				await later(2);
				await comesBack(vault, 'connected again');
				expect([names(laptop), names(phone), names(basia)]).toEqual([[], [], gone === 'deleted' ? [] : [from]]);
				expect(said.filter((line) => line.startsWith('stays') || line.includes(' is in '))).toEqual([]);
			});

	/** He is away, and Obsidian is closed as the file gets its other name: nothing tells of that. */
	async function renamedClosed(vault: Vault, { from, to }: Name): Promise<void> {
		await (await newObsidian(vault)).fs.rename(from, to);
	}
	/** Obsidian is started again: `comesBack`, whose new one is there already. */
	async function starts(vault: Vault): Promise<void> {
		vault.net.down = false;
		vault.laptop.online = true;
		await vault.laptop.engine.start();
		await until(() => vault.laptop.engine.connected, 20_000);
		await world.settle(5);
	}

	for (const what of ['a note', 'a whole file']) {
		const name = NAMES[what];
		for (const hours of [0, 72]) {
			test(`${what}, in the file manager while Obsidian is closed; deleted on his phone, back after ${hours} h: it is there by its new name, and waits for him`, async () => {
				const vault = await his(name);
				await renamedClosed(vault, name);
				const { laptop, phone, basia, said } = vault;
				deletes(phone, name.from);
				await later(hours);
				await starts(vault);
				expect([names(laptop), names(phone), names(basia)]).toEqual([[name.to], [name.to], []]);
				expect([laptop.fs.text(name.to), phone.fs.text(name.to)]).toEqual([ZEBRA, ZEBRA]);
				expect(sentText(world, basia)).not.toContain('zebra');
				expect((await laptop.engine.api.held()).files.map((f) => f.path)).toEqual([name.to]);
				expect(said).toEqual(name.to.endsWith('.md') ? [`stays ${name.to}`] : []);
			});

			test(`${what}, in the file manager while Obsidian is closed; Basia closed it to him, back after ${hours} h: it is his alone, beside his vault`, async () => {
				const vault = await hers(name);
				await leaves(vault);
				await renamedClosed(vault, name);
				await hides(vault.basia, name.from);
				await later(hours);
				await starts(vault);
				onlyBeside(vault, name, ZEBRA);
			});
		}

		test(`${what}, in the file manager while Obsidian is closed, deleted on his phone, and the server is from before a file could come back: it is beside his vault`, async () => {
			const vault = await his(name);
			await renamedClosed(vault, name);
			const { laptop, phone, basia, said } = vault;
			deletes(phone, name.from);
			await later(72);
			olderServer(vault);
			await starts(vault);
			const copy = `.oxidian/unsaved/${name.to}`;
			expect([names(laptop), names(phone), names(basia)]).toEqual([[copy], [], []]);
			expect([laptop.fs.text(copy), said]).toEqual([ZEBRA, [`deleted, ${name.to} is in ${copy}`]]);
			expect(sentText(world, basia)).not.toContain('zebra');
		});

		test(`${what}, in the file manager while Obsidian is closed, and nobody touched it: it has its new name everywhere, and is the same file`, async () => {
			const vault = await vaultWith({ [name.from]: ZEBRA });
			const id = vault.laptop.engine.fileIdOf(name.from);
			await leaves(vault);
			await renamedClosed(vault, name);
			await later(72);
			await starts(vault);
			for (const d of [vault.laptop, vault.phone, vault.basia]) expect([names(d), d.engine.fileIdOf(name.to)]).toEqual([[name.to], id]);
			expect(vault.said).toEqual([]);
		});
	}

	test('nobody touched it, or somebody else gave it another name too: that is as ever, and nothing is asked or said of it', async () => {
		const vault = await vaultWith({ 'Mine.md': 'one\n', 'Both.md': 'two\n', 'pic.png': 'a picture', 'Work/a.md': 'a\n' });
		const { laptop, phone, basia, net, said } = vault;
		const ids = ['Mine.md', 'pic.png', 'Work/a.md'].map((path) => laptop.engine.fileIdOf(path));
		await leaves(vault);
		for (const [from, to] of [['Mine.md', 'His.md'], ['pic.png', 'photo.png'], ['Both.md', 'By him.md']]) await renames(vault, { from, to });
		await renames(vault, { from: 'Work/a.md', to: 'Job/a.md', folder: ['Work', 'Job'] });
		await basia.fs.rename('Both.md', 'By her.md');
		basia.engine.fileRenamed('Both.md', 'By her.md');
		await later(2);
		let asked = 0;
		net.answer = async (url, init) => {
			if (url.pathname.endsWith('/files/closed') && (JSON.parse(init!.body as string) as { fileIds: string[] }).fileIds.length === 0) asked++;
			return null;
		};
		await comesBack(vault, 'connected again');
		for (const d of [laptop, phone, basia]) expect(names(d)).toEqual(['By her.md', 'By him.md', 'His.md', 'Job/a.md', 'photo.png']);
		expect(['His.md', 'photo.png', 'Job/a.md'].map((path) => laptop.engine.fileIdOf(path))).toEqual(ids);
		expect([asked, said]).toEqual([0, []]);
	});
});

test('the server says of a deleted note only whether it had something, and only to who was told of the delete', async () => {
	const { laptop, phone, basia } = await vaultWith({ 'Plan.md': 'one\n', 'Diary.md': '---\nprivate: true\n---\nmine\n' });
	const ids = ['Plan.md', 'Diary.md'].map((path) => laptop.engine.fileIdOf(path)!);
	deletes(phone, 'Plan.md', 'Diary.md');
	await phone.engine.idle();
	/** An update with nothing in it: every document has all of that. */
	const nothing = 'AAA=';
	const asks = (d: TestDevice, fileId: string, update: string) => d.engine.api.noteUpdate(fileId, update).then(() => 'had', (e: { code: string }) => e.code);
	const more = await import('yjs').then((Y) => {
		const doc = new Y.Doc();
		doc.getText('text').insert(0, 'more');
		return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
	});
	expect([await asks(basia, ids[0], nothing), await asks(basia, ids[0], more)]).toEqual(['had', 'not-found']);
	expect([await asks(basia, ids[1], nothing), await asks(laptop, ids[1], nothing)]).toEqual(['not-found', 'had']);
	expect(await asks(laptop, 'no-such-note', nothing)).toBe('not-found');
});
