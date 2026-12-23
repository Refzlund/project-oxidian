import { beforeEach, describe, expect, test } from 'bun:test';
import { OLD, type LocalStore } from '@oxidian/sync-client';
import { closedAt, HEAD, heldOpen, LIBRARY, onDemand, settle, shown, startFrom, stateOf, steppedVault, UNFINISHED, versionsOn, wrongIn, type DeviceState, type MakeVault, type OnDemand, type Run } from './closed-midway';
import { randomBytes, until } from './harness';

/**
 * Files on demand whose space is being freed, or that are being opened, when Obsidian ends or the disk refuses; and what
 * a person did to them meanwhile. (Every step of it, over Obsidian's own ways to write: the plugin's
 * `on-demand-closed.test.ts`.) Basia keeps `Library` on demand; what she does to a file must still reach Arthur.
 */

const PIC = 'Library/plan.png';
const BOARD = 'Library/board.canvas';
const BOOK = 'Library/Dune.md';
const DAY = 86_400_000;

let on: OnDemand;
beforeEach(async () => {
	on = await onDemand();
}, 60_000);

/** Starts Basia's device again on what it holds, and lets both catch up. */
async function again(state: DeviceState, vault: MakeVault = steppedVault): Promise<Run> {
	const run = startFrom(state, on.pairing, vault);
	await run.ready;
	await settle(on, run);
	return run;
}
/** Ends it, and the world. */
async function end(run: Run): Promise<void> {
	await run.engine.stop();
	await on.world.stop();
}
/** What Basia did to her files while Obsidian was closed. */
function closed(state: DeviceState, path: string, content: string | Uint8Array | null): DeviceState {
	if (content === null) state.files.delete(path);
	else state.files.set(path, { bytes: typeof content === 'string' ? new TextEncoder().encode(content) : content, mtime: Date.now() });
	return state;
}
const free = (run: Run) => run.engine.evictIdle(0);
const his = (path: string) => shown(on.arthur.fs.files.get(path)?.bytes);
const copiesOf = (files: Map<string, unknown>) => [...files.keys()].filter((p) => p.includes('(conflict'));
/** A vault that refuses `step`, `times` times. */
const refusing =
	(step: string, times: number): MakeVault =>
	(disk, power, engine) => {
		const take = power.step.bind(power);
		power.step = async (what) => {
			if (what === step && times-- > 0) throw new Error('EBUSY');
			return take(what);
		};
		return steppedVault(disk, power, engine);
	};

/** A copy of a state, for a test to change. */
const copy = (state: DeviceState): DeviceState => ({ files: new Map(state.files), data: structuredClone(state.data) });

// Guards: all true before too.
describe('what a person does to a file on demand still reaches the others', () => {
	for (const [state, what] of [['whole', 'a file that is here whole'], ['freed', 'a stand-in']] as const)
		for (const path of [PIC, BOARD, BOOK])
			test(`${what} (${path}) deleted with Obsidian closed is deleted for everyone`, async () => {
				const basia = await again(closed((await again(copy(on[state])), copy(on[state])), path, null));
				expect(his(path)).toBe('gone');
				await end(basia);
			});

	for (const path of [PIC, BOARD, BOOK])
		test(`a whole file (${path}) emptied with Obsidian closed is empty for everyone`, async () => {
			// (Her device has started before with this version of Oxidian: the one look for what an older one left is over.)
			const first = await again(copy(on.whole));
			await first.engine.stop();
			const basia = await again(closed({ files: first.fs.files, data: first.store.data }, path, ''));
			expect(his(path)).toBe('');
			await end(basia);
		});

	test('a new picture put in the place of a stand-in goes to everyone', async () => {
		const basia = await again(closed(copy(on.freed), PIC, randomBytes(3000, 9)));
		expect(his(PIC)).toBe(shown(randomBytes(3000, 9)));
		await end(basia);
	});
});

