import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';
import { copies, heldLine } from './saved-meanwhile';

/*
	──────────────────────────────
	   A note opened as sync writes it
	──────────────────────────────
	Opening a note reads its file in at once, beside sync's queue, which may be writing the same note. Whichever of the two is slower
	has read a file that the other one then wrote and agreed on. What came from him in between is no change of hers.
*/

setDefaultTimeout(60_000);

const NOTE = 'Note.md';
const RENAMED = 'Renamed.md';
const START = '# Budget\n\nRent is 100.\n\nA line between.\n\nFood is 7.\n';
const HIS = 'His line, which nobody took out.';
const MORE = 'More of his.';
const PROGRAM = 'A line by a program.';
const LATER = 'A later line by the program.';
const withHis = (text: string) => text.replace('Rent is 100.\n', `Rent is 100.\n${HIS}\n`);

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** Holds what the server says to Basia's device, and lets it all through, in order. */
let line: { hold(): void; release(): void };
afterEach(() => world.stop());

/** Where something waits until it's let go. */
class Gate {
	reached = false;
	private readonly open = Promise.withResolvers<void>();
	wait(): Promise<void> {
		this.reached = true;
		return this.open.promise;
	}
	letGo(): void {
		this.open.resolve();
	}
}

/** Arthur and Basia have the note. */
async function sharing(): Promise<void> {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	const held = heldLine();
	line = held;
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { socket: held.socket });
	await online(basia);
	arthur.fs.put(NOTE, START);
	await world.settle();
	expect(basia.fs.text(NOTE)).toBe(START);
}

/** Runs `then` at each read of her file, before whoever reads it has the text. `before`: as it's asked for. */
function asRead(then: () => Promise<void> | void, before?: () => Promise<void> | void): void {
	const readText = basia.fs.readText.bind(basia.fs);
	basia.fs.readText = async (path) => {
		if (path === NOTE) await before?.();
		const text = await readText(path);
		if (path === NOTE) await then();
		return text;
	};
}

const textOf = (d: TestDevice, path = NOTE) => d.fs.text(path)!;
function writes(d: TestDevice, edit: (text: string) => string): void {
	d.fs.put(NOTE, edit(textOf(d)));
	d.engine.fileChanged(NOTE);
}
const agreed = () => [...basia.store.data].find(([key]) => key.startsWith('text:'))?.[1];

/** Everybody has all of these lines, once each, and there is no copy. */
async function allHave(...lines: string[]): Promise<void> {
	await world.settle();
	for (const d of [arthur, basia]) {
		const [path, ...more] = [...d.fs.files.keys()].filter((path) => path === NOTE || path === RENAMED);
		expect([lines.map((line) => [line, textOf(d, path).split(line).length - 1]), more, copies(d)]).toEqual([lines.map((line) => [line, 1]), [], []]);
	}
}

