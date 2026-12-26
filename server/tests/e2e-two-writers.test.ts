import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { realClock, type LiveNote } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * Ben types in a note on his device while a program puts lines into it on Anna's: it reads the file, and a moment later writes it whole. What Ben wrote
 * came into the file in between, and isn't in what the program writes. That took nothing of his out: nobody's words may go.
 */

setDefaultTimeout(40_000);

let world: World;
let anna: TestDevice;
let ben: TestDevice;
/** How far the clock on Anna's device is ahead. */
let ahead = 0;
afterEach(() => world?.stop());

const NOTE = 'Work/plan.md';
const FIRST = '# Plan\n\nwhat it says\n\nand its last line\n';

async function begin(files: Record<string, string>): Promise<void> {
	ahead = 0;
	world = new World();
	anna = await world.setup('Anna', { clock: { ...realClock, now: () => realClock.now() + ahead } });
	await online(anna);
	ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	for (const [path, text] of Object.entries(files)) anna.fs.put(path, text);
	await world.settle();
}

/** As a program saves: a new file over the old one, or into it, which is empty for a moment then. */
type Saving = 'over it' | 'into it';
async function saves(path: string, text: string, how: Saving): Promise<void> {
	if (how === 'into it') {
		anna.fs.put(path, '');
		anna.engine.fileChanged(path);
		await Bun.sleep(15);
	}
	anna.fs.put(path, text);
	anna.engine.fileChanged(path);
}
/** Its line below the title, as many programs add one. */
const withLine = (text: string, line: string) => text.replace(/^(.*\n)/, (title) => `${title}${line}\n`);

const typed = (live: LiveNote, text: string) => {
	const end = live.segments().at(-1)!;
	end.insert(end.length, text);
};
/** Which of these are in none of a device's files with that name, or beside it. */
const missing = ({ fs }: TestDevice, path: string, words: readonly string[]) => {
	const texts = [...fs.files.keys()].filter((at) => at.startsWith(path.slice(0, path.lastIndexOf('.')))).map((at) => fs.text(at)!);
	return words.filter((word) => !texts.some((text) => text.split(/[^\w-]+/).includes(word)));
};
const settled = async () => {
	await anna.engine.idle();
	await world.settle(3);
};
const both = () => [anna, ben];

for (const how of ['over it', 'into it'] as const) describe(`a program writes its text ${how}`, () => {
	test('which it read before his words came: they stay, and its line is there', async () => {
		await begin({ [NOTE]: FIRST });
		const live = (await ben.engine.openNote(NOTE))!;
		const read = anna.fs.text(NOTE)!;
		for (const word of ['one ', 'two ', 'three ']) {
			typed(live, word);
			await until(() => anna.fs.text(NOTE)!.endsWith(word));
		}
		await saves(NOTE, withLine(read, 'its-line'), how);
		await settled();
		live.release();
		await settled();
		for (const d of both()) expect(d.fs.text(NOTE)).toBe(withLine(FIRST, 'its-line') + 'one two three ');
	});

	test('again and again, each time from a text that is a little old', async () => {
		await begin({ [NOTE]: FIRST });
		const live = (await ben.engine.openNote(NOTE))!;
		const words: string[] = [];
		for (let n = 0; n < 6; n++) {
			const read = anna.fs.text(NOTE)!;
			words.push(`his-${n}`);
			typed(live, `his-${n} `);
			await until(() => anna.fs.text(NOTE)!.includes(`his-${n} `));
			await saves(NOTE, withLine(read, `its-${n}`), how);
			words.push(`its-${n}`);
			await anna.engine.idle();
		}
		await settled();
		live.release();
		await settled();
		for (const d of both()) expect([d.name, missing(d, NOTE, words)]).toEqual([d.name, []]);
	});

	test('in many notes at once, while he goes on typing in all of them', async () => {
		const notes = Array.from({ length: 12 }, (_, i) => `Work/note ${i}.md`);
		await begin(Object.fromEntries(notes.map((path) => [path, FIRST])));
		const [his, its] = [new Map<string, string[]>(), new Map<string, string[]>()];
		const lives = await Promise.all(notes.map(async (path) => (await ben.engine.openNote(path))!));
		let on = true;
		const typing = Promise.all(
			notes.map(async (path, i) => {
				his.set(path, []);
				for (let n = 0; on; n++) {
					his.get(path)!.push(`his-${i}-${n}`);
					typed(lives[i], `his-${i}-${n}${n % 8 === 7 ? '\n' : ' '}`);
					await Bun.sleep(20 + ((n * 37 + i) % 30));
				}
			})
		);
		await Promise.all(
			notes.map(async (path, i) => {
				its.set(path, []);
				for (let n = 0; n < 15; n++) {
					const read = anna.fs.text(path)!;
					await Bun.sleep((n * 17 + i * 5) % 60);
					its.get(path)!.push(`its-${i}-${n}`);
					const lastHis = anna.fs.text(path)!.match(/his-\S+/g)?.at(-1) ?? '';
					await saves(path, withLine(read, `its-${i}-${n}`), how);
					// (Its next save is from a text it read after all of that was in: his words are put back once.)
					await until(() => [`its-${i}-${n}`, lastHis].every((word) => anna.fs.text(path)!.includes(word)));
					await Bun.sleep(30 + ((n * 23 + i * 11) % 70));
				}
			})
		);
		on = false;
		await typing;
		await settled();
		for (const live of lives) live.release();
		await settled();
		for (const d of both()) expect([d.name, notes.flatMap((path) => missing(d, path, [...his.get(path)!, ...its.get(path)!]))]).toEqual([d.name, []]);
		for (const path of notes) expect(ben.fs.text(path)).toBe(anna.fs.text(path)!);
	});
});

