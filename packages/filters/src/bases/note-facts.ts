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
		// One tag, at most one `#` before it, not all digits: the server keeps exactly what Obsidian does.
		return !/[\s,]/.test(text) && !text.startsWith('##') && /[^0-9]/.test(text.replace(/^#/, ''));
	});
}

/**
 * Text that differs between the two in a note's body: an `obsidian:` address (the server reads its `file` as a
 * link, Obsidian doesn't), a link to a heading or block of the note itself (`[[#…]]`, `[[^…]]`, `[[|…]]`, `[](#…)`:
 * Obsidian keeps it, the server drops it), and a markdown destination in `<…>` (read differently). A
 * percent-escaped destination, decoded differently too, is `percentDestination`.
 */
const BODY_DIFFERS = /obsidian:|\[\[\s*(?:[#^|]|\]\])|\]\(\s*[#<]/i;

/**
 * Whether a markdown destination (from a `](` to the next `)`) holds a `%`. A scan from one `](` to the next
 * after its `)`, so every character is looked at once: an expression would look again from each `](`, which a
 * note full of them makes take time growing with the square of its length.
 */
function percentDestination(text: string): boolean {
	// The next `%` from where the scan is: looked for again only once the scan has passed it.
	let percent = text.indexOf('%');
	for (let at = text.indexOf(']('); at !== -1 && percent !== -1; ) {
		if (percent < at) percent = text.indexOf('%', at);
		const close = text.indexOf(')', at + 2);
		if (percent !== -1 && (close === -1 || percent < close)) return true;
		if (close === -1) return false;
		at = text.indexOf('](', close + 1);
	}
	return false;
}

/**
 * @description Whether the server's links and embeds of a note (`facts.links`, `facts.embeds`) are the ones
 *   Obsidian 1.15.1 reads (its frontmatter links, links and embeds), as far as the known differences go (see
 *   the section above): none of BODY_DIFFERS in its text, and frontmatter where both read the same links.
 *   Obsidian reads a frontmatter value that is wholly `[[…]]` (in a list or a map) or a markdown link; the
 *   server reads each `[[…]]` inside a text (in a list, not a map). They agree on a value with no `[[` or
 *   `](`, and on one that is a single `[[…]]` outside any map.
 * @param text - the note's whole text, frontmatter included
 * @param properties - its frontmatter as the server read it
 */
export function linksAsObsidian(text: string, properties: Record<string, unknown>): boolean {
	reading(text.length);
	if (BODY_DIFFERS.test(text) || percentDestination(text)) return false;
	return Object.values(properties).every((value) => frontmatterLinksAgree(value, false, 0));
}

/**
 * Whether both read the same links from one frontmatter value (see linksAsObsidian).
 * @param inMap - whether it is inside a map, where the server reads no links
 * @param depth - the lists it is inside: the server reads no links below 32 of them
 */
function frontmatterLinksAgree(value: unknown, inMap: boolean, depth: number): boolean {
	if (typeof value === 'string') {
		if (!value.includes('[[') && !value.includes('](')) return true;
		return !inMap && depth <= 32 && /^\[\[[^[\]]*\]\]$/.test(value);
	}
	if (Array.isArray(value)) return value.every((item) => frontmatterLinksAgree(item, inMap, depth + 1));
	if (value && typeof value === 'object') return Object.values(value).every((item) => frontmatterLinksAgree(item, true, depth));
	return true;
}
