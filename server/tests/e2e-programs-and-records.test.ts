import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { joinTexts, recordOf } from '@oxidian/notes';
import { joinAgent, makeAgent, rawAs, type AgentDevice } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';
import { inItsView, written, type RecordView } from './record-view';

/**
 * A program on Arthur's computer saves the file of a drawing, a spreadsheet or a PDF's annotations, or the server writes it (an earlier version
 * brought back, say), while Basia changes the same shape, cell or mark in its own view. Both put a whole line in the place of the old one
 * (`ownRecordLinesOf`): one of the two is shown, the same one for everybody, and every line can be read.
 *
 * All other text goes letter by letter, so that two changes in one line both stay. A block of shapes or cells in an ordinary note is such text,
 * too: people edit it through the note's text editor, by letters, and only letters from everybody leave a line that can be read.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(30_000);

/** A kind of note, with a record that both change: as it is, as the program has it, as she does; and one that she changes before that. */
interface Kind {
	name: string;
	/** What the name of such a note ends in, and what its properties say. */
	ending: string;
	properties: string;
	/** What the note's block begins with. */
	block: string;
	is: string;
	program: string;
	hers: string;
	other: string;
	otherHers: string;
	/** The line of its `n`th record, with a number and a word in it. */
	record: (n: number, value: number, word: string) => string;
}
const kinds: Kind[] = [
	{
		name: 'a drawing',
		ending: '.md',
		properties: 'oxidian-drawing: true',
		block: '```oxidian-drawing\n{"version":1}',
		is: '{"id":"a","type":"rectangle","x":1,"y":0,"w":10,"h":10,"text":"box"}',
		program: '{"id":"a","type":"rectangle","x":55,"y":0,"w":10,"h":10,"text":"box"}',
		hers: '{"id":"a","type":"rectangle","x":1,"y":0,"w":10,"h":10,"text":"her words"}',
		other: '{"id":"b","type":"rectangle","x":3,"y":0,"w":10,"h":10}',
		otherHers: '{"id":"b","type":"rectangle","x":80,"y":0,"w":10,"h":10}',
		record: (n, value, word) => `{"id":"r${n}","type":"rectangle","x":${value},"y":0,"w":10,"h":10,"text":"${word}"}`
	},
	{
		name: 'a spreadsheet',
		ending: '.md',
		properties: 'oxidian-sheet: true',
		block: '```oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n{"sheet":"s1","name":"Sheet 1","order":0}',
		is: '{"sheet":"s1","cell":"B2","input":"3 pens"}',
		program: '{"sheet":"s1","cell":"B2","input":"355 pens"}',
		hers: '{"sheet":"s1","cell":"B2","input":"3 pens","bold":true}',
		other: '{"sheet":"s1","cell":"B3","input":"ink"}',
		otherHers: '{"sheet":"s1","cell":"B3","input":"blue ink"}',
		record: (n, value, word) => `{"sheet":"s1","cell":"C${n}","input":"${value} ${word}"}`
	},
	{
		name: "a PDF's annotations",
		ending: '.pdf.annotations.md',
		properties: 'oxidian-pdf: "[[Made up.pdf]]"',
		block: '```oxidian-pdf\n{"version":1,"pageMap":0,"remaps":[]}',
		is: '{"id":"a","page":1,"map":0,"type":"highlight","color":"yellow","quads":[[1,2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}',
		program: '{"id":"a","page":1,"map":0,"type":"highlight","color":"yellow","quads":[[155,2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}',
		hers: '{"id":"a","page":1,"map":0,"type":"highlight","color":"green","quads":[[1,2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}',
		other: '{"id":"b","page":3,"map":0,"type":"highlight","color":"yellow","quads":[[5,2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}',
		otherHers: '{"id":"b","page":3,"map":0,"type":"highlight","color":"blue","quads":[[5,2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}',
		record: (n, value, word) => `{"id":"r${n}","page":1,"map":0,"type":"highlight","color":"${word}","quads":[[${value},2,30,4]],"quote":{"exact":"made up","prefix":"","suffix":""}}`
	}
];

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let celina: TestDevice;
/** An agent that may change every note. */
let helper: AgentDevice;
let count = 0;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	celina = await world.join(await arthur.engine.api.invite('person'), 'Celina', "Celina's laptop", 'Celina');
	await online(celina);
	helper = await joinAgent(world, await makeAgent(arthur, 'Helper', [{ path: '', level: 'edit' }]));
	await until(() => [arthur, basia, celina].every(({ engine }) => engine.connected));
});
afterAll(() => world.stop());