describe('she opens a note just as a program saved it, and his line arrives before that is read in', () => {
	/** Her opening has read what the program saved, for the `nth` time, and waits; his line and that are in her file. */
	async function opening(nth = 1) {
		await sharing();
		const read = new Gate();
		let reads = 0;
		asRead(() => (++reads === nth ? read.wait() : undefined));
		basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
		let isOpen = false;
		const note = basia.engine.openNote(NOTE).finally(() => (isOpen = true));
		await until(() => read.reached);
		writes(arthur, withHis);
		await until(() => textOf(basia).includes(HIS) && textOf(basia).includes(PROGRAM) && agreed() === textOf(basia));
		return { note, read, isOpen: () => isOpen };
	}

	test('it stays', async () => {
		const { note, read } = await opening();
		read.letGo();
		const live = (await note)!;
		expect(live.text.toString()).toContain(HIS);
		live.close(() => textOf(basia));
		await allHave(HIS, PROGRAM);
	});

	for (const isThrough of [true, false])
		test(`and she deletes it${isThrough ? '' : ' that moment'}: nothing comes back without his line, and what is deleted has it`, async () => {
			const { note, read } = await opening();
			const fileId = basia.engine.fileIdOf(NOTE)!;
			basia.fs.files.delete(NOTE);
			basia.engine.fileDeleted(NOTE);
			if (isThrough) await until(() => !arthur.fs.files.has(NOTE));
			read.letGo();
			(await note)?.release();
			await world.settle();
			// (Deleted once his line was in her file, it goes for both.)
			expect([arthur, basia].map((d) => [...d.fs.files.keys()].filter((path) => path.endsWith('.md')))).toEqual([[], []]);

			// He takes it back.
			await arthur.engine.restoreDeletedNote(fileId);
			await allHave(HIS, PROGRAM);
		});

	test('and the program takes the file away and puts it back: it stays', async () => {
		const { note, read } = await opening();
		const text = textOf(basia);
		basia.fs.files.delete(NOTE);
		read.letGo();
		expect(await note).toBeNull();
		basia.fs.put(NOTE, text);
		basia.engine.fileChanged(NOTE);
		const live = (await basia.engine.openNote(NOTE))!;
		expect(live.text.toString()).toContain(HIS);
		live.close(() => textOf(basia));
		await allHave(HIS, PROGRAM);
	});

	test('and the file goes just as the opening looks at it once more: the note opens as soon as it is back', async () => {
		const { note, read } = await opening();
		const text = textOf(basia);
		// (The next to read it is the opening.)
		await basia.engine.idle();
		const readText = basia.fs.readText.bind(basia.fs);
		basia.fs.readText = async (path) => {
			basia.fs.readText = readText;
			basia.fs.files.delete(path);
			return readText(path);
		};
		read.letGo();
		expect(await note).toBeNull();
		expect(basia.events.filter(({ type }) => type === 'error')).toEqual([]);
		basia.fs.put(NOTE, text);
		basia.engine.fileChanged(NOTE);
		const live = (await basia.engine.openNote(NOTE))!;
		expect(live.text.toString()).toContain(HIS);
		live.close(() => textOf(basia));
		await allHave(HIS, PROGRAM);
	});

	for (const [nth, when] of [
		[1, 'as it read the file'],
		[2, 'as it looked at the file once more']
	] as const)
		test(`written ${when}, it stays, also as more of his arrives before the opening is through`, async () => {
			const { note, read, isOpen } = await opening(nth);
			// What it agrees on without his line isn't recorded yet as the queue writes the note again.
			const records = new Gate();
			const set = basia.store.set.bind(basia.store);
			basia.store.set = async (key, value) => {
				if (key.startsWith('text:') && !records.reached && !(value as string).includes(HIS)) await records.wait();
				return set(key, value);
			};
			read.letGo();
			await until(() => isOpen() || records.reached);
			// (Before he has the program's line, his at that place would be a conflict.)
			await until(() => textOf(arthur).includes(PROGRAM));
			writes(arthur, (text) => text.replace('Food is 7.\n', `Food is 7.\n${MORE}\n`));
			if (!isOpen()) await until(() => textOf(basia).includes(MORE));
			records.letGo();
			const live = (await note)!;
			await until(() => live.text.toString().includes(MORE));
			live.close(() => textOf(basia));
			await allHave(HIS, MORE, PROGRAM);
		});

	for (const [told, saves] of [
		['', () => writes(basia, (text) => `${text}${LATER}\n`)],
		[', with nobody told of it yet', () => basia.fs.put(NOTE, `${textOf(basia)}${LATER}\n`)]
	] as const)
		test(`and the program saves once more${told}: that is in it too`, async () => {
			const { note, read } = await opening();
			saves();
			if (!told) await until(() => String(agreed()).includes(LATER));
			read.letGo();
			const live = (await note)!;
			expect(live.text.toString()).toContain(LATER);
			live.close(() => textOf(basia));
			await allHave(HIS, PROGRAM, LATER);
		});

	const hers = async () => {
		await basia.fs.rename(NOTE, RENAMED);
		basia.engine.fileRenamed(NOTE, RENAMED);
	};
	const his = async () => {
		await arthur.fs.rename(NOTE, RENAMED);
		arthur.engine.fileRenamed(NOTE, RENAMED);
		await until(() => basia.fs.files.has(RENAMED));
	};
	for (const [who, renames, isThrough] of [
		['she renames it', hers, true],
		['she renames it that moment', hers, false],
		['he renames it', his, true]
	] as const)
		test(`and ${who}: it stays, under the new name`, async () => {
			const { note, read } = await opening();
			await renames();
			if (isThrough) await until(() => arthur.fs.files.has(RENAMED) && basia.engine.fileIdOf(RENAMED) !== null);
			read.letGo();
			// (By its old name there's no such note any more. Obsidian's pane has the new one by then, and sync opens that.)
			(await note)?.release();
			await basia.engine.idle();
			const live = (await basia.engine.openNote(RENAMED))!;
			expect(live.text.toString()).toContain(HIS);
			live.close(() => textOf(basia, RENAMED));
			await allHave(HIS, PROGRAM);
			expect([arthur, basia].map((d) => d.fs.files.has(NOTE))).toEqual([false, false]);
		});

	test('and a second pane of it is quicker: what she types there stays too, before it is saved and after', async () => {
		const { note, read } = await opening();
		const other = (await basia.engine.openNote(NOTE))!;
		other.text.insert(other.text.length, 'She types.\n');
		const saved = textOf(basia);
		basia.fs.put(NOTE, other.text.toString());
		basia.engine.savedLive(other.fileId, saved, other.text.toString());
		other.text.insert(other.text.length, 'She types on.\n');

		read.letGo();
		const live = (await note)!;
		for (const pane of [live, other]) for (const line of [HIS, PROGRAM, 'She types.', 'She types on.']) expect(pane.text.toString()).toContain(line);
		const end = other.text.toString();
		basia.fs.put(NOTE, end);
		live.close(() => end);
		other.close(() => end);
		await allHave(HIS, PROGRAM, 'She types.', 'She types on.');
	});
});

