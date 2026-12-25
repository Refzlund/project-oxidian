import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { all, comesBack, deletes, endsNow, HERS, leaves, newObsidian, saves, startedOn, tab, told, vaultWith, world, type Vault } from './gone-meanwhile';
import { online, sentText, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf, type KillPoint } from './kill-at-every-step';
import { canvas } from './saved-meanwhile';

/**
 * Arthur writes in a file without a connection, and it's deleted meanwhile: by Basia, or on his own phone. What he wrote was seen by
 * nobody, so it wins: the file stays with him, and is there again for the others. What had reached them before they deleted it goes along.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(60_000);
afterEach(() => world?.stop());

const sheet = (more = '') => `---\noxidian-sheet: true\n---\n\`\`\`oxidian-sheet\n{"version":1}\n{"cell":"A1","v":40}\n${more}\`\`\`\n`;
const drawing = (more = '') => `---\noxidian-drawing: true\n---\n\`\`\`oxidian-drawing\n{"version":1}\n{"id":"e1","x":40}\n${more}\`\`\`\n`;
/** Name, what is in it, and what he makes of it. */
const KINDS = {
	note: ['Plan.md', 'one\ntwo\n', `one\ntwo\n${HERS}\n`],
	table: ['Sheet.md', sheet(), sheet(`{"cell":"A2","v":"${HERS}"}\n`)],
	drawing: ['Draw.md', drawing(), drawing(`{"id":"${HERS}","x":7}\n`)],
	canvas: ['Board.canvas', canvas({ a: 'one' }), canvas({ a: 'one', b: HERS })],
	'text file': ['data.csv', 'a\nb\n', `a\nb\n${HERS}\n`],
	picture: ['Pic.png', 'a picture', `another picture, ${HERS}`]
} as const;
type Kind = keyof typeof KINDS;

type Edit = (d: TestDevice, path: string, text: string) => Promise<() => void | (() => void)>;
const EDITS: Record<`${'typed' | 'written'} ${string}`, Edit> = {
	'typed in an open tab, saved': async (d, path, text) => {
		const open = await tab(d, path);
		return () => {
			open.type(text);
			open.save();
			return open.close;
		};
	},
	'typed in an open tab, not saved yet': async (d, path, text) => {
		const open = await tab(d, path);
		return () => {
			open.type(text);
			return open.close;
		};
	},
	'typed in a tab that is closed then': async (d, path, text) => {
		const open = await tab(d, path);
		return () => {
			open.type(text);
			open.close();
		};
	},
	'written by a program': async (d, path, text) => () => saves(d, path, text)
};

const DELETES = {
	'Basia deletes it': ({ basia }, path) => deletes(basia, path),
	'Basia deletes its folder': ({ basia }, path) => deletes(basia, path, 'Work/other.md'),
	'Basia renames it, and deletes it': async ({ basia }, path) => {
		await basia.fs.rename(path, `${path} 2.md`);
		basia.engine.fileRenamed(path, `${path} 2.md`);
		await basia.engine.idle();
		deletes(basia, `${path} 2.md`);
	},
	'he deletes it on his phone': ({ phone }, path) => deletes(phone, path)
} satisfies Record<string, (vault: Vault, path: string) => void | Promise<void>>;

/** One row of the table: he edits offline, it's deleted, he is back. */
async function row(kind: Kind, edit: keyof typeof EDITS, del: keyof typeof DELETES, how: 'connected again' | 'started again'): Promise<void> {
	const [name, before, after] = KINDS[kind];
	const path = `Work/${name}`;
	const vault = await vaultWith({ [path]: before, 'Work/other.md': 'other\n' });
	const act = await EDITS[edit](vault.laptop, path, after);
	await leaves(vault);
	const close = act();
	await vault.laptop.engine.idle();
	if (how === 'started again') {
		if (close) close();
		await vault.laptop.engine.stop();
	}
	await DELETES[del](vault, path);
	await world.settle(2);
	expect(all(vault, path).slice(1)).toEqual([undefined, undefined]);

	await comesBack(vault, how);
	expect(all(vault, path)).toEqual([after, after, after]);
	// Told once, and only of what stays. (Files that aren't notes stay too, and nothing is said of it.)
	if (path.endsWith('.md')) expect(vault.said).toEqual([`stays ${path}`]);
	expect(told(vault.laptop, 'conflict')).toEqual([]);
}

