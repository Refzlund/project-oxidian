/*
	──────────────────────────────
	     Checking a redacted copy
	──────────────────────────────
	The three checks of Docs/PDFs (design).md → Redact → Checking the copy, run on the redaction engine's
	output BEFORE any box is drawn (a box drawn on top hides from a render whatever is still under it):

	1. Nothing visible under a mark: each mark's area, rendered, is one plain colour.
	2. Nothing hidden under a mark: no glyph, picture placement or painted path meets a mark. Found by
	   position (`content.ts`), so text in a font without `/ToUnicode` is caught as surely as plain text.
	3. Nothing left behind: every object in the file, reachable or not, every stream decoded; no object
	   nothing uses, nothing from the strip list, none of the redacted phrases anywhere.

	Then `differsOnlyInside` proves the finished copy (with its boxes and labels) changed nothing outside
	the marks.

	→ KEY: every check is built to FAIL when it can't be sure: a picture it can't decode under a mark, a
	  font whose glyphs it can't place, a stream it can't read. Its own tests prove it fails on bad copies.
	→ NOTE: three things under a mark carry nothing and are allowed: a filled rectangle that covers the
	  whole mark (a page background or a table cell has no edge there), a picture whose pixels under the
	  mark are all one colour (that is what pixel redaction leaves), and a space glyph (no ink; a line's
	  trailing space often reaches into a mark's padded edge).
*/

import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFObject,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString
} from '@cantoo/pdf-lib'
import type { UserRect } from '../core/types'
import { apply, contains, invert, isName, isString, pageContentBytes, parseContent, walkContent, walkPage, type ContentEvent, type Matrix, type Operand } from './content'
import { drawnGroups, reachableRefs, resourceUses } from './objects'
import { decodeStream, filtersOf, latin1 } from './streams'
import { couldStand, readLetters, type Drawn, type ReadGlyph } from './unread-letters'

/** One redacted area: a page (1-based) and a rectangle in its user space. */
export interface RedactMark {
	page: number
	rect: UserRect
}

/** The checks, in the order the dialog lists them. */
export const checkNames = ['nothing-visible', 'nothing-hidden', 'nothing-left-behind'] as const
export type CheckName = (typeof checkNames)[number]

/** One check's result: `not-run` when it couldn't run (no renderer), which never counts as passing. */
export interface CheckReport {
	name: CheckName
	status: 'passed' | 'failed' | 'not-run'
	/** What it found, in words a person can act on; empty when it passed. */
	problems: string[]
}

/** The whole check: passed only when every check ran and passed. */
export interface RedactionCheck {
	passed: boolean
	checks: CheckReport[]
	/** What the check couldn't look for, said rather than skipped silently (phrases too short to search). */
	notes: string[]
	/** The pages where a phrase could stand in letters whose font doesn't say what they are: nobody can call these checked for it. */
	unread: number[]
}

/** Pixels of a rendered area, RGBA, row by row from the top. */
export interface AreaPixels {
	width: number
	height: number
	data: Uint8Array | Uint8ClampedArray
}

/** Renders one area of one page (1-based) of a PDF, as a reader shows it. */
export type RenderArea = (bytes: Uint8Array, page: number, rect: UserRect) => Promise<AreaPixels>

/** What the check needs besides the file. */
export interface CheckOptions {
	marks: RedactMark[]
	/** The redacted text (from selections and searches), which must appear nowhere in the file. */
	phrases?: string[]
	/** The renderer for check 1; without it check 1 is `not-run` and the whole check can't pass. */
	renderArea?: RenderArea
}

/** How far two boxes must reach into each other to count as meeting (points): rounding isn't contact. */
const touch = 0.05

/** Whether two boxes meet by more than rounding. */
export const meets = (a: UserRect, b: UserRect) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > touch && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > touch

const describe = (rect: UserRect) => `[${rect.map((n) => Math.round(n)).join(', ')}]`

/*
	──────────────────────────────
	   Check 1: nothing visible
	──────────────────────────────
*/

/** Largest channel difference between two pixels that still counts as the same plain colour. */
const sameColour = 6

