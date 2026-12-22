import { escapeStatements, plainLine } from './markdown-escape'
import { embedLayers, type EmbedLayer, type PageNumber, type PdfTarget, type UserRect } from './types'

/*
	──────────────────────────────
	       Links to PDF places
	──────────────────────────────
	The `#page=3&selection=…&rect=…` subpath, read and written with Obsidian's and PDF++'s meanings plus
	Oxidian's own page ranges and `id=` (design → Links). Reading never loses anything: a parameter this
	version doesn't know, or a known one with a value it can't read, is kept in `unknown` and written back.

	→ KEY: `writeTarget` puts `page` first, then Obsidian's and PDF++'s parameters in the order they write
	  them, then Oxidian's, then the unknown ones in the order they were read. A link written by Obsidian or
	  PDF++ (`page=1&selection=76,15,76,16&color=yellow`) is written back byte for byte.
	→ GOTCHA: a known parameter with a value this version can't read (`selection=1,2`) is kept as unknown, so
	  `writeTarget` writes it after the known ones: such a link isn't written back byte for byte.
	→ GOTCHA: a bare parameter without `=` (`#foo`) is read as `foo` with an empty value and written back as
	  `foo=`. Link rewriting (`rewrite.ts`) edits parameters in place, so it never re-writes those.
	→ NOTE: ranges are written as `page=3-5`. The design kept `page=3&to=5` in reserve in case Obsidian's own
	  viewer broke on a range; checked in Obsidian 1.15.1 (2026-12-13), links and embeds with `#page=3-5`,
	  `#page=3,5` and `#page=3&to=5` all open page 3, so the reserve form was never needed and isn't written.
	  It is still read (`to=`), and kept right when pages move (`rewrite.ts`).
*/

/** A link to a PDF, as found in Markdown. */
export interface PdfLink {
	/** The path to the PDF as the link names it (decoded, for a Markdown link). */
	linkpath: string
	/** The subpath as written, with its `#` (`''` when there is none). */
	subpath: string
	/** The subpath read. */
	target: PdfTarget
	/** The shown text: a wikilink's alias or a Markdown link's text; missing when a wikilink has none. */
	alias?: string
	/** `![[…]]` or `![…](…)`. */
	embed: boolean
	/** `[[wikilink]]` or `[text](markdown link)`. */
	form: 'wiki' | 'markdown'
}

/** A link found in a text, PDF or not, with where it is. */
export interface FoundLink {
	/** Offset of its first character (`!` of an embed included). */
	from: number
	/** Offset just after its last character. */
	to: number
	/** The link as written. */
	text: string
	/** The path as written, decoded for a Markdown link. */
	linkpath: string
	/** The subpath as written (raw, not decoded), with its `#`; `''` when none. */
	subpath: string
	alias?: string
	embed: boolean
	form: 'wiki' | 'markdown'
	/** A wikilink inside a table writes its alias after `\|`; rewriting keeps the backslash. */
	escapedPipe?: boolean
	/** A Markdown link whose destination is written in angle brackets (`<My Paper.pdf#page=3>`). */
	angled?: boolean
}

/** The most pages one range may expand to: a typo like `page=1-99999999` must not freeze the app. */
export const maxRangePages = 10000

/** A whole number; a number as links write one; a `page=` list of pages and ranges. */
const integer = /^\d+$/
const number = /^[-+]?(?:\d+\.?\d*|\.\d+)$/
const pageList = /^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/

/** A finite number from its text, or null. */
function readNumber(text: string): number | null {
	if (!number.test(text)) return null
	const n = Number(text)
	return Number.isFinite(n) ? n : null
}

/** Comma-separated numbers, exactly `count` of them (or any count in `counts`), or null. */
function readNumbers(text: string, counts: readonly number[]): number[] | null {
	const parts = text.split(',')
	if (!counts.includes(parts.length)) return null
	const out: number[] = []
	for (const part of parts) {
		const n = readNumber(part)
		if (n === null) return null
		out.push(n)
	}
	return out
}

/**
 * A `page=` value: one page, a range (`3-5`) or a list (`3,5,9-11`), expanded to its pages in order.
 * @returns the pages, or null when the value isn't a valid list or expands past `maxRangePages`
 */
export function readPageList(text: string): PageNumber[] | null {
	if (!pageList.test(text)) return null
	const pages: PageNumber[] = []
	for (const part of text.split(',')) {
		const [first, last = first] = part.split('-').map(Number)
		if (first < 1 || last < first || pages.length + (last - first + 1) > maxRangePages) return null
		for (let p = first; p <= last; p++) pages.push(p)
	}
	return pages
}

