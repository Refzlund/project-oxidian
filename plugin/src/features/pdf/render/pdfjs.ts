import { loadPdfJs, Platform } from 'obsidian'
import { plainLine } from '../core/markdown-escape'
import type { PageGeometry, UserRect } from '../core/types'
import { RefCache, RefCacheFull } from './ref-cache'
import type { OutlineNode, PdfDocument, PdfJsLib, PdfPage } from './pdfjs-types'

/*
	──────────────────────────────
	    Opening PDFs with PDF.js
	──────────────────────────────
	Obsidian's own PDF.js (`loadPdfJs()`, with its worker, character maps and fonts), opened safely: PDFs come
	from anywhere, and Oxidian runs with Node access. Every document is opened with eval off (CVE-2024-4367),
	no XFA and no scripting, and a PDF.js older than 4.2.67 is refused outright.

	→ KEY: documents are shared (`acquireDocument`): two panes on one PDF parse it once, and a PDF closed a
	  moment ago reopens at once. 8 unused documents are kept on computers, 3 on phones.
	→ GOTCHA: PDF.js moves the bytes it's given to its worker, which empties the caller's buffer. Hand it a
	  buffer nothing else reads.
*/

/** The oldest PDF.js that may open a PDF: older ones run font code with `eval` (CVE-2024-4367). */
export const minimumPdfJs = '4.2.67'

/**
 * The newest PDF.js Oxidian was tested with: Obsidian 1.15.1's. A newer one is used, and named once in a notice
 * (design → Libraries), since the view leans on parts of PDF.js an update may change.
 */
export const newestTestedPdfJs = '5.3.34'

/** Whether a PDF.js is newer than the newest Oxidian was tested with. */
export const untestedPdfJs = (version: string) => !versionAtLeast(newestTestedPdfJs, version)

/**
 * What to tell the person about Obsidian's PDF.js, once per version: null for a tested one, or one already named.
 * @param noticed - the version last named in this notice (`settings.pdf.pdfjsNoticed`)
 */
export function untestedPdfJsNotice(version: string, noticed: string): string | null {
	if (!untestedPdfJs(version) || version === noticed) return null
	return `Obsidian’s PDF reader is now PDF.js ${version}, newer than ${newestTestedPdfJs}, the newest Oxidian was tested with. PDFs should still work; if something in them looks wrong, an Oxidian update may be needed.`
}

let versionListener: ((version: string) => void) | null = null

/**
 * Hears the version of Obsidian's PDF.js each time Oxidian loads it.
 * @returns a function that stops hearing it
 */
export function watchPdfJsVersion(listener: (version: string) => void): () => void {
	versionListener = listener
	return () => {
		if (versionListener === listener) versionListener = null
	}
}

/** Where Obsidian keeps PDF.js's data files (as its own viewer passes them). */
const assets = {
	cMapUrl: '/lib/pdfjs/cmaps/',
	cMapPacked: true,
	standardFontDataUrl: '/lib/pdfjs/standard_fonts/',
	wasmUrl: '/lib/pdfjs/wasm/',
	iccUrl: '/lib/pdfjs/iccs/'
}

/**
 * Liberation Sans (SIL OFL 1.1) as Obsidian's PDF.js ships it: Latin, Greek, Cyrillic and maths signs.
 * Written PDFs embed a subset of it, so Oxidian bundles no font of its own.
 *
 * @returns the font file; undefined when it can't be read (the caller writes Helvetica and says so)
 */
export async function readLiberationSans(): Promise<Uint8Array | undefined> {
	try {
		const response = await fetch(`${assets.standardFontDataUrl}LiberationSans-Regular.ttf`)
		if (response.ok) return new Uint8Array(await response.arrayBuffer())
		console.warn(`[Oxidian] PDFs: Liberation Sans couldn’t be read (HTTP ${response.status}); writing Helvetica instead`)
	} catch (error) {
		console.warn('[Oxidian] PDFs: Liberation Sans couldn’t be read; writing Helvetica instead', error)
	}
	return undefined
}

/** Obsidian's PDF.js is too old to open PDFs safely. */
export class PdfJsTooOld extends Error {
	constructor(public version: string) {
		super(`Obsidian’s PDF reader (PDF.js ${version}) is older than ${minimumPdfJs}, which can run code hidden in a PDF’s fonts. Update Obsidian to open PDFs here.`)
	}
}

/** The person closed the password field without a password. */
export class PdfPasswordCancelled extends Error {
	constructor() {
		super('No password was given.')
	}
}

