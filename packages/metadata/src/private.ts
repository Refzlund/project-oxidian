import { readYaml } from './frontmatter';

/*
	──────────────────────────────
	  What says that a note is Private
	──────────────────────────────
	A note is Private by its `private` property (`isPrivate`). A block YAML can't read as a whole (a property that
	stands twice, a bracket that never closes) has no properties, so there its lines are asked one property at a time
	(`BlockLines`): one of them saying Private is enough, whatever the others say.

	→ KEY: in doubt a line says Private. A property that YAML reads by itself is taken at its word, comments, quotes
	  and nesting included; one it can't read says Private when `private` stands in it as a key with anything true
	  after it. So a line inside another property's quoted text that runs on at the start of a line counts too.
	→ NOTE: it costs time in step with the block's length: lines without `private` are only looked over, most of the
	  others are matched by `SIMPLE`, and at most YAML_MAX characters of a block's properties go to YAML again.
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
const MAY_SAY = /private|\\[xuU]/i;
/** `private` as a key, wherever it stands. */
const KEY = /(?<![\w-])private["']?(?:\s|#[^\n]*\n)*:/i;

/** Whether text YAML can't read may say Private: `private` stands in it as a key, with something true, an alias or an escape after it. */
function mayBePrivate(text: string): boolean {
	const key = KEY.exec(text);
	if (!key) return false;
	const value = text.slice(key.index + key[0].length);
	return /[*\\]/.test(value) || value.split(/[^\w.+-]+/).some(isTrue);
}

/** The property of a block that is being read: plain data, so a parser state can hold it. */
export interface OpenEntry {
	/** How far the block's first property is indented (0 in most); null before there is one. */
	indent: number | null;
	/** Its line and those below it that belong to it, each with its line break: up to ENTRY_MAX characters, and the line that passed it. */
	text: string;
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

	/** Adds the next line, without its line break. True once something says Private: nothing more needs adding. */
	add(line: string): boolean {
		const indent = line.search(/\S/);
		// An empty line or a comment says nothing, wherever it stands.
		if (indent < 0 || line[indent] === '#') return false;
		const { open } = this;
		open.indent ??= indent;
		const begins = indent <= open.indent && line[indent] !== ':' && line.includes(':');
		if (begins && this.end()) return true;

		if (open.text.length >= ENTRY_MAX) return mayBePrivate(line);
		open.text += line + '\n';
		return false;
	}

	/** The property that was being read is whole: whether it says Private. */
	end(): boolean {
		const { text } = this.open;
		this.open.text = '';
		const simple = SIMPLE.exec(text);
		if (simple) return isTrue(simple[1]!);
		if (!MAY_SAY.test(text)) return false;
		if (text.length <= Math.min(this.yaml, ENTRY_MAX)) {
			this.yaml -= text.length;
			const read = readYaml(text);
			if (read.ok && read.value !== null && typeof read.value === 'object' && !Array.isArray(read.value)) return isPrivate(read.value as Record<string, unknown>);
		}
		return mayBePrivate(text);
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
