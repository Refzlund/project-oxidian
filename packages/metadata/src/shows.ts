import { step, type Out } from './inline';
import { LIMIT, newInline, resolveTarget, type FileList, type InlineState, type OwnBlock, type OwnMark, type ParserState } from './state';

/*
	──────────────────────────────
	  Files shown in another way
	──────────────────────────────
	A note shows files by its embeds, and Oxidian shows some that are no embed to Obsidian: a picture in the
	properties, and what stands in a drawing, a sheet, the notes beside a PDF or a comment. Those are `shows`, apart
	from `embeds`, which stay what Obsidian says they are (`file.embeds` in a base). What a note only links to isn't shown.

	- Properties: a picture, by a link, a Markdown image or its path (`picturesOf`), and any embed written out.
	- Our blocks (any ```oxidian-… fence) and `<!-- oxidian-comments` sections hold JSON, a line for each thing. In
	  them: `src` (an image's path, or what an embed has between `[[` and `]]`); `link` (a region of a PDF), but not
	  a quote's, which names where its words are from; an embed in any text; and a picture that is a value of its own.
	- An Excalidraw note: the files in its list "Embedded Files".
	- Of a note that can't be read: every embed the reader comes by all the same.

	→ KEY: a line that isn't whole JSON and a block that never closes are read as the others, by what stands between
	  quotes, however those pair up. A file that may only be named (by an element of a kind not known here, in a block
	  within a code block, in properties that can't be read) is in the list all the same, but in doubt (`IN_DOUBT`):
	  that keeps it as closed as the note is, and opens nothing.
	→ KEY: text goes by a character at a time and may be cut anywhere, so only what is held in the parser state is
	  known of what came before: a value up to LIMIT, and how deep in a line's objects it stands. Where a file can't be
	  told, the list says so (`SHOWS_ANY`).
	→ NOTE: which files a note's blocks may name is the plugin's to say (drawings, sheets, pdf, comments): a new way to
	  name one needs a look here.
*/

/** Stands in `shows` for files that the note may show and that couldn't be told. (No file has that name on every device.) */
export const SHOWS_ANY = '*';
/** Ends a name in `shows` that the note may only name. (No path ends so, and as a link it's the file's all the same.) */
export const IN_DOUBT = '|?';
/** Most characters of the names in one list; with more, it says SHOWS_ANY too. */
const SHOWS_MAX = 256 << 10;

/** Takes the files that are found. */
type Found = Pick<Shows, 'add'>;

/** The files a note shows in another way than by an embed, as they're found. */
export class Shows {
	/** Whether each surely is shown. */
	private readonly names = new Map<string, boolean>();
	private size = 0;
	private any = false;
	/** Takes those that the note may only name. */
	readonly inDoubt: Found = { add: (name) => this.put(name, false) };

	/** @param name - a path, or what stands in a link to it; SHOWS_ANY where that can't be told */
	add(name: string): void {
		this.put(name, true);
	}

	private put(name: string, surely: boolean): void {
		const known = this.names.get(name);
		if (!name || known || known === surely) return;
		if (name === SHOWS_ANY || this.size + name.length > SHOWS_MAX) {
			this.any = true;
			return;
		}
		this.names.set(name, surely);
		if (known === undefined) this.size += name.length;
	}

	/** The list, without those `embeds` has; undefined when it's empty. */
	list(embeds: ReadonlySet<string> = new Set()): string[] | undefined {
		const list = [...this.names].flatMap(([name, surely]) => (embeds.has(name) ? [] : surely ? [name] : [name + IN_DOUBT]));
		if (this.any) list.push(SHOWS_ANY);
		return list.length ? list : undefined;
	}
}

/** Whether a name in such a list is of a file that the note may only name. */
export const isInDoubt = (name: string): boolean => name.endsWith(IN_DOUBT);
/** A name in such a list, without the mark that says so. */
export const withoutDoubt = (name: string): string => (isInDoubt(name) ? name.slice(0, -IN_DOUBT.length) : name);

/** The lists of a note's pieces as one, without what it embeds; undefined when that's empty. */
export function joinShows(lists: readonly (readonly string[])[], embeds: ReadonlySet<string>): string[] | undefined {
	const all = new Shows();
	for (const list of lists) {
		for (const name of list) (isInDoubt(name) ? all.inDoubt : all).add(withoutDoubt(name));
	}
	return all.list(embeds);
}