/** Whether every pixel of an area is one plain colour (within rendering noise). */
export function isPlain(pixels: AreaPixels): boolean {
	const { data } = pixels
	if (data.length < 4) return true
	const [r, g, b, a] = [data[0], data[1], data[2], data[3]]
	for (let i = 4; i < data.length; i += 4) {
		if (Math.abs(data[i] - r) > sameColour || Math.abs(data[i + 1] - g) > sameColour || Math.abs(data[i + 2] - b) > sameColour || Math.abs(data[i + 3] - a) > sameColour) return false
	}
	return true
}

async function checkVisible(bytes: Uint8Array, options: CheckOptions): Promise<CheckReport> {
	if (!options.renderArea) return { name: 'nothing-visible', status: 'not-run', problems: ['No renderer was available to look at the marked areas'] }
	const problems: string[] = []
	for (const mark of options.marks) {
		// Half a point in from the edge: antialiasing of what is rightly just outside isn't a leak.
		const [l, b, r, t] = mark.rect
		const inset: UserRect = r - l > 2 && t - b > 2 ? [l + 0.5, b + 0.5, r - 0.5, t - 0.5] : mark.rect
		const pixels = await options.renderArea(bytes, mark.page, inset)
		if (!isPlain(pixels)) problems.push(`Page ${mark.page}: something still shows in the marked area ${describe(mark.rect)}`)
	}
	return { name: 'nothing-visible', status: problems.length ? 'failed' : 'passed', problems }
}

/*
	──────────────────────────────
	   Check 2: nothing hidden
	──────────────────────────────
*/

/** Colour components per pixel of an image's colour space. */
function componentsOf(doc: PDFDocument, space: PDFObject | Operand | undefined): number | undefined {
	const name = space instanceof PDFName ? space.decodeText() : isName(space as Operand) ? (space as { name: string }).name : undefined
	const short: Record<string, number> = { DeviceGray: 1, G: 1, CalGray: 1, DeviceRGB: 3, RGB: 3, CalRGB: 3, Lab: 3, DeviceCMYK: 4, CMYK: 4, Indexed: 1, I: 1, Pattern: 1, Separation: 1 }
	if (name) return short[name]
	const array = space instanceof PDFRef ? doc.context.lookup(space) : space
	if (array instanceof PDFArray) {
		const family = array.lookup(0, PDFName).decodeText()
		if (family === 'ICCBased') return doc.context.lookupMaybe(array.get(1), PDFStream)?.dict.lookupMaybe(PDFName.of('N'), PDFNumber)?.asNumber()
		if (family === 'DeviceN') return array.lookupMaybe(1, PDFArray)?.size()
		return componentsOf(doc, PDFName.of(family))
	}
	return undefined
}

/** An image's samples, as the uniformity test reads them. */
interface Samples {
	width: number
	height: number
	bits: number
	components: number
	data: Uint8Array
}

/** Reads an image XObject's samples; undefined when they can't be read (a JPEG, an unknown colour space). */
function samplesOf(doc: PDFDocument, stream: PDFStream): Samples | undefined {
	const dict = stream.dict
	const n = (k: string) => dict.lookupMaybe(PDFName.of(k), PDFNumber)?.asNumber()
	const mask = dict.lookup(PDFName.of('ImageMask'))?.toString() === 'true'
	const width = n('Width') ?? 0
	const height = n('Height') ?? 0
	const bits = mask ? 1 : (n('BitsPerComponent') ?? 8)
	// A soft mask has no colour space of its own: it is grey.
	const isSoftMask = !dict.get(PDFName.of('ColorSpace')) && !mask
	const components = mask || isSoftMask ? 1 : componentsOf(doc, dict.lookup(PDFName.of('ColorSpace')))
	let data: Uint8Array | undefined
	try {
		data = decodeStream(stream)
	} catch {
		data = undefined
	}
	if (!data || !components || !width || !height) return undefined
	return { width, height, bits, components, data }
}

