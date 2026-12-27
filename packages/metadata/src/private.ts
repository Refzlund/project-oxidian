import { readYaml } from './frontmatter';

/*
	──────────────────────────────
	  What says that a note is Private
	──────────────────────────────
	A note is Private by its `private` property (`isPrivate`). A block YAML can't read as a whole (a property that
	stands twice, a bracket that never closes) has no properties, so there its lines are asked one property at a time
	(`BlockLines`): one of them saying Private is enough, whatever the others say.

	→ KEY: in doubt a line says Private. A property that YAML reads by itself is taken at its word, comments, quotes
	  and nesting included, but for what is below its line or behind a comma on it: that may be another's (a list that
	  lost its name, a block in braces). One it can't read says Private when `private` stands in it as a key with
	  anything true after it (`look`). So a line inside another property's quoted text that runs on at the start of a
	  line counts too.
	→ KEY: where the line is drawn: behind another key on its line, what stands in brackets or quotes is that one's, as
	  it is once it can be read (`about: {private: true, of:`, while it's typed). A line that begins with `private`, or
	  that begins with a bracket, as a block in braces does, counts whatever is around it.
	→ NOTE: it costs time in step with the block's length: lines without `private` are only looked over, most of the
	  others are matched by `SIMPLE`, and about YAML_MAX characters of a block's properties go to YAML again.
*/

const TRUE_STRINGS = new Set(['true', 'yes', '1']);

/** True if a `private` property (any case) is set to true, "true", "yes", 1 or "1". */
export function isPrivate(properties: Record<string, unknown>): boolean {
	for (const [k, v] of Object.entries(properties)) {
		if (k.toLowerCase() !== 'private') continue;
		if (v === true || v === 1) return true;
		if (typeof v === 'string' && TRUE_STRINGS.has(v.trim().toLowerCase())) return true;
	}
	return false;
}

/** Whether a word written in a block may read as true to `isPrivate` (`1.0` and `0x1` are the number 1). */
const isTrue = (word: string): boolean => TRUE_STRINGS.has(word.toLowerCase()) || Number(word) === 1;

/** The most kept of one property: past it, its lines are looked at one by one. */
export const ENTRY_MAX = 4096;
/** Most characters of one block's properties read as YAML by themselves: at some 2 ms a KB, as every edit reads the block again. */
export const YAML_MAX = 16 << 10;