describe('Obsidian ended while a file was being freed, and then', () => {
	test('she puts another picture in its place: that is the new version, for everyone', async () => {
		const left = await closedAt(copy(on.whole), on.pairing, free, { what: `remove ${PIC}` });
		expect(left.files.has(PIC)).toBe(false);
		const basia = await again(closed(left, PIC, randomBytes(3000, 9)));
		expect(his(PIC)).toBe(shown(randomBytes(3000, 9)));
		expect(basia.engine.placeholderOf(PIC)).toBeNull();
		await end(basia);
	});

	// (The last: its text was still whole, so she may have changed that. Before, only the first two were lost.)
	for (const [step, mine] of [
		[`empty ${BOOK}`, `${HEAD}A line of hers.\n`],
		[`fill ${BOOK}`, `${HEAD}A line of hers.\n`],
		[`store tree:${BOOK}`, `${LIBRARY[BOOK]}A line of hers.\n`]
	] as const)
		test(`(after "${step}") she writes into the note: it stays whole for everyone, what she wrote is a copy, and she is told`, async () => {
			const left = await closedAt(copy(on.whole), on.pairing, free, { what: step });
			const basia = await again(closed(left, BOOK, mine));
			expect(his(BOOK)).toBe(LIBRARY[BOOK]);
			for (const { files } of [on.arthur.fs, basia.fs]) expect(copiesOf(files).map((p) => shown((files.get(p) as { bytes: Uint8Array }).bytes))).toEqual([mine]);
			expect(basia.events.map((e) => e.type)).toEqual(['conflict']);
			await end(basia);
		});

	test('she opens it offline at the next start: its stand-in is there, and it comes down once she is online', async () => {
		const left = await closedAt(copy(on.whole), on.pairing, free, { what: `remove ${PIC}` });
		const basia = startFrom(left, on.pairing);
		basia.offline = true;
		await until(() => basia.engine.placeholderOf(PIC) !== null);
		expect(await basia.engine.downloadNow(PIC)).toBe(false);
		expect(basia.fs.files.get(PIC)?.bytes.length).toBe(0);
		expect(basia.engine.placeholderOf(PIC)).toEqual({ size: 100_000 });
		basia.offline = false;
		await settle(on, basia);
		expect(await basia.engine.downloadNow(PIC)).toBe(true);
		expect(wrongIn(on, basia)).toEqual([]);
		await end(basia);
	});
});

describe('the disk refuses part-way through freeing a file', () => {
	for (const [what, step] of [['a picture, once it is gone', `rename ${PIC}`], ['a note, once it is empty', `fill ${BOOK}`]] as const)
		for (const times of [1, 4])
			test(`${what}, ${times === 1 ? 'once' : 'for a while'}: it is whole for everyone, and frees in the end`, async () => {
				const basia = startFrom(copy(on.whole), on.pairing, refusing(step, times));
				await basia.ready;
				await free(basia);
				expect(basia.events.some((e) => e.type === 'error' && (e.value as { message: string }).message === 'EBUSY')).toBe(true);
				await settle(on, basia, 6);
				expect(wrongIn(on, basia)).toEqual([]);
				await free(basia);
				await settle(on, basia);
				expect(wrongIn(on, basia)).toEqual([]);
				expect(basia.engine.placeholders().sort()).toEqual(Object.keys(LIBRARY).sort());
				await end(basia);
			});
});

test('a picture another program has open is freed: it is on its way out for as long as that program holds it, and deleted for nobody', async () => {
	const { vault, letGo } = heldOpen(PIC);
	const basia = startFrom(copy(on.whole), on.pairing, vault);
	await basia.ready;
	await free(basia);
	await settle(on, basia);
	expect(his(PIC)).toBe(shown(LIBRARY[PIC]));
	letGo();
	await settle(on, basia);
	expect(wrongIn(on, basia)).toEqual([]);
	expect(basia.engine.placeholderOf(PIC)).not.toBeNull();
	await end(basia);
});

