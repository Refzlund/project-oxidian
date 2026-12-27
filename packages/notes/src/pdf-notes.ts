import { endsInsideCodeFence, findSections, newSectionEdit, noteTextEnd, readLines, type Edit } from '@oxidian/comments/section';
import { frontmatterBlock } from '@oxidian/metadata';
import { findFencedBlocks, type FencedBlock } from './fenced';

/*
	──────────────────────────────
	   Two annotations notes of one PDF, joined
	──────────────────────────────
	A PDF's annotations live in one note beside it (`Paper.pdf.annotations.md`; its format is
	`plugin/src/features/pdf/core/companion.ts`'s). Two people who mark a PDF for the first time at once each make
	one. Here the second is put into the first: the server does it as the second one arrives.

	→ KEY: it works on the notes' lines, never on what they mean. A mark is any line of the block with an `id` and a
	  `type`, so marks a newer version makes are joined too, and nothing here changes when a kind is added.
	→ KEY: what it gives is small insertions (`edits`), in the order to make them, and nothing is ever taken out: made
	  in a Yjs document that others are drawing in, they leave everybody's lines alone.
	→ KEY: which version wins. A mark both notes have but differently stays as `into` has it: that note is the one
	  others see already, and may have been changed since. The other version is kept in the block as another version
	  of that mark (`companion.ts`), not shown. Two versions of a comment are both kept, and readers show the later edit.
	→ KEY: a mark somebody deleted never comes back. A note can't tell a deleted mark from one it never had, so the
	  caller says which were deleted (`Deleted`). Where it can't say so of all, two notes with marks in common aren't
	  joined when one of them would come in: it may have been deleted from the other.
	→ KEY: joining twice changes nothing, so an answer that got lost and a second try are safe.
	→ NOTE: the text section is generated, and the next save of either device writes it anew. Until then the joined one
	  has both notes' words, each page's in the order they came; or `into`'s alone, when a mark of `from` was left out
	  or isn't shown: whose words are whose can't be told here.
*/

/** The fence language of the annotations block. */
export const pdfNoteLanguage = 'oxidian-pdf';
/** The property naming the PDF. */
const pdfProperty = 'oxidian-pdf';
/** The generated text section with its markers; not global: the first after the block is the note's. */
export const pdfTextSection = /<!-- oxidian-pdf-text -->[\s\S]*?<!-- \/oxidian-pdf-text -->/;
const textStart = '<!-- oxidian-pdf-text -->';
const textEnd = '<!-- /oxidian-pdf-text -->';

/** An annotations note's name, a part of one cut by its size too (`Paper.pdf.annotations 51-100.md`). */
const pdfNoteName = /^(.*\.pdf)\.annotations(?: \d+-\d+)?\.md$/i;

/** The PDF an annotations note belongs to, or null when the path isn't an annotations note's. */
export function pdfOfNote(path: string): string | null {
	return pdfNoteName.exec(path)?.[1] ?? null;
}

type Json = Record<string, unknown>;

/** One line of the annotations block that isn't empty. */
interface BlockLine {
	/** Where the next line starts. */
	end: number;
	/** The line without its ending. */
	raw: string;
	/** The same value for two lines that say the same, whatever order their fields are in. */
	key: string;
	/** What it holds, when it is a JSON object. */
	value: Json | null;
	/** Its mark's id; null for the header and lines that are no mark. */
	id: string | null;
}

