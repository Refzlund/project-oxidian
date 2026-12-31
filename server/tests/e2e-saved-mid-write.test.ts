import { afterEach, describe, expect, test } from 'bun:test';
import { offline, online, until, type TestDevice, type World } from './harness';
import { canvas, cardsOf, copies, sharing as share, told, type WatchedNet } from './saved-meanwhile';

/**
 * A note is read, compared and then written when another device's change comes in. Until 0.8.0 nothing looked again
 * before the write, so what another program saved in those few milliseconds was written over, with no copy and nobody
 * told. Here her save lands exactly then: just as sync is about to write.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const NOTE = 'Note.md';
const note = (rent: string, food = '7', pets = 'none') => `# Budget\n\nRent is ${rent}.\n\nA line between.\n\nFood is ${food}.\n\nAnother between.\n\nPets: ${pets}.\n`;

async function sharing(path: string, content: string): Promise<void> {
	({ world, arthur, basia, net } = await share(path, content));
}

/**
 * Runs `save` each time sync is about to write a file `which` names on `d`, after it read what it bases the write on.
 * Returns how often it ran.
 */
function asSyncWrites(d: TestDevice, which: (path: string) => boolean, save: (n: number) => void): () => number {
	const fs = d.fs as unknown as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
	let n = 0;
	let inside = false;
	for (const op of ['writeText', 'replaceText']) {
		const real = fs[op]?.bind(d.fs);
		if (!real) continue;
		fs[op] = async (path, ...rest) => {
			// (The vault's one step may be made of the other: not a second write.)
			if (inside || !which(path as string)) return real(path, ...rest);
			save(n++);
			inside = true;
			try {
				return await real(path, ...rest);
			} finally {
				inside = false;
			}
		};
	}
	return () => n;
}

/** Her saves, one per write of the note, then none. */
const saving = (...texts: string[]) => asSyncWrites(basia, (p) => p === NOTE, (n) => (n < texts.length ? basia.fs.put(NOTE, texts[n]) : undefined));

const texts = (d: TestDevice) => [d.fs.text(NOTE), ...copies(d).map((p) => d.fs.text(p))];

describe('a note saved here as his change is written into it', () => {
	test('in another paragraph: both changes are in it, with no copy', async () => {
		await sharing(NOTE, note('100'));
		saving(note('100', '25'));
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25')]);
	});

	test('in the same line: his is the note, hers a conflict copy, on both devices, and she is told', async () => {
		await sharing(NOTE, note('100'));
		saving(note('25'));
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40'), note('25')]);
		expect(told(basia)).toEqual([{ path: NOTE, copy: copies(basia)[0] }]);
	});

	test('twice, a paragraph each time: all of it is in it', async () => {
		await sharing(NOTE, note('100'));
		saving(note('100', '25'), note('100', '25', 'a cat'));
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25', 'a cat')]);
	});

	test('at every write there is: it ends, and her last save and his change are both kept', async () => {
		await sharing(NOTE, note('100'));
		const saves = asSyncWrites(basia, (p) => p === NOTE, (n) => (n < 40 ? basia.fs.put(NOTE, note('100', String(n))) : undefined));
		arthur.fs.put(NOTE, note('40'));
		await world.settle(8);
		const last = note('40', String(Math.min(39, saves() - 1)));
		for (const d of [arthur, basia]) expect(texts(d)).toContain(last);
		expect(saves()).toBeGreaterThan(5);
	});

	test('and she goes on for longer than sync tries: it is merged as soon as she stops, not at the next pass', async () => {
		await sharing(NOTE, note('100'));
		const saves = asSyncWrites(basia, (p) => p === NOTE, (n) => (n < 7 ? basia.fs.put(NOTE, note('100', String(n))) : undefined));
		arthur.fs.put(NOTE, note('40'));
		// (Only his device looks at its files: hers hears of the change from the server.)
		await arthur.engine.syncNow();
		await until(() => basia.fs.text(NOTE) === note('40', '6'));
		expect(saves()).toBe(8);
	});

	test('a note an editor let go of, its line saved twice: merged from the first save, not from before both', async () => {
		await sharing(NOTE, note('100'));
		const open = (await basia.engine.openNote(NOTE))!;
		arthur.fs.put(NOTE, note('40'));
		await arthur.engine.syncNow();
		await until(() => String(open.text).includes('40'));
		basia.fs.put(NOTE, note('100', '25'));
		saving(note('100', '26'));
		open.release(note('100'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '26')]);
	});
});

describe('a clash, and saved again while the conflict copy is made', () => {
	test('one copy, with what she saved last', async () => {
		await sharing(NOTE, note('100'));
		// Her first save lands as his is written; the next as his is written over that, with the copy just made.
		saving(note('25'), note('25', '8'), note('26', '9'));
		arthur.fs.put(NOTE, note('40'));
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40'), note('26', '9')]);
		expect(told(basia)).toEqual([{ path: NOTE, copy: copies(basia)[0] }]);
	});
});

test('another change of his that comes into the note as her save is about to be merged is not taken out again', async () => {
	await sharing(NOTE, note('100'));
	const id = basia.engine.fileIdOf(NOTE)!;
	// Her save lands as his first change is written, so sync looks again, and is about to merge.
	saving(note('100', '7', 'a cat'));
	const get = basia.store.get.bind(basia.store);
	let came = false;
	basia.store.get = async <T>(key: string) => {
		const held = await get<T>(key);
		if (!came && key === `text:${id}` && basia.fs.text(NOTE) === note('100', '7', 'a cat')) {
			came = true;
			// As a send under way brings back what others changed meanwhile: at any moment, not only between two files.
			arthur.fs.put(NOTE, note('40', '25'));
			await arthur.engine.syncNow();
			await (basia.engine as unknown as { notes: { sync(id: string): Promise<unknown> } }).notes.sync(id);
		}
		return held;
	};
	arthur.fs.put(NOTE, note('40'));
	await world.settle();
	expect(came).toBe(true);
	for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25', 'a cat')]);
});

