import { describe, expect, test } from 'bun:test';
import { LIMITS, type FileMeta } from '@oxidian/protocol';
import { AHEAD_MS, AHEAD_ROUND_MS } from './ahead';
import { Bringer, type Fetching } from './bringer';
import { KeyedPool } from './pool';

/** A file on the server, with the bytes it really has: the server's list says 0 for each note. */
type Told = FileMeta & { bytes: number };
const KB = 1000;
const note = (bytes: number): Partial<Told> => ({ kind: 'note', size: 0, bytes });
const picture = (bytes: number): Partial<Told> => ({ kind: 'blob', size: bytes, bytes });
const times = <T>(n: number, ...what: T[]) => Array.from({ length: n }, () => what).flat();
const named = (files: Partial<Told>[]) => files.map((file, i) => ({ ...file, fileId: `${i}`, path: `Work/${i}` }) as Told);

interface Way {
	bytesPerSecond: number;
	/** From a request until its answer begins to come. */
	waitMs?: number;
	/** How long the device has Obsidian open. */
	openMs?: number;
	transfers?: number;
	/** Its server gives one file with each request. */
	older?: boolean;
}
/** What travels for a file that is asked for by itself, and for each in the server's list, which is packed. */
const travels = ({ kind, bytes }: Told) => (kind === 'note' ? Math.ceil((bytes * 4) / 3) + 60 : bytes);
const LISTED = 50;

/**
 * One opening of a device, in a time that goes by only for the line: all answers on their way share what it carries. The server answers as
 * the real one does.
 */
class Opening {
	private time = 0;
	private received = 0;
	private readonly begins = new Set<{ at: number; go: () => void }>();
	private readonly under = new Set<{ left: number; done: () => void }>();
	/** Brought before their turn, and when; and in the vault here, once written. */
	private readonly brought = new Map<string, number>();
	readonly here = new Set<string>();
	/** What was asked for in turn: a file by its place, or many by theirs in brackets, those that were too large behind an exclamation mark. */
	readonly asked: string[] = [];
	/** Brought, and asked for once more all the same: too old by the time it had its turn. */
	readonly twice: string[] = [];
	/** The most bytes that were on their way at once, but for a file that had the line for itself. */
	mostAtOnce = 0;
	news = 0;
	isStopped = false;
	/** Called with each question for many, before its answer comes. */
	onQuestion = () => {};
	/** Something is at its place in the vault here already; and what doesn't travel. */
	readonly inTheWay = new Set<string>();
	readonly onDemand = new Set<string>();

	constructor(
		private readonly files: readonly Told[],
		private readonly way: Way
	) {}

	private answer(bytes: number): Promise<void> {
		const { waitMs = 100 } = this.way;
		return new Promise<void>((done) => {
			const begin = { at: this.time + waitMs, go: () => void this.under.add({ left: bytes, done }) };
			this.begins.add(begin);
		}).then(() => void (this.received += bytes));
	}

	/** As `NoteDocs.bringAhead`: answer after answer, while there is room for a whole one more and the line isn't slow. */
	private async bringNotes(files: readonly Told[], most: number) {
		const large: string[] = [];
		const began = this.time;
		let left = files.filter(({ kind }) => kind === 'note');
		for (let room = most; !this.way.older && left.length; ) {
			const { news } = this;
			this.onQuestion();
			const fits = Math.min(room, LIMITS.noteStatesBytes);
			const came: string[] = [];
			const tooLarge: string[] = [];
			let bytes = 0;
			for (const { bytes: has, fileId } of left) {
				const isLarge = has > Math.min(fits, LIMITS.noteStatesNoteMax);
				if (tooLarge.length === LIMITS.noteStatesLarge || (!isLarge && bytes + has > fits)) break;
				(isLarge ? tooLarge : came).push(fileId);
				if (!isLarge) bytes += has;
			}
			this.asked.push(`[${runs(came)}${tooLarge.length ? `!${runs(tooLarge)}` : ''}]`);
			await this.answer(Math.ceil((bytes * 4) / 3) + left.length * 25);
			large.push(...tooLarge);
			if (news !== this.news) break;
			for (const id of came) this.brought.set(id, this.time);
			left = left.slice(came.length + tooLarge.length);
			room -= bytes;
			if (left.length && (!came.length || room < LIMITS.noteStatesBytes || this.time - began > AHEAD_ROUND_MS)) return { large, putOff: left[0].fileId };
		}
		return { large };
	}