/** What means something around an embed, as code or a comment does. */
const AROUND = new Set('\\`%$<#');

/** Reads one character for embeds alone, whatever stands around them: here, nothing hides one. */
export function embedStep(s: InlineState, c: string, o: Out): void {
	step(s, s.m === 'text' && AROUND.has(c) ? 'x' : c, o);
}

/** Where `embedStep` sends what it finds: only embeds. `s`: the state it reads with. */
export function embedsTo(shows: Found, s: InlineState): Out {
	const nothing = () => {};
	return { tag: nothing, link: nothing, embed: (t) => shows.add(t), overflow: () => s.embed && shows.add(SHOWS_ANY), fork: nothing, close: nothing, adopt: nothing };
}

/** The embeds in a text. */
function embedsIn(text: string, shows: Found): void {
	if (!text.includes('![')) return;
	const s = newInline();
	const out = embedsTo(shows, s);
	for (const c of text) embedStep(s, c, out);
}

/** A picture's file, by its ending. */
const PICTURE = /\.(?:png|apng|jpe?g|jfif|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?)$/i;

function decoded(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch (e) {
		// RECOVER: a name with a % of its own.
		if (e instanceof URIError) return path;
		throw e;
	}
}

/** A path as written, or what stands between `[[` and `]]`: without its `#heading` and `|alias`, but whole too where a picture's name may have such a mark. */
function addPath(text: string, shows: Found): void {
	const whole = resolveTarget(text, false);
	if (whole === null) return;
	if (PICTURE.test(whole)) shows.add(whole);
	shows.add(withoutAlias(whole));
}