describe('a file saved in the very moment it is freed', () => {
	for (const [path, mine] of [
		[PIC, randomBytes(3000, 9)],
		[BOOK, `${LIBRARY[BOOK]}A line of hers.\n`]
	] as const)
		test(`(${path}) is kept as she saved it, whole, and goes to everyone`, async () => {
			let saved = false;
			// The last thing it does before it touches her file, which it has looked at already (before this change, and now).
			const step = path === PIC ? [`write ${PIC}${UNFINISHED}`] : [`unstore base:${on.arthur.engine.fileIdOf(BOOK)}`, `store tree:${BOOK}`];
			const basia = startFrom(copy(on.whole), on.pairing);
			await basia.ready;
			const take = basia.power.step.bind(basia.power);
			basia.power.step = async (what) => {
				await take(what);
				if (saved || !step.includes(what)) return;
				saved = true;
				basia.fs.put(path, mine);
			};
			basia.power.arm();
			await free(basia);
			expect(saved).toBe(true);
			expect(basia.engine.placeholderOf(path)).toBeNull();
			await settle(on, basia);
			expect(his(path)).toBe(shown(mine));
			await end(basia);
		});
});

describe('left by an older Oxidian, whose Obsidian ended while it freed a file', () => {
	/** Basia's device as 0.8.0 left it: every file last used ten days ago, and `path` part-way to its stand-in. */
	function leftBefore(path: string, disk: string | null): DeviceState {
		const state = copy(on.whole);
		state.data.delete('device-freed-checked');
		const used = state.data.get('device-used') as Record<string, number>;
		for (const id in used) used[id] -= 10 * DAY;
		const id = state.data.get(`tree:${path}`) as { fileId: string };
		// It let go of what it held of the file first, then touched the disk.
		for (const kind of ['doc', 'layout', 'base']) state.data.delete(`${kind}:${id.fileId}`);
		if (disk === null) state.files.set(path + UNFINISHED, { bytes: new Uint8Array(0), mtime: Date.now() });
		return closed(state, path, disk);
	}

	for (const [what, path, disk] of [
		['a picture gone', PIC, null],
		['a picture empty', PIC, ''],
		['a canvas gone', BOARD, null],
		['a canvas empty', BOARD, ''],
		['a note emptied', BOOK, ''],
		['a note with its properties alone', BOOK, HEAD],
		['a note without properties, emptied', 'Library/Plain.md', '']
	] as const)
		test(`${what}: it is a stand-in, and nobody loses it`, async () => {
			const before = await versionsOn(on.arthur);
			const basia = await again(leftBefore(path, disk));
			expect(wrongIn(on, basia)).toEqual([]);
			expect(basia.engine.placeholderOf(path)).not.toBeNull();
			expect(await versionsOn(on.arthur)).toBe(before);
			expect(await basia.engine.downloadNow(path)).toBe(true);
			expect(wrongIn(on, basia)).toEqual([]);
			await end(basia);
		});

	/** A vault in which another program has the file at `path`: `what` of it fails until `free`. */
	function held(path: string, what: 'readText' | 'stat') {
		let free = false;
		const vault: MakeVault = (disk, power, engine) => {
			const made = steppedVault(disk, power, engine);
			const does = made[what].bind(made) as (path: string) => Promise<never>;
			return Object.assign(made, {
				[what]: async (p: string) => {
					if (p === path && !free) throw new Error('EBUSY');
					return does(p);
				}
			});
		};
		return { vault, free: () => (free = true) };
	}

	for (const [what, path, disk] of [['a note cut to its properties', BOOK, HEAD], ['a note emptied', BOOK, ''], ['a picture gone', PIC, null]] as const)
		for (const [cannot, step] of [['read', 'readText'], ['even looked at', 'stat']] as const)
			for (const then of ['later', 'at the next start'] as const)
				test(`${what} that can't be ${cannot} at that start, but can ${then}: sync starts, the rest syncs, and nobody loses it`, async () => {
					const { vault, free } = held(path, step);
					const first = await again(leftBefore(path, disk), vault);
					expect(first.engine.connected).toBe(true);
					on.arthur.fs.put('Notes/1.md', 'Changed\n');
					await settle(on, first);
					expect(first.fs.text('Notes/1.md')).toBe('Changed\n');
					expect(his(path)).toBe(shown(LIBRARY[path]));
					// (A picture is never read for this.)
					if (path !== PIC || step === 'stat') {
						expect(first.events.map((e) => e.type)).toContain('error');
						expect(await first.engine.openNote(path)).toBeNull();
					}

					if (then === 'later') free();
					// (A vault event asks for a look before any pass does.)
					first.engine.fileChanged(path);
					await first.engine.idle();
					if (then === 'at the next start') await first.engine.stop();
					const basia = then === 'later' ? first : await again({ files: new Map(first.fs.files), data: first.store.data });
					await settle(on, basia);
					expect(wrongIn(on, basia)).toEqual([]);
					expect(basia.engine.placeholderOf(path)).not.toBeNull();
					expect(basia.store.data.get('device-freed-checked')).toBe(true);
					await end(basia);
				});

	for (const [what, path, disk] of [['a note cut to its properties', BOOK, HEAD], ['a picture gone', PIC, null]] as const)
		test(`${what} that can't be looked at at that start, and he changes it meanwhile: his version is everyone's, with no copy`, async () => {
			const { vault, free } = held(path, 'stat');
			const basia = await again(leftBefore(path, disk), vault);
			const theirs = path === PIC ? randomBytes(3000, 8) : `${LIBRARY[BOOK]}His line.\n`;
			on.arthur.fs.put(path, theirs);
			await settle(on, basia);
			expect(basia.fs.files.get(path)?.bytes).toEqual(disk === null ? undefined : new TextEncoder().encode(disk));
			free();
			await settle(on, basia);
			expect(wrongIn(on, basia, { ...LIBRARY, [path]: theirs })).toEqual([]);
			expect(await basia.engine.downloadNow(path)).toBe(true);
			expect(wrongIn(on, basia, { ...LIBRARY, [path]: theirs })).toEqual([]);
			expect(basia.events.filter((e) => e.type !== 'error')).toEqual([]);
			await end(basia);
		});

	// Guards: what a person did just before the update is theirs, where that can be told.
	for (const [what, path, disk, change] of [
		['a picture used that day', PIC, '', (s: DeviceState, id: string) => ((s.data.get('device-used') as Record<string, number>)[id] = Date.now())],
		['a canvas whose text to merge from is still here', BOARD, '', (s: DeviceState, id: string) => s.data.set(`base:${id}`, LIBRARY[BOARD])]
	] as const)
		test(`${what}, emptied by a person: empty for everyone`, async () => {
			const state = leftBefore(path, disk);
			change(state, (state.data.get(`tree:${path}`) as { fileId: string }).fileId);
			const basia = await again(state);
			expect(his(path)).toBe('');
			await end(basia);
		});

	test('a picture a person deleted, with nothing unfinished beside it: deleted for everyone', async () => {
		const state = leftBefore(PIC, null);
		state.files.delete(PIC + UNFINISHED);
		const basia = await again(state);
		expect(his(PIC)).toBe('gone');
		await end(basia);
	});

	test('looked for once: a picture unused for long and emptied after that start is empty for everyone', async () => {
		const first = await again(leftBefore(BOARD, null));
		await first.engine.stop();
		const basia = await again(closed({ files: first.fs.files, data: first.store.data }, PIC, ''));
		expect(his(PIC)).toBe('');
		await end(basia);
	});
});

