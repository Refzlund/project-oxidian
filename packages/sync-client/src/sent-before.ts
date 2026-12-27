import { changesBetween, type TextChange } from '@oxidian/notes';
import { pdfOfNote } from '@oxidian/notes/pdf-notes';
import { textHash, type Ctx } from './context';

/*
	──────────────────────────────
	   Sent, and not answered yet
	──────────────────────────────
	A new annotations note may have reached the vault though its answer got lost, and somebody goes on marking the PDF meanwhile. Sent
	again as it is by then, it would be a second note for the server, with other versions of the first one's marks, and without
	those deleted since. So its texts are kept until the note is here. The next commit says that there are any, and where the server
	has one of them it says which (`CommitResult.had`): what came since goes in as an edit of that.

	→ KEY: never sent once more: what goes up is always the note as it is now.
	→ KEY: every one of them, however many: which one got there can't be told from here, and it's often the first. Of all but the first, only what
	  changed since the one before is kept, place by place: two marks rubbed out far apart aren't everything between them.
	→ KEY: each under a key of its own, written once. All of it in one, a note with many marks would be written anew at each save.
	→ NOTE: only for annotations notes, which the server joins. Any other note that meets one at its path becomes a conflict copy, which has it all.
*/

/** The most that is kept of one note's texts (characters). */
const KEPT = 8_000_000;
/** What one change counts beside its words, and one save's hash. */
const CHANGE = 100;

/** The first one that is kept. */
interface First {
	text: string;
	/** The number of the change that makes the next one of it. */
	next: number;
}

/** What makes a text of the one sent before it. */
interface Since {
	changes: TextChange[];
	/** The hash of what they make. */
	hash: string;
}

/** The text sent last. */
interface Last {
	text: string;
	/** The number its next change gets. */
	next: number;
	/** How much is kept of the note. */
	size: number;
}

const SENT = 'sent:';
const keyOf = (path: string) => SENT + path;
const changesOf = (path: string) => `${keyOf(path)}:`;

/** What was sent last, of the notes sent since this device's engine was made: else it's put together from all that is kept (`madeUp`). */
const lasts = new WeakMap<Ctx, Map<string, Last>>();

/** Whether it's a note of which this is kept: none on an agent's machine, whose notes are never joined. */
const isKept = (ctx: Ctx, path: string) => !ctx.api.forAgent && pdfOfNote(path) !== null;

const firstOf = async (ctx: Ctx, path: string): Promise<First | undefined> => (isKept(ctx, path) ? ctx.store.get<First>(keyOf(path)) : undefined);
const sinceOf = (ctx: Ctx, path: string, n: number): Promise<Since | undefined> => ctx.store.get<Since>(changesOf(path) + n);

const sizeOf = (changes: readonly TextChange[]) => changes.reduce((size, { insert }) => size + insert.length + CHANGE, CHANGE);

function changed(text: string, changes: readonly TextChange[]): string {
	let made = '';
	let from = 0;
	for (const { at, remove, insert } of changes) {
		made += text.slice(from, at) + insert;
		from = at + remove;
	}
	return made + text.slice(from);
}

/** The text sent last, or the first one with this hash, if any has it. */
async function madeUp(ctx: Ctx, path: string, { text, next }: First, hash?: string): Promise<Last> {
	let size = text.length;
	if (hash !== undefined && (await textHash(text)) === hash) return { text, next, size };
	for (let since = await sinceOf(ctx, path, next); since; since = await sinceOf(ctx, path, next)) {
		text = changed(text, since.changes);
		size += sizeOf(since.changes);
		next++;
		if (since.hash === hash) break;
	}
	return { text, next, size };
}

/** A new note's commit is about to go out with this text. */
export async function sending(ctx: Ctx, path: string, text: string): Promise<void> {
	if (!isKept(ctx, path)) return;
	const known = lasts.get(ctx) ?? new Map<string, Last>();
	lasts.set(ctx, known);
	let first = await firstOf(ctx, path);
	if (!first) {
		await forget(ctx, path);
		await ctx.store.set(keyOf(path), { text, next: 0 } satisfies First);
		known.set(path, { text, next: 0, size: text.length });
		return;
	}

	const last = known.get(path) ?? (await madeUp(ctx, path, first));
	const changes = changesBetween(last.text, text);
	known.set(path, last);
	if (!changes.length) return;
	await ctx.store.set(changesOf(path) + last.next, { changes, hash: await textHash(text) } satisfies Since);
	let size = last.size + sizeOf(changes);
	const next = last.next + 1;

	// (Over the most, the oldest go. Should the server have one of those, both notes are kept, and it's said: `noteCreated`.)
	const oldest = first.next;
	while (size > KEPT && first.next < next) {
		const since = await sinceOf(ctx, path, first.next);
		if (!since) break;
		const made = changed(first.text, since.changes);
		size += made.length - first.text.length - sizeOf(since.changes);
		first = { text: made, next: first.next + 1 };
	}
	if (first.next > oldest) await ctx.store.set(keyOf(path), first);
	for (let gone = oldest; gone < first.next; gone++) await ctx.store.delete(changesOf(path) + gone);
	known.set(path, { text, next, size });
}

/** What a new annotations note's op says when it was sent before, and no answer came. */
export async function unanswered(ctx: Ctx, path: string): Promise<{ unanswered?: true }> {
	return (await firstOf(ctx, path)) ? { unanswered: true } : {};
}

/** The text with this hash that a new note was sent with; null when it isn't kept. */
export async function sentText(ctx: Ctx, path: string, hash: string): Promise<string | null> {
	const first = await firstOf(ctx, path);
	if (!first) return null;
	const { text } = await madeUp(ctx, path, first, hash);
	return (await textHash(text)) === hash ? text : null;
}

/**
 * The note is here, and has a record: what was sent of it isn't needed any more.
 * → KEY: not before. An answer alone isn't enough: the connection may go before the note itself comes, and the next try starts from here again.
 *   Nor is a refusal, which says nothing of what was sent earlier, nor that its file is gone: a new one is what is left of it (`forgetSettled`).
 */
export async function isHere(ctx: Ctx, path: string): Promise<void> {
	if (await firstOf(ctx, path)) await forget(ctx, path);
}

/**
 * Everything the vault has was read, and every file here was looked at: what is kept of a note that has a record, or no file any more, is
 * never asked for again. One that got there would have come by now, so its first save never did, or the note moved on or was deleted.
 * → KEY: not as soon as the file is gone: with no answer yet, a new one begun in its place is what is left of it (`isHere`).
 */
export async function forgetSettled(ctx: Ctx): Promise<void> {
	const paths = new Set((await ctx.store.keys(SENT)).map((key) => key.slice(SENT.length).replace(/:\d+$/, '')));
	for (const path of paths) if (ctx.tree.get(path) || !(await ctx.fs.stat(path))) await forget(ctx, path);
}

async function forget(ctx: Ctx, path: string): Promise<void> {
	lasts.get(ctx)?.delete(path);
	// (The first one first: what is left of the rest without it counts for nothing, and goes when the next note is sent from there.)
	await ctx.store.delete(keyOf(path));
	for (const key of await ctx.store.keys(changesOf(path))) await ctx.store.delete(key);
}
