/*
	──────────────────────────────
	      Saving a redacted copy
	──────────────────────────────
	The pipeline of Docs/PDFs (design).md → Redact: strip the document of everything the strip list
	names, let the engine remove what lies under each mark, rewrite the file from scratch, CHECK the
	result (`redact-check.ts`), and only then draw the boxes and labels. The original is never touched.

	→ KEY: the engine is the picture fallback (`pictureEngine`): every page with a mark is replaced by a
	  picture of itself with the marked areas painted out, which can't leak. The spike (Which PDF
	  libraries to use) ran PDFium (`@embedpdf/pdfium` 2.15.1) through the check: it removes text and
	  image pixels but leaves vector drawings under the marks, so it fails, and the design then says
	  pictures. `RedactEngine` stays a parameter so a better engine can be dropped in once it passes.
	→ KEY: nothing is returned unless every check passed and the finished copy differs from the checked
	  one only inside the marks. A failure returns the report and no bytes.
	→ GOTCHA: a copy is written from its pages' DRAWN content only (`rewriteFromScratch`): pdf-lib copies
	  everything a page refers to, and a shared `/Resources` or a `/SeparationInfo` refers to other pages'
	  content (found in review, 2026-12-12: a photo and a page's text survived that way).
	→ GOTCHA: the pictures are Flate (lossless), never JPEG: the check can then decode a picture under a
	  mark and prove its pixels there are blank. A JPEG would be refused as unreadable.
*/

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, rgb, StandardFonts, type PDFObject } from '@cantoo/pdf-lib'
import { zlibSync } from 'fflate'
import { isName, pageContentBytes, parseContent, safeDecode } from './content'
import { applyPasswordChoice, requirePasswordChoice, type PasswordChoice } from './encrypt'
import { openForWrite, type EncryptionInfo } from './load'
import type { RenderPage } from './render'
import { besideMarks, type Beside } from './beside-marks'
import { checkRedaction, differsOnlyInside, strippedCatalogKeys, strippedPageKeys, type RedactionCheck, type RedactMark, type RenderArea } from './redact-check'
import { cutPagesOutsideTree, dropUnreferenced, materializeInherited, pruneResources } from './objects'
import { latin1 } from './streams'

/** One area to redact, with how its box looks in the copy. */
export interface RedactionArea extends RedactMark {
	/** The box colour (`#rrggbb`), black by default. */
	color?: string
	/** Words drawn inside the box (after the check, so never part of what is checked). */
	label?: string
}

/** Removes what lies under the marks. Takes and returns a stripped, unencrypted PDF. */
export type RedactEngine = (bytes: Uint8Array, marks: RedactMark[]) => Promise<Uint8Array>

/** What `saveRedactedCopy` needs. A protected original needs `keepPassword` or `dropPassword`. */
export interface RedactOptions extends PasswordChoice {
	areas: RedactionArea[]
	/**
	 * What the areas have to take besides, seen on the PDF as the engine gets it (stripped, open): what moved parts were
	 * cut through (`cut-through.ts`).
	 */
	besides?: (stripped: Uint8Array) => Promise<RedactionArea[]>
	/** The redacted text (selections, search matches), searched for everywhere in the copy. */
	phrases?: string[]
	/** The original's password, when it has one. */
	password?: string
	engine: RedactEngine
	/** The renderer for check 1; without it the check can't pass. */
	renderArea: RenderArea
}

/** What came of it. */
export interface RedactResult {
	/** The copy; only set when every check passed. */
	bytes?: Uint8Array
	check: RedactionCheck
	/** All that was removed: the areas asked for, and `besides`. */
	areas: RedactionArea[]
	/** What was seen of the redacted words where nothing was removed; only with `bytes`. */
	beside?: Beside
	/** Problems found comparing the finished copy with the checked one (must be none). */
	finishProblems: string[]
	/** How the original was encrypted. */
	encryption: EncryptionInfo
}

/*
	──────────────────────────────
	          Stripping
	──────────────────────────────
*/

/** Entries removed from every object: metadata and private data that can repeat page content. */
const strippedEverywhere = ['Metadata', 'PieceInfo', 'StructParent', 'StructParents', 'OC', 'AF']

/**
 * How to tell whether an `/OC` entry (an optional-content group or membership dictionary) is hidden in
 * the document's default view (`/OCProperties /D`: its base state, `/ON` and `/OFF`). A membership
 * dictionary is decided by its visibility expression (`/VE`) when it has one, else by its policy.
 */