describe('stand-ins gone from her disk with Obsidian closed, and she chooses "Keep on this device" for their folder before there is a network', () => {
	const FILES = { 'Library/Dune.md': LIBRARY[BOOK], 'Library/Emma.md': HEAD, 'Library/Empty.md': '', [PIC]: LIBRARY[PIC] };
	// (The note that is all properties and the empty one are whole in their stand-ins: nothing in them says there is more to write.)
	for (const [path, what] of [['Library/Dune.md', 'a note'], ['Library/Emma.md', 'a note of only properties'], ['Library/Empty.md', 'an empty note'], [PIC, 'a picture']] as const)
		test(`${what} is there for both once there is one`, async () => {
			await on.world.stop();
			on = await onDemand(FILES);
			const basia = startFrom(closed(copy(on.freed), path, null), on.pairing);
			basia.offline = true;
			await basia.engine.setDeviceMode('Library', 'keep');
			expect(basia.fs.files.has(path)).toBe(false);
			// (Its connection starts anew, rather than at its next try, seconds later.)
			basia.unplug();
			basia.plugIn();
			await basia.ready;
			await settle(on, basia);
			expect(wrongIn(on, basia, FILES)).toEqual([]);
			expect(basia.engine.placeholders()).toEqual([]);
			await end(basia);
		});
});