	private async bringOthers(files: readonly Told[]) {
		const some = files.filter(({ kind }) => kind !== 'note');
		if (this.way.older || !some.length) return;
		this.onQuestion();
		this.asked.push(`[${runs(some.map(({ fileId }) => fileId))}]`);
		await this.answer(some.reduce((n, { bytes }) => n + bytes, 0));
		for (const { fileId } of some) this.brought.set(fileId, this.time);
	}

	private async fetch(): Promise<void> {
		await this.answer(this.files.length * LISTED);
		const pool = new KeyedPool(this.way.transfers ?? 2, LIMITS.transferBytes);
		const bringer = new Bringer(
			this.files,
			{
				now: () => this.time,
				received: () => this.received,
				news: () => this.news,
				idle: () => pool.idle(),
				goesOn: () => !this.isStopped,
				isHere: ({ fileId }) => this.brought.has(fileId),
				travels: ({ fileId }) => !this.onDemand.has(fileId),
				isNew: async ({ fileId }) => !this.inTheWay.has(fileId),
				bringNotes: (files, most) => this.bringNotes(files as Told[], most),
				bringOthers: (files) => this.bringOthers(files as Told[])
			},
			// (In letters it's a good deal more.)
			{ bytes: this.files.length * 280, ms: this.time }
		);
		for (const at of this.files.keys()) {
			await pool.vacancy();
			const file = (await bringer.before(at)) as Told;
			if (this.isStopped) break;
			void pool.run([file.path], file.size, async () => {
				const at = this.brought.get(file.fileId);
				const isTooOld = at !== undefined && this.time - at > AHEAD_MS;
				if (isTooOld) this.twice.push(file.fileId);
				this.brought.delete(file.fileId);
				if ((at === undefined || isTooOld) && !this.onDemand.has(file.fileId)) {
					this.asked.push(file.fileId);
					await this.answer(travels(file));
				}
				this.here.add(file.fileId);
				bringer.after(file, true);
			});
		}
		await pool.idle();
	}

	/** @returns once it is closed, or all is here */
	async run(): Promise<this> {
		const { openMs = Infinity, bytesPerSecond } = this.way;
		let isThrough = false;
		void this.fetch().then(() => (isThrough = true));
		for (;;) {
			await new Promise((next) => setImmediate(next));
			if (isThrough) return this;
			const each = bytesPerSecond / 1000 / this.under.size;
			if (this.under.size > 1) this.mostAtOnce = Math.max(this.mostAtOnce, [...this.under].reduce((n, { left }) => n + left, 0));
			const next = Math.min(...[...this.begins].map(({ at }) => at), ...[...this.under].map(({ left }) => this.time + left / each));
			if (next > openMs) return this;
			for (const answer of this.under) answer.left -= (next - this.time) * each;
			this.time = next;
			for (const answer of [...this.under].filter(({ left }) => left / each < 0.001)) {
				this.under.delete(answer);
				answer.done();
			}
			for (const begin of [...this.begins].filter(({ at }) => at <= next)) {
				this.begins.delete(begin);
				begin.go();
			}
		}
	}
}

/** Places in short: "3-5,7". */
function runs(places: string[]): string {
	const of: [number, number][] = [];
	for (const at of places.map(Number)) {
		if (of.at(-1)?.[1] === at - 1) of.at(-1)![1] = at;
		else of.push([at, at]);
	}
	return of.map(([from, to]) => (from === to ? from : `${from}-${to}`)).join();
}