test('a clash, and the note deleted while the conflict copy is made: his is the note, hers is kept, and she is told', async () => {
	await sharing(NOTE, note('100'));
	asSyncWrites(basia, (p) => p === NOTE, (n) => (n === 0 ? basia.fs.put(NOTE, note('25')) : n === 1 ? void basia.fs.remove(NOTE, true) : undefined));
	arthur.fs.put(NOTE, note('40'));
	await world.settle();
	for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40'), note('25')]);
	expect(told(basia)).toEqual([{ path: NOTE, copy: copies(basia)[0] }]);
});

describe('a note that is new to this device', () => {
	test('and a file of its name made here as it is written: both are kept, and she is told', async () => {
		await sharing('Other.md', 'x\n');
		saving('hers, just made\n');
		arthur.fs.put(NOTE, 'his\n');
		await world.settle();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual(['his\n', 'hers, just made\n']);
		expect(told(basia)).toHaveLength(1);
	});

	/** She makes the note too, before she hears of his, and saves it again as it's sent. */
	async function madeOnBoth(watch: () => void = () => {}): Promise<void> {
		await sharing('Other.md', 'x\n');
		await offline(basia);
		arthur.fs.put(NOTE, 'his\n');
		await world.settle();
		// (Nor is she told that there is something to read: with that known and unread, what she made isn't sent.)
		const pull = basia.engine as unknown as { pullNow(): Promise<void>; pull(): void };
		pull.pullNow = async () => {};
		pull.pull = () => {};
		let saved = false;
		net.onCommit = async (body) => {
			if (saved || !body.includes(NOTE)) return;
			saved = true;
			basia.fs.put(NOTE, 'hers, and more\n');
		};
		basia.fs.put(NOTE, 'hers\n');
		watch();
		await online(basia);
		await basia.engine.syncNow();
		delete (pull as { pullNow?: unknown }).pullNow;
		delete (pull as { pull?: unknown }).pull;
		await world.settle();
		expect(saved).toBe(true);
	}

	test('made on both, and saved again here while hers was sent: one copy, with what she saved last', async () => {
		await madeOnBoth();
		for (const d of [arthur, basia]) expect(texts(d)).toEqual(['his\n', 'hers, and more\n']);
		expect(told(basia)).toHaveLength(1);
	});

	test('made on both, and saved here at every write for a while: his is kept, and so is her last save', async () => {
		let saves = () => 0;
		await madeOnBoth(() => (saves = asSyncWrites(basia, (p) => p === NOTE, (n) => (n < 7 ? basia.fs.put(NOTE, `hers ${n}\n`) : undefined))));
		await world.settle(6);
		expect(saves()).toBeGreaterThan(7);
		for (const d of [arthur, basia]) {
			expect(texts(d)).toContain('his\n');
			expect(texts(d)).toContain('hers 6\n');
		}
	});
});

test('a change that waited for a locked file, merged as she saves twice: all three are in it', async () => {
	await sharing(NOTE, note('100'));
	const fs = basia.fs;
	const write = fs.writeText;
	fs.writeText = async () => {
		throw new Error('EBUSY');
	};
	arthur.fs.put(NOTE, note('40'));
	await world.settle();
	expect(fs.text(NOTE)).toBe(note('100'));
	fs.writeText = write;
	fs.put(NOTE, note('100', '25'));
	saving(note('100', '25', 'a cat'));
	// Obsidian tells of her first save; the second is found without waiting for the next pass.
	basia.engine.fileChanged(NOTE);
	await until(() => basia.fs.text(NOTE) === note('40', '25', 'a cat'));
	await world.settle();
	for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '25', 'a cat')]);
});

test('a change that waited for a locked file, in which hers is already, and she saves once more: it is written, not left for the next pass', async () => {
	await sharing(NOTE, note('100'));
	const fs = basia.fs;
	const write = fs.writeText;
	fs.writeText = async () => {
		throw new Error('EBUSY');
	};
	arthur.fs.put(NOTE, note('40', '9'));
	await world.settle();
	fs.writeText = write;
	// The rent as he has it: nothing of hers to send, so nothing comes back from the server either.
	fs.put(NOTE, note('40'));
	saving(note('40', '7', 'a cat'));
	basia.engine.fileChanged(NOTE);
	await until(() => basia.fs.text(NOTE) === note('40', '9', 'a cat'));
	await world.settle();
	for (const d of [arthur, basia]) expect(texts(d)).toEqual([note('40', '9', 'a cat')]);
});

test('a canvas both changed, saved here as the merge is written: all of it is in it', async () => {
	const BOARD = 'Board.canvas';
	const CARDS = { a: 'one', b: 'two', c: 'three', d: 'four', e: 'five' };
	await sharing(BOARD, canvas(CARDS));
	await offline(basia);
	arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
	await world.settle();
	basia.fs.put(BOARD, canvas({ ...CARDS, c: 'hers' }));
	asSyncWrites(basia, (p) => p === BOARD, (n) => (n === 0 ? basia.fs.put(BOARD, canvas({ ...CARDS, c: 'hers', e: 'hers just now' })) : undefined));
	await online(basia);
	await world.settle();
	for (const d of [arthur, basia]) {
		expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'his', c: 'hers', e: 'hers just now' });
		expect(copies(d)).toEqual([]);
	}
});
