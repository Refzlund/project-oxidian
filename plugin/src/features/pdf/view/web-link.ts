import { plainLine } from '../core/markdown-escape'

/*
	──────────────────────────────
	   The PDF's own web links
	──────────────────────────────
	A link annotation can be invisible and as big as the page, so a click on one never opens its address
	straight away: a menu at the pointer shows the address and offers to open or copy it (design → The PDF's own
	links). Only web and mail addresses get that far (`render/pdf-links.ts` `safeUrl`); others are refused.

	→ NOTE: the address shown is the one that opens, as the URL parser wrote it (`safeUrl`): a host in another
	  script is in its `xn--` form and the path's other characters are percent-encoded, so direction controls
	  can't turn it round on screen. `plainLine` also cleans an address that is only shown (a refused one).
*/

/** The longest address shown whole; a longer one keeps its start (the site) and its end. */
const longest = 90

/** An address as a menu or notice shows it: one plain line, a long one shortened in the middle. */
export function shownAddress(url: string): string {
	const line = plainLine(url).trim()
	return line.length <= longest ? line : `${line.slice(0, 60)}…${line.slice(-(longest - 61))}`
}

/** What the menu for a web or mail link offers: the address, and the words of the item that opens it. */
export function webLinkChoices(url: string): { address: string; open: string } {
	return { address: shownAddress(url), open: url.startsWith('mailto:') ? 'Write an email' : 'Open in the browser' }
}