describe('he edits it offline, somebody deletes it, and he is back', () => {
	for (const how of ['connected again', 'started again'] as const) {
		for (const edit of Object.keys(EDITS) as (keyof typeof EDITS)[]) test(`a note, ${edit}; ${how}`, () => row('note', edit, 'Basia deletes it', how));
		for (const del of Object.keys(DELETES).slice(1) as (keyof typeof DELETES)[]) test(`${del}; ${how}`, () => row('note', 'written by a program', del, how));
		for (const kind of ['table', 'drawing'] as const) test(`a ${kind}; ${how}`, () => row(kind, 'typed in an open tab, not saved yet', 'Basia deletes it', how));
		// These always did.
		for (const kind of ['canvas', 'text file', 'picture'] as const) test(`a ${kind}; ${how}`, () => row(kind, 'written by a program', 'Basia deletes it', how));
	}

	test('written by a program while Obsidian is closed', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		await vault.laptop.engine.stop();
		await leaves(vault);
		vault.laptop.fs.put('Plan.md', `one\n${HERS}\n`);
		deletes(vault.basia, 'Plan.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'started again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
	});

	test('he only took words out', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\ntwo\nthree\n' });
		await leaves(vault);
		saves(vault.laptop, 'Plan.md', 'one\nthree\n');
		await vault.laptop.engine.idle();
		deletes(vault.basia, 'Plan.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill('one\nthree\n'));
	});

	test('a note so long that it is kept in parts, changed in the first of them, or in the last', async () => {
		const lines = Math.ceil((LIMITS.segmentSplitAt * 1.5) / 40);
		const long = Array.from({ length: lines }, (_, i) => `line ${i}, ${'x'.repeat(30)}`).join('\n') + '\n';
		const vault = await vaultWith({ 'First.md': long, 'Last.md': long, 'Seen.md': long });
		const changed = (what: string, line: number) => long.replace(`line ${line},`, `line ${line}, ${what},`);
		const texts = { 'First.md': changed(HERS, 40), 'Last.md': changed(HERS, lines - 3) };
		saves(vault.laptop, 'Seen.md', changed('seen', 40));
		await world.settle(3);
		expect(vault.basia.fs.text('Seen.md')).toBe(changed('seen', 40));
		await leaves(vault);
		for (const [path, text] of Object.entries(texts)) saves(vault.laptop, path, text);
		await vault.laptop.engine.idle();
		deletes(vault.basia, 'First.md', 'Last.md', 'Seen.md');
		// (Else his words may get there first, and she deletes a note that has them.)
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		for (const [path, text] of Object.entries(texts)) expect([path, ...all(vault, path).map((is) => is === text)]).toEqual([path, true, true, true]);
		expect(all(vault, 'Seen.md')).toEqual([undefined, undefined, undefined]);
	});

	test('its parts are others by now, so the server can no longer say what it had of them: his words are there', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop, net } = vault;
		const id = laptop.engine.fileIdOf('Plan.md')!;
		await leaves(vault);
		saves(laptop, 'Plan.md', `one\n${HERS}\n`);
		await laptop.engine.idle();
		deletes(vault.basia, 'Plan.md');
		await world.settle(2);
		net.answer = async (url, init) => (init?.method === 'POST' && url.pathname.endsWith(`/notes/${id}`) ? Response.json({ error: 'old-epoch' }, { status: 409 }) : null);
		await comesBack(vault, 'connected again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
	});

	test('he saves it just as the server says that it had everything: what he saved is there', async () => {
		const text = 'one\nseen by her\n';
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop, basia, net } = vault;
		const id = laptop.engine.fileIdOf('Plan.md')!;
		const open = await tab(laptop, 'Plan.md');
		open.type(text);
		open.save();
		await until(async () => {
			await basia.engine.syncNow();
			return basia.fs.text('Plan.md') === text;
		}, 20_000);
		await leaves(vault);
		deletes(basia, 'Plan.md');
		await world.settle(2);
		let asked = 0;
		net.answer = async (url, init) => {
			if (init?.method !== 'POST' || !url.pathname.endsWith(`/notes/${id}`)) return null;
			const answer = await fetch(url, init);
			expect(answer.status).toBe(200);
			if (!asked++) laptop.fs.put('Plan.md', `${text}${HERS}\n`);
			return answer;
		};
		await comesBack(vault, 'connected again');
		expect(asked).toBe(1);
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`${text}${HERS}\n`));
	});

	for (const saved of ['', 'an earlier save\n'])
		test(`Obsidian is killed before his last words were saved${saved ? ', a while after a save' : ''}: they are there`, async () => {
			const vault = await vaultWith({ 'Plan.md': 'one\n' });
			const { laptop, basia } = vault;
			const open = await tab(laptop, 'Plan.md');
			await leaves(vault);
			if (saved) {
				open.type(`one\n${saved}`);
				open.save();
			}
			open.type(`one\n${saved}${HERS}\n`);
			const state = await endsNow(laptop);
			deletes(basia, 'Plan.md');
			await world.settle(2);
			const next = await startedOn(state, laptop);
			expect([next.fs.text('Plan.md'), basia.fs.text('Plan.md')]).toEqual(Array(2).fill(`one\n${saved}${HERS}\n`));
		});

	test('he typed on after his last save: all of it is there, once', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const open = await tab(vault.laptop, 'Plan.md');
		await leaves(vault);
		open.type('one\nsaved\n');
		open.save();
		open.type('one\nsaved\nand more\n');
		deletes(vault.basia, 'Plan.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill('one\nsaved\nand more\n'));
	});

	test('another program saved something else in it as his tab was open: both are there', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\ntwo\nthree\n' });
		const open = await tab(vault.laptop, 'Plan.md');
		await leaves(vault);
		open.type('one, typed\ntwo\nthree\n');
		saves(vault.laptop, 'Plan.md', 'one\ntwo\nthree, by a program\n');
		deletes(vault.basia, 'Plan.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill('one, typed\ntwo\nthree, by a program\n'));
	});

	test('a pane is just opening it beside the one he typed in: what he typed is there', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const open = await tab(vault.laptop, 'Plan.md');
		// (Nothing of it is bound yet, so nobody tells it to let go.)
		await vault.laptop.engine.openNote('Plan.md');
		await leaves(vault);
		open.type(`one\n${HERS}\n`);
		deletes(vault.basia, 'Plan.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
	});

	test('he wrote in it on both his devices offline: both are there', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		await leaves(vault);
		saves(vault.laptop, 'Plan.md', 'one\non the laptop\n');
		await vault.laptop.engine.idle();
		await vault.phone.engine.stop();
		vault.phone.online = false;
		vault.phone.fs.put('Plan.md', 'one\non the phone\n');
		deletes(vault.basia, 'Plan.md');
		await world.settle(2);
		await comesBack(vault, 'connected again');
		await online(vault.phone);
		await world.settle(4);
		const texts = [...vault.basia.fs.files.keys()].filter((p) => p.startsWith('Plan')).map((p) => vault.basia.fs.text(p)!);
		for (const words of ['on the laptop', 'on the phone']) expect(texts.filter((text) => text.includes(words))).toHaveLength(1);
	});
});

