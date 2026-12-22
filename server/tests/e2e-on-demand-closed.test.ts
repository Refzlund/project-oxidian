import { beforeEach, describe, expect, test } from 'bun:test';
import { closedAt, HEAD, heldOpen, LIBRARY, onDemand, settle, shown, startFrom, steppedVault, UNFINISHED, versionsOn, wrongIn, type DeviceState, type MakeVault, type OnDemand, type Run } from './closed-midway';
import { randomBytes, until } from './harness';

/**
 * Files on demand whose space is being freed when Obsidian ends or the disk refuses; and what a person did to them
 * meanwhile. (Every step of it, over Obsidian's own ways to write: the plugin's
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
	/** A vault that refuses `step`, `times` times, once `path` has got that far. */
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
