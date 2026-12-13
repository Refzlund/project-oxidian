/*
	──────────────────────────────
	      Names of tool outputs
	──────────────────────────────
	Where a tool's result goes and what it is called: next to its input, named after it and the tool
	(`Paper (compressed).pdf`, `Paper p3.png`, `Paper (part 2).pdf`), never over an existing file.

	→ KEY: a taken name gets a number the way Obsidian numbers duplicates (`Paper (compressed) 1.pdf`), so
	  nothing is ever overwritten; the original stays where it was.
	→ NOTE: pure, so the naming is tested without a vault; `exists` is the vault's question.
*/

import type { PageNumber } from '../core/types'

/** Characters Obsidian refuses in file names (any platform), and what stands in for them. */
const forbidden = /[\\/:*?"<>|#^[\]]/g

/** Control characters (C0, DEL, C1): a line break in a name would break the embed or link that names it. */
const control = /[\u0000-\u001f\u007f-\u009f]/g

/** The marks that change which way text runs: U+202E would show `fdp.exe` as `exe.pdf`. */
const direction = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * The most a cleaned name keeps: characters, and UTF-8 bytes (Linux and Android allow 255 bytes a name; the
 * rest is room for what's added to it: an extension, Obsidian's ` 1` for a taken name, `Paper - `).
 */
const longest = { chars: 120, bytes: 200 }

/** UTF-8, to count a name's bytes. */
const utf8 = new TextEncoder()

/**
 * A file name made safe for every platform Obsidian runs on, from text a PDF may have chosen (an outline
 * title, a page label): forbidden characters become dashes, control characters spaces, direction marks go,
 * runs of spaces become one space, leading dots and trailing dots or spaces go (Windows drops them silently),
 * and it's cut at `longest` (between characters, never inside one).
 *
 * @param name - a base name, without its folder or extension (the cut could take the extension)
 * @returns the cleaned name; `Untitled` when nothing is left
 */
export function safeFileName(name: string): string {
	const cleaned = name.replace(control, ' ').replace(direction, '').replace(forbidden, '-').replace(/\s+/g, ' ')
	return cut(cleaned).replace(/^[.\s]+|[.\s]+$/g, '') || 'Untitled'
}

/** A name cut to `longest`, by whole characters. */
function cut(name: string): string {
	let kept = ''
	let chars = 0
	let bytes = 0
	for (const ch of name) {
		bytes += utf8.encode(ch).length
		if (++chars > longest.chars || bytes > longest.bytes) break
		kept += ch
	}
	return kept
}

/** A vault path split into its folder (no trailing slash; '' at the root), base name and extension. */
export interface PathParts {
	folder: string
	base: string
	/** Without the dot; '' when there is none. */
	extension: string
}

/** Splits a vault path into folder, base name and extension. */
export function pathParts(path: string): PathParts {
	const slash = path.lastIndexOf('/')
	const folder = slash < 0 ? '' : path.slice(0, slash)
	const name = path.slice(slash + 1)
	const dot = name.lastIndexOf('.')
	return dot <= 0 ? { folder, base: name, extension: '' } : { folder, base: name.slice(0, dot), extension: name.slice(dot + 1) }
}

/** A folder and a file name joined into a vault path. */
export const joinPath = (folder: string, name: string) => (folder ? `${folder}/${name}` : name)

/**
 * The first free path for a file: `base.ext`, then `base 1.ext`, `base 2.ext`… as Obsidian numbers copies.
 *
 * @param folder - the vault folder ('' for the root)
 * @param base - the wanted name without extension; made safe first
 * @param extension - without the dot
 * @param exists - whether a path is taken (case-insensitively on the vault's side)
 * @example availablePath('Papers', 'Paper (compressed)', 'pdf', exists) // 'Papers/Paper (compressed) 1.pdf' when the first is taken
 */
export function availablePath(folder: string, base: string, extension: string, exists: (path: string) => boolean): string {
	const safe = safeFileName(base)
	const name = (n: number) => `${n ? `${safe} ${n}` : safe}${extension ? `.${extension}` : ''}`
	for (let n = 0; ; n++) {
		const path = joinPath(folder, name(n))
		if (!exists(path)) return path
	}
}

/** Pages as a reader says them: `4`, `4 and 6`, `2–5, 9 and 12`. */
export function pageListText(pages: readonly PageNumber[]): string {
	const runs: string[] = []
	for (let i = 0; i < pages.length; i++) {
		let last = i
		while (last + 1 < pages.length && pages[last + 1] === pages[last] + 1) last++
		runs.push(last > i ? `${pages[i]}–${pages[last]}` : `${pages[i]}`)
		i = last
	}
	return runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs.at(-1)}` : (runs[0] ?? '')
}

/** The base name of pages extracted into a new PDF: `Paper (page 3)`, `Paper (pages 2–5 and 9)`. */
export const extractBase = (inputBase: string, pages: readonly PageNumber[]) => `${inputBase} (${pages.length === 1 ? 'page' : 'pages'} ${pageListText(pages)})`

/** A tool's output name from its input's base name and what it did: `Paper (compressed)`. */
export const derivedBase = (inputBase: string, label: string) => `${inputBase} (${label})`

/**
 * A page picture's base name, as the design names them: `Paper p3`. Numbers are padded to the page
 * count's width so the pictures sort in page order in the file explorer (`Paper p03` of 120 pages).
 */
export function pageImageBase(inputBase: string, page: PageNumber, pageCount: number): string {
	return `${inputBase} p${String(page).padStart(String(pageCount).length, '0')}`
}

/**
 * The base name of one file of a split: the outline heading it starts at when there is one
 * (`Paper - Methods`), otherwise its part number (`Paper (part 2)`).
 */
export function splitPartBase(inputBase: string, part: number, title?: string): string {
	const heading = title?.trim()
	return heading ? `${inputBase} - ${safeFileName(heading)}` : `${inputBase} (part ${part})`
}

/** The labels tools put in their outputs' names. */
export const outputLabels = {
	compress: 'compressed',
	'page-numbers': 'numbered',
	watermark: 'watermarked',
	addPassword: 'protected',
	removePassword: 'unlocked',
	organise: 'organised',
	crop: 'cropped',
	rotate: 'rotated',
	searchable: 'searchable'
} as const