describe('whatever comes first', () => {
	for (const how of ['connected again', 'started again'] as const)
		for (const open of [true, false])
			test(`the server turns his words down before he hears of the delete, ${open ? 'with the note open' : 'with no tab on it'}; ${how}`, async () => {
				const vault = await vaultWith({ 'Plan.md': 'one\n' });
				const { net } = vault;
				let { laptop } = vault;
				const at = open ? await tab(laptop, 'Plan.md') : null;
				await leaves(vault);
				if (at) at.type(`one\n${HERS}\n`);
				else saves(laptop, 'Plan.md', `one\n${HERS}\n`);
				await laptop.engine.idle();
				if (how === 'started again') {
					at?.close();
					laptop = await newObsidian(vault);
				}
				deletes(vault.basia, 'Plan.md');
				await world.settle(2);
				// The log can't be read before, nor right after.
				const { notes } = laptop.engine as unknown as { notes: { refused(fileId: string, code: string): void } };
				const refused: string[] = [];
				const { refused: hears } = notes;
				notes.refused = (fileId, code) => {
					refused.push(code);
					hears(fileId, code);
				};
				let cutOff = 0;
				net.answer = async (url) => {
					if (url.pathname.endsWith('/changes') && (!refused.length || cutOff++ < 2)) throw new TypeError('no network');
					return null;
				};
				net.down = false;
				laptop.online = true;
				if (how === 'started again') await laptop.engine.start();
				else laptop.engine.nudge();
				await until(() => laptop.engine.connected, 20_000);
				await until(async () => {
					await laptop.engine.idle();
					return refused.length > 0;
				}, 20_000);
				expect(refused[0]).toBe('not-found');
				await world.settle(6);
				expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
			});

	for (const restarts of [false, true])
		test(`turned down, and the log stays out of reach while he connects twice more${restarts ? ', and starts Obsidian again' : ''}: his words are there`, async () => {
			const vault = await vaultWith({ 'Plan.md': 'one\n' });
			const { net } = vault;
			let { laptop } = vault;
			await leaves(vault);
			saves(laptop, 'Plan.md', `one\n${HERS}\n`);
			await laptop.engine.idle();
			deletes(vault.basia, 'Plan.md');
			await world.settle(2);
			let hasLog = false;
			let refused = false;
			net.answer = async (url, init) => {
				if (url.pathname.endsWith('/changes') && !hasLog) throw new TypeError('no network');
				const answer = await fetch(url, init);
				refused ||= answer.status === 404;
				return answer;
			};
			// Each welcome says how far the server has his edits, by his device's own word.
			for (let i = 0; i < 3; i++) {
				net.down = false;
				if (i === 2 && restarts) await laptop.engine.start();
				else laptop.engine.nudge();
				await until(() => laptop.engine.connected, 20_000);
				await until(async () => {
					await laptop.engine.idle();
					return refused;
				}, 20_000);
				await Bun.sleep(300);
				if (i < 2) await leaves(vault);
				if (i === 1 && restarts) laptop = await newObsidian(vault);
			}
			hasLog = true;
			laptop.online = true;
			await world.settle(5);
			expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
		});

	test('he typed into a connection that had died unnoticed, and after it only requests get through: his words are there', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop, net } = vault;
		const at = await tab(laptop, 'Plan.md');
		laptop.online = false;
		net.dies();
		at.type(`one\n${HERS}\n`);
		// (Which also tells the server how far his edits go, into the same connection.)
		await laptop.engine.idle();
		expect(laptop.engine.connected).toBe(true);
		await leaves(vault);
		deletes(vault.basia, 'Plan.md');
		await world.settle(2);
		net.answer = async (url) => {
			if (url.pathname.endsWith('/ticket')) throw new TypeError('no network');
			return null;
		};
		net.down = false;
		laptop.online = true;
		await world.settle(5);
		expect(laptop.engine.connected).toBe(false);
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
	});

	test("his file can't be read just then, as another program has it: his words are there once it can, and what else is new goes up meanwhile", async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop } = vault;
		await leaves(vault);
		saves(laptop, 'Plan.md', `one\n${HERS}\n`);
		await laptop.engine.idle();
		deletes(vault.basia, 'Plan.md');
		await world.settle(2);
		const { readText } = laptop.fs;
		let locked = 0;
		laptop.fs.readText = async (path) => {
			if (path === 'Plan.md' && locked >= 0 && ++locked) throw new Error('EBUSY: resource busy or locked');
			return readText.call(laptop.fs, path);
		};
		await comesBack(vault, 'connected again');
		expect(locked).toBeGreaterThan(1);
		expect(vault.basia.fs.files.has('Plan.md')).toBe(false);
		saves(laptop, 'Another.md', 'new\n');
		await world.settle(4);
		expect(all(vault, 'Another.md')).toEqual(Array(3).fill('new\n'));
		locked = -1;
		await world.settle(5);
		expect(all(vault, 'Plan.md')).toEqual(Array(3).fill(`one\n${HERS}\n`));
	});

	for (const isPrivate of [false, true])
		test(`Obsidian ends at any step of hearing of it: at the next start his words are there${isPrivate ? ', and Private as they were' : ''}`, async () => {
			const path = 'Plan.md';
			const words = `zebra\n${HERS}\n`;
			/** All of it in a vault of its own, ended right after `kill`. Returns the steps there were, and what is wrong after the next start. */
			const ends = async (kill?: KillPoint | null) => {
				const vault = await vaultWith({}, () => {});
				const own = World.of(vault.laptop);
				const { laptop, phone, basia } = vault;
				saves(laptop, path, '-\n');
				await laptop.engine.syncNow();
				const id = laptop.engine.fileIdOf(path)!;
				if (isPrivate) await laptop.engine.api.setPathSetting('file', id, 'hidden');
				saves(laptop, path, 'zebra\n');
				await own.settle(3);
				await leaves(vault);
				saves(laptop, path, words);
				await laptop.engine.idle();
				await laptop.engine.stop();
				deletes(phone, path);
				await own.settle(2);

				// (A step is named by the note's path, as its id is another in each vault.)
				const run = startFrom(stateOf(laptop), pairingOf(laptop), { kill: kill && { ...kill, what: kill.what.replace('<id>', id) } });
				await run.done();
				run.kill();
				const next = startFrom(stateOf(run), pairingOf(laptop));
				await next.done();
				await next.engine.stop();
				await own.settle(3);
				const faults = [
					...(next.fs.text(path) === words ? [] : ['not with him']),
					...(['edited-notes', 'turned-down'].some((list) => (next.store.data.get(list) as unknown[] | undefined)?.length) ? ['the old one is still listed'] : []),
					...((isPrivate ? !sentText(own, basia).includes('zebra') : basia.fs.text(path) === words) ? [] : [isPrivate ? 'she got it' : 'not with her'])
				];
				await own.stop();
				return { steps: run.power.steps.map((step) => step.replace(id, '<id>')), faults: faults.map((fault) => `${kill?.what ?? kill}: ${fault}`) };
			};
			const { steps, faults } = await ends();
			const points = [null, ...steps.map((what, i) => ({ what, nth: steps.slice(0, i + 1).filter((step) => step === what).length }))];
			expect(steps).toContain(`delete tree:${path}`);
			// A few at once, each on a server of its own.
			await Promise.all(
				Array.from({ length: 4 }, async (_, first) => {
					for (let i = first; i < points.length; i += 4) faults.push(...(await ends(points[i])).faults);
				})
			);
			expect(faults).toEqual([]);
		});
});

