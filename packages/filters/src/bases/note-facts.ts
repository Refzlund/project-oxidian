import { reading } from './work';

/*
	──────────────────────────────
	   The server's facts, read as Obsidian's
	──────────────────────────────
	The server reads a note's links with Oxidian's own reader (@oxidian/metadata), not Obsidian's. Where the two
	are known to read a note differently, a filter's answer from the server's facts could be wrong, so these say
	whether a note is clear of every known difference; the caller is unsure when it isn't.

	Its frontmatter the server reads as Obsidian 1.15.1 does (YAML, its boundaries, its tags, its links; metadata
	FACTS_READER 3), so a note's properties and frontmatter tags need no check here, and its frontmatter links
	only the one difference left (`frontmatterLinksAgree`).

	→ NOTE: only the differences found by reading both readers are checked. One not yet found can still make a
	  lenient answer miss a file Obsidian shows (index.ts, matchesLenient).
	→ GOTCHA: facts the server kept from an older reader are read again in the background (server
	  facts-reread.ts), but only a live note's: a note kept as a whole file waits for its next upload, and one
	  whose reading failed twice for its next edit. A lenient filter reads a note whose facts are an older
	  reader's as unread (FilterFile.unread: server filter-vault.ts) once stored facts say which reader read them
	  (STAMPED_FACTS there); until then, answers about such a note are the older reader's.
*/

/*
	A note's body links: answered only when every `[[…]]` and `](` after its frontmatter is written in a small
	grammar both readers read alike (`bodyLinksAgree`). That bounds HOW a link may be written, not WHERE: which
	links each reader skips (in code, a comment, maths, an indented block) rests on the server's reader skipping
	the same places as Obsidian's, as it was written to. What puts a link outside the grammar, each from reading
	both readers:
	- a target the server drops and Obsidian keeps: empty (`[[#Heading]]`, `[[|x]]`), starting with a scheme
	  (`[[Re: Budget]]`, the server takes `Re:` for an address), or longer than the server's reader's LIMIT;
	- a target the two write differently: a no-break space or unnormalized letters (Obsidian changes both), a
	  backslash (Obsidian drops one before a `|`), brackets inside, `obsidian:` (the server reads its `file`);
	- a markdown link `[…](…)` other than to an address with a scheme (both drop those; for any other, they
	  decode, nest and stop differently), and a reference definition `[label]: …`;
	- a line break that is a lone `\r`: both read one, where the scan below reads only `\n`.
*/

/**
 * A link target starting with a scheme (`https:`, `Re:`), as the server's reader tells one in a note's text
 * (state.ts, externalScheme): after any spaces. (It also skips a `<`, which no plain target holds.)
 */
const SCHEME = /^\s*[A-Za-z][A-Za-z0-9+.-]+:/;
/** A markdown link's address starting with a scheme, read where it starts (`lastIndex`): after spaces and a `<`. */
const ADDRESS_SCHEME = /\s*<?[A-Za-z][A-Za-z0-9+.-]+:/y;
/** The server's reader drops a link target past its LIMIT (4096); some room kept below it. */
const LONGEST_TARGET = 4000;
/** A reference definition (`[label]: address`), not a footnote's (`[^1]: …`). */
const DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:/m;

/** Whether both read a body link's target (its text before `|` or `#`) as the same, kept link (see above). */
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
 * Whether every link in a note's body, from `from` on, is in the grammar both read alike (see above). One pass:
 * each search goes on from where the last stopped, so a text full of `[[` or `](` costs no more than its length.
 * @param from - where the body starts, past the frontmatter (`bodyStart`)
 */