/** How many of the files are here after so long where one is fetched after the other, each by itself. */
function oneByOne(files: readonly Told[], { bytesPerSecond, waitMs = 100 }: Way, ms: number): number {
	let time = waitMs + (files.length * LISTED * 1000) / bytesPerSecond;
	const at = files.findIndex((file) => (time += waitMs + (travels(file) * 1000) / bytesPerSecond) > ms);
	return at === -1 ? files.length : at;
}

/** Numbers from 0 to 1 that look like chance, the same ones each time. */
function chance(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
}

/** How many stories made up by chance are told. */
const SEEDS = Number(Bun.env.SEEDS ?? 800);

/** Any line, openings of a second and a half up to half an hour, and any mix of small files with ones that take up to most of an opening. */
function anyStory(seed: number): { files: Told[]; way: Way & { openMs: number } } {
	const random = chance(seed);
	const between = (least: number, most: number) => least * (most / least) ** random();
	const one = <T>(...of: T[]) => of[Math.floor(random() * of.length)];
	// (Most of what may go wrong in seconds doesn't in minutes, and the other way round.)
	const openMs = random() < 0.5 ? between(1500, 30_000) : between(30_000, 30 * 60_000);
	const way = { bytesPerSecond: between(3 * KB, 3000 * KB), waitMs: between(40, 1200), openMs, transfers: one(1, 2, 4, 8), older: random() < 0.3 };
	const small = between(50, Math.max(5000, way.openMs / 6));
	const large = Math.min(20_000 * KB, between(small, Math.max(2 * small, ((way.openMs - way.waitMs) / 1000) * way.bytesPerSecond * 0.7)));
	const pictured = Math.min(large, small * one(1, 1, 20));
	const [ofLarge, ofNotes, inARow] = [one(0, 0.02, 0.1, 0.3, 0.6, 1), one(0, 0.5, 1), random() < 0.4];
	let isLarge = random() < 0.5;
	const files = Array.from({ length: 10 + Math.floor(random() * 150) }, () => {
		if (!inARow) isLarge = random() < ofLarge;
		else if (random() < 0.08) isLarge = !isLarge;
		const isNote = random() < ofNotes;
		return (isNote ? note : picture)(Math.ceil((isLarge ? large : isNote ? small : pictured) * (0.3 + 1.4 * random())));
	});
	return { files: named(files), way };
}