/** A `private` line as nearly everybody writes it: a plain word, and maybe a comment. */
const SIMPLE = /^\s*private\s*:[ \t]+([\w.+-]+)(?:\s+#[^\n]*)?\s*$/i;
/** What a property that says Private has in it: the key, or an escape that may spell it. */
const MAY_SAY = /private|\\[xuU\n]/i;
/** `private` where a key may stand on a line, and what is behind it: a colon; or a comment or the line's end, and the colon may be on the next. */
const KEY = /(?<![\w-])private["']?[^\S\n]*(:|#|$)/gi;
/** The same for an alias as a key: `*name : value`. */
const ALIAS_KEY = /(?:^|[{,[?])[^\S\n]*\*[^\s,[\]{}]+[^\S\n]*(:|#|$)/g;
/** A line's own key, when it begins with one: quoted, or plain. */
const OWN_KEY = /^[^\S\n]*(?:"(?:[^"\\]|\\.)*"[^\S\n]*|'(?:[^']|'')*'[^\S\n]*|(?![-?][^\S\n])[^\s"'{[\]},&*!|>%@`#].*?):(?=[\s{["']|$)/;
/** How much of a line's end is kept, where a key may go on. */
const TAIL = 64;

/** An escape in double quotes that stands for a letter, or that joins two lines. */
const ESCAPE = /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U0{4}([\da-fA-F]{4})|\n[^\S\n]*(?=\S))/g;
/** Text with the letters that escapes in it stand for. */
const unescaped = (text: string): string =>
	text.includes('\\') ? text.replace(ESCAPE, (all, x?: string, u?: string, U?: string) => {
		const code = x ?? u ?? U;
		if (code === undefined) return '';
		const c = String.fromCharCode(parseInt(code, 16));
		return /\w/.test(c) ? c : all;
	}) : text;

/**
 * A line without what stands in brackets or quotes behind another key at its start: that is this key's, whatever it says. (Commas in its
 * place, so every other character stands where it did.) A line that begins otherwise is as it was.
 */
function withoutNested(line: string): string {
	const own = OWN_KEY.exec(line)?.[0];
	if (own === undefined || /(?<![\w-])private["']?\s*:$/i.test(own)) return line;
	let kept = own;
	let depth = 0;
	/** Whether a bracket or a quote may open here: not in the middle of a word. */
	let fresh = true;
	for (let i = own.length; i < line.length; i++) {
		const c = line[i]!;
		if (fresh && (c === '"' || c === "'")) {
			const end = endOfQuote(line, i);
			// Behind a comma it may be the next key.
			const quoted = line.slice(i, end);
			kept += !depth && /^["']private["']$/i.test(quoted) ? quoted : ','.repeat(end - i);
			i = end - 1;
			fresh = false;
			continue;
		}
		if (fresh && c === '#' && isSpace(line[i - 1]!)) break;
		if ((fresh || depth) && (c === '{' || c === '[')) depth++;
		kept += depth ? ',' : c;
		if (depth && (c === '}' || c === ']')) depth--;
		fresh = isSpace(c) || '{[,:'.includes(c);
	}
	return kept;
}
const isSpace = (c: string): boolean => c === ' ' || c === '\t';

/** Where a quoted text that begins at `from` is over; the line's end when it isn't on it. */
function endOfQuote(line: string, from: number): number {
	const quote = line[from]!;
	for (let i = from + 1; i < line.length; i++) {
		if (quote === '"' && line[i] === '\\') i++;
		else if (line[i] === quote) {
			if (quote === '"' || line[i + 1] !== quote) return i + 1;
			i++;
		}
	}
	return line.length;
}

/**
 * Whether text YAML can't read may say Private: `private` stands in it as a key, or an alias that may be it, with something true, an alias
 * or an escape after it.
 * @param open - of the property it is: whether an anchor before it may stand for `private`, and whether it begins in the middle of a line
 * @returns true, or what is to be kept of the text for reading on: little more than TAIL characters
 */
function look(text: string, { named, cut }: Pick<OpenEntry, 'named' | 'cut'>): true | string {
	const lines = unescaped(text).split('\n');
	const isWhole = lines.at(-1) === '';
	if (isWhole) lines.pop();
	let last = '';
	for (const [i, line] of lines.entries()) {
		if (/^\s*#/.test(line)) {
			last = '#';
			continue;
		}
		// (What a line said before it was cut isn't known.)
		const own = cut && !i ? line : withoutNested(line);
		last = own.slice(-TAIL);
		for (const key of named ? [KEY, ALIAS_KEY] : [KEY]) {
			for (const found of own.matchAll(key)) {
				const isLast = i === lines.length - 1;
				if (found[1] !== ':') {
					if (isLast && (isWhole || found[1])) last = `private ${found[1]}`;
					if (isLast || !lines[i + 1]!.trimStart().startsWith(':')) continue;
				}
				const value = [line.slice(found.index + found[0].length), ...lines.slice(i + 1)].join('\n');
				if (/[*\\]/.test(value) || value.split(/[^\w.+-]+/).some(isTrue)) return true;
				// (The word it ends with may go on.)
				return isWhole ? 'private:\n' : `private: ${/[\w.+-]*$/.exec(value.slice(-TAIL))![0]}`;
			}
		}
	}
	return isWhole ? `${last}\n` : last;
}

/** Whether an anchor in a property may stand for `private`. */
function namesIt(text: string): boolean {
	const anchor = text.indexOf('&');
	return anchor >= 0 && unescaped(text.slice(anchor)).toLowerCase().includes('private');
}

/** The property of a block that is being read: plain data, so a parser state can hold it. */
export interface OpenEntry {
	/** How far the block's first property is indented (0 in most); null before there is one. */
	indent: number | null;
	/** Its line and those below it that belong to it, each with its line break: up to ENTRY_MAX characters, and the line that passed it. */
	text: string;
	/** It was longer than that: `text` is what is kept of its beginning (`look`), and what came after. */
	cut?: true;
	/** An anchor in the block so far may stand for `private`: an alias as a key may be it. */
	named?: true;
}

/**
 * Reads a block's lines for one that says Private. A property begins at a line with a `:` that is indented no further than the block's first;
 * every other line belongs to the property above it.
 */
export class BlockLines {
	/**
	 * @param open - where the lines before these ended; changed as lines are added
	 * @param yaml - how many characters may still be read as YAML; properties past that are taken in doubt
	 */
	constructor(
		readonly open: OpenEntry = { indent: null, text: '' },
		private yaml = 0
	) {}

	/** Whether only the beginning of a line was added so far. */
	get isInLine(): boolean {
		return this.open.text !== '' && !this.open.text.endsWith('\n');
	}

	/**
	 * Adds the next line, without its line break. True once something says Private: nothing more needs adding.
	 * @param goesOn - it's only the beginning of one, or more of it; the rest is added next
	 */
	add(line: string, goesOn = false): boolean {
		const { open } = this;
		if (!this.isInLine) {
			const indent = line.search(/\S/);
			// An empty line or a comment says nothing, wherever it stands.
			if (indent < 0 || line[indent] === '#') {
				if (goesOn) open.text += indent < 0 ? ' ' : '#';
				return false;
			}
			open.indent ??= indent;
			const begins = indent <= open.indent && line[indent] !== ':' && line.includes(':');
			if (begins && this.end()) return true;
		}

		if (open.text.length >= ENTRY_MAX) {
			this.meetsAnchors();
			const kept = look(open.text, open);
			if (kept === true) return true;
			open.text = kept;
			open.cut = true;
		}
		open.text += goesOn ? line : line + '\n';
		return false;
	}

	/** The property that was being read is whole: whether it says Private. */
	end(): boolean {
		const { open } = this;
		const { text, cut } = open;
		this.meetsAnchors();
		open.text = '';
		delete open.cut;
		const simple = SIMPLE.exec(text);
		if (simple) return isTrue(simple[1]!);
		if (!MAY_SAY.test(text) && !(open.named && text.includes('*'))) return false;
		const isInDoubt = (part: string) => look(part, { named: open.named, cut }) === true;
		if (cut || text.length > ENTRY_MAX) return isInDoubt(text);
		// (`? key: value` is another thing in braces than in a line of its own.)
		const says = /^\s*\?\s/.test(text) ? this.read(text) || null : this.read(text);
		if (says !== false) return says ?? isInDoubt(text);
		// It reads as something else, with what is below its line, or behind a comma: without that it may say so.
		const [value] = text.split(/[,}\]]/, 1) as [string];
		const first = value.split('\n', 1)[0]!;
		return [value, first].some((alone, i) => alone !== (i ? value : text) && MAY_SAY.test(alone) && (alone.length > this.yaml ? isInDoubt(alone) : this.read(alone) === true));
	}

	/** Whether a property that YAML reads by itself says Private; null: it can't be read, or no more is read (`yaml`). */
	private read(text: string): boolean | null {
		if (text.length > this.yaml) return null;
		this.yaml -= text.length;
		const read = readYaml(text);
		return read.ok && read.value !== null && typeof read.value === 'object' && !Array.isArray(read.value) ? isPrivate(read.value as Record<string, unknown>) : null;
	}

	private meetsAnchors(): void {
		if (!this.open.named && namesIt(this.open.text)) this.open.named = true;
	}
}

/**
 * @description Whether a line of a block says Private, for a block YAML can't read as a whole.
 * @param text - the block between its opening and closing lines, line breaks as `\n`
 * @example linesSayPrivate('private: true\nprivate: false') // true
 * @example linesSayPrivate('a: 1\na: 2\nmeta:\n  private: true') // false: it isn't the note's own
 */
export function linesSayPrivate(text: string): boolean {
	const lines = new BlockLines(undefined, YAML_MAX);
	return text.split('\n').some((line) => lines.add(line)) || lines.end();
}