/**
 * Pages written back as a `page=` value, joining each ascending run into a range.
 * @example writePageList([3, 5, 9, 10, 11]) === '3,5,9-11'
 */
export function writePageList(pages: readonly PageNumber[]): string {
	const parts: string[] = []
	let i = 0
	while (i < pages.length) {
		let j = i
		while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++
		parts.push(j > i ? `${pages[i]}-${pages[j]}` : `${pages[i]}`)
		i = j + 1
	}
	return parts.join(',')
}

/**
 * Pages as a sentence names them, ranges joined.
 * @example pagesInWords([4]) === 'page 4'; pagesInWords([3, 5, 6, 7]) === 'pages 3, 5–7'
 */
export const pagesInWords = (pages: readonly PageNumber[]): string => `${pages.length === 1 ? 'page' : 'pages'} ${writePageList(pages).replace(/-/g, '–').replace(/,/g, ', ')}`

/** Whether pages are one ascending run of more than one page (`3,4,5`), the only shape `to=` can write. */
export const isPageRun = (pages: readonly PageNumber[]): boolean =>
	pages.length > 1 && pages.every((p, i) => i === 0 || p === pages[i - 1] + 1)

/** A number as a link writes it: no exponent, no `-0`. */
function writeNumber(n: number): string {
	if (Object.is(n, -0)) return '0'
	const text = String(n)
	return /e/i.test(text) ? n.toFixed(6).replace(/\.?0+$/, '') : text
}

/**
 * Reads one known parameter into the target.
 * @returns false when the key is unknown, already read, or its value can't be read (the caller keeps it)
 */
function readParam(target: PdfTarget, key: string, value: string): boolean {
	switch (key) {
		case 'page': {
			if (target.page !== undefined) return false
			const pages = readPageList(value)
			if (!pages) return false
			target.page = pages[0]
			if (pages.length > 1) target.pages = pages
			return true
		}
		case 'selection': {
			if (target.selection || !/^\d+,\d+,\d+,\d+$/.test(value)) return false
			target.selection = value.split(',').map(Number) as [number, number, number, number]
			return true
		}
		case 'rect': {
			const rect = target.rect ? null : readNumbers(value, [4])
			if (!rect) return false
			target.rect = rect as UserRect
			return true
		}
		case 'offset': {
			const offset = target.offset ? null : readNumbers(value, [2, 3])
			if (!offset) return false
			target.offset = offset as [number, number, number?]
			return true
		}
		case 'height': {
			const height = target.height === undefined ? readNumber(value) : null
			if (height === null || height <= 0) return false
			target.height = height
			return true
		}
		case 'annotations': {
			if (target.annotations) return false
			if (value === 'none') return (target.annotations = []), true
			const names = value.split(',')
			if (!names.every((name): name is EmbedLayer => (embedLayers as readonly string[]).includes(name))) return false
			target.annotations = [...new Set(names as EmbedLayer[])]
			return true
		}
		case 'id':
		case 'annotation':
		case 'color': {
			if (target[key] !== undefined || !value) return false
			target[key] = value
			return true
		}
		default:
			return false
	}
}

/**
 * Reads a PDF link's subpath. Never throws: what it can't read is kept in `unknown`, in order.
 * @param subpath - with or without its leading `#` (`#page=3&selection=12,0,14,30`)
 * @returns the target; `{}` for an empty subpath
 * @example parseTarget('#page=3-5&id=h1') // { page: 3, pages: [3, 4, 5], id: 'h1' }
 */
export function parseTarget(subpath: string): PdfTarget {
	const target: PdfTarget = {}
	const unknown: [string, string][] = []
	const body = subpath.startsWith('#') ? subpath.slice(1) : subpath
	/** The first `to=` (a range as `page=3&to=5`), read once `page` is known, and where it stood. */
	let to: { value: string; at: number } | null = null

	for (const part of body.split('&')) {
		if (!part) continue
		const eq = part.indexOf('=')
		const key = eq < 0 ? part : part.slice(0, eq)
		const value = eq < 0 ? '' : part.slice(eq + 1)
		if (key === 'to' && !to) to = { value, at: unknown.length }
		else if (!readParam(target, key, value)) unknown.push([key, value])
	}

	if (to && !readRangeEnd(target, to.value)) unknown.splice(to.at, 0, ['to', to.value])
	if (unknown.length) target.unknown = unknown
	return target
}

/** Applies `to=` to a single `page=`: `page=3&to=5` is pages 3–5. False when it can't (kept as unknown). */
function readRangeEnd(target: PdfTarget, value: string): boolean {
	if (target.page === undefined || target.pages || !integer.test(value)) return false
	const last = Number(value)
	if (last < target.page || last - target.page + 1 > maxRangePages) return false
	if (last > target.page) target.pages = Array.from({ length: last - target.page + 1 }, (_, i) => target.page! + i)
	return true
}

