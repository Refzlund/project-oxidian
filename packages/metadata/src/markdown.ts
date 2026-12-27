import { breaksObsidianReader, fmFacts, readProperties } from './frontmatter';
import { step, type Out } from './inline';
import { BlockLines, ENTRY_MAX, isPrivate, linesSayPrivate, YAML_MAX } from './private';
import {
	FM_SIZE_MAX,
	isWs,
	newLine,
	type FileFacts,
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
	hasCode = false;
	properties: Record<string, unknown> = {};
	/** Why the frontmatter this reader closed gives no properties (see ParseError); null when it does, or none closed here. */
	badFrontmatter: string | null = null;
	/** A line of a frontmatter that gives no properties says that the note is Private (see ParseError). */
	saysPrivate = false;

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
	if (!error) return { ok: true, value: acc.facts() };
	return { ok: false, error: acc.saysPrivate || isPrivate(acc.properties) ? { ...error, saysPrivate: true } : error };
}

/** Why a note's facts couldn't be read; null when they were. */
function unreadable(st: ParserState, acc: Acc): ParseError | null {
	if (st.failed === 'frontmatter') return { error: 'frontmatter', message: 'the frontmatter is too large to read' };
	if (st.failed === 'unknown') return { error: 'unknown', message: 'a link or tag is too long to read' };
	if (st.noMetadata) {
		const facts = { properties: {}, tags: [], links: [], embeds: [], hasCode: acc.hasCode };
		return { error: 'frontmatter', message: "a property is a markdown link with no address: Obsidian keeps no metadata", facts };
	}
	if (acc.badFrontmatter !== null) return { error: 'frontmatter', message: `the frontmatter gives no properties: ${acc.badFrontmatter}`, facts: acc.facts() };
	return null;
}

/** Reads Markdown one code point at a time into `acc`, keeping only `st` between pieces. */
export class MdRun {
	private readonly out: Out;
	private readonly altOut: Out;

	constructor(
		readonly st: ParserState,
		readonly acc: Acc,
	) {
		this.out = {
			tag: (t) => acc.tag(t),
			link: (t) => acc.links.add(t),
			embed: (t) => acc.embeds.add(t),
			overflow: () => {
				st.failed = 'unknown';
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
			if (st.failed && !st.skim) return;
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
		const st = this.st;
		if (!final) return;
		if (st.hi) {
			const h = st.hi;
			st.hi = '';
			this.char(h);
		}
		if (st.skim) return this.endSkim(new BlockLines(st.skim).add(st.skim.line) || new BlockLines(st.skim).end());
		if (st.failed || st.start) return;
		if (st.probe) {
			const p = st.probe;
			st.probe = null;
			this.replay('-', p.n);
			if (st.failed) return;
		}
		if (st.fm) {
			// Never closed: as for Obsidian, there is no frontmatter, and its lines are the note's first lines.
			const text = st.fm.text + st.fm.line;
			st.fm = null;
			// Unless a line of it says Private: a block whose closing line is missing is likelier than that text.
			if (linesSayPrivate(text)) {
				this.acc.saysPrivate = true;
				this.acc.badFrontmatter = 'no line closes it';
			}
			this.replay('-', 3);
			this.body('\n');
			for (const c of text) this.body(c);
			if (st.failed) return;
		}
		this.body('\n');
		if (!st.fence) this.paragraphBreak();
	}

	private char(c: string): void {
		const st = this.st;
		if (st.failed && !st.skim) return;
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
			if (fm.text.split('\n').some((line) => lines.add(line))) return this.endSkim(true);
			st.skim = { ...lines.open, line: fm.line };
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
		if (c === '\n') {
			const { line } = skim;
			skim.line = '';
			if (new BlockLines(skim).add(line)) this.endSkim(true);
			return;
		}
		if (skim.line.length < ENTRY_MAX) skim.line += c;
		if (skim.line === '---') this.endSkim(new BlockLines(skim).end());
	}

	/** A frontmatter that is too large to read closed, or a line of it says Private: nothing more of the note is read. */
	private endSkim(saysPrivate: boolean): void {
		delete this.st.skim;
		if (saysPrivate) this.acc.saysPrivate = true;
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
		// Up to the line break before the closing line (none when it closes at once).
		const text = fm.text.slice(0, -1);
		const read = readProperties(text);
		if (!read.ok) {
			this.acc.saysPrivate = linesSayPrivate(text);
			if (read.error === 'too-large') st.failed = 'frontmatter';
			else this.acc.badFrontmatter = read.message;
			return;
		}
		if (breaksObsidianReader(read.properties)) {
			st.noMetadata = true;
			this.acc.saysPrivate = isPrivate(read.properties);
			return;
		}
		this.acc.properties = read.properties;
		fmFacts(
			read.properties,
			(t) => this.acc.tag(t),
			(t) => this.acc.links.add(t),
		);
	}

	private body(c: string): void {
		const st = this.st;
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
				if (st.failed) return;
			}
		}
		this.inline(c);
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
		st.fence = { ch: st.line.fch, len: st.line.run, opening: true, info: '', phase: 0, run: 0 };
		inl.ws = true;
		inl.md = 0;
		return true;
	}

	private fenceChar(c: string): void {
		const st = this.st;
		const f = st.fence!;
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
		if (a.unknown) st.failed = 'unknown';
	}
}

function resetCode(s: InlineState): void {
	s.m = 'text';
	s.ticks = 0;
	s.codeLen = 0;
	s.ws = true;
}