/** Whether dotted version `version` is `minimum` or newer (numerically, part by part; missing parts are 0). */
export function versionAtLeast(version: string, minimum: string): boolean {
	const parts = (v: string) => v.split('.').map((p) => Number.parseInt(p, 10))
	const have = parts(version)
	const need = parts(minimum)
	if (have.some(Number.isNaN)) return false
	for (let i = 0; i < Math.max(have.length, need.length); i++) {
		const a = have[i] ?? 0
		const b = need[i] ?? 0
		if (a !== b) return a > b
	}
	return true
}

/**
 * Obsidian's PDF.js.
 * @throws PdfJsTooOld when it's older than `minimumPdfJs` (or doesn't say its version).
 */
export async function loadPdfLib(): Promise<PdfJsLib> {
	const lib = (await loadPdfJs()) as PdfJsLib
	const version = typeof lib?.version === 'string' ? lib.version : '?'
	if (!versionAtLeast(version, minimumPdfJs)) throw new PdfJsTooOld(version)
	versionListener?.(version)
	return lib
}

/**
 * Asks the person for the document's password.
 * @param wrong - the last one given was wrong.
 * @returns the password, or null when they gave up.
 */
export type PasswordAsk = (wrong: boolean) => Promise<string | null>

/**
 * The most pages a PDF may have to be opened: more than any real document (the longest books run to a few
 * thousand), and few enough that a view, an embed or a tool can hold an entry per page. A PDF can claim far
 * more cheaply: page objects in compressed object streams cost a few bytes each.
 */
export const maxPages = 50_000

/** A PDF has more than `maxPages` pages: it isn't opened. */
export class TooManyPages extends Error {
	constructor(pages: number) {
		super(`This PDF has ${pages.toLocaleString('en-US')} pages; Oxidian opens PDFs of up to ${maxPages.toLocaleString('en-US')}.`)
		this.name = 'TooManyPages'
	}
}

/**
 * Opens a PDF from its bytes. Nothing in it can run code: eval off, no XFA, and scripting is never started.
 *
 * @param data - the file's bytes; PDF.js takes the buffer over (see the GOTCHA above).
 * @param password - asked when the PDF is protected; without it, a protected PDF fails to open.
 * @param unlocked - told the password that opened it, to keep for the session.
 * @throws PdfPasswordCancelled when the person gave no password; TooManyPages past `maxPages` pages (the
 *   document is closed again); PDF.js's own errors for broken files.
 */
export function openPdf(lib: PdfJsLib, data: Uint8Array, options: { password?: PasswordAsk; known?: string; unlocked?: (password: string) => void } = {}): Promise<PdfDocument> {
	const task = lib.getDocument({ data, password: options.known, isEvalSupported: false, enableXfa: false, ...assets })
	let tried = options.known
	return new Promise<PdfDocument>((resolve, reject) => {
		task.onPassword = (update, reason) => {
			const ask = options.password
			const give = (password: string | null) => {
				if (password === null) {
					void task.destroy()
					reject(new PdfPasswordCancelled())
					return
				}
				tried = password
				update(password)
			}
			if (!ask) give(null)
			else ask(reason === 2).then(give, reject)
		}
		task.promise.then((doc) => {
			if (doc.numPages > maxPages) {
				void doc.destroy()
				reject(new TooManyPages(doc.numPages))
				return
			}
			if (tried !== undefined) options.unlocked?.(tried)
			resolve(doc)
		}, reject)
	})
}

let documents: RefCache<Promise<PdfDocument>> | null = null

/** How many PDFs a phone holds open at once (design → Phones): a web view holding too many canvases is killed. */
export const phoneOpenLimit = 3

/** A phone has `phoneOpenLimit` PDFs open, all shown somewhere: a fourth is refused until one closes. */
export class TooManyPdfsOpen extends Error {
	constructor() {
		super(`At most ${phoneOpenLimit} PDFs are open at once on a phone. Close a tab or a note showing one, then try again.`)
		this.name = 'TooManyPdfsOpen'
	}
}

/** The shared document cache, sized for this device: on phones at most 3 open at all, unused ones closing first. */
function documentCache(): RefCache<Promise<PdfDocument>> {
	const dispose = (doc: Promise<PdfDocument>) =>
		doc.then(
			(opened) => opened.destroy().catch((error: unknown) => console.error('[Oxidian] PDFs: closing a document failed', error)),
			// It never opened: there's nothing to free, and its opener already showed the error.
			() => {}
		)
	// (On phones the limit counts PDFs, not versions: a PDF that changed reloads while three are shown.)
	documents ??= Platform.isMobile ? new RefCache(phoneOpenLimit, dispose, phoneOpenLimit, documentFile) : new RefCache(8, dispose)
	return documents
}