describe('what a program takes out on purpose is taken out', () => {
	test('of what was there before he wrote, also while he does', async () => {
		await begin({ [NOTE]: FIRST });
		const live = (await ben.engine.openNote(NOTE))!;
		typed(live, 'his words ');
		await until(() => anna.fs.text(NOTE)!.endsWith('his words '));
		await saves(NOTE, anna.fs.text(NOTE)!.replace('what it says\n', ''), 'over it');
		await settled();
		live.release();
		await settled();
		for (const d of both()) expect(d.fs.text(NOTE)).toBe(FIRST.replace('what it says\n', '') + 'his words ');
	});

	test('a part of what he wrote', async () => {
		await begin({ [NOTE]: FIRST });
		const live = (await ben.engine.openNote(NOTE))!;
		typed(live, 'some words of his that are to stay, and one ');
		await until(() => anna.fs.text(NOTE)!.endsWith('and one '));
		await saves(NOTE, anna.fs.text(NOTE)!.replace(', and one ', ''), 'over it');
		await settled();
		live.release();
		await settled();
		for (const d of both()) expect(d.fs.text(NOTE)).toBe(`${FIRST}some words of his that are to stay`);
	});

	test('all of it, once it has been there for a while', async () => {
		await begin({ [NOTE]: FIRST });
		const live = (await ben.engine.openNote(NOTE))!;
		typed(live, 'his words ');
		await until(() => anna.fs.text(NOTE)!.endsWith('his words '));
		ahead = 60_000;
		await saves(NOTE, FIRST, 'over it');
		await settled();
		live.release();
		await settled();
		for (const d of both()) expect(d.fs.text(NOTE)).toBe(FIRST);
	});

	test('the whole text, of a note nobody writes in', async () => {
		await begin({ [NOTE]: FIRST });
		await saves(NOTE, '', 'over it');
		await until(() => ben.fs.text(NOTE) === '');
		await settled();
		for (const d of both()) expect(d.fs.text(NOTE)).toBe('');
	});
});