/** Whether every sample whose pixel's middle lies under the mark is the same; undefined when unreadable. */
function uniformUnder(samples: Samples | undefined, toImage: Matrix, mark: UserRect): boolean | undefined {
	if (!samples) return undefined
	const { width, height, bits, components, data } = samples
	// The mark's corners in image space (the unit square, y up), then in pixels (row 0 at the top).
	const corners = [apply(toImage, mark[0], mark[1]), apply(toImage, mark[2], mark[1]), apply(toImage, mark[0], mark[3]), apply(toImage, mark[2], mark[3])]
	const u0 = Math.max(0, Math.min(...corners.map((p) => p.x)))
	const u1 = Math.min(1, Math.max(...corners.map((p) => p.x)))
	const v0 = Math.max(0, Math.min(...corners.map((p) => p.y)))
	const v1 = Math.min(1, Math.max(...corners.map((p) => p.y)))
	if (u1 <= u0 || v1 <= v0) return true
	const col0 = Math.max(0, Math.ceil(u0 * width - 0.5))
	const col1 = Math.min(width - 1, Math.floor(u1 * width - 0.5))
	const row0 = Math.max(0, Math.ceil((1 - v1) * height - 0.5))
	const row1 = Math.min(height - 1, Math.floor((1 - v0) * height - 0.5))
	const stride = Math.ceil((width * components * bits) / 8)
	if (data.length < stride * height) return undefined
	const pixelBits = components * bits
	const pixel = (row: number, col: number) => {
		let value = ''
		const first = col * pixelBits
		for (let bit = first; bit < first + pixelBits; bit++) value += (data[row * stride + (bit >> 3)] >> (7 - (bit & 7))) & 1
		return value
	}
	let reference: string | undefined
	for (let row = row0; row <= row1; row++) {
		for (let col = col0; col <= col1; col++) {
			const value = pixel(row, col)
			reference ??= value
			if (value !== reference) return false
		}
	}
	return true
}

/**
 * Whether what an image shows under a mark is one plain colour: its own pixels there, and its soft
 * mask's and stencil mask's too (a mask shaped like the words would show them through any colour).
 * `undefined` when something can't be read (a JPEG, an unknown colour space), which the check reports.
 */
export function pixelsUnderMarkAreUniform(doc: PDFDocument, event: Extract<ContentEvent, { kind: 'image' }>, mark: UserRect): boolean | undefined {
	const toImage = invert(event.matrix)
	if (!toImage) return true
	if (event.inline) {
		const get = (k: string, short: string) => event.inline!.dict.get(k) ?? event.inline!.dict.get(short)
		const mask = get('ImageMask', 'IM') === true
		const components = mask ? 1 : componentsOf(doc, get('ColorSpace', 'CS') as Operand)
		// Inline images that are compressed would need their filters run; only plain ones are read here.
		const plain = get('Filter', 'F') === undefined
		const samples = plain && components ? { width: Number(get('Width', 'W')) || 0, height: Number(get('Height', 'H')) || 0, bits: mask ? 1 : Number(get('BitsPerComponent', 'BPC')) || 8, components, data: event.inline.data } : undefined
		return samples?.width && samples.height ? uniformUnder(samples, toImage, mark) : undefined
	}
	if (!event.stream) return undefined
	const results = [uniformUnder(samplesOf(doc, event.stream), toImage, mark)]
	for (const key of ['SMask', 'Mask']) {
		const mask = event.stream.dict.lookup(PDFName.of(key))
		if (mask instanceof PDFStream) results.push(uniformUnder(samplesOf(doc, mask), toImage, mark))
	}
	return results.includes(undefined) ? undefined : results.every(Boolean)
}