export function hiddenLayers(doc: PDFDocument): (oc: PDFObject | undefined) => boolean {
	const properties = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict)
	const view = properties?.lookupMaybe(PDFName.of('D'), PDFDict)
	if (!view) return () => false
	const tags = (key: string) => new Set((view.lookupMaybe(PDFName.of(key), PDFArray)?.asArray() ?? []).flatMap((item) => (item instanceof PDFRef ? [item.tag] : [])))
	const on = tags('ON')
	const off = tags('OFF')
	const baseOff = view.lookupMaybe(PDFName.of('BaseState'), PDFName)?.decodeText() === 'OFF'
	const groupHidden = (ref: PDFObject) => ref instanceof PDFRef && (baseOff ? !on.has(ref.tag) : off.has(ref.tag))
	/** A visibility expression (ISO 32000-2 §8.11.2.2): `[/And|/Or|/Not operand…]`, operands groups or expressions. */
	const visibleBy = (expression: PDFArray, depth: number): boolean => {
		const [operator, ...operands] = expression.asArray()
		const values = operands.map((operand) => {
			const inner = doc.context.lookup(operand)
			return inner instanceof PDFArray && depth < 32 ? visibleBy(inner, depth + 1) : !groupHidden(operand)
		})
		const name = operator instanceof PDFName ? operator.decodeText() : ''
		if (name === 'Not') return !values[0]
		if (name === 'Or') return values.some(Boolean)
		return values.every(Boolean)
	}
	return (oc) => {
		const dict = doc.context.lookup(oc)
		if (!(dict instanceof PDFDict)) return false
		const type = dict.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
		if (type === 'OCG') return groupHidden(oc!)
		if (type !== 'OCMD') return false
		const expression = dict.lookup(PDFName.of('VE'))
		if (expression instanceof PDFArray) return !visibleBy(expression, 0)
		const groups = dict.get(PDFName.of('OCGs'))
		const members = groups instanceof PDFArray ? groups.asArray() : groups ? [groups] : []
		const hidden = members.map(groupHidden)
		const policy = dict.lookupMaybe(PDFName.of('P'), PDFName)?.decodeText() ?? 'AnyOn'
		const visible = policy === 'AllOn' ? hidden.every((h) => !h) : policy === 'AnyOff' ? hidden.some((h) => h) : policy === 'AllOff' ? hidden.every((h) => h) : hidden.some((h) => !h)
		return !visible
	}
}

/** Text as Latin-1 bytes. */
const bytesOf = (text: string) => {
	const out = new Uint8Array(text.length)
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
	return out
}

/**
 * Rewrites a content stream's marked content: sequences in a hidden layer (`/OC /name BDC … EMC`) are
 * removed, and every other property list goes (`/Tag <<…>> BDC` → `/Tag BMC`, `DP` → `MP`), since it
 * can carry replacement text.
 *
 * @param hiddenName - whether a `/Properties` name is a hidden layer
 * @returns the new content, or undefined when nothing changed
 */
export function rewriteMarkedContent(content: Uint8Array, hiddenName: (name: string) => boolean = () => false): Uint8Array | undefined {
	const operations = parseContent(content)
	const text = latin1(content)
	const parts: string[] = []
	let at = 0
	let depth = 0
	let dropUntil = -1
	let changed = false
	for (const operation of operations) {
		const { op, operands } = operation
		if (dropUntil >= 0) {
			if (op === 'BDC' || op === 'BMC') depth++
			else if (op === 'EMC' && --depth < dropUntil) {
				dropUntil = -1
				at = operation.end
			}
			continue
		}
		if (op === 'BDC' && isName(operands[0]) && operands[0].name === 'OC' && isName(operands[1]) && hiddenName(operands[1].name)) {
			parts.push(text.slice(at, operation.start))
			dropUntil = ++depth
			changed = true
			continue
		}
		if (op === 'BDC' || op === 'BMC') depth++
		else if (op === 'EMC') depth = Math.max(0, depth - 1)
		if (op === 'BDC' || op === 'DP') {
			const tag = isName(operands[0]) ? operands[0].name : 'Span'
			parts.push(text.slice(at, operation.start), `/${tag.replace(/[^\x21-\x7e]|[()<>[\]{}/%#]/g, '') || 'Span'} ${op === 'BDC' ? 'BMC' : 'MP'}`)
			at = operation.end
			changed = true
		}
	}
	if (dropUntil >= 0) at = text.length
	if (!changed) return undefined
	parts.push(text.slice(at))
	return bytesOf(parts.join(''))
}