// ── Opened again: the whole file in its stand-in's place ──

/** Opens the file at `path`, as Oxidian does when it is opened in a tab. */
const open = (path: string) => (run: Run) => run.engine.downloadNow(path);

describe('Obsidian ended while a stand-in was being opened, and then', () => {
	test('she puts another picture in its place: that is the new version, for everyone', async () => {
		const left = await closedAt(copy(on.freed), on.pairing, open(PIC), { what: `remove ${PIC}` });
		expect(left.files.has(PIC)).toBe(false);
		const basia = await again(closed(left, PIC, randomBytes(3000, 9)));
		expect(his(PIC)).toBe(shown(randomBytes(3000, 9)));
		await end(basia);
	});

	test('he changes the picture before she starts again: his version is everyone\'s', async () => {
		const left = await closedAt(copy(on.freed), on.pairing, open(PIC), { what: `remove ${PIC}` });
		on.arthur.fs.put(PIC, randomBytes(3000, 8));
		await on.arthur.engine.syncNow();
		const basia = await again(left);
		expect(his(PIC)).toBe(shown(randomBytes(3000, 8)));
		expect(await basia.engine.downloadNow(PIC)).toBe(true);
		expect(shown(basia.fs.files.get(PIC)?.bytes)).toBe(shown(randomBytes(3000, 8)));
		await end(basia);
	});

	for (const step of ['empty', 'fill'])
		test(`(after "${step}") of a note she had written into: what she wrote stays, once, for everyone`, async () => {
			const mine = HEAD.replace('5', '4') + 'A line of hers.\n';
			const both = HEAD.replace('5', '4') + 'A long review of the book.\nA line of hers.\n';
			const left = await closedAt(closed(copy(on.freed), BOOK, mine), on.pairing, null, { what: `${step} ${BOOK}` });
			const basia = await again(left);
			expect(his(BOOK)).toBe(both);
			expect(basia.fs.text(BOOK)).toBe(both);
			expect(basia.events).toEqual([]);
			await end(basia);
		});
});

describe('Obsidian ended while his change was being written into an ordinary note', () => {
	const NOTE = 'Notes/1.md';
	for (const [who, mine, both] of [
		['', 'Note 1\n', 'Note 1\nHis line.\n'],
		[' she had changed too', 'Her line.\nNote 1\n', 'Her line.\nNote 1\nHis line.\n']
	] as const)
		for (const step of ['empty', 'fill'])
			test(`(after "${step}")${who}: it has every change, and no empty copy of it goes to anyone`, async () => {
				on.arthur.fs.put(NOTE, 'Note 1\nHis line.\n');
				await on.arthur.engine.syncNow();
				const from = copy(on.whole);
				const left = await closedAt(who ? closed(from, NOTE, mine) : from, on.pairing, null, { what: `${step} ${NOTE}` });
				const basia = await again(left);
				for (const { files } of [on.arthur.fs, basia.fs]) {
					expect(shown(files.get(NOTE)?.bytes)).toBe(both);
					expect(copiesOf(files)).toEqual([]);
				}
				expect(basia.events).toEqual([]);
				await end(basia);
			});
});