describe('what the others had seen before they deleted it goes with it', () => {
	test('nobody edited it: it goes, tab or not', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n', 'Open.md': 'open\n' });
		await tab(vault.laptop, 'Open.md');
		await leaves(vault);
		deletes(vault.basia, 'Plan.md', 'Open.md');
		await vault.basia.engine.syncNow();
		await comesBack(vault, 'connected again');
		for (const path of ['Plan.md', 'Open.md']) expect(all(vault, path)).toEqual([undefined, undefined, undefined]);
		expect(vault.said.filter((line) => line.startsWith('stays'))).toEqual([]);
	});

	for (const who of ['he', 'she', 'nobody'] as const)
		test(`Obsidian ended with it open in a tab, after ${who} wrote in it: it goes at the next start, unsaid`, async () => {
			const text = who === 'nobody' ? 'one\n' : 'one\nseen by all\n';
			const vault = await vaultWith({ 'Plan.md': 'one\n' });
			const { laptop, phone, basia } = vault;
			const open = await tab(laptop, 'Plan.md');
			if (who === 'he') open.type(text);
			if (who === 'she') saves(basia, 'Plan.md', text);
			await until(async () => {
				for (const d of [phone, basia]) await d.engine.syncNow();
				return [open.note.text.toString(), phone.fs.text('Plan.md'), basia.fs.text('Plan.md')].every((is) => is === text);
			}, 20_000);
			// (Obsidian saves what a tab shows, whoever wrote it.)
			if (who !== 'nobody') open.save();
			await world.settle(2);
			const state = await endsNow(laptop);
			await leaves(vault);
			deletes(phone, 'Plan.md');
			await world.settle(2);
			const next = await startedOn(state, laptop);
			expect([next, phone, basia].map((d) => d.fs.text('Plan.md'))).toEqual([undefined, undefined, undefined]);
			expect(next.said).toEqual([]);
		});

	test('another program has its file for a moment: it goes once that is done, and is not a new one meanwhile', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop, basia } = vault;
		const remove = laptop.fs.remove.bind(laptop.fs);
		let locked = 0;
		laptop.fs.remove = async (path, trash) => {
			if (path === 'Plan.md' && locked >= 0 && ++locked) throw new Error('EBUSY: resource busy or locked');
			return remove(path, trash);
		};
		deletes(basia, 'Plan.md');
		await world.settle(4);
		expect(locked).toBeGreaterThan(1);
		expect(all(vault, 'Plan.md')).toEqual(['one\n', undefined, undefined]);
		locked = -1;
		await world.settle(4);
		expect(all(vault, 'Plan.md')).toEqual([undefined, undefined, undefined]);
	});

	test('what a program wrote in many notes, and the server has answered for, is not asked about one by one', async () => {
		const paths = Array.from({ length: 12 }, (_, i) => `Many/${i}.md`);
		const vault = await vaultWith(Object.fromEntries(paths.map((path) => [path, 'one\n'])));
		const { laptop, basia, net } = vault;
		for (const path of paths) saves(laptop, path, 'one\nby a program\n');
		await world.settle(3);
		expect(paths.map((path) => basia.fs.text(path))).toEqual(paths.map(() => 'one\nby a program\n'));
		let asked = 0;
		net.answer = async (url, init) => {
			if (init?.method === 'POST' && /\/notes\/(?!heads|texts)[^/]+$/.test(url.pathname)) asked++;
			return null;
		};
		deletes(basia, ...paths);
		await world.settle(4);
		expect(paths.filter((path) => laptop.fs.files.has(path))).toEqual([]);
		expect(asked).toBe(0);
	});

	for (const saved of [true, false])
		for (const cut of [true, false])
			test(`typed in his open tab${saved ? ', and saved' : ''}, and with her a moment later${cut ? '; then his connection goes' : ''}: it goes, and he is told once`, async () => {
				const vault = await vaultWith({ 'Plan.md': 'one\n' });
				const { laptop, basia, said } = vault;
				const open = await tab(laptop, 'Plan.md');
				open.type('one\nseen by her\n');
				if (saved) open.save();
				await until(async () => {
					await basia.engine.syncNow();
					return basia.fs.text('Plan.md') === 'one\nseen by her\n';
				}, 20_000);
				if (cut) await leaves(vault);
				deletes(basia, 'Plan.md');
				await world.settle(2);
				if (cut) await comesBack(vault, 'connected again');
				expect(all(vault, 'Plan.md')).toEqual([undefined, undefined, undefined]);
				expect(said).toEqual(['deleted Plan.md']);
			});

	test('the server closes his open tab before the log is read: nothing is said, or let go, until that says what became of it', async () => {
		const vault = await vaultWith({ 'Plan.md': 'one\n' });
		const { laptop, basia, net, said } = vault;
		const open = await tab(laptop, 'Plan.md');
		const closed: string[] = [];
		open.note.onClosed((reason) => closed.push(reason));
		open.type('one\nseen by her\n');
		await until(async () => {
			await basia.engine.syncNow();
			return basia.fs.text('Plan.md') === 'one\nseen by her\n';
		}, 20_000);
		let read = () => {};
		const log = new Promise<void>((resolve) => (read = resolve));
		net.answer = async (url) => {
			if (url.pathname.endsWith('/changes')) await log;
			return null;
		};
		deletes(basia, 'Plan.md');
		await basia.engine.idle();
		await until(() => !open.note.answered, 20_000);
		await Bun.sleep(50);
		expect([closed, said]).toEqual([[], []]);
		read();
		await world.settle(3);
		expect([closed, said]).toEqual([['deleted-there'], ['deleted Plan.md']]);
	});

	test("in somebody else's note, and Obsidian is ended before the server said that it has it: it goes", async () => {
		const vault = await vaultWith({});
		const { laptop, basia } = vault;
		saves(basia, 'Hers.md', 'by her\n');
		await world.settle(3);
		// (He tells the server how far his edits go every half minute at most: of the second one it isn't said.)
		(laptop.engine as unknown as { notes: { markEveryMs: number } }).notes.markEveryMs = 30_000;
		for (const text of ['by her\nand him\n', 'by her\nand him, twice\n']) {
			saves(laptop, 'Hers.md', text);
			await until(async () => {
				await basia.engine.syncNow();
				return basia.fs.text('Hers.md') === text;
			}, 20_000);
		}
		const pairing = pairingOf(laptop);
		const state = stateOf(laptop);
		await leaves(vault);
		await laptop.engine.stop();
		expect((state.data.get('edited-notes') as unknown[]).length).toBeGreaterThan(0);
		deletes(basia, 'Hers.md');
		await world.settle(2);
		const again = startFrom(state, pairing);
		await again.done();
		await again.engine.syncNow();
		await again.engine.stop();
		await world.settle(2);
		expect([again.fs.text('Hers.md'), basia.fs.text('Hers.md')]).toEqual([undefined, undefined]);
	});
});
