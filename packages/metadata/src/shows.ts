import { decoded, LEAD, newOwnLines, ownChar, type EmbedsOf } from './drawn';
import { step, type Out } from './inline';
import { LIMIT, newInline, resolveTarget, type FileList, type InlineState, type OwnBlock, type OwnLines, type OwnMark, type ParserState, type QuotedCode } from './state';

/*
	──────────────────────────────
	  Files shown in another way
	──────────────────────────────
	A note shows files by its embeds, and Oxidian shows some that are no embed to Obsidian: a picture in the
	properties, and what stands in a drawing, a sheet, the notes beside a PDF or a comment. Those are `shows`, apart
	from `embeds`, which stay what Obsidian says they are (`file.embeds` in a base). What a note only links to isn't shown.

	Two readings of the same text, as a mistake costs more one way than the other:
	- SURELY shown, which can keep a file open: an embed written out in a property; the picture of a property that is
	  there for one (`PICTURE_PROPERTIES`); what the plugin draws for a line of a block of ours (drawn.ts).
	- In doubt (`IN_DOUBT`), which keeps a file as closed as the note is and opens nothing: whatever else may name one.
	  A picture in any other property. In our blocks (any ```oxidian-… fence, wherever in a line, and
	  `<!-- oxidian-comments`) by what stands between quotes, however those pair up, be the line whole or not: `src` (an
	  image's path, or what an embed has between `[[` and `]]`); `link` (a region of a PDF), but not a quote's, which names
	  where its words are from; an embed in any text; and a picture that is a value of its own. The list "Embedded Files"
	  of an Excalidraw note. The value of a `$name = …` or `[name]: …` line that is a picture. In properties that can't be
	  read, anything that looks like one.

	→ KEY: text goes by a character at a time and may be cut anywhere, so only what is held in the parser state is
	  known of what came before: a value up to LIMIT, and how deep in a line's objects it stands. Where a file can't be
	  told, the list says so (`SHOWS_ANY`).
	→ NOTE: which files a note's blocks may name is the plugin's to say (drawings, sheets, pdf, comments): a new way to
	  name one needs a look here.
*/

/** Stands in `shows` for files that the note may show and that couldn't be told. (No link says that: a name ends at its `|`.) */
export const SHOWS_ANY = '|*';
/** Ends a name in `shows` that the note may only name. (No path ends so, and as a link it's the file's all the same.) */
export const IN_DOUBT = '|?';
/** Most characters of the names in one list; with more, it says SHOWS_ANY too. */
const SHOWS_MAX = 256 << 10;

/** Takes the files that are found: their names, and that there may be others. */
interface Found {
	add(name: string): void;
	any(): void;
}

/** The files a note shows in another way than by an embed, as they're found. */
export class Shows {
	/** Whether each surely is shown. */
	private readonly names = new Map<string, boolean>();
	private size = 0;
	private isAny = false;
	/** Takes those that the note may only name. */
	readonly inDoubt: Found = { add: (name) => this.put(name, false), any: () => this.any() };

	/** @param name - a path, or what stands in a link to it */
	add(name: string): void {
		this.put(name, true);
	}

	/** There may be others, which can't be told. */
	any(): void {
		this.isAny = true;
	}

	private put(written: string, surely: boolean): void {
		// (An address can have a `|` in it, a file's name can't.)
		const name = written.split('|', 1)[0]!;
		const known = this.names.get(name);
		if (!name || known || known === surely) return;
		if (this.size + name.length > SHOWS_MAX) return this.any();
		this.names.set(name, surely);
		if (known === undefined) this.size += name.length;
	}

	/** The list, without those `embeds` has; undefined when it's empty. */
	list(embeds: ReadonlySet<string> = new Set()): string[] | undefined {
		const list = [...this.names].flatMap(([name, surely]) => (embeds.has(name) ? [] : surely ? [name] : [name + IN_DOUBT]));
		if (this.isAny) list.push(SHOWS_ANY);
		return list.length ? list : undefined;
	}
}

/**
 * What a target names, without its `#heading` and `|alias`: `Pics/cat.png` of `Pics/cat.png#x|200`. A picture has no headings, so one's name
 * is whole where it ends as a picture's does (`a #1.png`).
 */
export function fileOf(target: string): string {
	const whole = target.split('|', 1)[0]!.trim();
	return PICTURE.test(whole) ? whole : whole.split('#', 1)[0]!.trim();
}

/** Whether a name in such a list is of a file that the note may only name. */
export const isInDoubt = (name: string): boolean => name.endsWith(IN_DOUBT);
/** A name in such a list, without the mark that says so. */
export const withoutDoubt = (name: string): string => (isInDoubt(name) ? name.slice(0, -IN_DOUBT.length) : name);

