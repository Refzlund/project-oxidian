export interface FoundLink {
	/** Offset of the link's first `[`. */
	start: number
	end: number
	/** The link target as Obsidian would resolve it, e.g. `Note`, `Folder/Note#Heading`. */
	linktext: string
}

// [[target]] / [[target|alias]] / [[target#heading]] — not embeds (![[...]]) or escaped (\[[...]]).
const wikilinkPattern = /(?<![!\\])\[\[([^\[\]|]+?)(?:\|[^\[\]]*)?\]\]/g
// [text](target.md) / [text](<target with spaces.md>) — not images (![...](...)).
const markdownLinkPattern = /(?<![!\]\\])\[[^\[\]]*\]\(\s*(?:<([^<>]+)>|([^\s()<>]+))\s*\)/g
const urlScheme = /^[a-z][a-z0-9+.-]*:/i

/** Finds links to notes in a piece of Markdown, in order of position. */
export function findLinks(text: string): FoundLink[] {
	const links: FoundLink[] = []

	for (const match of text.matchAll(wikilinkPattern)) {
		const linktext = match[1].trim()
		if (linktext) links.push({ start: match.index, end: match.index + match[0].length, linktext })
	}

	for (const match of text.matchAll(markdownLinkPattern)) {
		const target = (match[1] ?? match[2]).trim()
		if (!target || urlScheme.test(target)) continue
		links.push({ start: match.index, end: match.index + match[0].length, linktext: safeDecode(target) })
	}

	links.sort((a, b) => a.start - b.start)
	return links.filter((link, i) => i === 0 || link.start >= links[i - 1].end)
}

function safeDecode(value: string) {
	if (!value.includes('%')) return value
	try {
		return decodeURI(value)
	} catch {
		return value
	}
}