/** The text of a note that is of this kind itself, with `lines` in its block. */
const noteOf = (kind: Kind, lines: string[]) => `---\n${kind.properties}\n---\n${[kind.block, ...lines].join('\n')}\n\`\`\`\n`;

/** Such a note on both devices, open in Basia's view. */
async function open(kind: Kind, lines: string[]) {
	const path = `Note ${++count}${kind.ending}`;
	arthur.fs.put(path, noteOf(kind, lines));
	await world.settle();
	return { path, ...(await inItsView(basia, path)) };
}

/** The lines of its block, below the opening one. */
const linesIn = (kind: Kind, text: string) => text.split(`${kind.block.split('\n')[0]}\n`)[1].split('\n```')[0].split('\n');

/** What the program had read, with its change of the record, saved whole. */
function save(kind: Kind, path: string, read = arthur.fs.text(path)!): string {
	const text = read.replace(kind.is, kind.program);
	arthur.fs.put(path, text);
	return text;
}

/** The note is the same for both, every line of its block can be read, and both see the record, as the same one of the two left it. */
async function expectWhole(kind: Kind, path: string, view: RecordView): Promise<void> {
	await world.settle();
	const text = view.text();
	expect(joinTexts(view.live.note.segments())).toBe(text);
	expect(arthur.fs.text(path)).toBe(text);
	expect([kind.program, kind.hers]).toContain(view.shows(kind.is)!);
	expect(linesIn(kind, text).filter((line) => !isJson(line))).toEqual([]);
}

function isJson(line: string): boolean {
	try {
		JSON.parse(line);
		return true;
	} catch {
		return false;
	}
}

/** The records that lines are of. */
const recordsOf = (lines: string[]) => new Set(lines.flatMap((line) => recordOf(line) ?? []));
/** The records in a note's block. */
const recordsIn = (kind: Kind, text: string) => recordsOf(linesIn(kind, text));

describe.each(kinds)('$name: a program and Basia change the same line of it at the same moment', (kind) => {
	test('the note is closed on his computer', async () => {
		const { path, view } = await open(kind, [kind.is, kind.other]);
		save(kind, path);
		arthur.engine.fileChanged(path);
		view.write(kind.hers);
		await expectWhole(kind, path, view);
		view.live.close();
	});

	test('it is closed there, and his computer has no connection for a while', async () => {
		const { path, view } = await open(kind, [kind.is, kind.other]);
		await offline(arthur);
		save(kind, path);
		view.write(kind.hers);
		await basia.engine.idle();
		await online(arthur);
		await until(() => arthur.engine.connected);
		await expectWhole(kind, path, view);
		view.live.close();
	});

	test('it is open there as text', async () => {
		const { path, view, note } = await open(kind, [kind.is, kind.other]);
		const his = (await arthur.engine.openNote(path))!;
		await until(() => his.answered === true);
		const before = arthur.fs.text(path)!;
		// (As the editor's binding does, once Obsidian told it of the save. Hers is made before she has his.)
		const taken = arthur.engine.takeIn(his.fileId, save(kind, path), before);
		view.write(kind.hers);
		expect(await taken).toBe(true);
		await until(() => joinTexts(his.segments()) === joinTexts(note.segments()));
		his.close();
		await expectWhole(kind, path, view);
		view.live.close();
	});

	test('the program had read the note before her last change of another line', async () => {
		const { path, view } = await open(kind, [kind.is, kind.other]);
		const read = arthur.fs.text(path)!;
		view.write(kind.otherHers);
		await world.settle(2);
		expect(arthur.fs.text(path)).toContain(kind.otherHers);
		save(kind, path, read);
		arthur.engine.fileChanged(path);
		view.write(kind.hers);
		await expectWhole(kind, path, view);
		expect(arthur.fs.text(path)).toContain(kind.otherHers);
		view.live.close();
	});

	test('it has two lines there, from an earlier such moment: the program changes the one that is shown, and she writes one for both', async () => {
		const second = kind.hers.replace(/her words|pens|green/, 'an earlier word');
		const { path, view } = await open(kind, [kind.is, second, kind.other]);
		await offline(arthur);
		save(kind, path);
		view.write(kind.hers);
		await basia.engine.idle();
		await online(arthur);
		await until(() => arthur.engine.connected);
		await expectWhole(kind, path, view);
		view.live.close();
	});
});

