import { pdfOfNote } from '@oxidian/notes/pdf-notes';
import { LIMITS } from '@oxidian/protocol';
import { textHash, type Ctx } from './context';

/*
	──────────────────────────────
	   Sent, and not answered yet
	──────────────────────────────
	A new annotations note may have reached the vault though its answer got lost, and somebody goes on marking the PDF meanwhile. Sent
	again as it is by then, it would be a second note for the server, with other versions of the first one's marks, and without
	those deleted since. So its texts are kept until the note is here. The next commit names them, and where the server says which one it has
	(`CommitResult.had`), what came since goes in as an edit of that.

	→ KEY: named by their hash alone, never sent once more: what goes up is always the note as it is now.
	→ NOTE: only for annotations notes, which the server joins. Any other note that meets one at its path becomes a conflict copy, which has it all.
*/

/** The most that is kept of one note's texts (characters). */
const KEPT = 8_000_000;

const keyOf = (path: string) => `sent:${path}`;

/** Whether it's a note of which this is kept: none on an agent's machine, whose notes are never joined. */
const isKept = (ctx: Ctx, path: string) => !ctx.api.forAgent && pdfOfNote(path) !== null;

const textsOf = async (ctx: Ctx, path: string): Promise<string[]> => (isKept(ctx, path) && (await ctx.store.get<string[]>(keyOf(path)))) || [];

/** A new note's commit is about to go out with this text. */
export async function sending(ctx: Ctx, path: string, text: string): Promise<void> {
	if (!isKept(ctx, path)) return;
	const texts = [...(await textsOf(ctx, path)).filter((sent) => sent !== text), text];
	// (The oldest go first: without the one that arrived, both notes are kept, as with any other kind.)
	while (texts.length > LIMITS.unanswered || (texts.length > 1 && texts.reduce((sum, { length }) => sum + length, 0) > KEPT)) texts.shift();
	await ctx.store.set(keyOf(path), texts);
}

/** What a new annotations note's op says of the texts it was sent with before, when no answer came to those. */
export async function unanswered(ctx: Ctx, path: string): Promise<{ unanswered?: string[] }> {
	const texts = await textsOf(ctx, path);
	return texts.length ? { unanswered: await Promise.all(texts.map(textHash)) } : {};
}

/** The text with this hash that a new note was sent with; null when it isn't kept. */
export async function sentText(ctx: Ctx, path: string, hash: string): Promise<string | null> {
	for (const text of await textsOf(ctx, path)) if ((await textHash(text)) === hash) return text;
	return null;
}

/**
 * The note is here, and has a record: what was sent of it isn't needed any more.
 * → KEY: not before. An answer alone isn't enough: the connection may go before the note itself comes, and the next try starts from here again.
 *   Nor is a refusal, which says nothing of what was sent earlier, nor that its file is gone: a new one is what is left of it.
 */
export async function isHere(ctx: Ctx, path: string): Promise<void> {
	if (isKept(ctx, path)) await ctx.store.delete(keyOf(path));
}