describe('a program that has read what just came', () => {
	/** Looks at a file again and again, and writes what it makes of it, if that is something else. */
	function watches(path: string, change: (text: string) => string) {
		let [wrote, on] = [0, true];
		const ends = (async () => {
			for (; on; await Bun.sleep(40)) {
				const text = anna.fs.text(path);
				if (text === undefined || change(text) === text) continue;
				wrote++;
				await saves(path, change(text), 'over it');
			}
		})();
		return async () => {
			await until(() => wrote > 0);
			await settled();
			// (It would have gone on by now.)
			for (let was = -1; was !== wrote && wrote < 9; await Bun.sleep(400)) was = wrote;
			on = false;
			await ends;
			await settled();
			return wrote;
		};
	}
	/** Ben changes a file on his device. */
	const bens = (path: string, text: string) => {
		ben.fs.put(path, text);
		ben.engine.fileChanged(path);
	};
	const copies = () => [...anna.fs.files.keys()].filter((path) => path.includes('conflict'));

	for (const path of ['Work/list.md', 'Work/list.csv'])
		test(`and keeps ${path} sorted: his row is moved, and there once`, async () => {
			const rows = 'list\na apple\nc cherry\nd date\n';
			await begin({ [path]: rows });
			const wrote = watches(path, (text) => ['list', ...text.trimEnd().split('\n').slice(1).sort()].join('\n') + '\n');
			bens(path, `${rows}b banana\n`);
			expect(await wrote()).toBe(1);
			for (const d of both()) expect(d.fs.text(path)).toBe('list\na apple\nb banana\nc cherry\nd date\n');
			expect(copies()).toEqual([]);
		});

	for (const path of ['Work/inbox.md', 'Work/inbox.csv'])
		test(`and takes out whatever comes into ${path}: it is out at once`, async () => {
			await begin({ [path]: '# Inbox\n' });
			const wrote = watches(path, () => '# Inbox\n');
			bens(path, '# Inbox\n- call the plumber\n');
			expect(await wrote()).toBe(1);
			for (const d of both()) expect(d.fs.text(path)).toBe('# Inbox\n');
			expect(copies()).toEqual([]);
		});

	test('and empties the whole note at every change: after the second time at most it is empty', async () => {
		await begin({ [NOTE]: '' });
		const wrote = watches(NOTE, () => '');
		bens(NOTE, '- call the plumber\n');
		expect(await wrote()).toBeLessThanOrEqual(2);
		for (const d of both()) expect(d.fs.text(NOTE)).toBe('');
	});

	for (const path of [NOTE, 'Work/list.csv'])
		test(`and writes something else in its place in ${path}, some seconds later: that is there, and no copy`, async () => {
			await begin({ [path]: FIRST });
			bens(path, `${FIRST}see [[Untitled]]\n`);
			await until(() => anna.fs.text(path)!.includes('Untitled'));
			await settled();
			ahead = 2_000;
			await saves(path, `${FIRST}see [[Garden]]\n`, 'over it');
			await settled();
			for (const d of both()) expect(d.fs.text(path)).toBe(`${FIRST}see [[Garden]]\n`);
			expect(copies()).toEqual([]);
		});
});

for (const path of [NOTE, 'Work/list.csv'])
	test(`both add at the end of ${path}, the program from an old text: both are in it, with no copy`, async () => {
		await begin({ [path]: FIRST });
		ben.fs.put(path, `${FIRST}his line\n`);
		ben.engine.fileChanged(path);
		await until(() => anna.fs.text(path)!.includes('his line'));
		await saves(path, `${FIRST}its row\n`, 'over it');
		await settled();
		for (const d of both()) expect([d.name, d.fs.text(path)!.split('\n').slice(-3).sort()]).toEqual([d.name, ['', 'his line', 'its row']]);
		expect([...anna.fs.files.keys()].filter((at) => at.includes('conflict'))).toEqual([]);
	});

test('both change the same word, the program from an old text: one of them is the note, and the other lies beside it', async () => {
	await begin({ [NOTE]: FIRST });
	const live = (await ben.engine.openNote(NOTE))!;
	const read = anna.fs.text(NOTE)!;
	const text = live.segments()[0];
	text.delete(FIRST.indexOf('says'), 4);
	text.insert(FIRST.indexOf('says'), 'by-him');
	await until(() => anna.fs.text(NOTE)!.includes('by-him'));
	await saves(NOTE, read.replace('says', 'by-it'), 'over it');
	await settled();
	live.release();
	await settled();
	for (const d of both()) expect([d.name, missing(d, NOTE, ['by-him', 'by-it'])]).toEqual([d.name, []]);
	expect(anna.events.filter(({ type }) => type === 'conflict')).toHaveLength(1);
});

