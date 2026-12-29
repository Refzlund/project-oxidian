import type { FileFacts } from '@oxidian/protocol';
import type { OpenEntry } from './private';

export type { FileFacts };

/**
 * Why a file's facts couldn't be read.
 * - `frontmatter`: its properties couldn't be read. With `facts`, the frontmatter isn't valid YAML, or is YAML but
 *   not a mapping (a text, a list), and `facts` is the rest of the note read as Obsidian reads such a note: no
 *   properties, its tags, links and embeds; or the frontmatter holds a text Obsidian's reader throws on, and
 *   `facts` holds nothing but `hasCode`, as Obsidian keeps no metadata for such a note. Without, the frontmatter
 *   is too large to read (FM_SIZE_MAX), and nothing was read.
 * - `unknown`: a link or tag too long to read, or a canvas that isn't JSON.
 *
 * `saysPrivate`: something in the note's block says that it's Private all the same (private.ts), be the block one
 * YAML can't read, or one that never closes (`frontmatter` too then, with `facts`: without such a line, that note
 * has no block, and nothing is wrong with it).
 *
 * `offTop`: that something stands in properties that aren't quite at the note's top, where Obsidian doesn't see them
 * (first-lines.ts). `facts` is then what the note has as Obsidian reads it, properties at its top included.
 *
 * `shows`: the files the note shows all the same, but for those `facts` has as embeds (shows.ts).
 *
 * `inText`: the tags, links and embeds of its text, where Obsidian keeps none of them and `facts` neither (`noMetadata`): for sharing rules,
 * and never for a view. Without any, nothing.
 */
export type ParseError = { error: 'frontmatter' | 'unknown'; message: string; saysPrivate?: true; offTop?: true; shows?: string[]; inText?: InText; facts?: FileFacts };
/** What stands in a note's text, below its properties, of what its facts have from there. */
export type InText = Pick<FileFacts, 'tags' | 'links' | 'embeds'>;
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** Longest partial link target or tag the reader holds between pieces. */
export const LIMIT = 4096;
/**
 * Longest frontmatter read, in UTF-16 units; also the longest its properties may be, as JSON. Every edit reads the
 * note's frontmatter again when it changed, at about 2 ms a KB (V8), so this bounds a keystroke inside one; the
 * largest frontmatter in the owner's vault was 1.7 KB.
 */
export const FM_SIZE_MAX = 64 << 10;
/** Longest canvas file the reader buffers. */
export const CANVAS_MAX = 64 << 20;

/**
 * Where the inline reader is.
 * text: plain text. tag: after `#`. wiki: inside `[[`. dest: inside `](`.
 * code: inline code. math: inline `$`. mathBlock: `$$`. comment: `%%`. html: `<!--`.
 */
export type Mode = 'text' | 'tag' | 'wiki' | 'dest' | 'code' | 'math' | 'mathBlock' | 'comment' | 'html';

export interface InlineState {
	m: Mode;
	/** The previous character is whitespace or the start of a line: a `#` here may start a tag. */
	ws: boolean;
	/** The previous character was an unescaped backslash. */
	esc: boolean;
	/** Backticks counted so far: an opening run in text, a closing run in code. */
	ticks: number;
	/** Length of the backtick run that opened the current inline code. */
	codeLen: number;
	/** A `%` was read (text: may open `%%`; comment: may close it). */
	pct: boolean;
	/** Progress through `<!--` in text, or `-` read towards `-->` in html. */
	lt: number;
	/** A `!` was read: may open an embed. */
	bang: boolean;
	/** A `[` was read: 1 link, 2 embed. */
	br: number;
	/** An open `[` on this line may be link text: 1 link, 2 embed. */
	md: number;
	/**
	 * How many brackets are open in the text of an image, from its `![` on, over the lines of a paragraph: `md` alone doesn't find where a
	 * text with brackets or a line break in it ends. Present only in one.
	 */
	img?: number;
	/** The current destination is that of such an image, which isn't among the note's embeds (`Out.maybe`). Present only then. */
	missed?: true;
	/** A `]` was read. */
	rb: boolean;
	/** A `$` was read (text: may open maths; math/mathBlock: may close it). */
	dollar: boolean;
	/** Inside inline maths, the previous character is whitespace. */
	mws: boolean;
	/** The current wiki link or destination is an embed. */
	embed: boolean;
	/** The partial target or tag read so far. */
	buf: string;
	/** Wiki link: 0 reading the target, 1 past `#` or `|`. */
	part: number;
	/** The current link target is external: its text is not kept. */
	ext: boolean;
	/** Open parentheses inside a destination. */
	depth: number;
	/** This reader is the alternative reading and may not fork again. */
	noAlt: boolean;
	/** `$` is plain text for this reader. */
	noMath: boolean;
}