/** The lists of a note's pieces as one, without what it embeds; undefined when that's empty. */
export function joinShows(lists: readonly (readonly string[])[], embeds: ReadonlySet<string>): string[] | undefined {
	const all = new Shows();
	for (const list of lists) {
		for (const name of list) {
			if (name === SHOWS_ANY) all.any();
			else (isInDoubt(name) ? all.inDoubt : all).add(withoutDoubt(name));
		}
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
	const embed = (t: string) => shows.add(t);
	return { tag: nothing, link: nothing, embed, maybe: embed, overflow: () => (s.embed || s.missed) && shows.any(), fork: nothing, close: nothing, adopt: nothing };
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
		any: () => shows.any(),
	};
	if (value.startsWith('[')) addLinked(value, pictures);
	if (PICTURE.test(value) && !value.includes('\n')) addPath(value, pictures);
}

/** What a text links to that is a link, whatever its words are: brackets in them, escaped or not, may not pair up. */
function addLinked(link: string, shows: Found): void {
	embedsIn(`!${link}`, shows);
	const at = link.lastIndexOf('](');
	if (at < 0) return;
	const address = link.slice(at + 2).replace(/\)[^)]*$/, '').trim().replace(/^<|>$/g, '');
	shows.add(resolveTarget(address, true) ?? '');
}

/**
 * The properties that are there for a picture, in any letter case, as people and plugins call them; the first is Oxidian's own (the
 * plugin's setting `pictureProperty`, as it comes). The picture that is such a property's value counts as shown, so that the cover of an
 * open note stays open whatever else shows it. In any other property a picture is only named: no list of a Type or a reading of the
 * plugin's settings is here to say more.
 */
export const PICTURE_PROPERTIES: ReadonlySet<string> = new Set(
	['picture', 'cover', 'image', 'banner', 'photo', 'thumbnail', 'poster', 'avatar', 'logo', 'icon'].flatMap((name) => [name, `${name}s`]),
);

/** The picture that a property for one shows: the whole value is its path, a link to it or a Markdown image (the plugin's image-properties/parse.ts). */
function pictureIn(text: string): string | null {
	const value = text.trim();
	const image = /^!?\[[^\]]*\]\(<?([^)>]+?)>?\)$/.exec(value)?.[1]!.trim() ?? value;
	const path = /^!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]$/.exec(image)?.[1]!.trim() ?? image;
	return PICTURE.test(path) && !path.includes('\n') && resolveTarget(path, false) !== null ? decoded(path) : null;
}

/**
 * @description Reports the files that a note's properties show: a picture, and any embed, in lists and maps at any depth.
 * @param properties - as read (JSON values)
 * @param embedsOf - reads a text's embeds as Obsidian does
 * @example picturesOf({ cover: '[[cat.png|200]]', by: '[[me.png]]', paper: '[[Plan.pdf]]' }, shows, embedsOf) // 'cat.png', and 'me.png' in doubt
 */