/** The problems check 2 finds on one page. */
function hiddenOnPage(doc: PDFDocument, pageNumber: number, rects: UserRect[]): string[] {
	const problems: string[] = []
	const page = doc.getPage(pageNumber - 1)
	const found = new Set<string>()
	const report = (text: string) => {
		if (!found.has(text)) problems.push(text)
		found.add(text)
	}
	walkPage(page, (event) => {
		if (event.kind === 'problem') {
			report(`Page ${pageNumber}: couldn't be checked: ${event.message}`)
			return
		}
		if (event.kind === 'text' || event.kind === 'marked') return
		for (const rect of rects) {
			if (event.kind === 'shading' && (!event.box || meets(event.box, rect))) report(`Page ${pageNumber}: a shading paints under the mark ${describe(rect)}`)
			if (event.kind === 'shading' || !meets(event.box, rect)) continue
			// A space puts no ink down; a line's trailing space often reaches a mark's padded edge.
			if (event.kind === 'glyph' && event.blank) continue
			if (event.kind === 'glyph') report(`Page ${pageNumber}: text is still under the mark ${describe(rect)}${event.invisible ? ' (invisible text)' : ''}`)
			else if (event.kind === 'path') {
				// A plain fill over the whole mark carries nothing; a pattern fill can draw anything.
				const harmless = event.fill && !event.stroke && !event.pattern && event.rectangle && contains(event.rectangle, rect, touch)
				if (!harmless) report(`Page ${pageNumber}: a drawing is still under the mark ${describe(rect)}`)
			} else if (event.kind === 'image') {
				const uniform = pixelsUnderMarkAreUniform(doc, event, rect)
				if (uniform === undefined) report(`Page ${pageNumber}: a picture under the mark ${describe(rect)} can't be read, so its pixels can't be vouched for`)
				else if (!uniform) report(`Page ${pageNumber}: a picture's pixels are still under the mark ${describe(rect)}`)
			}
		}
	})
	for (const item of page.node.Annots()?.asArray() ?? []) {
		const annotation = doc.context.lookupMaybe(item, PDFDict)
		const box = annotation?.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0))
		if (box && rects.some((rect) => meets([Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])], rect))) report(`Page ${pageNumber}: an annotation sits on a mark`)
	}
	return problems
}

function checkHidden(doc: PDFDocument, marks: RedactMark[]): CheckReport {
	const byPage = new Map<number, UserRect[]>()
	for (const mark of marks) byPage.set(mark.page, [...(byPage.get(mark.page) ?? []), mark.rect])
	const problems: string[] = []
	for (const [page, rects] of byPage) {
		if (page < 1 || page > doc.getPageCount()) problems.push(`Page ${page} isn't in the file`)
		else problems.push(...hiddenOnPage(doc, page, rects))
	}
	return { name: 'nothing-hidden', status: problems.length ? 'failed' : 'passed', problems }
}

/*
	──────────────────────────────
	  Check 3: nothing left behind
	──────────────────────────────
*/

/** Catalog entries a redacted copy never has (the design's strip list, and what holds the same data). */
export const strippedCatalogKeys = [
	'Metadata',
	'Names',
	'Dests',
	'OpenAction',
	'AA',
	'AcroForm',
	'Outlines',
	'OCProperties',
	'StructTreeRoot',
	'MarkInfo',
	'PieceInfo',
	'SpiderInfo',
	'Collection',
	'URI',
	'Threads',
	'Perms',
	'Legal',
	'AF',
	'Lang'
] as const

/** Page entries a redacted copy never has. */
export const strippedPageKeys = ['Annots', 'Thumb', 'AA', 'PieceInfo', 'Metadata', 'B', 'StructParents', 'AF', 'Trans', 'PresSteps'] as const

/** Dictionary types that only exist for something the strip list removes. */
const strippedTypes = new Set(['Filespec', 'EmbeddedFile', 'StructElem', 'StructTreeRoot', 'OCG', 'OCMD', 'Metadata', 'Outlines', 'Annot', 'Sig'])

/** Marked-content properties that carry replacement text. */
export const textProperties = new Set(['ActualText', 'Alt', 'E'])

/** A phrase squeezed to letters and digits, lower case: how the leak search compares text. */
export const squeeze = (text: string) => text.normalize('NFKC').toLowerCase().replace(/ς/g, 'σ').replace(/[^\p{L}\p{N}]/gu, '')

/** Text an object holds directly: strings and names. */
function textsIn(value: PDFObject | undefined, out: string[]) {
	if (value instanceof PDFString || value instanceof PDFHexString) out.push(value.decodeText())
	else if (value instanceof PDFName) out.push(value.decodeText())
	else if (value instanceof PDFDict) for (const [key, v] of value.entries()) (out.push(key.decodeText()), textsIn(v, out))
	else if (value instanceof PDFArray) for (const v of value.asArray()) textsIn(v, out)
	else if (value instanceof PDFStream) textsIn(value.dict, out)
}