/**
 * The reading of the text as if the inline code or maths that is open had no closing
 * delimiter. Its facts are held until the primary reading closes (drop) or cannot (adopt).
 */
export interface AltState {
	s: InlineState;
	tags: string[];
	links: string[];
	embeds: string[];
	/** Images that aren't among those (`InlineState.img`). Present only with one. */
	maybe?: string[];
	unknown: boolean;
}

export interface LineState {
	/** The start of the line is still being read: leading whitespace and a possible fence. */
	ls: boolean;
	lead: number;
	/** Fence character seen at the start of the line, and how many. */
	fch: string;
	run: number;
	/** The line has held only whitespace so far. */
	blank: boolean;
}

export interface FenceState {
	ch: string;
	len: number;
	/** Still on the opening line, reading the info string. */
	opening: boolean;
	info: string;
	/** Closing-line scan: 0 leading space, 1 fence run, 2 trailing space, 3 not a closing line. */
	phase: number;
	run: number;
	/**
	 * It's no block of code to Obsidian: this fence closes one that began behind the mark of a list, which isn't followed here. Embeds in it
	 * are looked for all the same (in doubt), and this is where. Present only then.
	 */
	embeds?: InlineState;
}

/**
 * An open frontmatter: everything after its opening line read so far. It is read as YAML only once it closes,
 * since YAML can't be read a line at a time; FM_SIZE_MAX bounds what is held.
 */
export interface FmState {
	/** The whole lines read so far, each with its line break as `\n`. */
	text: string;
	/**
	 * The current line so far: a line starting `---` closes the frontmatter. Held apart so that test reads three
	 * characters, never the whole text (a string built a character at a time is flattened by every read of it).
	 */
	line: string;
}

/**
 * Everything the reader knows between two pieces of text. Plain data: safe to JSON.
 * → NOTE: `v` 2 holds an open frontmatter as text (FmState). A stored `v` 1 state resumes only where no frontmatter
 *   is open or about to open (reader.ts, `resumable`).
 */
export interface ParserState {
	v: 2;
	/** Nothing has been read yet: a BOM, then frontmatter, may start here. */
	start: boolean;
	/** `frontmatter`: too large to read. `unknown`: a link or tag too long to read, or a canvas too large. */
	failed: null | 'frontmatter' | 'unknown';
	/** A high surrogate waiting for its pair. */
	hi: string;
	/** The last character was `\r`: a `\n` next is part of the same line break. */
	cr: boolean;
	/** Dashes read on the first line, which may open frontmatter. */
	probe: { n: number } | null;
	fm: FmState | null;
	line: LineState;
	fence: FenceState | null;
	inl: InlineState;
	alt: AltState | null;
	/** Canvas files: the JSON read so far. */
	canvas: string | null;
	/**
	 * The frontmatter holds a text Obsidian's reader throws on (frontmatter.ts `breaksObsidianReader`): Obsidian
	 * keeps no metadata for the note, so what is read on is counted only for `hasCode`. Present only when set, so
	 * every other state is the JSON it was before it existed (a stored segment state then still matches).
	 */
	noMetadata?: true;
	/**
	 * The frontmatter is too large to read (`failed`), and hasn't closed yet: its lines are still looked at for one
	 * that says Private (private.ts `BlockLines`). `line`: the current one so far, up to ENTRY_MAX characters.
	 * `says`: one did. `embeds`: they're read for embeds alone, as the block may never close.
	 * Present only then, as `noMetadata` is.
	 */
	skim?: OpenEntry & { line: string; says?: true; embeds: InlineState };
	/** What shows files in another way than by an embed (shows.ts), while one is open or about to be. Present only then. */
	shows?: OpenShows;
	/** The note's first lines, as long as a block may stand there that isn't quite at its top (first-lines.ts). Present only then. */
	first?: FirstLines;
}