describe('a table, which is kept whole', () => {
	const TABLE = 'Work/list.csv';
	const ROWS = 'day;what\n1;first\n2;second\n3;third\n';

	test('a program adds a row from a text it read before his came: both are in it', async () => {
		await begin({ [TABLE]: ROWS });
		const read = anna.fs.text(TABLE)!;
		ben.fs.put(TABLE, `${ROWS}4;his-row\n`);
		ben.engine.fileChanged(TABLE);
		await until(() => anna.fs.text(TABLE)!.includes('his-row'));
		await saves(TABLE, withLine(read, '0;its-row'), 'over it');
		await settled();
		for (const d of both()) expect(d.fs.text(TABLE)).toBe(`${withLine(ROWS, '0;its-row')}4;his-row\n`);
	});

	test('just as his row is put into the file: both are in it, too', async () => {
		await begin({ [TABLE]: ROWS });
		const { fs } = anna;
		const write = fs.write.bind(fs);
		fs.write = async (...of) => {
			const at = await write(...of);
			if (at === TABLE) {
				fs.write = write;
				await saves(TABLE, withLine(ROWS, '0;its-row'), 'over it');
			}
			return at;
		};
		ben.fs.put(TABLE, `${ROWS}4;his-row\n`);
		ben.engine.fileChanged(TABLE);
		await until(() => !!ben.fs.text(TABLE)?.includes('its-row'));
		await settled();
		for (const d of both()) expect(d.fs.text(TABLE)).toBe(`${withLine(ROWS, '0;its-row')}4;his-row\n`);
	});

	test('just as his version takes the place of one that both had changed: what he wrote stays, and so does what the program adds', async () => {
		await begin({ [TABLE]: ROWS });
		const { fs } = anna;
		const write = fs.write.bind(fs);
		const its = ROWS.replace('second', 'its-second');
		fs.write = async (...of) => {
			const at = await write(...of);
			if (at === TABLE) {
				fs.write = write;
				await saves(TABLE, withLine(its, '0;its-row'), 'over it');
			}
			return at;
		};
		ben.fs.put(TABLE, `${ROWS.replace('second', 'his-second')}4;his-row\n`);
		ben.engine.fileChanged(TABLE);
		await ben.engine.idle();
		await saves(TABLE, its, 'over it');
		await until(() => !!ben.fs.text(TABLE)?.includes('its-row'));
		await settled();
		for (const d of both()) expect([d.name, d.fs.text(TABLE)]).toEqual([d.name, `${withLine(ROWS.replace('second', 'his-second'), '0;its-row')}4;his-row\n`]);
		for (const d of both()) expect([d.name, missing(d, TABLE, ['its-second'])]).toEqual([d.name, []]);
	});

	test('a program empties a file and fills it a moment later, again and again: nobody gets an empty one', async () => {
		const files = [TABLE, 'Work/picture.png'];
		await begin(Object.fromEntries(files.map((path) => [path, ROWS])));
		for (let n = 0; n < 5; n++) {
			await Promise.all(files.map((path) => saves(path, `${ROWS}${n};its-${n}\n`, 'into it')));
			await anna.engine.idle();
		}
		await settled();
		for (const path of files) {
			const { versions } = await anna.engine.api.versions(anna.engine.fileIdOf(path)!);
			expect([path, versions.map(({ size }) => size).filter((size) => !size)]).toEqual([path, []]);
			for (const d of both()) expect(d.fs.text(path)).toBe(`${ROWS}4;its-4\n`);
		}
		for (const d of both()) expect([...d.fs.files.keys()].filter((path) => path.startsWith('Work/')).sort()).toEqual([...files].sort());
	});

	test('it writes something that isn’t whole in the place of what just came: that is there, and no copy', async () => {
		const path = 'Work/board.canvas';
		const board = (...rows: string[]) => `{"nodes":[\n${rows.map((row) => `{"id":"${row}"}`).join(',\n')}\n]}\n`;
		await begin({ [path]: board('one', 'two', 'three') });
		ben.fs.put(path, board('one', 'two', 'three', 'his'));
		ben.engine.fileChanged(path);
		await until(() => anna.fs.text(path)!.includes('his'));
		await settled();
		ahead = 3_000;
		const its = board('one', 'two', 'its').replace(']}', '');
		await saves(path, its, 'over it');
		await settled();
		for (const d of both()) expect(d.fs.text(path)).toBe(its);
		expect([...anna.fs.files.keys()].filter((at) => at.includes('conflict'))).toEqual([]);
	});

	test('it takes his row out, once that has been there for a while: it is out', async () => {
		await begin({ [TABLE]: ROWS });
		ben.fs.put(TABLE, `${ROWS}4;his-row\n`);
		ben.engine.fileChanged(TABLE);
		await until(() => anna.fs.text(TABLE)!.includes('his-row'));
		ahead = 60_000;
		await saves(TABLE, ROWS, 'over it');
		await settled();
		for (const d of both()) expect(d.fs.text(TABLE)).toBe(ROWS);
	});
});
