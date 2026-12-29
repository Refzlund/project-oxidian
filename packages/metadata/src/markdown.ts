import { firstLinesChar, isOver, newFirstLines, readFirstLine } from './first-lines';
import { breaksObsidianReader, fmFacts, readProperties } from './frontmatter';
import { step, type Out } from './inline';
import { BlockLines, ENTRY_MAX, isPrivate, linesSayPrivate, YAML_MAX } from './private';
import { embedsTo, embedStep, isExcalidraw, picturesInBlock, picturesOf, Shows, ShowsRun } from './shows';
import {
	FM_SIZE_MAX,
	isWs,
	newInline,
	newLine,
	newState,
	type FileFacts,
	type FirstLines,
	type InlineState,
	type ParseError,
	type ParserState,
	type Result,
} from './state';

/** Fence info strings whose blocks run as code in plugins. */
const CODE_INFOS = new Set(['dataviewjs', 'js-engine', 'templater']);

/** The facts one reader has found. */
export class Acc {
	tags = new Map<string, string>();
	links = new Set<string>();
	embeds = new Set<string>();
	/** Files shown in another way than by an embed (shows.ts). */
	readonly shows = new Shows();
	hasCode = false;
	properties: Record<string, unknown> = {};
	/** Why the frontmatter this reader closed gives no properties (see ParseError); null when it does, or none closed here. */
	badFrontmatter: string | null = null;
	/** A line of a frontmatter that gives no properties says that the note is Private (see ParseError). */
	saysPrivate = false;
	/** That line stands in properties that aren't quite at the note's top (see ParseError). */
	offTop = false;

	tag(t: string): void {
		const k = t.toLowerCase();
		if (!this.tags.has(k)) this.tags.set(k, t);
	}

	facts(): FileFacts {
		return {
			properties: this.properties,
			tags: [...this.tags.values()],
			links: [...this.links],
			embeds: [...this.embeds],
			hasCode: this.hasCode,
		};
	}
}

/** What a reader found: its facts, or why they couldn't be read (see ParseError). */
export function result(st: ParserState, acc: Acc): Result<FileFacts, ParseError> {
	const error = unreadable(st, acc);
	// Which files properties that are too large to read show can't be told.
	if (st.failed === 'frontmatter') acc.shows.any();
	if (!error) return { ok: true, value: { ...acc.facts(), ...shownBeside(acc, true) } };
	const saysPrivate = acc.saysPrivate || isPrivate(acc.properties);
	return { ok: false, error: { ...error, ...(saysPrivate && { saysPrivate }), ...(acc.offTop && { offTop: true }), ...shownBeside(acc, !!error.facts?.embeds.length) } };
}

/** The files a note shows but for its embeds, where its facts have those (`listed`); without any, nothing. */
function shownBeside(acc: Acc, listed: boolean): { shows?: string[] } {
	if (!listed) for (const embed of acc.embeds) acc.shows.add(embed);
	const shows = acc.shows.list(listed ? acc.embeds : undefined);
	return shows ? { shows } : {};
}

/** Why a note's facts couldn't be read; null when they were. */
function unreadable(st: ParserState, acc: Acc): ParseError | null {
	if (st.failed === 'frontmatter') return { error: 'frontmatter', message: 'the frontmatter is too large to read' };
	if (st.failed === 'unknown') return { error: 'unknown', message: 'a link or tag is too long to read' };
	if (st.noMetadata) {
		const facts = { properties: {}, tags: [], links: [], embeds: [], hasCode: acc.hasCode };
		const { tags, links, embeds } = acc.facts();
		const inText = tags.length + links.length + embeds.length > 0 && { inText: { tags, links, embeds } };
		return { error: 'frontmatter', message: "a property is a markdown link with no address: Obsidian keeps no metadata", ...inText, facts };
	}
	if (acc.badFrontmatter !== null) return { error: 'frontmatter', message: `the frontmatter gives no properties: ${acc.badFrontmatter}`, facts: acc.facts() };
	if (acc.offTop) return { error: 'frontmatter', message: "properties that say Private aren't at the note's top", facts: acc.facts() };
	return null;
}

/**
 * Reads Markdown one code point at a time into `acc`, keeping only `st` between pieces.
 * → KEY: it goes on where a note can't be read (`failed`), for the files the note shows all the same (`result`).
 */
export class MdRun {
	private readonly out: Out;
	private readonly altOut: Out;
	/** What the parser state's `shows` holds, while this reads. */
	private readonly shown: ShowsRun;
	/** For `maybeEmbeds`: the last place it read. */
	private looseOut: { s: InlineState; out: Out } | undefined;