test('a second pane of it is quicker, and saved what she took out again just then: that stays out', async () => {
	await sharing();
	const read = new Gate();
	asRead(() => (read.reached ? undefined : read.wait()));
	basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
	const note = basia.engine.openNote(NOTE);
	await until(() => read.reached);
	const other = (await basia.engine.openNote(NOTE))!;
	other.text.insert(other.text.length, 'She thinks better of it.\n');
	basia.fs.put(NOTE, other.text.toString());
	other.text.delete(other.text.length - 'She thinks better of it.\n'.length, 'She thinks better of it.\n'.length);

	read.letGo();
	const live = (await note)!;
	expect(live.text.toString()).toBe(`${START}${PROGRAM}\n`);
	basia.fs.put(NOTE, live.text.toString());
	live.close(() => textOf(basia));
	other.close(() => textOf(basia));
	await allHave(PROGRAM);
	expect(textOf(arthur)).toBe(`${START}${PROGRAM}\n`);
});

for (const puts of ['it back', 'a newer one there'] as const)
	test(`a program saves a note as she opens it, takes the file away for a moment and puts ${puts}: what it saved stays`, async () => {
		await sharing();
		const read = new Gate();
		asRead(() => (read.reached ? undefined : read.wait()));
		// (Sync's queue hasn't been told of it.)
		basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
		const note = basia.engine.openNote(NOTE);
		await until(() => read.reached);
		const text = textOf(basia);
		basia.fs.files.delete(NOTE);
		read.letGo();
		const first = await note;
		await Bun.sleep(40);
		basia.fs.put(NOTE, puts === 'it back' ? text : `${text}${LATER}\n`);

		// (Not opened without its file, the binding tries again.)
		const live = first ?? (await basia.engine.openNote(NOTE))!;
		basia.engine.fileChanged(NOTE);
		live.close(() => textOf(basia));
		await allHave(PROGRAM, ...(puts === 'it back' ? [] : [LATER]));
	});

test('a program saves a note as its opening waits for the server, and takes the file away just as that is read in: what it saved stays', async () => {
	await sharing();
	line.hold();
	const note = basia.engine.openNote(NOTE);
	const { ctx } = basia.engine as unknown as { ctx: { held: Set<string> } };
	await until(() => ctx.held.size > 0);
	const text = `${START}${PROGRAM}\n`;
	basia.fs.put(NOTE, text);
	basia.fs.files.delete(NOTE);
	line.release();
	const first = await note;
	basia.fs.put(NOTE, text);
	const live = first ?? (await basia.engine.openNote(NOTE))!;
	basia.engine.fileChanged(NOTE);
	live.close(() => textOf(basia));
	await allHave(PROGRAM);
});

