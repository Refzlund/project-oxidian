import { AHEAD_ROUND_MS } from './ahead';

/**
 * How long all that is on its way at once may take: so many times the time spent well before it, and at most two seconds, or that part of it: where
 * each answer takes a second to begin, two seconds are one answer.
 */
const ROUND_TIMES = 2;
const ROUND_MS = 2000;
const ROUND_PART = 1 / 4;
/**
 * What is brought before its turn never takes longer than `AHEAD_ROUND_MS`, as the line was seen: the first of it would be too old once the last
 * is through, and be fetched again by itself. But where a single answer takes longer than half of that to begin, nothing would ever be brought:
 * so many times the quickest round are fine too, up to so many times that limit. That is still half of what a note may wait here.
 */
const ANSWERS = 3;
const AHEAD_ROUNDS = 2;
/** The server's list travels packed: to about so small a part of its letters. */
const LIST_PACKED = 1 / 8;

/**
 * How much may be on its way at once in a long fetch (`Bringer`), by what was seen of the line in it. What is on its way at once, one request
 * or several, is a round: once it takes up all the room, the next begins when all of it is through.
 * → KEY: a phone often has Obsidian open for seconds. What is on its way when it closes is lost, and the next start asks for the same again: a
 *   round that takes longer than an opening would never come. So a round is only worth what came before it in the same fetch. The first file has
 *   the line for itself, and whatever follows may take twice the time in which files came so far: whenever the device closes, about a third of
 *   the time it had is kept, or more.
 */
export class Pace {
	/** Bytes a millisecond, as seen last. */
	private speed: number;
	/** The time of all rounds in which something came. */
	private well = 0;
	/** That of the quickest of them: about what a single answer takes. */
	private quickest = Infinity;
	/** Of this round: how much is still on its way, the bytes asked for, when it began, what had come by then, and whether something of it did. */
	private under = 0;
	private takes = 0;
	private since = 0;
	private before = 0;
	private hasCome = false;

	/**
	 * @param now - milliseconds
	 * @param received - all bytes that came from the server so far
	 * @param list - how much came with the server's list right before, in letters, and in what time. It says how quick the line is, no more: none of
	 *   its time was spent well, as the next start asks for it again
	 */
	constructor(
		private readonly now: () => number,
		private readonly received: () => number,
		private readonly list: { bytes: number; ms: number }
	) {
		this.speed = (list.bytes * LIST_PACKED) / list.ms;
	}

	/** How many bytes a file may have that asks for itself beside what is on its way. None before a file came. */
	get room(): number {
		return Math.floor(this.speed * this.time) - this.takes;
	}

	/** The same for what is brought before its turn, or small enough for that. */
	get roomAhead(): number {
		return this.mostAhead - this.takes;
	}

	/** What may be brought at once with nothing else on its way. */
	get mostAhead(): number {
		const most = Math.min(AHEAD_ROUNDS * AHEAD_ROUND_MS, Math.max(AHEAD_ROUND_MS, ANSWERS * this.quickest));
		return Math.floor(this.speed * Math.min(this.time, most));
	}

	/** Something is asked for. @param bytes - as far as is known: `Infinity` leaves no room beside it */
	begins(bytes: number): void {
		if (!this.under++) {
			this.since = this.now();
			this.before = this.received();
			this.hasCome = false;
		}
		this.takes += bytes;
	}

	/**
	 * Something is through.
	 * @param hasCome - false says nothing about the line: it failed
	 * @returns the bytes of the whole round, when that was the last of it
	 */
	ended(hasCome: boolean): number | null {
		this.hasCome ||= hasCome;
		if (--this.under) return null;
		this.takes = 0;
		const bytes = this.received() - this.before;
		// (What was here already, as it turned out, says nothing either.)
		if (!this.hasCome || !bytes) return bytes;
		const ms = Math.max(1, this.now() - this.since);
		// (A small round is mostly the wait for its answer, and says nothing against what a larger one had shown. One that took too long does: the
		// first beside the list, which was such a wait too.)
		if (bytes / ms > this.speed || ms > (this.time || 2 * this.list.ms)) this.speed = bytes / ms;
		this.well += ms;
		this.quickest = Math.min(this.quickest, ms);
		return bytes;
	}

	/** How long a round may take. */
	private get time(): number {
		return Math.min(ROUND_TIMES * this.well, Math.max(ROUND_MS, ROUND_PART * this.well));
	}
}