	constructor(
		readonly st: ParserState,
		readonly acc: Acc,
	) {
		this.shown = new ShowsRun(
			acc.shows,
			st.shows,
			(mark) => !!st.skim || (st.fence ? !st.fence.opening : st.inl.m === 'comment' || st.inl.m === 'mathBlock' || (st.inl.m === 'html' && mark !== '<')),
			embedsOf,
			isAtStart(st),
		);
		this.out = {
			tag: (t) => acc.tag(t),
			link: (t) => acc.links.add(t),
			embed: (t) => acc.embeds.add(t),
			maybe: (t) => acc.shows.inDoubt.add(t),
			overflow: () => {
				st.failed ??= 'unknown';
				if (st.inl.embed || st.inl.missed) acc.shows.any();
			},
			fork: (s, c) => {
				const alt = { s, tags: [], links: [], embeds: [], unknown: false };
				st.alt = alt;
				step(s, c, this.altOut);
			},
			close: () => {
				st.alt = null;
			},
			adopt: () => this.adopt(),
		};
		const add = (list: (a: NonNullable<ParserState['alt']>) => string[]) => (t: string) => {
			const a = st.alt;
			if (a && !list(a).includes(t)) list(a).push(t);
		};
		this.altOut = {
			tag: add((a) => a.tags),
			link: add((a) => a.links),
			embed: add((a) => a.embeds),
			maybe: add((a) => (a.maybe ??= [])),
			overflow: () => {
				if (st.alt) st.alt.unknown = true;
			},
			fork: () => {},
			close: () => {},
			adopt: () => {},
		};
	}

	push(text: string): void {
		const st = this.st;
		let i = 0;
		if (st.hi && text.length > 0) {
			const h = st.hi;
			st.hi = '';
			const n = text.charCodeAt(0);
			if (n >= 0xdc00 && n <= 0xdfff) {
				this.char(h + text[0]);
				i = 1;
			} else this.char(h);
		}
		for (; i < text.length; i++) {
			const code = text.charCodeAt(i);
			if (code >= 0xd800 && code <= 0xdbff) {
				if (i + 1 >= text.length) {
					st.hi = text[i]!;
					return;
				}
				const n = text.charCodeAt(i + 1);
				if (n >= 0xdc00 && n <= 0xdfff) {
					this.char(text.slice(i, i + 2));
					i++;
					continue;
				}
			}
			this.char(text[i]!);
		}
	}

	/** End of the text. `final`: this is the end of the file, not just of a piece. */
	finish(final: boolean): void {
		if (final) this.last();
		const { open } = this.shown;
		if (open) this.st.shows = open;
		else delete this.st.shows;
	}

	/** Reads what was held as it could go on. */
	private last(): void {
		const st = this.st;
		if (st.hi) {
			const h = st.hi;
			st.hi = '';
			this.char(h);
		}
		if (st.skim) {
			this.skimChar('\n');
			return this.endSkim();
		}
		if (st.start) return;
		if (st.probe) {
			const p = st.probe;
			st.probe = null;
			this.replay('-', p.n);
		}
		if (st.fm) {
			// Never closed: as for Obsidian, there is no frontmatter, and its lines are the note's first lines.
			const text = st.fm.text + st.fm.line;
			st.fm = null;
			// Unless a line of it says Private: a block whose closing line is missing is likelier than that text.
			if (linesSayPrivate(text)) {
				delete st.first;
				this.acc.saysPrivate = true;
				this.acc.badFrontmatter = 'no line closes it';
				picturesInBlock(text, this.acc.shows);
			}
			this.replay('-', 3);
			this.body('\n');
			for (const c of text) this.body(c);
		}
		this.body('\n');
		if (!st.fence) this.paragraphBreak();
	}

	private char(c: string): void {
		const st = this.st;
		if (c === '\n' && st.cr) {
			st.cr = false;
			return;
		}
		if (c === '\r') {
			st.cr = true;
			c = '\n';
		} else st.cr = false;
		if (st.start) {
			st.start = false;
			st.first = newFirstLines();
			// One BOM is dropped, as Obsidian drops one; frontmatter may still open after it.
			if (c === '\uFEFF' || c === '-') {
				st.probe = { n: c === '-' ? 1 : 0 };
				return;
			}
		}
		if (st.skim) return this.skimChar(c);
		if (st.probe) return this.probeChar(c);
		if (st.fm) return this.fmChar(c);
		this.body(c);
	}

	private replay(c: string, n: number): void {
		for (let i = 0; i < n; i++) this.body(c);
	}

	/** The first line: frontmatter opens on exactly `---` and its line break (Obsidian: no space after it). */
	private probeChar(c: string): void {
		const st = this.st;
		const p = st.probe!;
		if (c === '-' && p.n < 3) {
			p.n++;
			return;
		}
		st.probe = null;
		if (p.n === 3 && c === '\n') {
			st.fm = { text: '', line: '' };
			return;
		}
		this.replay('-', p.n);
		this.body(c);
	}