/** Whether a stream is a picture or a font program, whose bytes aren't searched as text. */
function isBinary(stream: PDFStream, fontPrograms: Set<PDFObject>): boolean {
	const subtype = stream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()
	return subtype === 'Image' || fontPrograms.has(stream) || filtersOf(stream).some((f) => f === 'DCTDecode' || f === 'JPXDecode' || f === 'JBIG2Decode' || f === 'CCITTFaxDecode')
}

/**
 * Check 3 on a parsed file and its raw bytes, and the pages it couldn't read all letters of (`RedactionCheck.unread`).
 *
 * @param phrases - the redacted text; phrases shorter than 3 letters and digits are too common to search
 */
function checkLeftBehind(doc: PDFDocument, raw: Uint8Array, phrases: string[]): { report: CheckReport; unread: number[] } {
	const problems: string[] = []
	const rawText = latin1(raw)

	// Old revisions: one cross-reference section, and each object defined once.
	const startxrefs = rawText.match(/startxref/g)?.length ?? 0
	if (startxrefs !== 1) problems.push(`The file has ${startxrefs} revisions; an older one can still hold what was removed`)
	const headers = new Map<string, number>()
	for (const m of rawText.matchAll(/(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g)) headers.set(m[1], (headers.get(m[1]) ?? 0) + 1)
	const repeated = [...headers].filter(([, n]) => n > 1).map(([id]) => id)
	if (repeated.length) problems.push(`Objects ${repeated.slice(0, 5).join(', ')} are written more than once; the older copies are still in the file`)

	// Objects nothing uses.
	const used = reachableRefs(doc)
	const objects = doc.context.enumerateIndirectObjects()
	const unused = objects.filter(([ref, object]) => {
		if (used.has(ref.tag)) return false
		const type = object instanceof PDFStream ? object.dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText() : undefined
		return type !== 'ObjStm' && type !== 'XRef'
	})
	if (unused.length) problems.push(`${unused.length} object(s) nothing uses are still in the file (${unused.slice(0, 5).map(([ref]) => ref.toString()).join(', ')})`)

	// The strip list.
	for (const key of strippedCatalogKeys) if (doc.catalog.get(PDFName.of(key))) problems.push(`The document still has its ${key}`)
	const info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict)
	if (info && info.keys().length) problems.push(`The document information still holds ${info.keys().map((k) => k.decodeText()).join(', ')}`)
	doc.getPages().forEach((page, i) => {
		for (const key of strippedPageKeys) if (page.node.get(PDFName.of(key))) problems.push(`Page ${i + 1} still has its ${key}`)
	})
	const fontPrograms = new Set<PDFObject>()
	for (const [, object] of objects) {
		const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
		if (!dict) continue
		for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
			const program = dict.lookup(PDFName.of(key))
			if (program) fontPrograms.add(program)
		}
		const type = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
		if (type && strippedTypes.has(type)) problems.push(`A ${type} object is still in the file`)
		if (dict.get(PDFName.of('Metadata'))) problems.push('An object still carries XMP metadata')
		const action = dict.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText()
		if (action === 'JavaScript' || dict.get(PDFName.of('JS'))) problems.push('A script is still in the file')
	}

	// Pages outside the page tree: whatever still refers to them keeps their content in the file.
	const inTree = new Set(doc.getPages().map((page) => page.ref.tag))
	for (const [ref, object] of objects) {
		if (object instanceof PDFDict && object.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText() === 'Page' && !inTree.has(ref.tag)) problems.push(`A page that isn't in the document (${ref.toString()}) is still in the file`)
	}

	// Marked content that carries replacement text, and the text every page shows. Content a walk can't
	// read (a missing resource, a stream that doesn't decode) can't be searched, so it fails the check. A
	// font whose glyphs can't be measured only matters under a mark (check 2); one that doesn't say its
	// letters is searched as raw bytes, and the page is told of where a phrase could stand in them.
	const contentTexts: string[] = []
	const wanted = phrases.map((p) => ({ phrase: p, squeezed: squeeze(p) }))
	const unread = new Set<number>()
	const contentEvents = (where: string, drawn: ReadGlyph[]) => (event: ContentEvent) => {
		if (event.kind === 'marked' && event.keys.some((k) => textProperties.has(k))) problems.push(`Marked content still carries ${event.keys.filter((k) => textProperties.has(k)).join(' and ')}`)
		if (event.kind === 'text') contentTexts.push(event.text)
		if (event.kind === 'glyph') drawn.push({ says: event.isKnown ? event.unicode : null })
		if (event.kind === 'problem' && !event.measuring) problems.push(`${where} can't be read to search it: ${event.message}`)
	}

	// Each page with everything it draws: its forms (walked with it), and the patterns, Type 3 glyphs and
	// soft masks it reaches, each with the resources it draws with (its own, or its parent's).
	doc.getPages().forEach((page, i) => {
		const where = `Page ${i + 1}`
		const { uses, reached, problems: unreadable } = resourceUses(doc, page.node, page.node.Resources(), pageContentBytes(page), where)
		problems.push(...unreadable)
		// Resources nothing draws: a shared /Resources can still name a removed page's picture or font.
		for (const use of uses) {
			for (const group of drawnGroups) {
				for (const key of use.resources?.lookupMaybe(PDFName.of(group), PDFDict)?.keys() ?? []) {
					if (!use.used.get(group)?.has(key.decodeText())) problems.push(`${use.where}: ${group} /${key.decodeText()} is still in the file but nothing draws it`)
				}
			}
		}
		/** Walks one content, and looks whether a phrase could stand in what it draws. */
		const read = (walk: (drawn: ReadGlyph[]) => void) => {
			const glyphs: ReadGlyph[] = []
			walk(glyphs)
			const drawn: Drawn = readLetters(glyphs, squeeze).map(({ says }) => says)
			if (wanted.some(({ squeezed }) => squeezed.length >= 3 && couldStand(drawn, squeezed))) unread.add(i + 1)
		}
		read((drawn) => walkPage(page, contentEvents(where, drawn)))
		for (const content of reached) if (content.kind !== 'form') read((drawn) => walkContent(doc, content.contents, content.resources, [1, 0, 0, 1, 0, 0] as Matrix, contentEvents(content.where, drawn)))
	})

	// The phrases: in every string and name, every decoded text stream and the strings it shows (even
	// without a font, plain bytes give Latin text away), the text the pages show, the raw file.
	if (wanted.some((p) => p.squeezed.length >= 3)) {
		const haystacks: { where: string; text: string }[] = [
			{ where: 'the text the pages show', text: squeeze(contentTexts.join('')) },
			{ where: 'the raw file', text: squeeze(rawText) }
		]
		for (const [ref, object] of objects) {
			const texts: string[] = []
			textsIn(object, texts)
			haystacks.push({ where: `object ${ref.toString()}`, text: squeeze(texts.join(' ')) })
			if (!(object instanceof PDFStream) || isBinary(object, fontPrograms)) continue
			let decoded: Uint8Array | undefined
			try {
				decoded = decodeStream(object)
			} catch {
				problems.push(`Stream ${ref.toString()} can't be decoded, so it can't be searched`)
			}
			if (!decoded) continue
			const shown = parseContent(decoded).flatMap(({ op, operands }) => (op === 'Tj' || op === 'TJ' || op === "'" || op === '"' ? operands.flat() : []).filter(isString).map((o) => latin1(o.bytes)))
			haystacks.push({ where: `stream ${ref.toString()}`, text: squeeze(latin1(decoded)) }, { where: `stream ${ref.toString()}`, text: squeeze(shown.join('')) })
		}
		for (const { phrase, squeezed } of wanted) {
			if (squeezed.length < 3) continue
			const hit = haystacks.find((h) => h.text.includes(squeezed))
			if (hit) problems.push(`"${phrase}" is still in ${hit.where}`)
		}
	}
	return { report: { name: 'nothing-left-behind', status: problems.length ? 'failed' : 'passed', problems: [...new Set(problems)] }, unread: [...unread] }
}