/** An annotations block, read line by line. */
interface Block {
	/** Where its closing fence's line starts. */
	closeFrom: number;
	header: BlockLine | null;
	/** Every other line that isn't empty. */
	lines: BlockLine[];
	/** The first line of each id: the version of a mark that is shown. */
	shown: Map<string, BlockLine>;
	/** Where a new mark goes: after the last line that is the first of its id (`companion.ts` `linesOver`). */
	markEnd: number;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A line's JSON object, or null when it isn't one (cut short, or typed in by hand): such a line is kept as it is. */
function objectIn(raw: string): Json | null {
	try {
		const value: unknown = JSON.parse(raw);
		return isObject(value) ? value : null;
	} catch (error) {
		if (error instanceof SyntaxError) return null;
		throw error;
	}
}

/** A value's JSON with every object's fields in one order. */
const canonical = (value: unknown): string =>
	JSON.stringify(value, (_key, inner: unknown) => (isObject(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner));

/** Reads a block of `text`; of one that isn't closed, all but its last line. */
function readBlock(text: string, block: FencedBlock): Block {
	const closeFrom = text.lastIndexOf('\n', block.to - 1) + 1;
	const read: Block = { closeFrom, header: null, lines: [], shown: new Map(), markEnd: block.contentFrom };
	for (let at = block.contentFrom; at < closeFrom; ) {
		const end = text.indexOf('\n', at) + 1;
		const raw = text.slice(at, end).trim();
		at = end;
		if (!raw) continue;

		const value = objectIn(raw);
		const isMark = value !== null && typeof value.id === 'string' && value.id !== '' && typeof value.type === 'string';
		const line: BlockLine = { end, raw, key: value ? canonical(value) : raw, value, id: isMark ? (value.id as string) : null };
		if (!read.header && value && 'version' in value && !('type' in value)) {
			read.header = line;
			if (read.markEnd === block.contentFrom) read.markEnd = end;
			continue;
		}
		read.lines.push(line);
		if (line.id === null || read.shown.has(line.id)) continue;
		read.shown.set(line.id, line);
		read.markEnd = end;
	}
	return read;
}

/** What is known of the marks and comments that were deleted from an annotations note. */
export interface Deleted {
	/** Their ids. */
	ids: ReadonlySet<string>;
	/** Whether these are all there ever were. */
	complete: boolean;
}

/** Nothing is known of what was deleted. */
const unknown: Deleted = { ids: new Set(), complete: false };

/** The ids of an annotations note's marks and comments. */
export function idsIn(text: string): Set<string> {
	const block = findFencedBlocks(text, pdfNoteLanguage)[0];
	return new Set([...(block?.closed ? readBlock(text, block).shown.keys() : []), ...readLines(text).map(({ id }) => id)]);
}

/**
 * How large the PDF is that an annotations note was made for (bytes), as its header says; null when it doesn't.
 * @param text - the note, or only its beginning: the header is the first line of its marks
 */
export function pdfSizeIn(text: string): number | null {
	const block = findFencedBlocks(text, pdfNoteLanguage)[0];
	const size = block ? readBlock(text, block).header?.value?.size : undefined;
	return typeof size === 'number' ? size : null;
}

/** Whether `from` has a mark or comment that `into` may have had once: they have others in common, and not all deletions are known. */
function mayBringBack(into: string, from: string, deleted: Deleted): boolean {
	if (deleted.complete) return false;
	const held = idsIn(into);
	const brought = [...idsIn(from)];
	return brought.some((id) => held.has(id)) && brought.some((id) => !held.has(id) && !deleted.ids.has(id));
}

/** The header fields that say how the pages are numbered, or which part of a note cut by size this is. */
const numbering = { pageMap: 0, remaps: [], part: null };
/** The header fields that say which version of the PDF the marks were placed on. */
const pdfVersion = ['sha256', 'size', 'pages'];

/**
 * Whether the marks of two blocks are placed on the same pages of the same PDF, so one's can stand in the other's:
 * the same numbering, and no field that names the PDF's version different where both have it.
 */
function samePages(a: Json, b: Json): boolean {
	const sameNumbering = Object.entries(numbering).every(([field, none]) => canonical(a[field] ?? none) === canonical(b[field] ?? none));
	return sameNumbering && pdfVersion.every((field) => a[field] === undefined || b[field] === undefined || canonical(a[field]) === canonical(b[field]));
}

/** The frontmatter's lines that aren't its delimiters or the property naming the PDF (nor lines continuing it), as one text. */
function ownProperties(text: string): string {
	let own = true;
	return frontmatterBlock(text)
		.split(/\r?\n/)
		.filter((line) => {
			if (!/^[ \t]/.test(line)) own = line.trim() !== '' && line.trim() !== '---' && !line.startsWith(`${pdfProperty}:`);
			return own;
		})
		.join('\n');
}

/** What the text section holds for one page: its label line, and the words under it. */
interface WordGroup {
	/** Where its label line starts. */
	from: number;
	label: string;
	/** Its words, without the blank lines around them. */
	words: string;
}

/** The pages of a text section, as `companion.ts` `companionTextSection` writes them. */
function wordGroups(text: string, from: number, to: number): WordGroup[] {
	const label = /(?<=\n\r?\n)(p\. \d+|Couldn't place)(?=\r?\n\r?\n)/g;
	const inner = text.slice(from, to);
	const found = [...inner.matchAll(label)];
	return found.map((match, n) => ({
		from: from + match.index,
		label: match[1],
		words: inner.slice(match.index + match[1].length, found[n + 1]?.index).trim()
	}));
}

/** Where a page's words go among the others: by its number, those that couldn't be placed last. */
const placeOfLabel = (label: string) => (label.startsWith('p.') ? Number(label.slice(3)) : Infinity);

/** The note being joined into, and every edit made to it so far. */
class Draft {
	readonly edits: Edit[] = [];
	/** The line ending the note uses. */
	readonly eol: string;

	constructor(public text: string) {
		this.eol = text.includes('\r\n') ? '\r\n' : '\n';
	}

	/** Puts `insert` in at an offset of the text as it is now. */
	insert(at: number, insert: string): void {
		if (!insert) return;
		this.edits.push({ from: at, to: at, insert });
		this.text = this.text.slice(0, at) + insert + this.text.slice(at);
	}

	/** Puts whole lines in where a line starts. */
	insertLines(at: number, lines: readonly string[]): void {
		this.insert(at, lines.map((line) => line + this.eol).join(''));
	}

	/** The note's annotations block. */
	block(): FencedBlock | undefined {
		return findFencedBlocks(this.text, pdfNoteLanguage)[0];
	}
}

/**
 * Puts the marks of `from`'s block into the draft's: ones it hasn't got after its last mark, other versions of ones it
 * has and lines nobody can read after everything.
 * @returns the marks of `from` that aren't shown as it has them: `deleted` from the draft, or `hidden` as the draft has other
 *   versions of them; null when the two blocks can't be joined
 */
function joinBlocks(draft: Draft, from: Block, gone: ReadonlySet<string>): { deleted: boolean; hidden: boolean } | null {
	const into = readBlock(draft.text, draft.block()!);
	const header = into.header?.value ?? {};
	if (!samePages(header, from.header?.value ?? {})) return null;

	const held = new Set([...into.lines, ...(into.header ? [into.header] : [])].map(({ key }) => key));
	const shown = new Map(into.shown);
	const marks: string[] = [];
	const unseen: string[] = [];
	for (const line of from.lines) {
		const isNew = line.id !== null && !shown.has(line.id);
		if (held.has(line.key) || (isNew && gone.has(line.id!))) continue;
		held.add(line.key);
		(isNew ? marks : unseen).push(line.raw);
		if (isNew) shown.set(line.id!, line);
	}

	// A line that is a fence on its own would end the block early (`from` was fenced with longer ones).
	if (unseen.some((raw) => /^(`{3,}|~{3,})$/.test(raw))) return null;

	const places: [number, () => void][] = [
		[into.closeFrom, () => draft.insertLines(into.closeFrom, unseen)],
		[into.markEnd, () => draft.insertLines(into.markEnd, marks)]
	];
	const missing = Object.entries(from.header?.value ?? {}).filter(([field]) => !(field in header));
	if (into.header && missing.length) {
		// (Inside the line, before its closing brace: the rest of it stays as others may be changing it.)
		const brace = draft.text.lastIndexOf('}', into.header.end);
		places.push([brace, () => draft.insert(brace, `,${JSON.stringify(Object.fromEntries(missing)).slice(1, -1)}`)]);
	} else if (from.header && !into.header) {
		const { contentFrom } = draft.block()!;
		places.push([contentFrom, () => draft.insertLines(contentFrom, [from.header!.raw])]);
	}
	// From the end up, so each place found above still holds. Two at one place: the last put in stands first.
	for (const [, put] of places.sort((a, b) => b[0] - a[0])) put();
	const others = [...from.shown].filter(([id, { key }]) => shown.get(id)?.key !== key);
	return { deleted: others.some(([id]) => !shown.has(id)), hidden: others.some(([id]) => shown.has(id)) };
}

/** Puts the words of `from`'s text section into the draft's, page by page; a page whose words it has is left alone. */
function joinWords(draft: Draft, from: string, fromBlock: FencedBlock): void {
	const section = pdfTextSection.exec(from.slice(fromBlock.to));
	if (!section) return;
	const block = draft.block()!;
	const own = pdfTextSection.exec(draft.text.slice(block.to));
	if (!own) return draft.insert(block.to, draft.eol + draft.eol + section[0]);

	const fromAt = fromBlock.to + section.index;
	const start = block.to + own.index;
	for (const { label, words } of wordGroups(from, fromAt + textStart.length, fromAt + section[0].length - textEnd.length)) {
		const end = draft.text.indexOf(textEnd, start);
		const groups = wordGroups(draft.text, start + textStart.length, end);
		const same = groups.findIndex((group) => group.label === label);
		if (same >= 0 && groups[same].words.includes(words)) continue;
		const next = same >= 0 ? groups[same + 1] : groups.find((group) => placeOfLabel(group.label) > placeOfLabel(label));
		draft.insert(next?.from ?? end, (same >= 0 ? [words, '', ''] : [label, '', words, '', '']).join(draft.eol));
	}
}

/** Puts the comment lines of `from` the draft hasn't got into its comments section, making one when it has none. */
function joinComments(draft: Draft, from: string, gone: ReadonlySet<string>): void {
	const linesOf = (text: string) => findSections(text).flatMap(({ lines }) => lines.filter(({ raw }) => raw.trim()));
	const keyOf = ({ raw, line }: ReturnType<typeof linesOf>[number]) => (line ? canonical(line) : raw.trim());
	const held = new Set(linesOf(draft.text).map(keyOf));
	const wasDeleted = ({ line }: ReturnType<typeof linesOf>[number]) => line !== null && (gone.has(line.id) || ('thread' in line && gone.has(line.thread as string)));

	const missing = linesOf(from).filter((line) => !held.has(keyOf(line)) && !wasDeleted(line));
	if (!missing.length) return;
	if (!findSections(draft.text).length) {
		const made = newSectionEdit(draft.text, []);
		draft.insert(made.from, made.insert);
	}
	draft.insertLines(findSections(draft.text)[0].closeFrom, missing.map(({ raw }) => raw.trim()));
}

/** What a person wrote in the note around its block, its text section and its comments; empty when nothing. */
function ownText(text: string, block: FencedBlock | undefined): string {
	const pieces: [number, number][] = findSections(text).map(({ from, to }) => [from, to]);
	if (block) {
		pieces.push([block.from, block.to]);
		const section = pdfTextSection.exec(text.slice(block.to));
		if (section) pieces.push([block.to + section.index, block.to + section.index + section[0].length]);
	}
	let at = frontmatterBlock(text).length;
	const own: string[] = [];
	for (const [from, to] of [...pieces.sort((a, b) => a[0] - b[0]), [text.length, text.length]]) {
		own.push(text.slice(at, from).trim());
		at = to;
	}
	return own.filter(Boolean).join('\n\n');
}

/** What `joinPdfNotes` gives. */
export interface JoinedPdfNotes {
	/** `into` with everything of `from` in it; `into` itself when it had it all. */
	text: string;
	/** What to put in to get there: each one against the text the ones before it gave. */
	edits: Edit[];
	/** Whether a mark of `from` isn't shown as `from` has it: `into` has another version of it (one that was deleted from `into` doesn't count). */
	hides: boolean;
}

/**
 * Puts one annotations note of a PDF into another of the same PDF, or of the same part of one: marks, comments and what
 * the person wrote in it. See the banner for what wins, and what never comes back.
 *
 * @param into - the note that stays
 * @param from - the note that is joined into it
 * @param deleted - what is known of the marks and comments that `into` had and somebody deleted: none is put back
 * @returns null when the two can't be one note, so both have to be kept: their marks are placed on differently numbered
 *   pages or another version of the PDF, or are other parts of it; a block isn't closed; one of `from`'s marks may
 *   have been deleted from `into`, which can't be told; or `from` holds properties
 *   or formatted text of the person's own that `into` has differently
 * @example joinPdfNotes(noteWithH1, noteWithH2)?.text // the first note with h1 and h2 in its block
 */
export function joinPdfNotes(into: string, from: string, deleted: Deleted = unknown): JoinedPdfNotes | null {
	const gone = deleted.ids;
	const draft = new Draft(into);
	const [fromBlock, ...more] = findFencedBlocks(from, pdfNoteLanguage);
	const intoBlock = draft.block();
	if (more.length || fromBlock?.closed === false || intoBlock?.closed === false || mayBringBack(into, from, deleted)) return null;
	const properties = ownProperties(from);
	if (properties && properties !== ownProperties(into)) return null;

	let hides = false;
	if (fromBlock) {
		const read = readBlock(from, fromBlock);
		if (!intoBlock) {
			// Made for comments first: an empty block with `from`'s fences, right after the frontmatter, as the plugin puts it.
			const at = frontmatterBlock(into).length;
			const fences = from.slice(fromBlock.from, fromBlock.contentFrom) + from.slice(read.closeFrom, fromBlock.to);
			const nextIsBlank = at === into.length || /^\r?\n/.test(into.slice(at));
			draft.insert(at, (at && !into.slice(0, at).endsWith('\n') ? draft.eol : '') + fences.replace(/\r?\n/g, draft.eol) + draft.eol + (nextIsBlank ? '' : draft.eol));
		}
		const left = joinBlocks(draft, read, gone);
		if (!left) return null;
		hides = left.hidden;
		if (!left.hidden && !left.deleted) joinWords(draft, from, fromBlock);
	}

	const own = ownText(from, fromBlock);
	const inLines = (text: string) => `\n${text.replace(/\r\n/g, '\n')}\n`;
	const addsOwn = own !== '' && !inLines(ownText(into, intoBlock)).includes(inLines(own));
	// Formatting is kept by where it stands in the text, so it can't move into another note.
	if (addsOwn && own.includes('<!-- oxidian-format')) return null;
	if (endsInsideCodeFence(draft.text) && (addsOwn || findSections(from).length)) return null;
	if (addsOwn) {
		const at = noteTextEnd(draft.text);
		const lineEnded = at === 0 || draft.text[at - 1] === '\n';
		draft.insert(at, (lineEnded ? '' : draft.eol) + draft.eol + own.replace(/\r?\n/g, draft.eol) + draft.eol);
	}
	joinComments(draft, from, gone);
	return { text: draft.text, edits: draft.edits, hides };
}