function bodyLinksAgree(text: string, from: number): boolean {
	if (/obsidian:/i.test(text) || DEFINITION.test(text) || /\r(?!\n)/.test(text)) return false;
	let at = text.indexOf('[[', from);
	let newline = text.indexOf('\n', at);
	let close = text.indexOf(']]', at);
	while (at !== -1) {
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
	for (let at = text.indexOf('](', from); at !== -1; at = text.indexOf('](', at + 2)) {
		ADDRESS_SCHEME.lastIndex = at + 2;
		if (!ADDRESS_SCHEME.test(text)) return false;
	}
	return true;
}

/** The opening line of a frontmatter, read after any BOM (`lastIndex`): `---` alone and its line break. */
const OPENING = /---\r?\n/y;

/**
 * Where a note's body starts: just past its frontmatter's closing `---`, or 0 when it has no frontmatter. Both
 * readers find a frontmatter alike: after one BOM, `---` alone on the first line opens it, the first line starting
 * `---` closes it, and one never closed is none. (Lines end at `\n`: a text with a lone `\r` is refused first.)
 */
function bodyStart(text: string): number {
	OPENING.lastIndex = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	if (!OPENING.test(text)) return 0;
	for (let line = OPENING.lastIndex; line > 0; line = text.indexOf('\n', line) + 1) {
		if (text.startsWith('---', line)) return line + 3;
	}
	return 0;
}

/**
 * @description Whether the server's links and embeds of a note (`facts.links`, `facts.embeds`) are the ones
 *   Obsidian 1.15.1 reads (its frontmatter links, links and embeds): every link in its body is in the grammar both
 *   read alike (see above), and its frontmatter holds no link only Obsidian reads (`frontmatterLinksAgree`).
 * @param text - the note's whole text, frontmatter included
 * @param properties - its frontmatter as the server read it
 */
export function linksAsObsidian(text: string, properties: Record<string, unknown>): boolean {
	reading(text.length);
	return bodyLinksAgree(text, bodyStart(text)) && frontmatterLinksAgree(properties);
}

/**
 * Whether the server read the links Obsidian reads from a note's properties (its frontmatterLinks: each text, in
 * maps and lists at any depth, that is one whole `[[…]]` or markdown link). The server's reader follows Obsidian's
 * (metadata frontmatterLink) but drops a link whose target is empty once its `#heading` is cut (`[[#Plan]]`,
 * `[[ ]]`, `[x](#plan)`), where Obsidian keeps it, with the target as written (`#Plan`, or nothing). A markdown
 * link with no address at all (`[x]()`, `[x]( )`) isn't one of these: Obsidian's reader throws on it and keeps no
 * metadata for the note, and the server reads such a note the same way (metadata `breaksObsidianReader`), so its
 * properties are empty here.
 */
function frontmatterLinksAgree(properties: Record<string, unknown>): boolean {
	const left: unknown[] = [properties];
	while (left.length) {
		const value = left.pop();
		if (typeof value === 'string') {
			if (mayLinkToNothing(value)) return false;
		} else if (value && typeof value === 'object') {
			for (const item of Array.isArray(value) ? value : Object.values(value)) left.push(item);
		}
	}
	return true;
}

/** A markdown link's address, read just after its `](` (`lastIndex`), that may be empty or only a `#heading`. */
const EMPTY_ADDRESS = /\s*<?\s*[#%)>]/y;

/**
 * Whether a frontmatter text may be a link whose target the server drops (see frontmatterLinksAgree): a whole
 * `[[…]]` whose target is empty once its `#heading` is cut, split as Obsidian splits one (a `|` after its first
 * character, a last `\` dropped, then trimmed: a no-break space is trimmed too); or a markdown link whose address
 * may start with `#` (or be empty: such a text leaves the note no metadata in both readers, so it never reaches
 * here with properties) (and, as an address that decodes to nothing may start with `%`, those too).
 */
function mayLinkToNothing(text: string): boolean {
	if (text.startsWith('[[') && text.endsWith(']]')) {
		const inner = text.slice(2, -2);
		const bar = inner.indexOf('|');
		let target = (bar > 0 ? inner.slice(0, bar) : inner).trim();
		if (target.endsWith('\\')) target = target.slice(0, -1);
		return target.trim().split('#')[0] === '';
	}
	if (!text.startsWith('[') || !text.endsWith(')')) return false;
	for (let at = text.indexOf(']('); at !== -1; at = text.indexOf('](', at + 2)) {
		EMPTY_ADDRESS.lastIndex = at + 2;
		if (EMPTY_ADDRESS.test(text)) return true;
	}
	return false;
}
