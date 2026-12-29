import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { online, until, World, type TestDevice } from './harness';
import { copies } from './saved-meanwhile';

/*
	──────────────────────────────
	   A note opened as sync writes it
	──────────────────────────────
	Opening a note reads its file in at once, beside sync's queue, which may be writing the same note. Whichever of the two is slower
	has read a file that the other one then wrote and agreed on. What came from him in between is no change of hers.
*/

setDefaultTimeout(60_000);

const NOTE = 'Note.md';
const START = '# Budget\n\nRent is 100.\n\nA line between.\n\nFood is 7.\n';
const HIS = 'His line, which nobody took out.';
const MORE = 'More of his.';
const PROGRAM = 'A line by a program.';
const LATER = 'A later line by the program.';
const withHis = (text: string) => text.replace('Rent is 100.\n', `Rent is 100.\n${HIS}\n`);

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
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
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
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

const textOf = (d: TestDevice) => d.fs.text(NOTE)!;
function writes(d: TestDevice, edit: (text: string) => string): void {
	d.fs.put(NOTE, edit(textOf(d)));
	d.engine.fileChanged(NOTE);
}
const agreed = () => [...basia.store.data].find(([key]) => key.startsWith('text:'))?.[1];

/** Everybody has all of these lines, once each, and there is no copy. */
async function allHave(...lines: string[]): Promise<void> {
	await world.settle();
	for (const d of [arthur, basia]) {
		expect(lines.map((line) => [line, textOf(d).split(line).length - 1])).toEqual(lines.map((line) => [line, 1]));
		expect(copies(d)).toEqual([]);
	}
}

describe('she opens a note just as a program saved it, and his line arrives before that is read in', () => {
	/** Her opening has read what the program saved, and waits; his line and that are in her file. */
	async function opening() {
		await sharing();
		const read = new Gate();
		asRead(() => (read.reached ? undefined : read.wait()));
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

	test('it stays, also as more of his arrives before the opening is through', async () => {
		const { note, read, isOpen } = await opening();
		// What it agrees on without his line isn't recorded yet as the queue writes the note again.
		const records = new Gate();
		const set = basia.store.set.bind(basia.store);
		basia.store.set = async (key, value) => {
			if (key.startsWith('text:') && !records.reached && !(value as string).includes(HIS)) await records.wait();
			return set(key, value);
		};
		read.letGo();
		await until(() => isOpen() || records.reached);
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
});

test('she opens a note as his line is about to be written into it, just after a program saved it: the line stays', async () => {
	await sharing();
	const read = new Gate();
	const { notes } = basia.engine as unknown as { notes: { text(fileId: string): Promise<string> } };
	const fileId = basia.engine.fileIdOf(NOTE)!;
	let isSaved = false;
	asRead(
		() => (isSaved && !read.reached ? read.wait() : undefined),
		async () => {
			// (With his line in her document, the first to read the file is who writes it.)
			if (isSaved || !(await notes.text(fileId)).includes(HIS)) return;
			isSaved = true;
			basia.fs.put(NOTE, `${START}${PROGRAM}\n`);
		}
	);
	writes(arthur, withHis);
	await until(() => read.reached);
	const live = (await basia.engine.openNote(NOTE))!;
	expect(live.text.toString()).toContain(HIS);

	read.letGo();
	await Bun.sleep(200);
	expect(live.text.toString()).toContain(HIS);
	live.close(() => textOf(basia));
	await allHave(HIS, PROGRAM);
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