/*
	──────────────────────────────
	          The check
	──────────────────────────────
*/

/**
 * Checks a redaction engine's output before boxes are drawn on it.
 *
 * @param bytes - the engine's output: unencrypted, boxes not yet drawn
 * @returns each check's result; `passed` only when all three ran and passed
 * @example const result = await checkRedaction(bytes, { marks, phrases: ['1234-5678'], renderArea })
 */
export async function checkRedaction(bytes: Uint8Array, options: CheckOptions): Promise<RedactionCheck> {
	let doc: PDFDocument
	try {
		doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true })
	} catch (error) {
		const reason = `The file can't be read: ${error instanceof Error ? error.message : String(error)}`
		return { passed: false, checks: checkNames.map((name) => ({ name, status: 'failed', problems: [reason] })), notes: [], unread: [] }
	}
	const leftBehind = checkLeftBehind(doc, bytes, options.phrases ?? [])
	const checks = [await checkVisible(bytes, options), checkHidden(doc, options.marks), leftBehind.report]
	// Two letters or digits occur by chance in any file: such a phrase is checked by position only.
	const short = (options.phrases ?? []).filter((p) => squeeze(p).length < 3).map((p) => `"${p}" is too short to search the file for; only its marked area was checked`)
	return { passed: checks.every((c) => c.status === 'passed'), checks, notes: short, unread: leftBehind.unread }
}