/**
 * Writes a target as a subpath: `page` first, then Obsidian's and PDF++'s parameters in their own order,
 * then Oxidian's, then unknown ones as read.
 * @param target - when `pages` holds more than one page it wins over `page`
 * @returns the subpath with its `#`, or `''` when there is nothing to write
 * @example writeTarget({ page: 1, selection: [76, 15, 76, 16], color: 'yellow' }) === '#page=1&selection=76,15,76,16&color=yellow'
 */
export function writeTarget(target: PdfTarget): string {
	const params: string[] = []
	const pages = target.pages && target.pages.length > 1 ? target.pages : null
	if (pages) params.push(`page=${writePageList(pages)}`)
	else if (target.page !== undefined) params.push(`page=${target.page}`)

	if (target.selection) params.push(`selection=${target.selection.join(',')}`)
	if (target.annotation !== undefined) params.push(`annotation=${target.annotation}`)
	if (target.offset) params.push(`offset=${target.offset.filter((n) => n !== undefined).map((n) => writeNumber(n!)).join(',')}`)
	if (target.rect) params.push(`rect=${target.rect.map(writeNumber).join(',')}`)
	if (target.color !== undefined) params.push(`color=${target.color}`)
	if (target.id !== undefined) params.push(`id=${target.id}`)
	if (target.height !== undefined) params.push(`height=${writeNumber(target.height)}`)
	if (target.annotations) params.push(`annotations=${target.annotations.length ? target.annotations.join(',') : 'none'}`)
	for (const [key, value] of target.unknown ?? []) params.push(`${key}=${value}`)

	return params.length ? `#${params.join('&')}` : ''
}

/**
 * An alias's text, for inside `[[…]]` or a Markdown link's brackets: one plain line (`plainLine`: a lone `\r` is
 * a line break to Obsidian's editor, and would end the link and leave the rest as Markdown), with square
 * brackets written as parentheses. (Spacing out `]]` isn't enough: an alias ending in `]` still meets the
 * link's own `]]`.) A Markdown link's text is escaped as well (`view/link-format.ts`); a wikilink's is `safeAlias`.
 */
export const aliasLine = (alias: string) => plainLine(alias).replace(/\[/g, '(').replace(/\]/g, ')')

/**
 * An alias made safe inside `[[…]]`: `aliasLine`, with Templater's opener `<%` as `<\%` (copied text can become
 * a new note, where Templater would run it: `markdown-escape.ts`), curly braces as parentheses, so no `{{…}}`
 * in it is one Oxidian's note variables work out (an alias shows, so theirs would), and an assignment's or a
 * bold equation's `=` as `\=` (`escapeStatements`), so no `**$x = 3**` or `**$x + 1 = 3**` in it gives a
 * variable a value. Braces aren't `\{` as in `escapeQuoted`: Obsidian shows an alias's Markdown as written, so
 * the backslash would show. An `=` has no stand-in, so its backslash shows, as `<\%`'s does.
 * → NOTE: `<\%`, not the `&lt;%` the escapers write elsewhere (`markdown-escape.ts`): an alias is never read for
 *   character references, so `&lt;` would show as written. A table writer's doubled backslash (`<\\%`) still
 *   leaves no `<%`, since Templater reads the text, backslashes and all.
 */
export const safeAlias = (alias: string) =>
	escapeStatements(
		aliasLine(alias)
			.replace(/<%/g, '<\\%')
			.replace(/\{/g, '(')
			.replace(/\}/g, ')')
	)

/**
 * A wikilink to a place in a PDF.
 * @param fileLinkpath - the PDF as links name it (`Paper.pdf`, or a path when the name isn't unique)
 * @param alias - shown text; `|` is fine, line breaks become spaces
 * @param options.embed - `![[…]]` instead of `[[…]]`
 * @example linkText('Paper.pdf', { page: 3 }, 'p. 3') === '[[Paper.pdf#page=3|p. 3]]'
 */
export function linkText(fileLinkpath: string, target: PdfTarget, alias?: string, options: { embed?: boolean } = {}): string {
	const shown = alias ? `|${safeAlias(alias)}` : ''
	return `${options.embed ? '!' : ''}[[${fileLinkpath}${writeTarget(target)}${shown}]]`
}

/** Decodes a Markdown link's destination the way Obsidian does, keeping text that isn't valid encoding. */
function decodeDestination(text: string): string {
	try {
		return decodeURIComponent(text)
	} catch {
		// Not percent-encoded (a lone `%`): Obsidian reads it as written.
		return text
	}
}