describe('the server writes a line of it while Basia, who has no connection for a while, changes the same one', () => {
	/** Hers is made without the server's, and comes in after it. */
	async function meanwhile(kind: Kind, path: string, view: RecordView, server: () => Promise<unknown>): Promise<void> {
		await offline(basia);
		await server();
		await until(() => arthur.fs.text(path)!.includes(kind.program));
		view.write(kind.hers);
		await online(basia);
		await until(() => basia.engine.connected);
		await expectWhole(kind, path, view);
		view.live.close();
	}

	test.each(kinds)('$name: an earlier version is brought back', async (kind) => {
		const { path, view, note } = await open(kind, [kind.program, kind.other]);
		arthur.fs.put(path, noteOf(kind, [kind.is, kind.other]));
		await world.settle();
		const [earlier] = (await arthur.engine.api.noteVersions(note.fileId)).versions;
		await meanwhile(kind, path, view, () => arthur.engine.api.restoreNote(note.fileId, earlier.n));
	});

	test.each(kinds)('$name: an agent changes it', async (kind) => {
		const { path, view } = await open(kind, [kind.is, kind.other]);
		await meanwhile(kind, path, view, () => helper.calls.tool('edit', { path, find: kind.is, replace: kind.program }));
	});

	const stroke = { id: 'a', type: 'stroke', x: 10, y: 20, w: 20, h: 5, points: [[0, 0, 0.5], [20, 5, 0.5]], size: 2 };
	/** A day with that stroke, how more is written on it on a phone, and the stroke's line. */
	async function handwriting(day: string) {
		const write = (one: object) => rawAs(world, arthur, 'POST', 'widget', { cmd: { t: 'ink', day, add: [one] } });
		const { path } = (await write(stroke)).body as { path: string };
		await world.settle();
		const is = arthur.fs.text(path)!.split('\n').find((line) => line.includes('"id":"a"'))!;
		return { path, write, is };
	}

	test('a day of handwriting: a stroke is moved on a phone', async () => {
		const { path, write, is } = await handwriting('2026-12-11');
		await write({ ...stroke, id: 'b' });
		await world.settle();
		const kind = { ...kinds[0], is, program: is.replace('"x":10', '"x":70'), hers: is.replace('"y":20', '"y":90') };
		const { view } = await inItsView(basia, path);
		await meanwhile(kind, path, view, () => write({ ...stroke, x: 70 }));
	});

	test('a day of handwriting: another stroke is written on a phone, and the one she moves had two lines: hers alone is left', async () => {
		const { path, write, is } = await handwriting('2026-12-12');
		const [hidden, hers] = [is.replace('"x":10', '"x":30'), is.replace('"y":20', '"y":90')];
		arthur.fs.put(path, arthur.fs.text(path)!.replace(is, () => `${is}\n${hidden}`));
		await world.settle();
		const { view } = await inItsView(basia, path);
		expect(view.text()).toContain(`${is}\n${hidden}\n`);
		await offline(basia);
		await write({ ...stroke, id: 'b' });
		await until(() => arthur.fs.text(path)!.includes('"id":"b"'));
		view.write(hers);
		await online(basia);
		await until(() => basia.engine.connected);
		await world.settle();
		expect(arthur.fs.text(path)).toBe(view.text());
		expect(view.text()).toContain('"id":"b"');
		expect(view.text().split('\n').filter((line) => recordOf(line) === recordOf(is))).toEqual([hers]);
		view.live.close();
	});
});