	/** A frontmatter character: held until a line starting `---` closes it, at its third `-`. */
	private fmChar(c: string): void {
		const st = this.st;
		const fm = st.fm!;
		if (fm.text.length + fm.line.length + c.length > FM_SIZE_MAX) {
			st.failed = 'frontmatter';
			st.fm = null;
			const lines = new BlockLines(undefined, YAML_MAX);
			const says = fm.text.split('\n').some((line) => lines.add(line));
			st.skim = { ...lines.open, line: fm.line, embeds: newInline() };
			if (says) this.skimSays();
			this.shown.mayListFiles();
			for (const before of fm.text + fm.line) this.loose(before);
			return this.skimChar(c);
		}
		if (c === '\n') {
			fm.text += fm.line + c;
			fm.line = '';
			return;
		}
		fm.line += c;
		if (fm.line.length === 3 && fm.line === '---') this.closeFm();
	}

	/** A character of a frontmatter that is too large to read, until a line starting `---` closes it (the parser state's `skim`). */
	private skimChar(c: string): void {
		const skim = this.st.skim!;
		this.loose(c);
		if (c === '\n') {
			const { line } = skim;
			skim.line = '';
			if (!skim.says && new BlockLines(skim).add(line)) this.skimSays();
			return;
		}
		if (skim.line.length >= ENTRY_MAX) {
			// (Once one said it, no more are asked.)
			if (skim.says) return;
			if (new BlockLines(skim).add(skim.line, true)) return this.skimSays();
			skim.line = '';
		}
		skim.line += c;
		if (skim.line === '---' && !new BlockLines(skim).isInLine) this.endSkim();
	}

	/** Reads a character of such a block for the files it would show if it never closed: it's the note's first text then. */
	private loose(c: string): void {
		this.maybeEmbeds(this.st.skim!.embeds, c);
		this.shown.char(c);
	}

	/** Reads a character for embeds that the note may have. `s`: where that is. */
	private maybeEmbeds(s: InlineState, c: string): void {
		if (this.looseOut?.s !== s) this.looseOut = { s, out: embedsTo(this.acc.shows.inDoubt, s) };
		embedStep(s, c, this.looseOut.out);
	}

	/** A line of a frontmatter that is too large to read says Private: the others aren't asked. */
	private skimSays(): void {
		this.acc.saysPrivate = true;
		Object.assign(this.st.skim!, { says: true, text: '' });
	}

	/** Such a frontmatter closed, or the note ended in it. */
	private endSkim(): void {
		const skim = this.st.skim!;
		if (!skim.says && new BlockLines(skim).end()) this.acc.saysPrivate = true;
		if (this.acc.saysPrivate) delete this.st.first;
		else if (this.st.first) this.st.first.isBehind = true;
		delete this.st.skim;
	}

	/**
	 * The frontmatter closed: its YAML read into properties, and their tags and links. What follows the closing
	 * `---` on its line is the body's, read as a new line (Obsidian's reader carries on from just after it).
	 */
	private closeFm(): void {
		const st = this.st;
		const fm = st.fm!;
		st.fm = null;
		st.line = newLine();
		if (st.first) st.first.isBehind = true;
		// Up to the line break before the closing line (none when it closes at once).
		const text = fm.text.slice(0, -1);
		const read = readProperties(text);
		if (!read.ok) {
			this.acc.saysPrivate = linesSayPrivate(text);
			if (this.acc.saysPrivate) delete st.first;
			picturesInBlock(text, this.acc.shows);
			if (isExcalidraw(text)) this.shown.mayListFiles();
			if (read.error === 'too-large') st.failed = 'frontmatter';
			else this.acc.badFrontmatter = read.message;
			return;
		}
		picturesOf(read.properties, this.acc.shows, embedsOf);
		if (isExcalidraw(read.properties)) this.shown.mayListFiles();
		if (breaksObsidianReader(read.properties)) {
			st.noMetadata = true;
			this.acc.saysPrivate = isPrivate(read.properties);
			return;
		}
		this.acc.properties = read.properties;
		if (isPrivate(read.properties)) delete st.first;
		fmFacts(
			read.properties,
			(t) => this.acc.tag(t),
			(t) => this.acc.links.add(t),
		);
	}

	private body(c: string): void {
		const st = this.st;
		if (st.first) this.firstLines(st.first, c);
		this.shown.char(c);
		if (st.fence) return this.fenceChar(c);
		const L = st.line;
		if (L.ls) {
			const m = st.inl.m;
			if (m !== 'text' && m !== 'code') L.ls = false;
			else if (L.run === 0 && (c === ' ' || c === '\t')) {
				L.lead++;
				return;
			} else if ((c === '`' || c === '~') && (L.run === 0 || c === L.fch)) {
				L.fch = c;
				L.run++;
				return;
			} else {
				L.ls = false;
				if (L.run >= 3 && this.openFence()) return this.fenceChar(c);
				for (let i = 0; i < L.lead; i++) this.inline(' ');
				for (let i = 0; i < L.run; i++) this.inline(L.fch);
			}
		}
		this.inline(c);
	}