/**
 * The document under `key` (a file's path, size and modified time), opened with `open` unless it's held. A
 * failed open isn't kept, so the next try opens it again. Each call needs one `releaseDocument`, except one
 * refused.
 *
 * @throws {TooManyPdfsOpen} (as a rejection) on a phone with 3 other PDFs open and shown
 */
export function acquireDocument(key: string, open: () => Promise<PdfDocument>): Promise<PdfDocument> {
	const cache = documentCache()
	let doc: Promise<PdfDocument>
	try {
		doc = cache.acquire(key, open)
	} catch (error) {
		if (error instanceof RefCacheFull) return Promise.reject(new TooManyPdfsOpen())
		throw error
	}
	doc.catch(() => cache.forget(key))
	return doc
}

/** Lets go of a document from `acquireDocument`. */
export function releaseDocument(key: string): void {
	documents?.release(key)
}

/** Closes every document (the plugin unloads). */
export function closeDocuments(): void {
	documents?.clear()
	documents = null
}

/** The key a file's document is shared under: a changed file is a new document. */
export function documentKey(path: string, size: number, mtime: number): string {
	return `${path}|${size}|${mtime}`
}

/** The file a document key is a version of: its path (`documentKey` without the size and time); else the key. */
export function documentFile(key: string): string {
	const time = key.lastIndexOf('|')
	const size = time > 0 ? key.lastIndexOf('|', time - 1) : -1
	return size >= 0 ? key.slice(0, size) : key
}

/** A quarter turn normalised to 0, 90, 180 or 270. */
export function quarterTurn(degrees: number): 0 | 90 | 180 | 270 {
	const turned = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360
	return turned as 0 | 90 | 180 | 270
}

/**
 * A page's boxes and turn as PDF.js gives them. PDF.js exposes only the visible box (`page.view`: the crop
 * box clipped to the media box), so it stands for both; pdf-lib reads the real media box where it matters.
 */
export function geometryOf(view: number[], rotate: number): PageGeometry {
	const [x1 = 0, y1 = 0, x2 = 612, y2 = 792] = view
	const box: UserRect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
	return { mediaBox: box, cropBox: [...box], rotate: quarterTurn(rotate) }
}

/** A page's geometry. */
export function pageGeometry(page: PdfPage): PageGeometry {
	return geometryOf(page.view, page.rotate)
}

/** Where an explicit destination points: its page reference, and the spot on it (user space) when it names one. */
export interface DestinationTarget {
	/** A page object reference, or a 0-based page index (some PDFs write that). */
	ref: unknown
	left: number | null
	top: number | null
}

/** Reads an explicit destination (`[page, {name: 'XYZ'}, left, top, zoom]` and the other fit kinds); null when it isn't one. */
export function explicitTarget(dest: unknown): DestinationTarget | null {
	if (!Array.isArray(dest) || dest.length < 2) return null
	const [ref, kind, ...args] = dest as [unknown, { name?: unknown } | null, ...unknown[]]
	const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
	switch (kind?.name) {
		case 'XYZ':
			return { ref, left: num(args[0]), top: num(args[1]) }
		case 'FitH':
		case 'FitBH':
			return { ref, left: null, top: num(args[0]) }
		case 'FitV':
		case 'FitBV':
			return { ref, left: num(args[0]), top: null }
		case 'FitR':
			return { ref, left: num(args[0]), top: num(args[3]) }
		default:
			return { ref, left: null, top: null }
	}
}

/** Where an internal link or outline entry goes: a 1-based page, and the spot on it when it names one. */
export interface PageTarget {
	page: number
	left: number | null
	top: number | null
}

/** Resolves a named or explicit destination to a page; null when the PDF doesn't have it. */
export async function resolveDestination(doc: PdfDocument, dest: string | unknown[] | null | undefined): Promise<PageTarget | null> {
	const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
	const target = explicitTarget(explicit)
	if (!target) return null
	const { ref } = target
	let index: number | null = null
	if (typeof ref === 'number' && Number.isInteger(ref)) index = ref
	else if (ref && typeof ref === 'object' && 'num' in ref) index = await doc.getPageIndex(ref as { num: number; gen: number })
	if (index === null || index < 0 || index >= doc.numPages) return null
	return { page: index + 1, left: target.left, top: target.top }
}