/** `[[path#subpath|alias]]` and `![[…]]`; the content runs to the first `]]` and can't hold a line break. */
const wikiPattern = /(!?)\[\[((?:[^\]\n]|\](?!\]))+)\]\]/g

/** `[text](destination "title")`, `[text](<destination>)` and `![…](…)`, one line each. */
const markdownPattern = /(!?)\[((?:\\.|[^\[\]\\\n])*)\]\((?:<([^<>\n]*)>|((?:\\.|[^()\s\\]|\([^()\s]*\))*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/g

/** Splits a wikilink's inside into path, subpath and alias (`\|` in tables included). */
function splitWiki(inside: string): Pick<FoundLink, 'linkpath' | 'subpath' | 'alias' | 'escapedPipe'> {
	const pipe = inside.indexOf('|')
	let target = pipe < 0 ? inside : inside.slice(0, pipe)
	const escapedPipe = pipe > 0 && target.endsWith('\\')
	if (escapedPipe) target = target.slice(0, -1)
	const hash = target.indexOf('#')
	return {
		linkpath: (hash < 0 ? target : target.slice(0, hash)).trim(),
		subpath: hash < 0 ? '' : target.slice(hash),
		...(pipe >= 0 ? { alias: inside.slice(pipe + 1) } : {}),
		...(escapedPipe ? { escapedPipe } : {})
	}
}

/**
 * Every wikilink and Markdown link in a text, in order, with offsets. Code isn't skipped here (the
 * caller knows what counts as code); a Markdown link inside a wikilink isn't reported twice.
 * @param text - Markdown, or one string value from a JSON line
 */
export function scanLinks(text: string): FoundLink[] {
	const links: FoundLink[] = []
	for (const m of text.matchAll(wikiPattern)) {
		links.push({ from: m.index, to: m.index + m[0].length, text: m[0], embed: m[1] === '!', form: 'wiki', ...splitWiki(m[2]) })
	}
	const insideWiki = (at: number) => links.some((l) => l.form === 'wiki' && at >= l.from && at < l.to)
	for (const m of text.matchAll(markdownPattern)) {
		if (insideWiki(m.index)) continue
		const angled = m[3] !== undefined
		const destination = angled ? m[3] : m[4]
		const hash = destination.indexOf('#')
		const rawPath = hash < 0 ? destination : destination.slice(0, hash)
		links.push({
			from: m.index,
			to: m.index + m[0].length,
			text: m[0],
			linkpath: decodeDestination(rawPath),
			subpath: hash < 0 ? '' : destination.slice(hash),
			alias: m[2],
			embed: m[1] === '!',
			form: 'markdown',
			...(angled ? { angled } : {})
		})
	}
	return links.sort((a, b) => a.from - b.from)
}

/** Whether a link path names a PDF (by its extension, as Obsidian needs it for anything but notes). */
export const isPdfLinkpath = (linkpath: string): boolean => /\.pdf$/i.test(linkpath.trim())

/** A found link read as a PDF link, or null when it doesn't point at a PDF. */
export function toPdfLink(found: FoundLink): PdfLink | null {
	if (!isPdfLinkpath(found.linkpath)) return null
	// A Markdown link's subpath may be percent-encoded (`%2C` for commas); Obsidian decodes it.
	const subpath = found.form === 'markdown' ? decodeDestination(found.subpath) : found.subpath
	return {
		linkpath: found.linkpath,
		subpath,
		target: parseTarget(subpath),
		...(found.alias !== undefined ? { alias: found.alias } : {}),
		embed: found.embed,
		form: found.form
	}
}

/**
 * Reads one link written alone (`[[Paper.pdf#page=3|alias]]`, `![[…]]`, `[alias](Paper.pdf#page=3)`).
 * @returns the PDF link, or null when the text isn't exactly one link to a PDF
 */
export function parseLinkText(text: string): PdfLink | null {
	const trimmed = text.trim()
	const [found] = scanLinks(trimmed)
	if (!found || found.from !== 0 || found.to !== trimmed.length) return null
	return toPdfLink(found)
}

/** Every link to a PDF in a text, with offsets (code isn't skipped; see `rewrite.ts` for Markdown). */
export function findPdfLinks(text: string): (FoundLink & { pdf: PdfLink })[] {
	const out: (FoundLink & { pdf: PdfLink })[] = []
	for (const found of scanLinks(text)) {
		const pdf = toPdfLink(found)
		if (pdf) out.push({ ...found, pdf })
	}
	return out
}