for (const step of ['store tree:Notes/1.md', 'empty Notes/1.md', 'fill Notes/1.md'])
	test(`Obsidian ended (after "${step}") as she closed a tab offline, the note's document still on its way into the store: her last words stay`, async () => {
		const NOTE = 'Notes/1.md';
		const run = startFrom(copy(on.whole), on.pairing);
		await run.ready;
		const live = (await run.engine.openNote(NOTE))!;
		await run.engine.idle();
		run.unplug();
		const store: LocalStore = run.store;
		const { set } = store;
		store.set = async (key, value, sure) => {
			if (key.startsWith('doc:')) await Bun.sleep(30);
			return set.call(store, key, value, sure);
		};
		run.power.arm({ what: step });
		live.text.insert(live.text.length, 'Her last words.\n');
		live.close(() => 'Note 1\n');
		await until(() => run.power.cut, 5_000);
		run.end();

		const basia = await again(stateOf(run));
		on.arthur.fs.put(NOTE, `His line.\n${on.arthur.fs.text(NOTE)}`);
		await settle(on, basia);
		for (const { files } of [on.arthur.fs, basia.fs]) expect(shown(files.get(NOTE)?.bytes)).toBe('His line.\nNote 1\nHer last words.\n');
		await end(basia);
	});

for (const [what, written] of [['nothing', 0], ['half of it', 0.5]] as const)
	test(`the disk takes ${what} of a note his change is written into, until there is room: nobody loses the rest, and nothing clashes`, async () => {
		const path = 'Notes/1.md';
		const lines = (first: string, last: string) => [first, ...Array.from({ length: 20 }, (_, i) => `Line ${i}`), last, ''].join('\n');
		const arthur = on.arthur;
		arthur.fs.put(path, lines('First', 'Last'));
		await arthur.engine.syncNow();
		let full = false;
		const vault: MakeVault = (disk, power, engine) =>
			Object.assign(steppedVault(disk, power, engine), {
				async replaceText(p: string, expected: string | null, text: string) {
					if (disk.text(p) !== expected) return false;
					disk.put(p, full && p === path ? text.slice(0, text.length * written) : text);
					if (full && p === path) throw new Error('ENOSPC');
					return true;
				}
			});
		const basia = await again(copy(on.whole), vault);
		await settle(on, basia);
		expect(basia.fs.text(path)).toBe(lines('First', 'Last'));

		full = true;
		arthur.fs.put(path, lines('His', 'Last'));
		await settle(on, basia);
		// (While it can't be finished, more comes in for it.)
		arthur.fs.put(path, lines('His', 'His too'));
		await settle(on, basia);
		full = false;
		await settle(on, basia);
		for (const { files } of [arthur.fs, basia.fs]) expect([...files.keys()].filter((p) => p.startsWith('Notes/1 '))).toEqual([]);
		expect([his(path), basia.fs.text(path)]).toEqual([lines('His', 'His too'), lines('His', 'His too')]);
		await end(basia);
	});

test('a stand-in another program has open is opened: deleted for nobody once that program lets go', async () => {
	const { vault, letGo } = heldOpen(PIC);
	const basia = startFrom(copy(on.freed), on.pairing, vault);
	await basia.ready;
	expect(await basia.engine.downloadNow(PIC)).toBe(false);
	await settle(on, basia);
	letGo();
	await settle(on, basia);
	expect(wrongIn(on, basia)).toEqual([]);
	expect(await basia.engine.downloadNow(PIC)).toBe(true);
	expect(wrongIn(on, basia)).toEqual([]);
	await end(basia);
});