/** The old name: marked-content properties removed, no layer hidden. */
export const withoutMarkedProperties = (content: Uint8Array) => rewriteMarkedContent(content)

/** Replaces a stream object's contents with `contents`, Flate-compressed, keeping its other entries. */
function replaceStream(doc: PDFDocument, ref: PDFRef, stream: PDFStream, contents: Uint8Array) {
	const dict: Record<string, PDFObject> = {}
	for (const [key, value] of stream.dict.entries()) {
		const k = key.decodeText()
		if (k !== 'Filter' && k !== 'DecodeParms' && k !== 'Length') dict[k] = value
	}
	doc.context.assign(ref, doc.context.flateStream(contents, dict))
}

/**
 * Rewrites every content stream's marked content (`rewriteMarkedContent`) with the resources it is drawn
 * with, and replaces pictures and forms in a hidden layer by an empty form: what the default view
 * hides stays hidden once the layers are gone.
 */
function stripContent(doc: PDFDocument) {
	const hidden = hiddenLayers(doc)
	const hiddenIn = (resources: PDFDict | undefined) => (name: string) => hidden(resources?.lookupMaybe(PDFName.of('Properties'), PDFDict)?.get(PDFName.of(name)))
	const resourceDicts: PDFDict[] = []
	for (const page of doc.getPages()) {
		const resources = page.node.Resources()
		if (resources) resourceDicts.push(resources)
		const contents = pageContentBytes(page)
		const rewritten = contents && rewriteMarkedContent(contents, hiddenIn(resources))
		if (rewritten) page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(rewritten)))
	}
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
		const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
		const resources = dict?.lookupMaybe(PDFName.of('Resources'), PDFDict)
		if (resources) resourceDicts.push(resources)
		if (object instanceof PDFStream) {
			// Forms and tiling patterns are content drawn with their own resources.
			const isForm = object.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Form'
			const isPattern = object.dict.lookupMaybe(PDFName.of('PatternType'), PDFNumber)?.asNumber() === 1
			if (!isForm && !isPattern) continue
			const decoded = safeDecode(object)
			const rewritten = decoded && rewriteMarkedContent(decoded, hiddenIn(resources))
			if (rewritten) replaceStream(doc, ref, object, rewritten)
		} else if (dict?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Type3') {
			for (const [, proc] of dict.lookupMaybe(PDFName.of('CharProcs'), PDFDict)?.entries() ?? []) {
				const stream = doc.context.lookup(proc)
				const decoded = stream instanceof PDFStream ? safeDecode(stream) : undefined
				const rewritten = decoded && rewriteMarkedContent(decoded, hiddenIn(resources))
				if (rewritten && proc instanceof PDFRef) replaceStream(doc, proc, stream as PDFStream, rewritten)
			}
		}
	}
	let empty: PDFRef | undefined
	for (const resources of resourceDicts) {
		// The property lists were needed above to find hidden layers; the content no longer names them.
		resources.delete(PDFName.of('Properties'))
		const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
		for (const [name, value] of xobjects?.entries() ?? []) {
			const target = doc.context.lookup(value)
			if (!(target instanceof PDFStream) || !hidden(target.dict.get(PDFName.of('OC')))) continue
			empty ??= doc.context.register(doc.context.flateStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] }))
			xobjects!.set(name, empty)
		}
	}
}

/**
 * Removes the strip list from a document, in place: metadata, attachments, forms, links, scripts,
 * outlines, named destinations, structure and its replacement text, layers (content in a hidden layer
 * goes with them), thumbnails, every annotation, and marked-content properties inside content streams.
 */
export function stripDocument(doc: PDFDocument) {
	stripContent(doc)
	for (const key of strippedCatalogKeys) doc.catalog.delete(PDFName.of(key))
	delete doc.context.trailerInfo.Info
	for (const page of doc.getPages()) for (const key of strippedPageKeys) page.node.delete(PDFName.of(key))
	for (const [, object] of doc.context.enumerateIndirectObjects()) {
		const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
		if (!dict) continue
		for (const key of strippedEverywhere) dict.delete(PDFName.of(key))
		// Marked-content property lists: the content naming them was rewritten to BMC above.
		dict.delete(PDFName.of('Properties'))
	}
}

