import { LIMITS } from '@oxidian/protocol';
import type { Ctx } from './context';

/** What a file held as another program put it over one that was there. (Its text, where it's a note or a view knew it.) */
export interface Put {
	hash: string;
	size: number;
	text?: string;
	/** The time that the file had then, by the disk. */
	putAt?: number;
}

/** What goes along with a new file (`MayBe.of`). */
type Word = Awaited<ReturnType<Ctx['mayBe']['of']>>;

/**
 * Files that another program put over one that was there (`putOver`), by path, until they went up: she may write in one before that, and then it's known by
 * what it held.
 * → KEY: that goes with the file, and not with its place: it has another name as soon as that is told, and one that is found missing is known no more.
 * → KEY: only what is in the file still goes up. Deleted and made anew by a program, or put over once more, it may be another one by now: that one has nothing
 *   of the first, not in its history either. But whoever may not get the first one waits for it as well, for it may be the same all the same.
 */
export class AsPut {
	private readonly files = new Map<string, Put>();
	/** The last name that sync itself gave one, if nothing was told of since (`moved`). */
	private bySync: string | null = null;

	set(path: string, put: Put): void {
		this.files.set(path, put);
	}

	/** Nothing is there any more, or it went up. */
	forget(path: string): void {
		this.files.delete(path);
	}

	/** It was no other file after all, wherever it is by now. */
	takeBack(put: Put): void {
		for (const [path, other] of this.files) if (other === put) this.files.delete(path);
	}

	/**
	 * A file has another name, or a folder (both ending in `/`). What was known of one that had this name before says nothing of it.
	 * @param bySync - sync gave it that name itself. Obsidian tells of that as well, before this or after it
	 */
	moved(from: string, to: string, bySync = false): void {
		const [isFolder, move] = [from.endsWith('/'), `${from}\n${to}`];
		const moving = [...this.files].filter(([path]) => (isFolder ? path.startsWith(from) : path === from));
		if (!moving.length && !isFolder && !bySync && this.bySync !== move) this.files.delete(to);
		this.bySync = bySync ? move : null;
		for (const [path] of moving) this.files.delete(path);
		for (const [path, put] of moving) this.files.set(to + path.slice(from.length), put);
	}

	/**
	 * @description What a new note goes up with first: what it held as it was put there, as long as that is in it still. By that the server knows which file it
	 *   is, and what came since is an edit of it. (One that is empty is about to be filled again: what is in nothing waits for nobody.)
	 */
	firstOf(ctx: Pick<Ctx, 'mayBe'>, path: string, text: string): string {
		const put = this.files.get(path)?.text;
		return put !== undefined && (!text || ctx.mayBe.isStillIn(path, put, text)) ? put : text;
	}

	/** What is said of a new file, by what it goes up with and by what was put there. */
	async wordOf(ctx: Pick<Ctx, 'mayBe'>, path: string, is: { hash: string; size: number } | { text: string }): Promise<Word> {
		const put = this.files.get(path);
		if (!put) return ctx.mayBe.of(path, is);
		const { hash, size, text, putAt } = put;
		if ('text' in is ? is.text === text : is.hash === hash) return ctx.mayBe.of(path, { ...is, putAt });
		const own = await ctx.mayBe.of(path, is);
		const first = await ctx.mayBe.of(path, text === undefined ? { hash, size, putAt } : { text, putAt });
		const both = (key: 'mayBe' | 'alike' | 'stays' | 'copyOf') => [...new Set([...(own[key] ?? []), ...(first[key] ?? [])])];
		const word: Word = { mayBe: both('mayBe').slice(0, LIMITS.mayBeMost) };
		if (own.mayBeMore || first.mayBeMore || both('mayBe').length > LIMITS.mayBeMost) word.mayBeMore = true;
		for (const key of ['alike', 'stays', 'copyOf'] as const) if (both(key).length) word[key] = both(key).slice(0, LIMITS.mayBeMost);
		return word;
	}
}
