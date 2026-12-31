import { LIMITS, type FileMeta } from '@oxidian/protocol';
import { Pace } from './pace';
import { SMALL_FILE } from './transfers';

/** Most files of one portion, and how many of them may ask for themselves: once those came, it may be known that the next needn't. */
const PORTION_FILES = 200;
const PORTION_ALONE = 8;
/**
 * How often a portion is asked for at most, should the log be read again and again meanwhile: each time all that is left of it is on its way
 * once more.
 */
const PORTION_ASKED_MOST = 3;
/** A note's state travels as text, which has four letters for three bytes. */
const LETTERS_A_BYTE = 4 / 3;
/** What a note is taken to have for as long as none came, where it's only whether it is asked for together with others. */
const NOTE_BYTES = 4 * 1024;

/** What a `Bringer` asks of whoever fetches the files. */
export interface Fetching {
	/** Milliseconds. */
	now(): number;
	/** All bytes that came from the server so far. */
	received(): number;
	/** Rises when the log is read again (`Api.news`): what was brought is let go of then (`Ahead`). */
	news(): number;
	/** Resolves once every file that has begun is through. */
	idle(): Promise<void>;
	/** False once no further file is to begin. */
	goesOn(): boolean;
	/** Whether a file is here already, brought before its turn. */
	isHere(file: FileMeta): boolean;
	/** Whether anything of a file travels when its turn comes. */
	travels(file: FileMeta): boolean;
	/** Whether all of a file that travels is new to this device, as far as can be told before its turn. */
	isNew(file: FileMeta): Promise<boolean>;
	/** `NoteDocs.bringAhead`. */
	bringNotes(files: readonly FileMeta[], most: number): Promise<{ large: readonly string[]; putOff?: string }>;
	/** `Transfers.bringAhead`. */
	bringOthers(files: readonly FileMeta[]): Promise<void>;
}

/**
 * Has the files of a long run brought before their turns, many with one request, a portion at a time, and says when each may begin: never more
 * is on its way at once than the line was seen to carry in a short time (`Pace`). Each is then fetched as ever, and finds itself here. One that
 * wasn't brought asks for itself.
 * → KEY: a portion is waited for, not left to come beside the first ones of it: these would ask for themselves meanwhile, and what is on its way
 *   for them would come for nothing. It is one wait for an answer in place of some two hundred.
 * → KEY: what was brought goes before the others of its portion. Behind a few large files it would wait for minutes over a slow line: too old then,
 *   and fetched once more. Or lost, though it was here, as the device closes.
 * → KEY: a file that has more than there is room for goes in its turn all the same, with the line for itself. So where files that come one after
 *   the other get on in an opening of a device, these do, however short it is and whatever is among them.
 * → KEY: only the server knows how much a note has: its list says 0 for each. So one is taken to have what those had that came last, the first has
 *   the line for itself, and the notes of a portion are given so much room: it ends after all where the server had to stop.
 */
export class Bringer {
	private readonly pace: Pace;
	/** What a note had, of those that came last, as it travels. 0: none came yet. */
	private noteBytes = 0;
	/** How many notes came in all rounds. */
	private notesCame = 0;
	/** Notes that the server left out, as they have more than there was room for. */
	private readonly large = new Set<string>();
	/** Those that ask for themselves and aren't through yet. */
	private readonly alone = new Set<FileMeta>();
	/** What came of this round: how many notes, and the bytes of all others. */
	private came = { notes: 0, others: 0 };
	/** Where the portion ends that was asked for last, how often it was, and what the log was then. */
	private until = 0;
	private asked = 0;
	private news = -1;
	/** In the order of their turns: that of the server's list, but for what was brought. */
	private readonly files: FileMeta[];

	/**
	 * @param files - in the order of the server's list
	 * @param list - what came with that list, and in what time (`Pace`)
	 */
	constructor(
		files: readonly FileMeta[],
		private readonly by: Fetching,
		list: { bytes: number; ms: number }
	) {
		this.files = [...files];
		this.pace = new Pace(
			() => by.now(),
			() => by.received(),
			list
		);
	}

	/**
	 * To be waited for right before each turn, once for each file. @param at - how many had theirs
	 * @returns the one whose turn it is: it may begin then
	 */
	async before(at: number): Promise<FileMeta> {
		let file = this.files[at];
		if (this.by.isHere(file) || !this.by.travels(file)) return file;
		if (!this.fits(file)) await this.by.idle();
		if (this.by.goesOn() && this.isDue(at) && this.isBrought(file)) {
			await this.bring(at);
			file = this.files[at];
			if (this.by.isHere(file)) return file;
			if (!this.fits(file)) await this.by.idle();
		}
		this.alone.add(file);
		this.pace.begins(this.bytesOf(file));
		return file;
	}