/** Where the reader is in the lines a note's text begins with (first-lines.ts). */
export interface FirstLines {
	/** The current line so far. */
	line: string;
	/** How many more of them may begin a block. */
	left: number;
	/** One of them had something on it. */
	begun?: true;
	/** They stand behind properties at the note's top. */
	isBehind?: true;
	/** The lines behind one that looks like a block's first. */
	block?: {
		/** How far that is indented. */
		indent: number;
		/** How many characters there were since. */
		length: number;
		/** Text stands above it, or a line in it is none of properties: only a closing line makes it a block. */
		isMixed?: true;
		/** It has no first line of its own: it began with the text. */
		isBare?: true;
		/** A line in it says Private. */
		says?: true;
	};
}

/** What of a note's text may still show files (shows.ts): each part present only while it's open. */
export interface OpenShows {
	mark?: OwnMark;
	block?: OwnBlock;
	/** The same block as the plugin reads it, as long as something in it may surely be shown. */
	own?: OwnLines;
	files?: FileList;
	/** The current line so far, where it's only marks that may stand before a fence. */
	lead?: string;
	/** The current line so far, where it may give a picture a name (`$name = …`, `[name]: …`). */
	naming?: string;
	/** A block of code in a quote or a list. */
	code?: QuotedCode;
}

/** A block of code whose fence stands behind the marks of a quote or a list: what is in it is text to the note. */
export interface QuotedCode {
	c: string;
	n: number;
	/** It's in a quote: it ends with that. */
	quoted?: true;
	/** Still on the fence's line. */
	opening?: true;
}

/** What may open a block of ours: a fence, or `<!--`, and its first word. */
export interface OwnMark {
	/** What it begins with: a backtick, `~` or `<`. */
	c: string;
	/** How many characters of the fence, or of `<!--`, there are. */
	n: number;
	/** A space follows it. */
	gap?: true;
	/** The word so far, in lower case. */
	word: string;
	/** What stands before it on its line, when that is only the marks of a quote or a list, or nothing. */
	lead?: string;
}

/** A block of ours as the plugin reads it (drawn.ts): what of it is surely shown. */
export interface OwnLines {
	/** What it is, as its first line says; null on that line. */
	kind: string | null;
	/** The current line so far. */
	text: string;
	/** A few characters for each thing that its lines stand for so far. */
	seen: string;
	/** What it's in: a quote, or a list. */
	under?: '>' | '-';
	/** The current line is a stroke: it isn't read. */
	skips?: true | undefined;
	/** A line of the drawing's own has been. */
	header?: true;
	/** What a section of comments shows once it's closed, each behind the characters of its message. */
	held?: string[];
}