/** The page entries a redacted copy keeps: what draws the page, nothing that points elsewhere. */
const keptPageKeys = new Set(['Type', 'Parent', 'MediaBox', 'CropBox', 'Rotate', 'Resources', 'Contents', 'UserUnit', 'Group'])

/**
 * Writes the document's pages into a brand-new file: only what the pages use is copied, so nothing
 * unreferenced (old content, removed annotations, stripped data) can come along.
 */
export async function rewriteFromScratch(doc: PDFDocument): Promise<Uint8Array> {
	// pdf-lib copies whatever a page REFERS to, not what it draws: so a page keeps only the entries that
	// draw it, and resources holding only what its content uses (a shared /Resources can name another
	// page's picture; /SeparationInfo can name another page).
	for (const page of doc.getPages()) {
		materializeInherited(page)
		for (const key of page.node.keys()) if (!keptPageKeys.has(key.decodeText())) page.node.delete(key)
		// A page whose content can't be read keeps its resources whole; check 3 fails the copy on that
		// same content (it can't be searched), so nothing is lost by not reporting it here.
		pruneResources(doc, page)
	}
	const fresh = await PDFDocument.create({ updateMetadata: false })
	const pages = await fresh.copyPages(doc, doc.getPageIndices())
	for (const page of pages) fresh.addPage(page)
	cutPagesOutsideTree(fresh)
	dropUnreferenced(fresh)
	return fresh.save({ useObjectStreams: false })
}

/*
	──────────────────────────────
	   The engine: pages as pictures
	──────────────────────────────
*/

/**
 * The fallback engine: each page with a mark becomes a picture of itself (rendered unrotated over its
 * crop box) with the marked areas painted white, and nothing else. Its boxes and turn are kept.
 *
 * @param renderPage - renders a page to pixels (PDF.js in the plugin)
 * @param dpi - the pictures' resolution; 200 keeps small print readable
 */
export function pictureEngine(renderPage: RenderPage, dpi = 200): RedactEngine {
	return async (bytes, marks) => {
		const doc = await PDFDocument.load(bytes, { updateMetadata: false })
		const pagesWithMarks = [...new Set(marks.map((m) => m.page))]
		for (const pageNumber of pagesWithMarks) {
			const page = doc.getPage(pageNumber - 1)
			const pixels = await renderPage(bytes, pageNumber, dpi)
			const scale = pixels.width / (pixels.box[2] - pixels.box[0])
			const rgbBytes = new Uint8Array(pixels.width * pixels.height * 3)
			for (let i = 0, j = 0; i < pixels.data.length; i += 4, j += 3) {
				rgbBytes[j] = pixels.data[i]
				rgbBytes[j + 1] = pixels.data[i + 1]
				rgbBytes[j + 2] = pixels.data[i + 2]
			}
			for (const mark of marks.filter((m) => m.page === pageNumber)) {
				// One pixel beyond the mark on every side, so no pixel whose middle is inside survives.
				const x0 = Math.max(0, Math.floor((mark.rect[0] - pixels.box[0]) * scale) - 1)
				const x1 = Math.min(pixels.width, Math.ceil((mark.rect[2] - pixels.box[0]) * scale) + 1)
				const y0 = Math.max(0, Math.floor((pixels.box[3] - mark.rect[3]) * scale) - 1)
				const y1 = Math.min(pixels.height, Math.ceil((pixels.box[3] - mark.rect[1]) * scale) + 1)
				for (let y = y0; y < y1; y++) rgbBytes.fill(255, (y * pixels.width + x0) * 3, (y * pixels.width + x1) * 3)
			}
			const image = doc.context.register(
				doc.context.stream(zlibSync(rgbBytes), {
					Type: 'XObject',
					Subtype: 'Image',
					Width: pixels.width,
					Height: pixels.height,
					ColorSpace: 'DeviceRGB',
					BitsPerComponent: 8,
					Filter: 'FlateDecode'
				})
			)
			const [left, bottom, right, top] = pixels.box
			const content = doc.context.register(doc.context.flateStream(`q ${right - left} 0 0 ${top - bottom} ${left} ${bottom} cm /Page Do Q`))
			page.node.set(PDFName.of('Contents'), content)
			page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Page: image } }))
		}
		return doc.save({ useObjectStreams: false })
	}
}

/*
	──────────────────────────────
	        Boxes and labels
	──────────────────────────────
*/

/** `#rrggbb` as pdf-lib's colour. */
export const colorOf = (hex: string | undefined) => {
	const value = /^#?([0-9a-f]{6})$/i.exec(hex ?? '')?.[1] ?? '000000'
	return rgb(parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255)
}

