import { SyncError } from '@oxidian/protocol';

/**
 * What was fetched before its turn, many in one request, until whoever fetches one of them alone finds it here: each request by itself is
 * a quarter of a second of waiting for a few KB. Nothing may count on it. What isn't in it is fetched as ever.
 * → KEY: what is here is let go of as soon as the log was read again (`news`). A note that was edited between the two is told of there, once:
 *   taken for the newest, what is here would leave that edit out, and nothing would ever tell of it again. What changes after a thing was
 *   fetched is told of after the place in the log that this device has read up to, as for one fetched by itself a moment before it changed.
 */
export class Ahead<T> {
	private readonly held = new Map<string, { what: T; bytes: number }>();
	private bytes = 0;
	private cleared = 0;
	/** The round of all that is held. */
	private from = -1;
	/** How many questions for many at once came to nothing, without an answer in between. */
	private inVain = 0;

	/**
	 * @param most - the bytes it holds at most. For more, the oldest go
	 * @param news - a number that rises with each read of the log, and whenever this device is told that it may ask for nothing (`Api.news`)
	 */
	constructor(
		private readonly most: number,
		private readonly news: () => number
	) {}

	/** Read before something is asked for, and given to `put` with the answer: that is let go of unread if anything here was meanwhile. */
	get round(): number {
		// (Both only rise, so the sum is another one after either of them did.)
		return this.news() + this.cleared;
	}

	/**
	 * Whether many may be asked for at once: not after two questions in a row that came to nothing. Something on the way may let each thing by
	 * itself through and always cut off the answer with many, and every further question would be a wait for nothing.
	 * → KEY: until all is let go of (`clear`), which each fetch does at its end: the next one tries it anew. Never for good, as a server that is
	 *   overloaded or being updated may answer as one that doesn't know the question.
	 */
	get isWorthAsking(): boolean {
		return this.inVain < IN_VAIN_MOST;
	}

	/** Many were asked for, and there was an answer. */
	answered(): void {
		this.inVain = 0;
	}

	/** Many were asked for, in vain. Where the server doesn't know the question, or not from this device, it isn't asked a second time. */
	failed(error: unknown): void {
		this.inVain += isUnknownThere(error) ? IN_VAIN_MOST : 1;
	}

	get(key: string): T | undefined {
		this.look();
		return this.held.get(key)?.what;
	}

	/** @returns false when it isn't kept: it's from an earlier round, or too large */
	put(round: number, key: string, what: T, bytes: number): boolean {
		this.look();
		if (round !== this.from || bytes > this.most) return false;
		this.drop(key);
		for (const oldest of this.held.keys()) {
			if (this.bytes + bytes <= this.most) break;
			this.drop(oldest);
		}
		this.held.set(key, { what, bytes });
		this.bytes += bytes;
		return true;
	}

	drop(key: string): void {
		this.bytes -= this.held.get(key)?.bytes ?? 0;
		this.held.delete(key);
	}

	/** Lets go of everything, also of what is still on its way. From here on many may be asked for again (`isWorthAsking`). */
	clear(): void {
		this.cleared++;
		this.inVain = 0;
		this.held.clear();
		this.bytes = 0;
	}

	/** Lets go of all that is from an earlier round. */
	private look(): void {
		if (this.from === this.round) return;
		this.from = this.round;
		this.held.clear();
		this.bytes = 0;
	}
}

/**
 * How long a note or a file may be here before its turn (`NoteDocs.bringAhead`, `Transfers.bringAhead`). Nothing goes wrong with an older
 * one, but one that was closed to this person since would be written to their disk all the later, until the log says so.
 */
export const AHEAD_MS = 60_000;
/**
 * How long all that is brought at once may take, by what was seen of the line. The first of it waits for the last, and then for its
 * place on the disk: over a line that is four times as slow all at once, it is just not too old by then.
 */
export const AHEAD_ROUND_MS = AHEAD_MS / 4;

/** After how many questions in a row that came to nothing no more are asked. */
const IN_VAIN_MOST = 2;

/** Whether a server refused a question as one it doesn't know, or not from this device. */
const isUnknownThere = (error: unknown): boolean => error instanceof SyncError && (error.code === 'not-found' || error.code === 'bad-request' || error.code === 'forbidden');