test('Obsidian ended as the whole picture took the place of what she had just put in its stand-in: hers is a copy, his can be opened', async () => {
	const mine = randomBytes(3000, 9);
	let saved = false;
	const left = await closedAt(copy(on.freed), on.pairing, async (run) => {
		const take = run.power.step.bind(run.power);
		run.power.step = async (what) => {
			await take(what);
			if (!saved && what.startsWith('write ')) run.fs.put(PIC, mine);
			saved = true;
		};
		await run.engine.downloadNow(PIC);
	}, { what: `move ${PIC}` });
	expect(left.files.has(PIC)).toBe(false);
	const basia = await again(left);
	expect(basia.engine.placeholderOf(PIC)).not.toBeNull();
	expect(await basia.engine.downloadNow(PIC)).toBe(true);
	for (const { files } of [on.arthur.fs, basia.fs]) {
		expect(shown(files.get(PIC)?.bytes)).toBe(shown(LIBRARY[PIC]));
		expect(copiesOf(files).map((p) => shown(files.get(p)?.bytes))).toEqual([shown(mine)]);
	}
	await end(basia);
});

test('Obsidian ended as an old version was restored over a stand-in: the file is as it was, for everyone', async () => {
	await on.world.stop();
	on = await onDemand(LIBRARY, true);
	on.arthur.fs.put(PIC, randomBytes(3000, 8));
	await on.arthur.engine.syncNow();
	const first = await again(copy(on.freed));
	await first.engine.stop();
	const from: DeviceState = { files: first.fs.files, data: first.store.data };
	const id = on.arthur.engine.fileIdOf(PIC)!;
	const oldest = (await on.arthur.engine.api.versions(id)).versions.at(-1)!.version;
	const left = await closedAt(from, on.pairing, (run) => run.engine.restoreVersion(id, oldest), { what: `remove ${PIC}` });
	expect(left.files.has(PIC)).toBe(false);
	const basia = await again(left);
	expect(his(PIC)).toBe(shown(randomBytes(3000, 8)));
	expect(await basia.engine.restoreVersion(id, oldest)).toBe(PIC);
	await settle(on, basia);
	expect(his(PIC)).toBe(shown(LIBRARY[PIC]));
	await end(basia);
});

describe('Obsidian ended while a file was freed on a disk that moves the old one aside first, which is still beside it', () => {
	/** Basia's device as that end left it: her picture's place holding `disk`, with its old file beside it, and the new one if `part`. */
	async function leftAside(disk: string | null, part: boolean, marked: boolean): Promise<DeviceState> {
		const state = await closedAt(copy(on.whole), on.pairing, (run) => run.engine.evictIdle(0), { what: `remove ${PIC}` });
		const rec = state.data.get(`tree:${PIC}`) as { swap?: unknown };
		expect(rec.swap).toBeDefined();
		if (!marked) {
			delete rec.swap;
			state.data.delete('device-freed-checked');
			const used = state.data.get('device-used') as Record<string, number>;
			for (const id in used) used[id] -= 10 * DAY;
		}
		for (const path of [PIC, PIC + UNFINISHED]) state.files.delete(path);
		if (part) state.files.set(PIC + UNFINISHED, { bytes: new Uint8Array(0), mtime: Date.now() });
		state.files.set(PIC + OLD, on.whole.files.get(PIC)!);
		return closed(state, PIC, disk);
	}

	for (const [what, disk, part, marked] of [
		['nothing in its place', null, true, true],
		['its stand-in in its place', '', false, true],
		['nothing in its place, freed by an older Oxidian', null, true, false]
	] as const)
		test(`${what}: nobody loses it, it is a stand-in or whole here, and nothing is left beside it`, async () => {
			const before = await versionsOn(on.arthur);
			const basia = await again(await leftAside(disk, part, marked));
			// (`wrongIn` names every file beside those there should be.)
			expect(wrongIn(on, basia)).toEqual([]);
			expect(await versionsOn(on.arthur)).toBe(before);
			expect(basia.events).toEqual([]);
			if (basia.engine.placeholderOf(PIC)) expect(await basia.engine.downloadNow(PIC)).toBe(true);
			expect(wrongIn(on, basia)).toEqual([]);
			await end(basia);
		});

	// (Cleared first, the older one would be put back in the empty place, and be taken for what she put there.)
	for (const [when, times] of [['at the start', 0], ['at the first pass, refused by the disk at the start', 1]] as const)
		test(`beside it lies one of some other content, older still, and the picture is put right ${when}: nobody gets the older one`, async () => {
			const left = await leftAside(null, true, true);
			left.files.set(PIC + OLD, { bytes: randomBytes(3000, 5), mtime: Date.now() - 60_000 });
			const basia = await again(left, refusing(`write ${PIC}${UNFINISHED}`, times));
			expect(wrongIn(on, basia)).toEqual([]);
			expect(basia.engine.placeholderOf(PIC)).not.toBeNull();
			expect(basia.events.map((e) => e.type)).toEqual(times ? ['error'] : []);
			await end(basia);
		});
});