/** What a link names, without its `#heading` and `|alias` (written `\|` in a table). */
const withoutAlias = (link: string): string => link.split(/[#|]/, 1)[0]!.replace(/\\$/, '').trim();

/** The picture that a whole text stands for, as a picture property reads it (the plugin's image-properties/parse.ts): its path, a link to it, or a Markdown image. */
function addPicture(text: string, shows: Found): void {
	const value = text.trim();
	const pictures: Found = {
		add: (name) => {
			if (PICTURE.test(name)) for (const spelled of [name, decoded(name)]) shows.add(spelled);
		},
	};
	if (value.startsWith('[')) embedsIn(`!${value}`, pictures);
	if (PICTURE.test(value) && !value.includes('\n')) addPath(value, pictures);
}

/**
 * @description Reports the files that a note's properties show: a picture, and any embed, in lists and maps at any depth.
 * @param properties - as read (JSON values)
 * @example picturesOf({ cover: '[[cat.png|200]]', paper: '[[Plan.pdf]]' }, shows) // 'cat.png'
 */
export function picturesOf(properties: Record<string, unknown>, shows: Found): void {
	const stack: unknown[] = [properties];
	while (stack.length) {
		const value = stack.pop();
		if (typeof value === 'string') {
			embedsIn(value, shows);
			addPicture(value, shows);
		} else if (value && typeof value === 'object') {
			const items = Array.isArray(value) ? value : Object.values(value);
			for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
		}
	}
}

/** The files that a block YAML can't read would show: what may be a picture's name in it, by the marks around it. (All in doubt.) */
export function picturesInBlock(text: string, { inDoubt: shows }: Shows): void {
	for (const line of text.split('\n')) {
		embedsIn(line, shows);
		// What stands after its key, and each piece between the marks that may stand around a name.
		const value = line.slice(line.search(/:\s/) + 1).replace(/^[\s"'[-]+/, '').replace(/["'\]]+\s*$/, '');
		for (const piece of [value, ...line.split(/["'[\]{}(),|]|\s#|:\s|-\s/)]) addPicture(piece, shows);
	}
	// An escape may spell a name, and a line that has no key may hold only the end of one.
	if (/\\[xuU]/.test(text) || text.split('\n').some((line) => /^\s+[^\s"'[{(-][^:]*$/.test(line) && PICTURE.test(line.trimEnd()))) shows.add(SHOWS_ANY);
}

/** The property an Excalidraw note has. */
const EXCALIDRAW = 'excalidraw-plugin';

/** Whether a note is an Excalidraw drawing, by its properties, or by its block where that can't be read. */
export const isExcalidraw = (properties: Record<string, unknown> | string): boolean =>
	typeof properties === 'string' ? properties.toLowerCase().includes(EXCALIDRAW) : Object.keys(properties).some((key) => key.toLowerCase() === EXCALIDRAW);

/** The key of a region's link, and of a quote's. */
const LINK_KEY = 'link';
/** Keys of texts: a name in one is only named. (An embed in one is shown.) */
const TEXT_KEYS = new Set(['text', 'input', 'name', 'title', 'description', 'caption', 'label', 'source']);
/** The element that shows a region of a PDF, and the key a sheet's has. */
const PDF = 'pdf';
const PART_KEY = 'pdfPart';
/** The longest key or type that is asked for. */
const WORD_MAX = 16;
/** Most objects inside one another whose type is held; one deeper counts as of a kind not known here. */
const OBJECTS_MAX = 8;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };

/** Whether a character may begin what opens a block of ours. */
const mayBegin = (c: string): boolean => c === '`' || c === '~' || c === '<';

/**
 * Reads a note's body for what shows files in another way (see the banner), a character at a time.
 * → KEY: every character of every note comes by here at each edit, so those that are nothing to it cost a look or two.
 */
export class ShowsRun {
	private mark: OwnMark | null;
	private block: OwnBlock | null;
	private files: FileList | null;

	/** @param open - where a reader of the text before this one ended (its `open`) */
	constructor(
		private readonly shows: Shows,
		open: ParserState['shows'],
		/** Whether what begins here is only text to the note: it's in a block of code, or in a comment. */
		private readonly isText: (mark: string) => boolean,
	) {
		this.mark = open?.mark ?? null;
		this.block = open?.block ?? null;
		this.files = open?.files ?? null;
	}

	/** What is open, for the next reader; undefined: nothing. */
	get open(): ParserState['shows'] {
		const { mark, block, files } = this;
		return mark || block || files ? { ...(mark && { mark }), ...(block && { block }), ...(files && { files }) } : undefined;
	}

	/** The note may be an Excalidraw drawing: its list of files is looked for. */
	mayListFiles(): void {
		this.files = { listed: false, line: '' };
	}

	char(c: string): void {
		if (this.block) {
			if (blockChar(this.block, c, this.block.isText ? this.shows.inDoubt : this.shows, this.shows.inDoubt)) this.block = null;
		} else if (this.mark || mayBegin(c)) this.opening(c);
		if (this.files) filesChar(this.files, c, this.shows);
	}

	/** A character of what may open a block of ours: a fence and `oxidian-`, or `<!--` and `oxidian-comments`, wherever in a line. */
	private opening(c: string): void {
		const { mark } = this;
		if (!mark || !goesOn(mark, c)) this.mark = mayBegin(c) ? { c, n: 1, word: '' } : null;
		else if (mark.word === wordOf(mark)) {
			this.block = newBlock(mark, this.isText(mark.c));
			this.mark = null;
		}
	}
}

const COMMENT = '<!--';
const wordOf = (mark: OwnMark) => (mark.c === '<' ? 'oxidian-comments' : 'oxidian-');

function goesOn(mark: OwnMark, c: string): boolean {
	const whole = mark.c === '<' ? mark.n === COMMENT.length : mark.n >= 3;
	if (!mark.gap && !mark.word && c === (mark.c === '<' ? COMMENT[mark.n] : mark.c)) {
		mark.n++;
		return true;
	}
	if (!whole) return false;
	if (!mark.word && (c === ' ' || c === '\t')) {
		mark.gap = true;
		return true;
	}
	mark.word += c.toLowerCase();
	return wordOf(mark).startsWith(mark.word);
}

function newBlock({ c, n }: OwnMark, isText: boolean): OwnBlock {
	return { ends: c === '<' ? '-->' : c, least: c === '<' ? 3 : n, ...(isText && { isText }), end: -1, ...newLineOfBlock() };
}

/** What a line of a block begins with. */
const newLineOfBlock = () => ({ quoted: false, word: '', key: '', value: '', long: false, esc: '', objects: [], embed: null });

/** Reads one character of a block. Returns whether it closed. `maybe` takes what it may only name. */
function blockChar(b: OwnBlock, c: string, shows: Found, maybe: Found): boolean {
	if (c === '\n') {
		endValue(b, shows, maybe);
		for (const object of b.objects) endObject(object, shows, maybe);
		if (b.end >= b.least) return true;
		Object.assign(b, newLineOfBlock(), { end: 0 });
		delete b.gap;
		delete b.over;
		return false;
	}
	if (b.end >= 0) b.end = closing(b, c);

	if (b.esc) escaped(b, c, shows);
	else if (c === '\\') b.esc = c;
	else if (c === '"') endValue(b, shows, maybe);
	else {
		if (!b.quoted && c === '{') {
			if (b.objects.length < OBJECTS_MAX) b.objects.push({ type: '', link: '' });
			else b.over = (b.over ?? 0) + 1;
		} else if (!b.quoted && c === '}') {
			if (b.over) b.over--;
			else endObject(b.objects.pop(), shows, maybe);
		}
		put(b, c, shows);
	}
	return false;
}

/** How much of its closing line a line has been, with this character; -1 when it's another line. Spaces and `>` may stand before it, spaces after it. */
function closing(b: OwnBlock, c: string): number {
	const space = c === ' ' || c === '\t';
	if (b.end === 0 && (space || c === '>')) return 0;
	if (space && b.end >= b.least) {
		b.gap = true;
		return b.end;
	}
	return !b.gap && c === (b.ends === '-->' ? b.ends[b.end] : b.ends) ? b.end + 1 : -1;
}

/** One character of a JSON escape, after its backslash. */
function escaped(b: OwnBlock, c: string, shows: Found): void {
	if (b.esc === '\\' && c !== 'u') {
		b.esc = '';
		return put(b, ESCAPES[c] ?? c, shows);
	}
	b.esc += c;
	if (b.esc.length < 6) return;
	const code = Number.parseInt(b.esc.slice(2), 16);
	b.esc = '';
	if (!Number.isNaN(code)) put(b, String.fromCharCode(code), shows);
}

function put(b: OwnBlock, c: string, shows: Found): void {
	if (b.value.length < LIMIT) b.value += c;
	else b.long = true;
	if (!b.embed && c === '!') b.embed = newInline();
	if (b.embed) embedStep(b.embed, c, embedsTo(shows, b.embed));
}

/** What stands between two quotes is whole, be it a text or what is between two of them. */
function endValue(b: OwnBlock, shows: Found, maybe: Found): void {
	const { key, value, long, word } = b;
	const object = b.over ? undefined : b.objects.at(-1);
	if (key === 'src') {
		// (One that long is no path. The address of a picture in the text itself is, and says so where it begins.)
		if (!long) addPath(value, shows);
		else if (resolveTarget(value, false) !== null) shows.add(SHOWS_ANY);
	} else if (key === LINK_KEY) {
		const link = long ? SHOWS_ANY : value;
		if (object && !object.link) object.link = link;
		else endObject({ type: '', link }, shows, maybe);
	} else if (key === 'type' && object) object.type = value.slice(0, WORD_MAX);
	else if (key === PART_KEY && object) object.type = PDF;
	else if (!long && key && !TEXT_KEYS.has(key)) addPicture(value, maybe);

	b.key = /^\s*:\s*$/.test(value) ? word : '';
	b.word = value.length <= WORD_MAX ? value : '';
	b.quoted = !b.quoted;
	b.value = '';
	b.long = false;
	b.embed = null;
}

/** An object is whole: whether its link is shown can be told. */
function endObject(object: { type: string; link: string } | undefined, shows: Found, maybe: Found): void {
	if (!object?.link || object.type === 'quote') return;
	if (object.link === SHOWS_ANY) return shows.add(SHOWS_ANY);
	embedsIn(`!${object.link.trim()}`, object.type === PDF ? shows : maybe);
}

/** Reads one character of an Excalidraw note: the lines of its list "Embedded Files", each a name and a link to the file. */
function filesChar(files: FileList, c: string, shows: Found): void {
	if (c !== '\n') {
		if (files.line.length < LIMIT) files.line += c;
		return;
	}
	const { line } = files;
	files.line = '';
	if (/^\s*(?:#+\s|%%)/.test(line)) files.listed = /^\s*#+\s+embedded files\s*$/i.test(line);
	else if (files.listed) {
		for (const [, link] of line.matchAll(/\[\[([^\]\n]+)/g)) {
			const name = withoutAlias(link!);
			if (/\.(?!md$)[^./]+$/i.test(name)) shows.add(name);
		}
	}
}