/** A drawn thing reduced to what identifies it, for comparing two versions of a page. */
const signature = (event: ContentEvent) => {
	if (event.kind === 'text' || event.kind === 'marked' || event.kind === 'problem') return undefined
	const box = event.box ? event.box.map((n) => n.toFixed(2)).join(',') : 'page'
	return `${event.kind}:${box}${event.kind === 'glyph' ? `:${event.code}` : ''}`
}

/**
 * Proves the finished copy differs from the checked output only inside the marks: everything the
 * checked pages draw is still drawn, and everything new lies inside a mark. Pages without marks must
 * draw exactly the same.
 *
 * @returns problems; empty when the copy only gained what sits in the marks
 */
export async function differsOnlyInside(checked: Uint8Array, finished: Uint8Array, marks: RedactMark[]): Promise<string[]> {
	const before = await PDFDocument.load(checked, { updateMetadata: false })
	const after = await PDFDocument.load(finished, { updateMetadata: false })
	if (before.getPageCount() !== after.getPageCount()) return ['The finished copy has a different number of pages']
	const problems: string[] = []
	before.getPages().forEach((page, i) => {
		const count = (target: typeof page) => {
			const seen = new Map<string, number>()
			walkPage(target, (event) => {
				const key = signature(event)
				if (key) seen.set(key, (seen.get(key) ?? 0) + 1)
			})
			return seen
		}
		const old = count(page)
		const added: ContentEvent[] = []
		walkPage(after.getPage(i), (event) => {
			const key = signature(event)
			if (!key) return
			const left = old.get(key) ?? 0
			if (left > 0) old.set(key, left - 1)
			else added.push(event)
		})
		const missing = [...old.values()].reduce((n, v) => n + v, 0)
		if (missing) problems.push(`Page ${i + 1}: ${missing} thing(s) the checked copy drew are gone`)
		const rects = marks.filter((m) => m.page === i + 1).map((m) => m.rect)
		for (const event of added) {
			if (event.kind === 'text' || event.kind === 'marked' || event.kind === 'problem') continue
			if (event.kind === 'shading' || !rects.some((rect) => contains(rect, event.box, 0.5))) {
				problems.push(`Page ${i + 1}: something new was drawn outside the marks`)
				break
			}
		}
		const boxes = ['MediaBox', 'CropBox', 'Rotate'].map((k) => `${page.node.get(PDFName.of(k))}`).join()
		if (boxes !== ['MediaBox', 'CropBox', 'Rotate'].map((k) => `${after.getPage(i).node.get(PDFName.of(k))}`).join()) problems.push(`Page ${i + 1}: its boxes or turn changed`)
	})
	return problems
}