	/** To be told of each once it's through. @param hasCome - whether it's here now */
	after(file: FileMeta, hasCome: boolean): void {
		if (this.alone.delete(file)) this.ended(hasCome ? [file] : []);
	}

	/**
	 * Whether a file may begin beside what is on its way. How much a note has is a guess: should all of them have far more, and nothing come of them,
	 * they are no more at least than came so far. A small one waits for the room to be brought with others: beside large ones that take up the line
	 * for a minute, each would cost a request.
	 */
	private fits(file: FileMeta): boolean {
		return this.bytesOf(file) <= (this.isBrought(file) ? this.pace.roomAhead : this.pace.room) && (file.kind !== 'note' || this.alone.size < this.notesCame);
	}

	/** How many bytes travel for a file. @param unknown - of a note, before one came. A large one may have any number of them */
	private bytesOf({ kind, fileId, size }: FileMeta, unknown = Infinity): number {
		if (kind !== 'note') return size;
		return this.large.has(fileId) ? Infinity : this.noteBytes || unknown;
	}

	/** Whether a file is asked for together with others: not a large one, nor one that would leave no room for a second. */
	private isBrought(file: FileMeta): boolean {
		return this.bytesOf(file, NOTE_BYTES) < Math.min(SMALL_FILE, this.pace.mostAhead / 2);
	}

	/** Whether there is a portion to ask for, from this file on: the next one, or what is left of the last, as the log was read since. */
	private isDue(at: number): boolean {
		return at >= this.until || (this.news !== this.by.news() && this.asked < PORTION_ASKED_MOST);
	}

	/** Asks for a portion. Never throws: what doesn't come asks for itself. */
	private async bring(at: number): Promise<void> {
		// → KEY: chosen before anything is waited for. A file that comes meanwhile makes the room another one, and with what fits in only then there
		//   might be less than nothing left for the notes.
		const room = Math.min(this.pace.roomAhead, LIMITS.aheadBytes);
		const end = this.portion(at, room);
		if (at >= this.until) [this.until, this.asked] = [end, 0];
		this.until = Math.min(this.until, end);
		this.asked++;
		this.news = this.by.news();
		const portion = this.files.slice(at, this.until);
		const small = portion.filter((file) => this.isBrought(file) && this.by.travels(file) && !this.by.isHere(file));
		const coming: FileMeta[] = [];
		for (const file of small) if (await this.by.isNew(file)) coming.push(file);
		// (One alone costs a request either way, and one more with a server that doesn't know the question.)
		if (coming.length < 2) return;
		const forNotes = Math.floor((room - coming.reduce((n, file) => n + file.size, 0)) / LETTERS_A_BYTE);
		// (Nothing begins before it is through.)
		this.pace.begins(0);
		const [{ large, putOff }] = await Promise.all([this.by.bringNotes(coming, forNotes), this.by.bringOthers(coming)]);
		for (const fileId of large) this.large.add(fileId);
		const isHere = (file: FileMeta) => this.by.isHere(file);
		const inTurn = [...portion.filter(isHere), ...portion.filter((file) => !isHere(file))];
		this.files.splice(at, inTurn.length, ...inTurn);
		if (putOff) this.until = at + inTurn.findIndex((file) => file.fileId === putOff);
		this.ended(coming.filter(isHere));
	}

	/** Up to where the files, from one on, are a portion: so many, or as many as there is room for. At least that one. */
	private portion(from: number, room: number): number {
		let end = from;
		let bytes = 0;
		let alone = 0;
		for (; end < this.files.length && end - from < PORTION_FILES; end++) {
			if (this.isBrought(this.files[end])) bytes += this.bytesOf(this.files[end], NOTE_BYTES);
			else alone++;
			if (bytes > room || alone > PORTION_ALONE) break;
		}
		return end;
	}

	/** Something that was asked for is through. @param came - what is here of it */
	private ended(came: readonly FileMeta[]): void {
		for (const { kind, size } of came) {
			if (kind === 'note') this.came.notes++;
			else this.came.others += size;
		}
		const bytes = this.pace.ended(came.length > 0);
		if (bytes === null) return;
		this.notesCame += this.came.notes;
		if (this.came.notes) this.noteBytes = Math.max(1, this.noteBytes / 2, (bytes - this.came.others) / this.came.notes);
		this.came = { notes: 0, others: 0 };
	}
}