describe.each(kinds.filter(({ ending }) => ending === '.md'))('$name: what the note is changes with what the program saves', (kind) => {
	const ordinary = (text: string) => text.replace(kind.properties, 'title: made up');

	test('it was an ordinary note, open as text: her letters and the change of the program are both in the line', async () => {
		const path = `Note ${++count}.md`;
		arthur.fs.put(path, ordinary(noteOf(kind, [kind.is, kind.other])));
		await world.settle();
		const hers = (await basia.engine.openNote(path))!;
		await until(() => hers.answered === true);
		arthur.fs.put(path, noteOf(kind, [kind.program, kind.other]));
		arthur.engine.fileChanged(path);
		const text = hers.segments()[0];
		const [word] = /box|pens/.exec(kind.is)!;
		text.insert(text.toString().indexOf(word) + word.length, ', all of them');
		await world.settle();
		const both = noteOf(kind, [kind.program.replace(word, `${word}, all of them`), kind.other]);
		expect([joinTexts(hers.segments()), arthur.fs.text(path)]).toEqual([both, both]);
		hers.close();
	});

	test('it is an ordinary note from then on, and she still has it in its own view: both lines are whole', async () => {
		const { path, view } = await open(kind, [kind.is, kind.other]);
		arthur.fs.put(path, ordinary(noteOf(kind, [kind.program, kind.other])));
		arthur.engine.fileChanged(path);
		view.write(kind.hers);
		await expectWhole(kind, path, view);
		expect(view.text()).toContain('title: made up');
		view.live.close();
	});
});

describe.each(kinds)('$name: Basia, Celina and a program change it side by side', (kind) => {
	test.each([1, 2, 3, 4, 5, 6])('every line is one that somebody wrote, and no record is gone that nobody took out (%d)', async (seed) => {
		const random = randomFrom(seed);
		const wrote = new Set<string>();
		const line = (n: number, word: string) => {
			const made = kind.record(n, random(1000), word);
			wrote.add(made);
			return made;
		};
		let records = 4;
		const { path, view: hers } = await open(kind, Array.from({ length: records }, (_, n) => line(n + 1, 'first')));
		const { view: celinas } = await inItsView(celina, path);
		const takenOut = new Set<string>();
		let read = arthur.fs.text(path)!;

		for (let step = 0; step < 25; step++) {
			const who = random(4);
			// (Now and then a new record. Two of them may make the same one.)
			const n = random(8) ? 1 + random(records) : ++records;
			if (who < 2) [hers, celinas][who].write(line(n, ['green', 'blue'][who]));
			else {
				// (Now and then it works on what it had read or saved before. What came since is out with that.)
				const file = arthur.fs.text(path)!;
				if (random(4)) read = file;
				for (const one of recordsIn(kind, file)) if (!recordsIn(kind, read).has(one)) takenOut.add(one);
				const now = line(n, 'yellow');
				const shown = read.split('\n').find((one) => recordOf(one) === recordOf(now));
				if (shown && !random(6)) {
					takenOut.add(recordOf(now)!);
					read = read.replace(`${shown}\n`, '');
				} else read = shown ? read.replace(shown, () => now) : written(read, now);
				arthur.fs.put(path, read);
				arthur.engine.fileChanged(path);
			}
			const wait = random(4);
			if (wait === 0) await world.settle();
			else if (wait < 3) await Bun.sleep(random(12));
			// (What clashes with it on the disk goes to a conflict copy. More of them than a file gets in a day are fine here.)
			arthur.engine.allowConflicts();
		}
		await world.settle();
		arthur.engine.allowConflicts();
		await world.settle();

		expect([celinas.text(), arthur.fs.text(path)]).toEqual([hers.text(), hers.text()]);
		expect(linesIn(kind, hers.text()).filter((one) => !kind.block.includes(one) && !wrote.has(one))).toEqual([]);
		const copies = [...arthur.fs.files.keys()].filter((one) => one.startsWith(`${path.slice(0, -'.md'.length)} (conflict`));
		const there = new Set([path, ...copies].flatMap((one) => [...recordsIn(kind, arthur.fs.text(one)!)]));
		expect([...recordsOf([...wrote])].filter((one) => !there.has(one) && !takenOut.has(one))).toEqual([]);
		for (const view of [hers, celinas]) view.live.close();
	});
});