/** One entry of the PDF's table of contents, its page resolved. */
export interface OutlineEntry {
	title: string
	/** Null when its destination is missing or a web address. */
	target: PageTarget | null
	children: OutlineEntry[]
}

/** The PDF's own table of contents, pages resolved; empty when it has none. */
export async function readOutline(doc: PdfDocument): Promise<OutlineEntry[]> {
	const read = async (nodes: OutlineNode[]): Promise<OutlineEntry[]> =>
		Promise.all(
			nodes.map(async (node) => ({
				title: node.title,
				// A broken destination leaves its entry without a page rather than losing the whole outline.
				target: node.dest ? await resolveDestination(doc, node.dest).catch(() => null) : null,
				children: await read(node.items ?? [])
			}))
		)
	return read((await doc.getOutline()) ?? [])
}

/** What the PDF says about itself. */
export interface PdfMetadata {
	title: string | null
	author: string | null
	pages: number
}

/**
 * The PDF's title and author (from its info dictionary, else its XMP metadata), each one plain line (the PDF's
 * text: `core/markdown-escape.ts` `plainLine`), and its page count.
 */
export async function readMetadata(doc: Pick<PdfDocument, 'getMetadata' | 'numPages'>): Promise<PdfMetadata> {
	const { info, metadata } = await doc.getMetadata()
	const text = (value: unknown) => (typeof value === 'string' && plainLine(value).trim() ? plainLine(value).trim() : null)
	return {
		title: text(info.Title) ?? text(metadata?.get('dc:title')),
		author: text(info.Author) ?? text(metadata?.get('dc:creator')),
		pages: doc.numPages
	}
}

/** Whether two geometries are the same (so a re-read page needn't move anything). */
function sameGeometry(a: PageGeometry, b: PageGeometry): boolean {
	return a.rotate === b.rotate && a.cropBox.every((n, i) => n === b.cropBox[i])
}

/** Stops reading pages' geometries; `measured` says when every page has been read. */
export type GeometryReading = (() => void) & {
	/** Resolves true once every page's geometry is read and given to `update`; false when stopped or failed first. */
	measured: Promise<boolean>
}

/**
 * Every page's geometry, without waiting for a 1,000-page PDF: resolves once page 1 is read, with page 1's
 * geometry standing in for every page; the rest are read in the background, 50 at a time, and `update` hears
 * when some turned out different.
 *
 * → NOTE: each update lays out every page again, so updates come further apart as the reading goes on: after
 *   the first batch, then after 2, 4, 8 … more, and at the end. A PDF whose page sizes all differ is laid out
 *   about log₂(pages ÷ 50) times, not once per batch (400 times for 20,000 pages).
 *
 * @returns a function that stops the background reading, with `measured` (until then, pages after the first
 *   may stand in with page 1's size: a view that stores positions on them waits for it)
 * @throws whatever PDF.js throws reading page 1.
 */
export async function readGeometries(doc: PdfDocument, update: (geometries: PageGeometry[]) => void): Promise<GeometryReading> {
	let stopped = false
	const first = pageGeometry(await doc.getPage(1))
	const all = Array.from({ length: doc.numPages }, () => first)
	update([...all])
	const readRest = async () => {
		// Batches read since the last update, and how many to read before the next one.
		let since = 0
		let every = 1
		let pending = false
		for (let start = 2; start <= doc.numPages && !stopped; start += 50) {
			const numbers = Array.from({ length: Math.min(50, doc.numPages - start + 1) }, (_, k) => start + k)
			const read = await Promise.all(numbers.map((n) => doc.getPage(n).then(pageGeometry)))
			let changed = false
			read.forEach((geometry, k) => {
				if (sameGeometry(all[start - 1 + k], geometry)) return
				all[start - 1 + k] = geometry
				changed = true
			})
			pending ||= changed
			if (!pending || ++since < every || stopped) continue
			update([...all])
			pending = false
			since = 0
			every *= 2
		}
		if (pending && !stopped) update([...all])
		return !stopped
	}
	const measured = readRest().catch((error: unknown) => {
		// Pages not read keep page 1's size: the PDF still shows, perhaps with a page drawn in the wrong box.
		if (!stopped) console.error('[Oxidian] PDFs: some pages’ sizes could not be read', error)
		return false
	})
	return Object.assign(() => void (stopped = true), { measured })
}
