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

/**
 * A file name made safe for every platform Obsidian runs on: forbidden characters become dashes, runs of
 * spaces one space, and leading dots and trailing dots or spaces go (Windows drops them silently).
 *
 * @param name - a file name without its folder, extension included or not
 * @returns the cleaned name; `Untitled` when nothing is left
 */
export function safeFileName(name: string): string {
	const cleaned = name
		.replace(forbidden, '-')
		// Control characters can't be typed into a name and break some file systems.
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.replace(/\s+/g, ' ')
		.replace(/^[.\s]+|[.\s]+$/g, '')
	return cleaned || 'Untitled'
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