/** Numbers that come by chance, the same ones for the same seed: each from 0 to below what is asked for. */
function randomFrom(seed: number): (below: number) => number {
	let state = seed * 0x9e3779b1;
	return (below) => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
	};
}

describe('text that is no record: a program and Basia change one line of it, and both changes stay', () => {
	const [drawing, sheet] = kinds;
	const jsonLine = '{"id":"a","x":1,"text":"box"}';
	const notes: [string, (line: string) => string, string][] = [
		['a line of prose', (line) => `first\n${line}\nlast\n`, 'on day 1 we went for a walk'],
		['a line of prose that looks like a record', (line) => `first\n${line}\nlast\n`, jsonLine],
		['a line of a code block', (line) => `\`\`\`json\n${line}\n\`\`\`\n`, jsonLine],
		["a line below a drawing's block", (line) => `${drawing.block}\n${drawing.is}\n\`\`\`\n\n${line}\n`, jsonLine],
		["a shape in a drawing's block, in an ordinary note", (line) => `first\n\n${drawing.block}\n${line}\n\`\`\`\n\nlast\n`, jsonLine],
		["a cell in a spreadsheet's block, in an ordinary note", (line) => `first\n\n${sheet.block}\n${line}\n\`\`\`\n`, '{"sheet":"s1","cell":"B1","input":"box"}'],
		['a shape in a note that says it is no drawing', (line) => noteOf({ ...drawing, properties: 'oxidian-drawing: false' }, [line]), jsonLine],
		["a line of prose in a drawing's own note", (line) => `${noteOf(drawing, [drawing.is])}\n${line}\n`, 'on day 1 we went for a walk'],
		["a line of a code block in a drawing's own note", (line) => `${noteOf(drawing, [drawing.is])}\n\`\`\`json\n${line}\n\`\`\`\n`, jsonLine],
		["a second block in a drawing's own note", (line) => `${noteOf(drawing, [drawing.is])}\n${drawing.block}\n${line}\n\`\`\`\n`, jsonLine]
	];
	test.each(notes)('%s', async (_, note, line) => {
		const path = `Note ${++count}.md`;
		arthur.fs.put(path, note(line));
		await world.settle();
		const hers = (await basia.engine.openNote(path))!;
		await until(() => hers.answered === true);
		// (Typed in a text editor: only her letters go in.)
		const [end, tail] = line.startsWith('{') ? ['box', '"}'] : ['walk', ''];
		const text = hers.segments()[0];
		arthur.fs.put(path, note(line.replace('1', '155')));
		arthur.engine.fileChanged(path);
		text.insert(text.toString().lastIndexOf(end + tail) + end.length, ', all of us');
		await world.settle();
		const both = note(line.replace('1', '155').replace(end + tail, `${end}, all of us${tail}`));
		expect([joinTexts(hers.segments()), arthur.fs.text(path)]).toEqual([both, both]);
		hers.close();
	});
});
