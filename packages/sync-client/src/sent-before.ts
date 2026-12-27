import { changeBetween, type TextChange } from '@oxidian/notes';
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
	→ KEY: every one of them, however many: which one got there can't be told from here, and it's often the first. Of all but the last, only what
	  differs from the next is kept, which is little: a new mark takes nothing out.
	→ NOTE: only for annotations notes, which the server joins. Any other note that meets one at its path becomes a conflict copy, which has it all.
*/

/** The most that is kept of one note's texts (characters). */
const KEPT = 8_000_000;
/** What one change counts beside its words. */
const CHANGE = 100;

interface Sent {
	/** The text sent last. */
	text: string;
	/** For each one sent before it, what makes it of the one sent after it. The latest first. */
	before: TextChange[];
}

const keyOf = (path: string) => `sent:${path}`;

/** Whether it's a note of which this is kept: none on an agent's machine, whose notes are never joined. */
const isKept = (ctx: Ctx, path: string) => !ctx.api.forAgent && pdfOfNote(path) !== null;

const sentOf = async (ctx: Ctx, path: string): Promise<Sent | undefined> => (isKept(ctx, path) ? ctx.store.get<Sent>(keyOf(path)) : undefined);

/** A new note's commit is about to go out with this text. */
export async function sending(ctx: Ctx, path: string, text: string): Promise<void> {
	if (!isKept(ctx, path)) return;
	const sent = await sentOf(ctx, path);
	const change = sent && changeBetween(text, sent.text);
	let before = sent?.before ?? [];
	if (change) before = [change, ...before];
	// (Over the most, the oldest go. Should the server have one of those, both notes are kept, and it's said: `noteCreated`.)
	let size = text.length;
	const tooMany = before.findIndex(({ insert }) => (size += insert.length + CHANGE) > KEPT);
	if (tooMany >= 0) before = before.slice(0, tooMany);
	await ctx.store.set(keyOf(path), { text, before } satisfies Sent);
}

/** What a new annotations note's op says when it was sent before, and no answer came. */
export async function unanswered(ctx: Ctx, path: string): Promise<{ unanswered?: true }> {
	return (await sentOf(ctx, path)) ? { unanswered: true } : {};
}

/** The text with this hash that a new note was sent with; null when it isn't kept. */
export async function sentText(ctx: Ctx, path: string, hash: string): Promise<string | null> {
	const sent = await sentOf(ctx, path);
	if (!sent) return null;
	let { text } = sent;
	for (const { at, remove, insert } of sent.before) {
		if ((await textHash(text)) === hash) return text;
		text = text.slice(0, at) + insert + text.slice(at + remove);
	}
	return (await textHash(text)) === hash ? text : null;
}

/**
 * The note is here, and has a record: what was sent of it isn't needed any more.
 * → KEY: not before. An answer alone isn't enough: the connection may go before the note itself comes, and the next try starts from here again.
 *   Nor is a refusal, which says nothing of what was sent earlier, nor that its file is gone: a new one is what is left of it.
 */
export async function isHere(ctx: Ctx, path: string): Promise<void> {
	if (isKept(ctx, path)) await ctx.store.delete(keyOf(path));
}