/** Whether white or black reads better on a box of this colour (by its luminance). */
const labelColorOn = (hex: string | undefined) => {
	const { red, green, blue } = colorOf(hex) as unknown as { red: number; green: number; blue: number }
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.5 ? rgb(0, 0, 0) : rgb(1, 1, 1)
}

/** Draws each area's box onto the checked copy, then their labels: an area over another's box leaves its label. */
export async function drawBoxes(bytes: Uint8Array, areas: RedactionArea[]): Promise<Uint8Array> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	for (const { page, rect, color } of areas) doc.getPage(page - 1).drawRectangle({ x: rect[0], y: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1], color: colorOf(color) })
	for (const area of areas) {
		const page = doc.getPage(area.page - 1)
		const [l, b, r, t] = area.rect
		const label = (area.label ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?').trim()
		if (!label) continue
		// The label's glyphs (ascent to descent) must sit wholly inside the box.
		const ascent = 0.718
		const descent = 0.207
		let size = Math.min(10, (t - b) / (ascent + descent) - 0.5)
		const width = (s: number) => font.widthOfTextAtSize(label, s)
		if (width(size) > r - l - 2) size = size * ((r - l - 2) / width(size))
		if (size < 3) continue
		page.drawText(label, { x: l + (r - l - width(size)) / 2, y: b + (t - b - (ascent + descent) * size) / 2 + descent * size, size, font, color: labelColorOn(area.color) })
	}
	return doc.save({ useObjectStreams: false })
}

/*
	──────────────────────────────
	          The pipeline
	──────────────────────────────
*/

/**
 * The engine's half of the pipeline: strip, remove what is under the marks, strip again and rewrite.
 * Its output is what `checkRedaction` checks (no boxes yet), for all the areas removed (`besides` too).
 *
 * @param original - the PDF to redact; never changed
 * @returns the checked-to-be bytes, unencrypted, and how the original was encrypted
 * @throws {PasswordChoiceError} for a protected original without `keepPassword` or `dropPassword`
 */
export async function prepareRedaction(original: Uint8Array, options: Pick<RedactOptions, 'areas' | 'besides' | 'engine' | 'password' | 'keepPassword' | 'dropPassword'>): Promise<{ stripped: Uint8Array; checked: Uint8Array; areas: RedactionArea[]; encryption: EncryptionInfo }> {
	const { doc, encryption } = await openForWrite(original, options.password)
	// Its output is open whatever the choice: a protected original still needs the choice said first.
	requirePasswordChoice(encryption, options)
	stripDocument(doc)
	const stripped = await rewriteFromScratch(doc)
	const areas = [...options.areas, ...((await options.besides?.(stripped)) ?? [])]
	const engineOutput = await options.engine(stripped, areas)
	// The engine may add its own metadata or leave things behind: strip and rewrite once more.
	const afterEngine = await PDFDocument.load(engineOutput, { updateMetadata: false })
	stripDocument(afterEngine)
	return { stripped, checked: await rewriteFromScratch(afterEngine), areas, encryption }
}

/**
 * Makes a redacted copy: strip, engine, rewrite, check, then boxes and labels. The bytes come back only
 * when every check passed; the report lists what passed and what didn't either way.
 *
 * @param original - the PDF to redact; never changed
 * @example
 * const result = await saveRedactedCopy(bytes, { areas, phrases, engine: pictureEngine(renderPage), renderArea })
 * if (result.bytes) await vault.createBinary(path, result.bytes)
 */
export async function saveRedactedCopy(original: Uint8Array, options: RedactOptions): Promise<RedactResult> {
	const { stripped, checked, areas, encryption } = await prepareRedaction(original, options)
	const check = await checkRedaction(checked, { marks: areas, phrases: options.phrases, renderArea: options.renderArea })
	if (!check.passed) return { check, areas, finishProblems: [], encryption }
	const beside = await besideMarks(stripped, areas, options.phrases ?? [])
	check.unread = [...new Set([...check.unread, ...beside.unread])].sort((a, b) => a - b)

	const finished = await drawBoxes(checked, areas)
	const finishProblems = await differsOnlyInside(checked, finished, areas)
	if (finishProblems.length) return { check, areas, finishProblems, encryption }

	return { bytes: await applyPasswordChoice(original, finished, encryption, options), check, areas, beside, finishProblems, encryption }
}