export function picturesOf(properties: Record<string, unknown>, shows: Shows, embedsOf: EmbedsOf): void {
	for (const [key, value] of Object.entries(properties)) {
		if (!PICTURE_PROPERTIES.has(key.trim().toLowerCase())) continue;
		for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string') shows.add(pictureIn(item) ?? '');
	}
	const stack: unknown[] = [properties];
	while (stack.length) {
		const value = stack.pop();
		if (typeof value === 'string') {
			if (value.includes('![')) for (const name of embedsOf(value)) shows.add(name);
			embedsIn(value, shows.inDoubt);
			addPicture(value, shows.inDoubt);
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
		picturesInLine(line, shows);
	}
	// An escape may spell a name, and a line that has no key may hold only the end of one.
	if (/\\[xuU]/.test(text) || text.split('\n').some((line) => /^\s+[^\s"'[{(-][^:]*$/.test(line) && PICTURE.test(line.trimEnd()))) shows.any();
}

/** What a name can't have in it, and what may stand before one but may be part of it too. */
const BEFORE = ['"', '|', '[[', '](', ': ', ':\t'];
const MAY_BEGIN = /[,(){}[\]']|\s#|-\s/g;
/** Most pictures of one line, and most beginnings that one's name may have. */
const IN_LINE_MAX = 100;
const BEGINNINGS_MAX = 20;

/** Every name that a line may have for a picture: from each place it could begin at to its ending. */
function picturesInLine(line: string, shows: Found): void {
	let count = 0;
	for (const { 0: ending, index } of line.matchAll(/\.(?:png|apng|jpe?g|jfif|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?)(?!\w)/gi)) {
		if (++count > IN_LINE_MAX) return shows.any();
		const behind = Math.max(...BEFORE.map((mark) => (line.lastIndexOf(mark, index) + 1 || 1 - mark.length) + mark.length - 1));
		// (`[[[Draft] a.png]]`)
		const from = line.slice(0, behind).endsWith('[[[') ? behind - 1 : behind;
		const name = line.slice(from, index + ending.length);
		const begins = [...name.matchAll(MAY_BEGIN)].map((mark) => mark.index + mark[0].length);
		if (begins.length > BEGINNINGS_MAX) return shows.any();
		for (const begin of [0, ...begins]) {
			const spelled = name.slice(begin).trim();
			if (/^[[({][^\])}]*$/.test(spelled)) continue;
			for (const one of [spelled, decoded(spelled)]) addPath(one, shows);
		}
	}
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
/** The characters that may stand before a fence (`LEAD`), and the most of them. */
const LEADS = new Set(' \t>*+-0123456789.)');
const LEAD_MAX = 64;
/** A line that gives something a name: a variable, or where the links of that name lead. (Not a footnote.) */
const NAMING = /^(?:\$[^\s=]+\s*=|\[(?!\^)[^\]]+\]:)\s*(\S.*)$/;

/**
 * Reads a note's body for what shows files in another way (see the banner), a character at a time.
 * → KEY: every character of every note comes by here at each edit, so those that are nothing to it cost a look or two.
 */
export class ShowsRun {
	private mark: OwnMark | null;
	private block: OwnBlock | null;
	private own: OwnLines | null;
	private files: FileList | null;
	private naming: string | null;
	private code: QuotedCode | null;
	/** The current line so far, as long as it's only marks that may stand before a fence; null behind those. */
	private lead: string | null;
	/** The character before was the end of a line that closed a block of code in a quote or a list. */
	hasClosed = false;
	/** Nothing is open, and the line is past where something could begin with it: only a line break or what `mayBegin` knows matters. */
	private isIdle = false;
	private readonly show = (name: string) => this.shows.add(name);

	/** @param open - where a reader of the text before this one ended (its `open`) */
	constructor(
		private readonly shows: Shows,
		open: ParserState['shows'],
		/** Whether what begins here is only text to the note: it's in a block of code, or in a comment. */
		private readonly isText: (mark: string) => boolean,
		private readonly embedsOf: EmbedsOf,
		/** Whether what comes first is the beginning of a line, where `open` has no part of one. */
		isAtStart: boolean,
	) {
		this.mark = open?.mark ?? null;
		this.block = open?.block ?? null;
		this.own = open?.own ?? null;
		this.files = open?.files ?? null;
		this.naming = open?.naming ?? null;
		this.code = open?.code ?? null;
		this.lead = open?.lead ?? (isAtStart ? '' : null);
	}

	/** What is open, for the next reader; undefined: nothing. */
	get open(): ParserState['shows'] {
		const { mark, block, own, files, lead, naming, code } = this;
		if (!mark && !block && !files && !lead && naming === null && !code) return undefined;
		return { ...(mark && { mark }), ...(block && { block }), ...(own && { own }), ...(files && { files }), ...(lead && { lead }), ...(naming !== null && { naming }), ...(code && { code }) };
	}

	/** The note may be an Excalidraw drawing: its list of files is looked for. */
	mayListFiles(): void {
		this.isIdle = false;
		this.files = { listed: false, line: '' };
	}

	char(c: string): void {
		if (this.isIdle && c !== '\n' && !mayBegin(c)) return;
		if (this.block) return this.inBlock(this.block, c);
		const { lead } = this;
		this.hasClosed = false;
		if (this.mark || mayBegin(c)) this.opening(c);
		if (this.files) filesChar(this.files, c, this.shows.inDoubt);
		if (this.naming !== null) this.named(c);
		if (this.code?.opening) this.codeOpens(c);
		if (lead === null) {
			if (c === '\n') this.lead = '';
		} else if (c !== '\n' && LEADS.has(c) && lead.length < LEAD_MAX) this.lead = lead + c;
		else this.behind(lead, c);
		this.isIdle = this.lead === null && !this.block && !this.mark && !this.files && this.naming === null && !this.code && !this.hasClosed;
	}

	/** A character of a block of ours. (What its lines begin with is the block's own.) */
	private inBlock(block: OwnBlock, c: string): void {
		const isEnd = c === '\n';
		const { own } = this;
		if (own && (isEnd || !own.skips) && !ownChar(own, c, block.ends, isEnd && block.end >= block.least, this.show, this.embedsOf)) this.own = null;
		if (blockChar(block, c, this.shows.inDoubt)) this.block = this.own = null;
		if (this.files) filesChar(this.files, c, this.shows.inDoubt);
		if (isEnd) this.lead = '';
	}

	/** The first character behind what may stand before a fence: the line is what it is by now. */
	private behind(lead: string, c: string): void {
		this.lead = c === '\n' ? '' : null;
		if (this.code?.quoted && !this.code.opening && !lead.includes('>')) this.code = null;
		if ((c === '$' || c === '[') && !this.code && !this.isText(c)) this.naming = c;
	}

	/** A character of a line that may give a picture a name. */
	private named(c: string): void {
		if (c !== '\n') {
			this.naming = this.naming!.length < LIMIT ? this.naming + c : null;
			return;
		}
		const value = NAMING.exec(this.naming!)?.[1];
		this.naming = null;
		// (An address may have a title behind it.)
		if (value) for (const part of [value, value.replace(/^<|>?(?:\s+["'(].*)?$/g, '')]) addPicture(part, this.shows.inDoubt);
	}

	/** A character behind the fence of such a block, on its line: a backtick there makes it no fence. */
	private codeOpens(c: string): void {
		if (c === '\n') delete this.code!.opening;
		else if (c === '`' && this.code!.c === c) this.code = null;
	}

	/** A character of what may open a block of ours: a fence and `oxidian-`, or `<!--` and `oxidian-comments`, wherever in a line. */
	private opening(c: string): void {
		const { mark, lead } = this;
		if (mark && goesOn(mark, c)) {
			if (mark.word !== wordOf(mark)) return;
			this.block = newBlock(mark);
			// (What is only text to the note shows nothing.)
			this.own = this.code || this.isText(mark.c) ? null : (newOwnLines(mark) ?? null);
			this.mark = null;
			return;
		}
		if (mark?.lead !== undefined && mark.c !== '<' && mark.n >= 3) this.fence(mark, c);
		this.mark = mayBegin(c) ? { c, n: 1, word: '', ...(lead !== null && LEAD.test(lead) && { lead }) } : null;
	}

	/** Another fence than one of ours: a block of code in a quote or a list opens or closes. (`MdRun` knows the others.) */
	private fence({ c: by, n, word, lead }: OwnMark, c: string): void {
		const { code } = this;
		if (code) {
			// (The line break is in the word by now.)
			if (c === '\n' && !word.trim() && by === code.c && n >= code.n) {
				this.code = null;
				this.hasClosed = true;
			}
		} else if (/\S/.test(lead!) && !(c === '`' && by === c)) this.code = { c: by, n, ...(lead!.includes('>') && { quoted: true }), ...(c !== '\n' && { opening: true }) };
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

function newBlock({ c, n }: OwnMark): OwnBlock {
	return { ends: c === '<' ? '-->' : c, least: c === '<' ? 3 : n, end: -1, ...newLineOfBlock() };
}

/** What a line of a block begins with. */
const newLineOfBlock = () => ({ quoted: false, word: '', key: '', value: '', long: false, esc: '', objects: [], embed: null });

/** Reads one character of a block for whatever it may name. Returns whether it closed. */
function blockChar(b: OwnBlock, c: string, shows: Found): boolean {
	if (c === '\n') {
		endValue(b, shows);
		for (const object of b.objects) endObject(object, shows);
		if (b.end >= b.least) return true;
		Object.assign(b, newLineOfBlock(), { end: 0 });
		delete b.gap;
		delete b.over;
		return false;
	}
	if (b.end >= 0) b.end = closing(b, c);

	if (b.esc) escaped(b, c, shows);
	else if (c === '\\') b.esc = c;
	else if (c === '"') endValue(b, shows);
	else {
		if (!b.quoted && c === '{') {
			if (b.objects.length < OBJECTS_MAX) b.objects.push({ type: '', link: '' });
			else b.over = (b.over ?? 0) + 1;
		} else if (!b.quoted && c === '}') {
			if (b.over) b.over--;
			else endObject(b.objects.pop(), shows);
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
function endValue(b: OwnBlock, shows: Found): void {
	const { key, value, long, word } = b;
	const object = b.over ? undefined : b.objects.at(-1);
	if (key === 'src') {
		// (One that long is no path. The address of a picture in the text itself is, and says so where it begins.)
		if (!long) addPath(value, shows);
		else if (resolveTarget(value, false) !== null) shows.any();
	} else if (key === LINK_KEY) {
		const link = long ? SHOWS_ANY : value;
		if (object && !object.link) object.link = link;
		else endObject({ type: '', link }, shows);
	} else if (key === 'type' && object) object.type = value.slice(0, WORD_MAX);
	else if (key === PART_KEY && object) object.type = PDF;
	else if (!long && key && !TEXT_KEYS.has(key)) addPicture(value, shows);

	b.key = /^\s*:\s*$/.test(value) ? word : '';
	b.word = value.length <= WORD_MAX ? value : '';
	b.quoted = !b.quoted;
	b.value = '';
	b.long = false;
	b.embed = null;
}

/** An object is whole: whether its link is shown can be told. */
function endObject(object: { type: string; link: string } | undefined, shows: Found): void {
	if (!object?.link || object.type === 'quote') return;
	if (object.link === SHOWS_ANY) return shows.any();
	addLinked(object.link.trim(), shows);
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