/** An open block of ours: a line of JSON for each thing in it. All but the first three are of its current line. */
export interface OwnBlock {
	/** What closes it: `-->`, or the character of a fence, at least `least` times. */
	ends: string;
	least: number;
	/** How much of a closing line the current one has been so far; -1: it's another. */
	end: number;
	/** A space follows that. */
	gap?: true;
	/** Whether an odd number of quotes went by: braces are text then. */
	quoted: boolean;
	/** What stood between the two quotes before, when it's short: a key, if a colon follows. */
	word: string;
	/** The key that the text being read is the value of. */
	key: string;
	/** What stands between quotes, read so far, up to LIMIT; `long`: there was more. */
	value: string;
	long: boolean;
	/** A JSON escape so far, from its backslash on. */
	esc: string;
	/** The objects that are open, outermost first: what each says it is, and its link. `over`: how many more there are. */
	objects: { type: string; link: string }[];
	over?: number;
	/** Where an embed in the text is being read. */
	embed: InlineState | null;
}

/** In an Excalidraw note: whether the lines are those of its list of files, and the current one so far, up to LIMIT. */
export interface FileList {
	listed: boolean;
	line: string;
}

export const newInline = (): InlineState => ({
	m: 'text',
	ws: true,
	esc: false,
	ticks: 0,
	codeLen: 0,
	pct: false,
	lt: 0,
	bang: false,
	br: 0,
	md: 0,
	rb: false,
	dollar: false,
	mws: false,
	embed: false,
	buf: '',
	part: 0,
	ext: false,
	depth: 0,
	noAlt: false,
	noMath: false,
});

export const newLine = (): LineState => ({ ls: true, lead: 0, fch: '', run: 0, blank: true });

export const newState = (): ParserState => ({
	v: 2,
	start: true,
	failed: null,
	hi: '',
	cr: false,
	probe: null,
	fm: null,
	line: newLine(),
	fence: null,
	inl: newInline(),
	alt: null,
	canvas: null,
});

function deepFreeze<T>(o: T): T {
	if (o && typeof o === 'object') {
		for (const v of Object.values(o)) deepFreeze(v);
		Object.freeze(o);
	}
	return o;
}

/** The state before any text. */
export const START: ParserState = deepFreeze(newState());

export function isWs(c: string): boolean {
	if (c === ' ' || c === '\t' || c === '\n') return true;
	return c > '\x7f' ? /^\s$/u.test(c) : c === '\f' || c === '\v' || c === '\r';
}

const TAG_RE = /^[\p{L}\p{N}\p{M}_\-/]+$/u;

export function isTagChar(c: string): boolean {
	if (c.length === 1 && c < '\x80') {
		return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '-' || c === '/';
	}
	return TAG_RE.test(c);
}

/** A tag needs at least one character that is not a digit. */
export const validTag = (t: string): boolean => t.length > 0 && /[^0-9]/.test(t);

const SCHEME_PREFIX = /^([A-Za-z][A-Za-z0-9+.-]+):/;

function safeDecode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

/**
 * The note a link points at, or null. External schemes give null; `obsidian://` gives the
 * `file` parameter. Markdown destinations are percent-decoded and lose their `#fragment`.
 */
export function resolveTarget(raw: string, markdown: boolean): string | null {
	const m = SCHEME_PREFIX.exec(raw);
	if (m) {
		if (m[1]!.toLowerCase() !== 'obsidian') return null;
		const q = raw.indexOf('?');
		if (q < 0) return null;
		for (const pair of raw.slice(q + 1).split('&')) {
			const eq = pair.indexOf('=');
			if (eq > 0 && pair.slice(0, eq) === 'file') {
				const file = safeDecode(pair.slice(eq + 1));
				const h = file.indexOf('#');
				const t = (h >= 0 ? file.slice(0, h) : file).trim();
				return t || null;
			}
		}
		return null;
	}
	let t = raw;
	if (markdown) {
		const h = t.indexOf('#');
		if (h >= 0) t = t.slice(0, h);
		t = safeDecode(t);
	}
	t = t.trim();
	return t || null;
}

/** True when `buf` (a partial target ending before a `:`) names an external scheme. */
export function externalScheme(buf: string): boolean {
	const b = buf.replace(/^\s*<?/, '');
	return /^[A-Za-z][A-Za-z0-9+.-]+$/.test(b) && b.toLowerCase() !== 'obsidian';
}
