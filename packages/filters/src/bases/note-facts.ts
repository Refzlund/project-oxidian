import { reading } from './work';

/*
	──────────────────────────────
	   The server's facts, read as Obsidian's
	──────────────────────────────
	The server reads a note's tags and links with Oxidian's own parser (@oxidian/metadata), not Obsidian's. Where
	the two are known to read a note differently, a filter's answer from the server's facts could be wrong, so
	these say whether a note is clear of every known difference; the caller is unsure when it isn't.

	→ NOTE: only the differences found by reading both parsers are checked. One not yet found can still make a
	  lenient answer miss a file Obsidian shows (index.ts, matchesLenient).
*/

/**
 * Whether the server read a note's frontmatter tags into its facts as Obsidian 1.15.1 does (its
 * parseFrontMatterTags). Obsidian reads one `tags` key (any case), keeps texts only, trims them, drops those with
 * a space and never splits on commas; the server also reads `tag`, splits on spaces and commas, reads numbers,
 * strips every leading `#` and drops all-digit tags. They agree when every text holds one tag either way.
 */
export function frontmatterTagsAsObsidian(properties: Record<string, unknown>): boolean {
	const keys = Object.keys(properties).filter((k) => /^tags?$/i.test(k));
	if (keys.length === 0) return true;
	if (keys.length > 1 || keys[0].toLowerCase() !== 'tags') return false;
	const value = properties[keys[0]];
	const items = Array.isArray(value) ? value : [value];
	return items.every((item) => {
		// Neither reads anything else from a list (null, yes/no, an object); a number only the server reads.
		if (typeof item === 'number') return false;
		if (typeof item !== 'string') return true;
		const text = item.trim();
		if (text === '') return true;
		// One tag, at most one `#` before it, not all digits: the server keeps exactly what Obsidian does. Not
		// `[[x]]` either: the server keeps it as a tag, where YAML, unquoted, reads a list in a list.
		const oneTag = !/[\s,]/.test(text) && !text.startsWith('##') && /[^0-9]/.test(text.replace(/^#/, ''));
		return oneTag && !text.startsWith('[[');
	});
}

/*
	A note's links: answered only when every `[[…]]` and `](` in its text, wherever it stands, is written in a
	small grammar both parsers read alike (`bodyLinksAgree`, `frontmatterLinksAgree`, `frontmatterQuoted`).
	That bounds HOW a link may be written, not WHERE: which links each parser skips (in code, a comment, maths,
	an indented block) rests on the server's parser skipping the same places as Obsidian's, as it was written to.
	What puts a link outside the grammar, each from reading both parsers:
	- a target the server drops and Obsidian keeps: empty (`[[#Heading]]`, `[[|x]]`), starting with a scheme
	  (`[[Re: Budget]]`, the server takes `Re:` for an address), or longer than the server's parser's LIMIT;
	- a target the two write differently: a no-break space or unnormalized letters (Obsidian changes both), a
	  backslash (Obsidian drops one before a `|`), brackets inside, `obsidian:` (the server reads its `file`);
	- a markdown link `[…](…)` other than to an address with a scheme (both drop those; for any other, they
	  decode, nest and stop differently), and a reference definition `[label]: …`;
	- in the frontmatter, anything but a value that is one whole `[[…]]`, outside any map: Obsidian reads such a
	  value in a map and a markdown link value, and no link out of text around one; the server, the reverse;
	- in the frontmatter, a `[[` not just after a quote: YAML reads `[[x]]` unquoted as a list in a list, the
	  server's parser as the text `[[x]]` (also why such a property's value is unsure: values.ts, FileValue);
	  and a frontmatter the two find in different places (`frontmatterRegion`);
	- a line break that is a lone `\r`: both read one, where the scan below reads only `\n`.
*/

/**
 * A link target starting with a scheme (`https:`, `Re:`), as the server's parser tells one in a note's text
 * (state.ts, externalScheme): after any spaces. (It also skips a `<`, which no plain target holds.)
 */
const SCHEME = /^\s*[A-Za-z][A-Za-z0-9+.-]+:/;
/** A markdown link's address starting with a scheme, read where it starts (`lastIndex`): after spaces and a `<`. */
const ADDRESS_SCHEME = /\s*<?[A-Za-z][A-Za-z0-9+.-]+:/y;
/** The server's parser drops a link target past its LIMIT (4096); some room kept below it. */
const LONGEST_TARGET = 4000;
/** A reference definition (`[label]: address`), not a footnote's (`[^1]: …`). */
const DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:/m;

/** Whether both read a link's target (its text before `|` or `#`) as the same, kept link (see above). */
function plainTarget(target: string): boolean {
	return (
		target.trim() !== '' &&
		target.length <= LONGEST_TARGET &&
		!/[[\]\\<\u00A0]/.test(target) &&
		!SCHEME.test(target) &&
		target === target.normalize('NFC')
	);
}

/**
 * Whether every link in a note's text is in the grammar both read alike (see above). One pass: each search
 * goes on from where the last stopped, so a text full of `[[` or `](` costs no more than its length.
 */
function bodyLinksAgree(text: string): boolean {
	if (/obsidian:/i.test(text) || DEFINITION.test(text) || /\r(?!\n)/.test(text)) return false;
	let newline = text.indexOf('\n');
	let close = text.indexOf(']]');
	for (let at = text.indexOf('[['); at !== -1; ) {
		if (newline !== -1 && newline < at) newline = text.indexOf('\n', at);
		if (close !== -1 && close < at + 2) close = text.indexOf(']]', at + 2);
		// Not closed on its line: a link for neither. On from the next line.
		if (close === -1 || (newline !== -1 && newline < close)) {
			if (newline === -1) break;
			at = text.indexOf('[[', newline + 1);
			continue;
		}
		const inner = text.slice(at + 2, close);
		const cut = inner.search(/[|#]/);
		if (!plainTarget(cut === -1 ? inner : inner.slice(0, cut))) return false;
		at = text.indexOf('[[', close + 2);
	}
	for (let at = text.indexOf(']('); at !== -1; at = text.indexOf('](', at + 2)) {
		ADDRESS_SCHEME.lastIndex = at + 2;
		if (!ADDRESS_SCHEME.test(text)) return false;
	}
	return true;
}

/**
 * @description Whether the server's links and embeds of a note (`facts.links`, `facts.embeds`) are the ones
 *   Obsidian 1.15.1 reads (its frontmatter links, links and embeds): every link in its text and its frontmatter
 *   is in the grammar both read alike (see above).
 * @param text - the note's whole text, frontmatter included
 * @param properties - its frontmatter as the server read it
 */
export function linksAsObsidian(text: string, properties: Record<string, unknown>): boolean {
	reading(text.length);
	if (!bodyLinksAgree(text) || !frontmatterQuoted(text)) return false;
	return Object.values(properties).every((value) => frontmatterLinksAgree(value, false, 0));
}

/**
 * @description Whether a property the server's parser read as text starting `[[` is that text to Obsidian too:
 *   both find the same frontmatter, and every `[[` in it comes just after a quote (`frontmatterQuoted`).
 * @param text - the note's whole text
 */
export function frontmatterLinksAlike(text: string): boolean {
	reading(text.length);
	return frontmatterQuoted(text);
}

/**
 * Whether both parsers find the same frontmatter (`frontmatterRegion`), or none, and every `[[` in it comes just
 * after a quote, so that YAML, and Obsidian with it, reads each as text, as the server's parser does. Unquoted
 * (`For: [[Arthur]]`, `- [[Arthur]]`, `[ [[Arthur]] ]`), YAML reads a list in a list: Obsidian finds no link
 * there and gives the property a list, where the server's parser keeps the text, a link to it.
 */
function frontmatterQuoted(text: string): boolean {
	const region = frontmatterRegion(text);
	if (region === 'none') return true;
	if (region === 'differ') return false;
	for (let at = text.indexOf('[[', region.from); at !== -1 && at < region.to; at = text.indexOf('[[', at + 2)) {
		if (text[at - 1] !== '"' && text[at - 1] !== "'") return false;
	}
	return true;
}

/** A line break, for both parsers: `\r\n`, a lone `\r` or `\n` (Obsidian turns the first two into `\n`). */
const BREAK = /\r\n|\r|\n/g;
/** After the opening `---`, read there (`lastIndex`): the rest of its line, and its line break. */
const OPENING_REST = /([ \t]*)(?:\r\n|\r|\n)/y;
/** The server's closing line (packages/metadata, FM_CLOSE), read where a line starts (`lastIndex`). */
const SERVER_CLOSE = /(?:---|\.\.\.)[ \t]*(?:\r|\n|$)/y;

/**
 * Where a note's frontmatter lies, when both parsers find the same one: from just after its opening line to the
 * start of its closing line. Both skip a leading BOM, the server's parser (packages/metadata, markdown.ts) any
 * number of them. The server's parser opens on `---` with any spaces or tabs after it, and closes on `---` or
 * `...` with any after it; Obsidian (its metadata cache's markdown reader) opens on `---` alone, and closes on
 * any line starting `---`.
 * @returns 'none' when neither finds one; 'differ' when only one does, they close on different lines, or it
 *   never closes (the server's parser refuses that, Obsidian finds none)
 */
function frontmatterRegion(text: string): { from: number; to: number } | 'none' | 'differ' {
	const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	// The server's parser skips any number of BOMs, Obsidian one: past one, only the server may find one.
	if (text.charCodeAt(start) === 0xfeff) return 'differ';
	if (!text.startsWith('---', start)) return 'none';
	OPENING_REST.lastIndex = start + 3;
	const opening = OPENING_REST.exec(text);
	if (!opening) return 'none';
	if (opening[1] !== '') return 'differ';

	const from = OPENING_REST.lastIndex;
	for (let line = from; ; ) {
		SERVER_CLOSE.lastIndex = line;
		const server = SERVER_CLOSE.test(text);
		const obsidian = text.startsWith('---', line);
		if (server || obsidian) return server && obsidian ? { from, to: line } : 'differ';
		BREAK.lastIndex = line;
		const next = BREAK.exec(text);
		if (!next) return 'differ';
		line = next.index + next[0].length;
	}
}

/**
 * Whether both read the same links from one frontmatter value (see above).
 * @param inMap - whether it is inside a map, where the server reads no links
 * @param depth - the lists it is inside: the server reads no links below 32 of them
 */
function frontmatterLinksAgree(value: unknown, inMap: boolean, depth: number): boolean {
	if (typeof value === 'string') {
		if (!value.includes('[[') && !value.includes('](')) return true;
		const whole = /^\[\[([^[\]]*)\]\]$/.exec(value);
		return !inMap && depth <= 32 && !!whole && plainTarget(whole[1].split(/[|#]/)[0]);
	}
	if (Array.isArray(value)) return value.every((item) => frontmatterLinksAgree(item, inMap, depth + 1));
	if (value && typeof value === 'object') return Object.values(value).every((item) => frontmatterLinksAgree(item, true, depth));
	return true;
}