describe('files brought before their turns', () => {
	/*
		What is on its way when the device closes is lost. That is no more than comes in twice the time in which files came before it, or a file that would
		be on its way one after the other too. With an older server, how much a note has is a guess until it's here: then it's no more notes than came.
	*/
	test('on any line, each opening of up to half an hour brings what comes one after the other in a third of it, and the first file if it can: nothing in vain', async () => {
		let openings = 0;
		for (let seed = 1; seed <= SEEDS; seed++) {
			const { files, way } = anyStory(seed);
			for (let left = files, i = 0; left.length && i < 5; i++) {
				const { here, twice } = await new Opening(left, way).run();
				if (twice.length) throw new Error(`story ${seed}, opening ${i}: ${twice.length} were brought in vain. ${JSON.stringify(way)}`);
				const [inAThird, inAll] = [way.openMs / 3, way.openMs].map((ms) => oneByOne(left, way, ms));
				const least = Math.max(way.older ? Math.min(inAThird, inAll / 2) : inAThird, Math.min(1, inAll));
				if (here.size < least) throw new Error(`story ${seed}, opening ${i}: ${here.size} of ${left.length} came, not ${least}. ${JSON.stringify(way)}`);
				openings++;
				if (!here.size) break;
				left = left.filter(({ fileId }) => !here.has(fileId));
			}
		}
		expect(openings).toBeGreaterThan(2 * SEEDS);
	}, 60_000);

	const asked = async (files: Partial<Told>[], way: Way, set: (opening: Opening) => void = () => {}) => {
		const opening = new Opening(named(files), way);
		set(opening);
		return (await opening.run()).asked.join(' ');
	};
	const QUICK = { bytesPerSecond: 10_000 * KB };
	const SLOW = { bytesPerSecond: 50 * KB };
	const small = note(2 * KB);

	test('the first has the line for itself, and each portion is as large as the line was seen to carry, two hundred files at most', async () => {
		expect(await asked(times(70, small), SLOW)).toBe('0 1 [2-5] [6-20] [21-53] [54-69]');
		expect(await asked(times(1000, note(200)), QUICK)).toBe('0 [1-200] [201-400] [401-600] [601-800] [801-999]');
	});

	test('a file larger than there is room for has the line for itself, and nothing behind the first is asked for before that is here', async () => {
		expect(await asked([note(60 * KB), ...times(30, small)], { bytesPerSecond: 12 * KB })).toBe('0 1 2 3 [4-5] [6-9] [10-19] [20-30]');
		expect(await asked([...times(8, small), note(60 * KB), ...times(30, small)], SLOW)).toBe('0 1 [2-5] [6-7,9-20!8] 8 21 [22-23] [24-27] [28-36] [37-38]');
	});

	test('a portion ends where more than eight ask for themselves, and small files far between these aren’t asked for together', async () => {
		expect(await asked(times(4, ...times(5, picture(1500 * KB)), picture(2 * KB)), QUICK)).toBe('0 1 2 3 4 [5,11] 6 7 8 9 10 12 13 14 15 16 [17,23] 18 19 20 21 22');
		expect(await asked(times(2, picture(1500 * KB), picture(2 * KB), ...times(9, picture(1500 * KB))), QUICK)).toBe('0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21');
	});

	test('of a run of large notes no more are asked for together, once some were too large', async () => {
		expect(await asked([...times(20, small), ...times(12, note(60 * KB)), ...times(8, small)], SLOW)).toBe('0 1 [2-5] [6-19!20] 20 21 22 23 24 25 26 27 [28-29] [30-31] [32-34] [35-39]');
	});

	test('notes with a good deal more than those before them end their portion where there’s no room for more', async () => {
		expect(await asked([...times(30, small), ...times(40, note(20 * KB))], SLOW)).toBe('0 1 [2-5] [6-20] [21-31] [32-34] [35-37] [38-40] [41-43] [44-47] [48-52] [53-58] [59-66] [67-69]');
	});

	test('the notes of a portion have the room that its other files leave them', async () => {
		expect(await asked([picture(20 * KB), ...times(12, picture(10 * KB), note(4 * KB))], { bytesPerSecond: 100 * KB })).toBe('0 [2] [1,3,5] [4,6,8,10,12,14,16,18] [7,9,11,13,15,17,19] [20,22,24] [21,23]');
	});

	test('what was brought goes before the others of its portion, and those come in their order', async () => {
		const files = [small, small, ...times(3, small, picture(4000 * KB)), small];
		const opening = new Opening(named(files), { bytesPerSecond: 1000 * KB, transfers: 1 });
		await opening.run();
		expect([opening.asked.join(' '), [...opening.here].join()]).toEqual(['0 1 [2,4,6,8] 3 5 7', '0,1,2,4,6,8,3,5,7']);
	});

	/**
	 * One whose first file is through, on a line that is taken to carry a megabyte in a second: 200 KB may be on their way at once.
	 * @returns with what each question for many was for, its notes' room last
	 */
	async function begun(files: Told[], set: (by: Fetching, come: (bytes: number, ms: number) => void, bringer: () => Bringer) => void = () => {}, hasCome = true) {
		let [now, received] = [0, 0];
		const come = (bytes: number, ms: number) => void ((received += bytes), (now += ms));
		const questions: [string, number][] = [];
		const by: Fetching = {
			now: () => now,
			received: () => received,
			news: () => 0,
			idle: async () => {},
			goesOn: () => true,
			isHere: () => false,
			travels: () => true,
			isNew: async () => true,
			bringNotes: async (some, most) => (questions.push([runs(some.map(({ fileId }) => fileId)), most]), { large: [] }),
			bringOthers: async () => {}
		};
		const bringer: Bringer = new Bringer(files, by, { bytes: 8000 * KB, ms: 1000 });
		set(by, come, () => bringer);
		await bringer.before(0);
		come(100, 100);
		bringer.after(files[0], hasCome);
		return { bringer, questions };
	}

	test('a portion may have just as much as there is room for, and isn’t asked for twice, though nothing of it came', async () => {
		const { bringer, questions } = await begun(named([picture(100), ...times(30, picture(20 * KB))]));
		for (const at of [1, 2, 3]) await bringer.before(at);
		expect(questions).toEqual([['1-10', 0]]);
	});

	test('no portion has more than may be held here, however quick the line', async () => {
		expect(await asked(times(20, picture(900 * KB)), { bytesPerSecond: 100_000 * KB })).toBe('0 1 2 [3-9] [10-18] 19');
	});

	test('once a file came, and not before, there is room beside another: not after one that failed', async () => {
		for (const [hasCome, asked] of [[true, 1], [false, 0]] as const) {
			const { bringer, questions } = await begun(named(times(10, small)), () => {}, hasCome);
			await bringer.before(1);
			expect(questions).toHaveLength(asked);
		}
	});

	test('a note that turns out to be large as its portion is asked for waits for what is on its way', async () => {
		const files = named([...times(21, small), picture(70 * KB), note(60 * KB), ...times(8, small)]);
		const opening = await new Opening(files, SLOW).run();
		expect(opening.asked.join(' ')).toBe('0 1 [2-5] [6-20] 21 [23-28!22] 22 29 30');
		// What comes in two seconds.
		expect(opening.mostAtOnce).toBeLessThanOrEqual(100 * KB);
	});

	test('nothing goes beside the first note, whose size nobody knows', async () => {
		const opening = await new Opening(named([picture(3 * KB), note(60 * KB), ...times(9, picture(200))]), { bytesPerSecond: 12 * KB }).run();
		expect([opening.asked.join(' '), opening.mostAtOnce]).toEqual(['0 1 [2-10]', 0]);
	});

	test('the next one begins with the note that the server put off, files other than notes before it or not', async () => {
		const files = named([picture(100), ...times(4, picture(1 * KB)), ...times(10, note(2 * KB)), ...times(4, picture(1 * KB))]);
		const here = new Set<string>();
		const { bringer, questions } = await begun(files, (by) => {
			const { bringNotes } = by;
			by.isHere = ({ fileId }) => here.has(fileId);
			by.bringNotes = async (some, most) => {
				await bringNotes(some, most);
				for (let i = 0; i < 9; i++) here.add(`${i}`);
				return { large: [], putOff: '9' };
			};
		});
		for (let at = 1; at < 10; at++) await bringer.before(at);
		expect(questions.map(([places]) => places)).toEqual(['1-18', '9-18']);
	});

	test('where a whole portion turns out to be large notes, the first of them waits for what is on its way', async () => {
		// (The picture is too large to be asked for together with others, and there is room beside it.)
		const files = named([note(100), note(100), picture(150 * KB), note(100), note(100)]);
		let waited = 0;
		let news = 0;
		const { bringer, questions } = await begun(files, (by, come) => {
			const { bringNotes } = by;
			by.idle = async () => void waited++;
			by.news = () => news;
			by.bringNotes = async (some, most) => {
				await bringNotes(some, most);
				if (questions.length === 1) return { large: [] };
				come(100, 100);
				return { large: ['3', '4'] };
			};
		});
		await bringer.before(1);
		bringer.after(files[1], true);
		await bringer.before(2);
		news++;
		const before = waited;
		await bringer.before(3);
		expect([questions.map(([places]) => places), waited - before]).toEqual([['1,3-4', '3-4'], 1]);
	});

	test('one that is here already isn’t asked for with the others', async () => {
		const { bringer, questions } = await begun(named(times(10, small)), (by) => (by.isHere = ({ fileId }) => fileId === '5'));
		await bringer.before(1);
		expect(questions.map(([places]) => places)).toEqual(['1-4,6-9']);
	});

	test('a file that comes while a portion is chosen makes the room another one, but not for that portion', async () => {
		const files = named([picture(100), picture(120 * KB), ...times(2, picture(30 * KB)), ...times(5, small)]);
		const { bringer, questions } = await begun(files, (by, come, bringer) => {
			by.isNew = async (file) => {
				// The large one took five seconds: the line is a good deal slower than the list said.
				if (file === files[2]) come(120 * KB, 5000), bringer().after(files[1], true);
				return true;
			};
		});
		await bringer.before(1);
		await bringer.before(2);
		// What the large one and the two behind it leave, and as it travels.
		expect(questions).toEqual([['2-7', (20 * KB * 3) / 4]]);
	});

	test('what is left of a portion is asked for again when the log was read meanwhile, three times at most', async () => {
		expect(await asked(times(40, small), QUICK, (opening) => (opening.onQuestion = () => void (opening.asked.length === 2 && opening.news++)))).toBe('0 1 [2-5] 2 [3-5] [6-28] [29-39]');
		expect(await asked(times(20, small), QUICK, (opening) => (opening.onQuestion = () => void opening.news++))).toBe(
			'0 1 [2-5] 2 [3-5] 3 [4-5] 4 5 [6-19] 6 [7-19] 7 [8-17] 8 9 10 11 12 13 14 15 16 17 [18-19] 18 19'
		);
	});

	test('where each answer takes nine seconds to begin, notes come together all the same, also with one request at a time', async () => {
		for (const transfers of [1, 4]) expect((await asked(times(300, small), { ...QUICK, waitMs: 9000, transfers })).split(' ').length).toBeLessThan(20);
	});

	test('large files that take longer than a portion may go side by side, once those before them took their time', async () => {
		const opening = await new Opening(named(times(30, picture(1200 * KB))), { bytesPerSecond: 100 * KB, transfers: 8 }).run();
		expect(opening.mostAtOnce).toBeGreaterThan(3 * 1200 * KB);
	});

	test('small files behind large ones that take up the line for long wait, and are asked for together', async () => {
		const files = [...times(30, picture(1200 * KB)), ...times(3, small, picture(1200 * KB), small, small)];
		expect((await asked(files, { bytesPerSecond: 100 * KB, transfers: 8 })).split(' ').slice(30).join(' ')).toBe('[30,32-34,36-38,40-41] 31 35 39');
		// Also where there was still room for one of them beside the large ones.
		expect((await asked([...times(33, picture(1200 * KB)), ...times(8, picture(700 * KB))], { bytesPerSecond: 100 * KB, transfers: 8 })).split(' ').slice(33).join(' ')).toBe('[33-36] [37-40]');
	});

	test('a file that doesn’t travel isn’t asked for, nor one together with others at whose place something is', async () => {
		const some = (opening: Opening) => {
			for (const at of [2, 3, 10]) opening.onDemand.add(`${at}`);
			for (const at of [5, 6, 11]) opening.inTheWay.add(`${at}`);
		};
		expect(await asked(times(20, picture(2 * KB)), QUICK, some)).toBe('0 1 4 [7-9] 5 6 11 [12-19]');
	});

	test('one that stops while a portion is on its way begins nothing more', async () => {
		expect(await asked(times(40, small), QUICK, (opening) => (opening.onQuestion = () => (opening.isStopped = true)))).toBe('0 1 [2-5]');
	});

	test('with a server that gives one with each request, several are on their way at once, and never more notes than came', async () => {
		const older = { ...SLOW, transfers: 8, older: true, openMs: 6000 };
		const most = async (files: Partial<Told>[]) => (await new Opening(named(files), older).run()).mostAtOnce;
		// Eight, and two. Of others the list says how much each has: three.
		expect(await most(times(40, small))).toBe(8 * travels(small as Told));
		expect(await most([small, small, ...times(20, note(90 * KB))])).toBe(2 * travels(note(90 * KB) as Told));
		expect(await most(times(20, picture(30 * KB)))).toBe(3 * 30 * KB);
	});
});