describe('left by an older Oxidian, whose Obsidian ended while it opened a stand-in', () => {
	/** Basia's device as 0.8.0 left it: the stand-in out of its place, or the whole file or part of the note in it. */
	async function leftBefore(path: string, disk: string | Uint8Array | null): Promise<DeviceState> {
		// A note's live state comes down first.
		const state = disk === null ? copy(on.freed) : await closedAt(copy(on.freed), on.pairing, open(path), { what: `store tree:${path}` });
		const rec = state.data.get(`tree:${path}`) as { swap?: unknown };
		delete rec.swap;
		state.data.delete('device-freed-checked');
		if (disk === null) state.files.set(path + UNFINISHED, { bytes: new Uint8Array(9), mtime: Date.now() });
		return closed(state, path, disk);
	}

	for (const [what, path, disk] of [
		['a picture gone', PIC, null],
		['a picture whole', PIC, LIBRARY[PIC]],
		['a canvas whole', BOARD, LIBRARY[BOARD]],
		['a note emptied', BOOK, ''],
		['a note with its whole text', BOOK, LIBRARY[BOOK]]
	] as const)
		test(`${what}: nobody loses it, and nothing in it is doubled`, async () => {
			const basia = await again(await leftBefore(path, disk));
			expect(wrongIn(on, basia)).toEqual([]);
			expect(await basia.engine.downloadNow(path)).toBe(true);
			expect(wrongIn(on, basia)).toEqual([]);
			await end(basia);
		});

	for (const [what, path, theirs] of [
		['a picture', PIC, randomBytes(3000, 8)],
		['a canvas', BOARD, `${LIBRARY[BOARD]}\n`]
	] as const) {
		test(`${what} whole, and he has changed it since: his version is everyone's, with no copy`, async () => {
			const left = await leftBefore(path, LIBRARY[path]);
			on.arthur.fs.put(path, theirs);
			await on.arthur.engine.syncNow();
			const basia = await again(left);
			expect(wrongIn(on, basia, { ...LIBRARY, [path]: theirs })).toEqual([]);
			expect(basia.events).toEqual([]);
			await end(basia);
		});

		// Guard.
		test(`${what} she has changed since, as long as it was: hers is the new version, for everyone`, async () => {
			const mine = Uint8Array.from(Buffer.from(LIBRARY[path] as string));
			mine[mine.length - 2] ^= 1;
			const basia = await again(await leftBefore(path, mine));
			expect(wrongIn(on, basia, { ...LIBRARY, [path]: mine })).toEqual([]);
			expect(basia.engine.placeholderOf(path)).toBeNull();
			await end(basia);
		});
	}
});