describe('her phone stands still as she opens a note that a program just saved, and goes on once he wrote in it and the program saved it again', () => {
	for (const first of ['what he wrote comes first', 'the opening goes on first'])
		test(`${first}: the note opens, with all of it`, async () => {
			await sharing();
			const read = new Gate();
			asRead(() => (read.reached ? undefined : read.wait()));
			basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
			const note = basia.engine.openNote(NOTE);
			await until(() => read.reached);
			line.hold();
			writes(arthur, withHis);
			await arthur.engine.idle();
			basia.fs.put(NOTE, `${textOf(basia)}${LATER}\n`);

			const goesOn = performance.now();
			basia.engine.nudge();
			basia.engine.fileChanged(NOTE);
			if (first === 'what he wrote comes first') {
				line.release();
				await until(() => textOf(basia).includes(HIS));
			}
			read.letGo();
			const live = (await note)!;
			expect(performance.now() - goesOn).toBeLessThan(5_000);
			for (const line of [PROGRAM, LATER]) expect(live.text.toString()).toContain(line);
			line.release();
			await until(() => live.text.toString().includes(HIS));
			live.close(() => textOf(basia));
			await allHave(HIS, PROGRAM, LATER);
		});
});

describe('she opens a note as his line is about to be written into it, just after a program saved it', () => {
	/** Who writes his line has read what the program saved, for the `nth` time, and waits; she has the note open. */
	async function writing(nth: number) {
		await sharing();
		const read = new Gate();
		const { notes } = basia.engine as unknown as { notes: { text(fileId: string): Promise<string> } };
		const fileId = basia.engine.fileIdOf(NOTE)!;
		let reads = 0;
		asRead(
			() => (reads && ++reads === nth + 1 ? read.wait() : undefined),
			async () => {
				// (With his line in her document, the first to read the file is who writes it.)
				if (reads || !(await notes.text(fileId)).includes(HIS)) return;
				reads = 1;
				basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
			}
		);
		writes(arthur, withHis);
		await until(() => read.reached);
		const live = (await basia.engine.openNote(NOTE))!;
		expect(live.text.toString()).toContain(HIS);
		return { live, read };
	}
	/** The program saves once more, and the view that shows the note takes that in. */
	async function savesLater(fileId: string): Promise<void> {
		const had = textOf(basia);
		basia.fs.put(NOTE, `${had}${LATER}\n`);
		expect(await basia.engine.takeIn(fileId, textOf(basia), had)).toBe(true);
	}

	test('the line stays', async () => {
		const { live, read } = await writing(1);
		read.letGo();
		await Bun.sleep(200);
		expect(live.text.toString()).toContain(HIS);
		live.close(() => textOf(basia));
		await allHave(HIS, PROGRAM);
	});

	test('and changes what the program wrote: that is there once, as she left it', async () => {
		const { live, read } = await writing(2);
		const at = live.text.toString().indexOf(PROGRAM);
		live.text.delete(at, 'A line'.length);
		live.text.insert(at, 'Her line');
		const inNote = live.text.toString();
		read.letGo();
		await Bun.sleep(200);
		expect(live.text.toString()).toBe(inNote);
		basia.fs.put(NOTE, inNote);
		live.close(() => inNote);
		await allHave(HIS, 'Her line by a program.');
		expect(textOf(arthur)).toBe(inNote);
	});

	test('and closes it again once the program saved once more: all stays, once', async () => {
		const { live, read } = await writing(1);
		await savesLater(live.fileId);
		live.close(() => textOf(basia));
		read.letGo();
		await allHave(HIS, PROGRAM, LATER);
	});
});

test('a program saves a note each time it is read, and nobody tells of it: with what he writes, that goes up', async () => {
	await sharing();
	let goesOn = true;
	asRead(() => {
		if (goesOn) basia.fs.put(NOTE, `${textOf(basia)}${LATER}\n`);
	});
	writes(arthur, withHis);
	await until(() => textOf(arthur).includes(LATER), 5_000);
	goesOn = false;
	basia.engine.fileChanged(NOTE);
	await allHave(HIS);
});

test('a program that saves a note each time it is read: what it saves goes up meanwhile, and so do other notes', async () => {
	await sharing();
	let saves = 0;
	let goesOn = true;
	asRead(() => {
		if (goesOn) basia.fs.put(NOTE, `${textOf(basia)}Save ${++saves}.\n`);
	});
	writes(basia, (text) => `${text}${PROGRAM}\n`);
	basia.fs.put('Other.md', 'Another note.\n');
	basia.engine.fileChanged('Other.md');
	await until(() => arthur.fs.files.has('Other.md') && textOf(arthur).includes('Save 1.'), 20_000);

	goesOn = false;
	basia.engine.fileChanged(NOTE);
	writes(arthur, withHis);
	await allHave(HIS, PROGRAM, `Save ${saves}.`);
});
