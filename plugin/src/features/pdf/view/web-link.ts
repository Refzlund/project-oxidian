import { plainLine } from '../core/markdown-escape'

/*
	──────────────────────────────
	   The PDF's own web links
	──────────────────────────────
	A link annotation can be invisible and as big as the page, so a click on one never opens its address
	straight away: a menu at the pointer shows the address and offers to open or copy it (design → The PDF's own
	links). Only web and mail addresses get that far (`render/pdf-links.ts` `safeUrl`, which also refuses one
	with a name before its site, `https://www.bank.com@example.invalid/`); others are refused.

	→ KEY: the site is what the person judges, so it is always shown whole and first: only the path and query
	  after it are shortened (a long host could otherwise push the real one out of view). A mail address shows
	  its recipient whole and the names of its fields (`subject`, `body`, `attach`…), so none is hidden.
	→ NOTE: the address shown is the one that opens, as the URL parser wrote it (`safeUrl`): a host in another
	  script is in its `xn--` form and the path's other characters are percent-encoded, so direction controls
	  can't turn it round on screen. `plainLine` also cleans an address that is only shown (a refused one).
*/

/** How long an address may be before what follows its site is shortened (the site itself never is). */
const longest = 90

/** Text shortened in the middle to `room` characters (at least 24), keeping its start and end. */
function shortened(text: string, room: number): string {
	const fits = Math.max(24, room)
	if (text.length <= fits) return text
	const head = Math.ceil((fits - 1) * 0.6)
	return `${text.slice(0, head)}…${text.slice(text.length - (fits - 1 - head))}`
}

/** A URL, when the text is one; null otherwise. */
function parsed(text: string): URL | null {
	try {
		return new URL(text)
	} catch {
		// Not an address the parser can read (a refused one, as the PDF wrote it): shown as text.
		return null
	}
}

/**
 * An address as a menu or notice shows it, one plain line: a web address's scheme and site whole, then its
 * path and query, shortened in the middle when long; a mail address's recipient whole, then its fields' names;
 * anything else (a refused address) its start and end.
 * @example shownAddress('https://www.example.invalid/a/very/long/path') // site whole, path shortened if long
 */
export function shownAddress(url: string): string {
	const line = plainLine(url).trim()
	const address = parsed(line)
	if (address?.protocol === 'mailto:') {
		const fields = [...new Set([...address.searchParams.keys()].map(plainLine))]
		return `mailto:${shortened(address.pathname, longest)}${fields.length ? `?${fields.map((name) => `${name}=…`).join('&')}` : ''}`
	}
	if (!address?.host) return shortened(line, longest)
	// (`host`, not the address as written: a name before the site, `user@`, is never shown as if it were one.)
	const site = `${address.protocol}//${address.host}`
	const rest = `${address.pathname}${address.search}${address.hash}`
	return rest === '/' ? `${site}/` : site + shortened(rest, longest - site.length)
}

/** What the menu for a web or mail link offers: the address, and the words of the item that opens it. */
export function webLinkChoices(url: string): { address: string; open: string } {
	return { address: shownAddress(url), open: url.startsWith('mailto:') ? 'Write an email' : 'Open in the browser' }
}