	/** The lines the note's text begins with: properties may stand there that aren't quite at its top. */
	private firstLines(lines: FirstLines, c: string): void {
		if (c !== '\n') return firstLinesChar(lines, c);
		const isPrivateHere = readFirstLine(lines, !!this.st.fence);
		if (isPrivateHere) this.acc.saysPrivate = this.acc.offTop = true;
		if (isPrivateHere || isOver(lines)) delete this.st.first;
	}

	/** A fence run at the start of a line: open a code block if the context allows it. */
	private openFence(): boolean {
		const st = this.st;
		if (st.inl.m === 'code') {
			if (st.alt) this.adopt();
			else st.inl.m = 'text';
		}
		const inl = st.inl;
		if (inl.m !== 'text') return false;
		st.fence = { ch: st.line.fch, len: st.line.run, opening: true, info: '', phase: 0, run: 0, ...(this.shown.hasClosed && { embeds: newInline() }) };
		inl.ws = true;
		inl.md = 0;
		if (inl.img) delete inl.img;
		return true;
	}

	private fenceChar(c: string): void {
		const st = this.st;
		const f = st.fence!;
		if (f.embeds) this.maybeEmbeds(f.embeds, c);
		if (f.opening) {
			if (c === '\n') {
				f.opening = false;
				const word = f.info.trim().split(/\s/)[0]!.toLowerCase();
				if (CODE_INFOS.has(word)) this.acc.hasCode = true;
			} else if (f.info.length < 64) f.info += c;
			return;
		}
		if (c === '\n') {
			if ((f.phase === 1 || f.phase === 2) && f.run >= f.len) {
				st.fence = null;
				st.line = newLine();
				return;
			}
			f.phase = 0;
			f.run = 0;
			return;
		}
		const ws = c === ' ' || c === '\t';
		if (f.phase === 0) {
			if (ws) return;
			if (c === f.ch) {
				f.phase = 1;
				f.run = 1;
			} else f.phase = 3;
		} else if (f.phase === 1) {
			if (c === f.ch) f.run++;
			else f.phase = ws ? 2 : 3;
		} else if (f.phase === 2 && !ws) f.phase = 3;
	}

	private inline(c: string): void {
		const st = this.st;
		const L = st.line;
		if (c !== '\n' && !isWs(c)) L.blank = false;
		const alt = st.alt;
		if (alt) step(alt.s, c, this.altOut);
		step(st.inl, c, this.out);
		if (c === '\n') {
			if (L.blank) this.paragraphBreak();
			st.line = newLine();
		}
	}

	/** A blank line (or the end of the file): open inline code cannot continue. */
	private paragraphBreak(): void {
		const st = this.st;
		const alt = st.alt;
		if (st.inl.img) delete st.inl.img;
		if (alt?.s.img) delete alt.s.img;
		if (alt && alt.s.m === 'code') resetCode(alt.s);
		if (st.inl.m === 'code') {
			if (alt) this.adopt();
			else resetCode(st.inl);
		}
	}

	/** Take the reading where the open inline code or maths never closes. */
	private adopt(): void {
		const st = this.st;
		const a = st.alt;
		st.alt = null;
		if (!a) return;
		a.s.noAlt = false;
		a.s.noMath = false;
		st.inl = a.s;
		for (const t of a.tags) this.acc.tag(t);
		for (const t of a.links) this.acc.links.add(t);
		for (const t of a.embeds) this.acc.embeds.add(t);
		for (const t of a.maybe ?? []) this.acc.shows.inDoubt.add(t);
		if (a.unknown) {
			st.failed ??= 'unknown';
			this.acc.shows.any();
		}
	}
}

/** The embeds in a text by itself, read as a note's are. */
function embedsOf(text: string): Iterable<string> {
	if (!text.includes('![')) return [];
	const st = newState();
	st.start = false;
	const acc = new Acc();
	const run = new MdRun(st, acc);
	run.push(text);
	run.finish(true);
	return acc.embeds;
}

/** Whether what is read next begins a line. (Where that isn't held, as within frontmatter, a line begins before anything asks.) */
function isAtStart({ fence, line, inl }: ParserState): boolean {
	return fence ? !fence.opening && fence.phase === 0 && fence.run === 0 : line.blank && line.lead === 0 && line.run === 0 && inl.lt === 0;
}

function resetCode(s: InlineState): void {
	s.m = 'text';
	s.ticks = 0;
	s.codeLen = 0;
	s.ws = true;
}
