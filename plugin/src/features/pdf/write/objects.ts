/*
	──────────────────────────────
	    A document's object graph
	──────────────────────────────
	What the page tools need to keep a document whole while pages move between files: which objects
	are still used, where a destination points, the outline as a tree, and an annotation's appearance
	drawn into its page.

	→ KEY: pdf-lib writes EVERY object in its context, used or not. A page removed with `removePage`
	  stays in the file, content and all, so "delete page 4" would leave page 4 readable. Every tool that
	  removes or leaves out pages ends with `dropUnreferenced`.
	→ NOTE: a destination is kept as the page's INDEX plus the rest of its array (`/XYZ left top zoom`,
	  `/Fit`…), so it can be pointed at whichever page object that page becomes in another file.
*/

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib'
import { transformBox, type Matrix } from './content'

/** Every object a value refers to, through dictionaries, arrays and stream dictionaries. */
function eachRef(value: PDFObject | undefined, visit: (ref: PDFRef) => void) {
	if (value instanceof PDFRef) visit(value)
	else if (value instanceof PDFDict) for (const [, v] of value.entries()) eachRef(v, visit)
	else if (value instanceof PDFArray) for (const v of value.asArray()) eachRef(v, visit)
	else if (value instanceof PDFStream) eachRef(value.dict, visit)
}

/** The tags (`"12 0 R"`) of every object reachable from the trailer. */
export function reachableRefs(doc: PDFDocument): Set<string> {
	const seen = new Set<string>()
	const queue: PDFRef[] = []
	const info = doc.context.trailerInfo
	for (const root of [info.Root, info.Info, info.Encrypt]) if (root instanceof PDFRef) queue.push(root)
	while (queue.length) {
		const ref = queue.pop()!
		if (seen.has(ref.tag)) continue
		seen.add(ref.tag)
		eachRef(doc.context.lookup(ref), (next) => queue.push(next))
	}
	return seen
}

/** Removes every object nothing reachable uses (removed pages, their content, stale annotations). */
export function dropUnreferenced(doc: PDFDocument) {
	const used = reachableRefs(doc)
	for (const [ref] of doc.context.enumerateIndirectObjects()) if (!used.has(ref.tag)) doc.context.delete(ref)
}

/** Each page object's index, by its reference tag. */
export const pageIndexByRef = (doc: PDFDocument) => new Map(doc.getPages().map((page, i) => [page.ref.tag, i]))

/** Where a destination points: a page index, and the view (`/XYZ 0 700 0`, `/Fit`…) after the page. */
export interface Target {
	page: number
	view: PDFObject[]
}

/** Looks a named destination up in the catalog's `/Dests` and in the `/Names` `/Dests` tree. */
function namedDestination(doc: PDFDocument, name: string): PDFObject | undefined {
	const old = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict)
	const fromOld = old?.get(PDFName.of(name))
	if (fromOld) return doc.context.lookup(fromOld) as PDFObject
	const tree = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict)
	const search = (node: PDFDict | undefined, depth: number): PDFObject | undefined => {
		if (!node || depth > 32) return undefined
		const names = node.lookupMaybe(PDFName.of('Names'), PDFArray)?.asArray() ?? []
		for (let i = 0; i + 1 < names.length; i += 2) {
			const key = doc.context.lookup(names[i])
			if ((key instanceof PDFString || key instanceof PDFHexString) && key.decodeText() === name) return doc.context.lookup(names[i + 1]) as PDFObject
		}
		for (const kid of node.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? []) {
			const found = search(doc.context.lookupMaybe(kid, PDFDict), depth + 1)
			if (found) return found
		}
		return undefined
	}
	return search(tree, 0)
}

/**
 * Where a destination value points, following names and `/D` wrappers.
 *
 * @param value - an explicit destination array, a name or string naming one, or a dictionary with `/D`
 * @returns undefined for a destination in another file, a page that isn't here, or a broken one
 */
export function resolveDestination(doc: PDFDocument, value: PDFObject | undefined, pages = pageIndexByRef(doc)): Target | undefined {
	let dest = value instanceof PDFRef ? doc.context.lookup(value) : value
	for (let depth = 0; depth < 4; depth++) {
		if (dest instanceof PDFName || dest instanceof PDFString || dest instanceof PDFHexString) dest = namedDestination(doc, dest instanceof PDFName ? dest.decodeText() : dest.decodeText())
		else if (dest instanceof PDFDict) dest = dest.lookup(PDFName.of('D'))
		else break
	}
	if (!(dest instanceof PDFArray) || dest.size() < 1) return undefined
	const [first, ...view] = dest.asArray()
	const page = first instanceof PDFRef ? pages.get(first.tag) : undefined
	return page === undefined ? undefined : { page, view }
}

/** Where an outline item or link annotation goes: its `/Dest`, or its `/A` GoTo action's `/D`. */
export function targetOf(doc: PDFDocument, item: PDFDict, pages = pageIndexByRef(doc)): Target | undefined {
	const dest = item.get(PDFName.of('Dest'))
	if (dest) return resolveDestination(doc, dest, pages)
	const action = item.lookupMaybe(PDFName.of('A'), PDFDict)
	if (action?.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText() === 'GoTo') return resolveDestination(doc, action.get(PDFName.of('D')), pages)
	return undefined
}

/** Whether an item points inside the document (an explicit or named destination, or a GoTo action). */
export function pointsInside(item: PDFDict): boolean {
	if (item.get(PDFName.of('Dest'))) return true
	return item.lookupMaybe(PDFName.of('A'), PDFDict)?.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText() === 'GoTo'
}

/** Points an item (outline item or link) at a page: an explicit `/Dest`, its GoTo action removed. */
export function pointAt(doc: PDFDocument, item: PDFDict, page: PDFRef, view: PDFObject[]) {
	item.delete(PDFName.of('A'))
	item.set(PDFName.of('Dest'), doc.context.obj([page, ...(view.length ? view : [PDFName.of('Fit')])]))
}

/*
	──────────────────────────────
	          The outline
	──────────────────────────────
*/

/** One outline entry, read into a plain tree. */
export interface OutlineItem {
	title: string
	target?: Target
	children: OutlineItem[]
	/** Shown expanded. */
	open: boolean
	/** `/C` and `/F` (colour, bold/italic), kept as they were. */
	color?: PDFObject
	flags?: PDFObject
}

/** Reads the document's outline (bookmarks) as a tree. */
export function readOutline(doc: PDFDocument): OutlineItem[] {
	const root = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict)
	const pages = pageIndexByRef(doc)
	const seen = new Set<PDFDict>()
	const children = (parent: PDFDict | undefined): OutlineItem[] => {
		const items: OutlineItem[] = []
		let node = parent?.lookupMaybe(PDFName.of('First'), PDFDict)
		while (node && !seen.has(node) && items.length < 100_000) {
			seen.add(node)
			const title = node.lookupMaybe(PDFName.of('Title'), PDFString, PDFHexString)?.decodeText() ?? ''
			const count = node.lookupMaybe(PDFName.of('Count'), PDFNumber)?.asNumber() ?? 0
			items.push({ title, target: targetOf(doc, node, pages), children: children(node), open: count > 0, color: node.get(PDFName.of('C')), flags: node.get(PDFName.of('F')) })
			node = node.lookupMaybe(PDFName.of('Next'), PDFDict)
		}
		return items
	}
	return children(root)
}

/** An outline item whose target is an index into the pages being written. */
export interface OutlineToWrite {
	title: string
	page?: number
	view?: PDFObject[]
	children: OutlineToWrite[]
	open?: boolean
	color?: PDFObject
	flags?: PDFObject
}

/**
 * Keeps the outline items that still have a page, re-numbering through `map` (old index → new index or
 * undefined). An item whose page is gone keeps its place only when it still has children, without a
 * destination; otherwise it goes.
 */
export function remapOutline(items: OutlineItem[], map: (index: number) => number | undefined): OutlineToWrite[] {
	const out: OutlineToWrite[] = []
	for (const item of items) {
		const children = remapOutline(item.children, map)
		const page = item.target ? map(item.target.page) : undefined
		if (page === undefined && !children.length) continue
		out.push({ title: item.title, page, view: page === undefined ? undefined : item.target?.view, children, open: item.open, color: item.color, flags: item.flags })
	}
	return out
}

/** Writes an outline tree as the document's `/Outlines`, replacing any it had. */
export function writeOutline(doc: PDFDocument, items: OutlineToWrite[]) {
	doc.catalog.delete(PDFName.of('Outlines'))
	if (!items.length) return
	const pages = doc.getPages()
	const root = doc.context.nextRef()
	/** Writes siblings under a parent; returns their refs and how many items are visible below. */
	const writeLevel = (level: OutlineToWrite[], parent: PDFRef): { refs: PDFRef[]; visible: number } => {
		const refs = level.map(() => doc.context.nextRef())
		let visible = 0
		level.forEach((item, i) => {
			const dict = doc.context.obj({ Title: PDFHexString.fromText(item.title), Parent: parent }) as PDFDict
			if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1])
			if (i < refs.length - 1) dict.set(PDFName.of('Next'), refs[i + 1])
			if (item.page !== undefined && pages[item.page]) pointAt(doc, dict, pages[item.page].ref, item.view ?? [])
			if (item.color) dict.set(PDFName.of('C'), item.color)
			if (item.flags) dict.set(PDFName.of('F'), item.flags)
			if (item.children.length) {
				const below = writeLevel(item.children, refs[i])
				dict.set(PDFName.of('First'), below.refs[0])
				dict.set(PDFName.of('Last'), below.refs[below.refs.length - 1])
				const count = item.children.length + (item.open ? below.visible : 0)
				dict.set(PDFName.of('Count'), PDFNumber.of(item.open ? count : -item.children.length))
				if (item.open) visible += below.visible
			}
			visible++
			doc.context.assign(refs[i], dict)
		})
		return { refs, visible }
	}
	const top = writeLevel(items, root)
	doc.context.assign(root, doc.context.obj({ Type: 'Outlines', First: top.refs[0], Last: top.refs[top.refs.length - 1], Count: top.visible }))
	doc.catalog.set(PDFName.of('Outlines'), root)
}

/*
	──────────────────────────────
	   Appearances into content
	──────────────────────────────
*/

/** A number array entry, or undefined. */
const numbers = (dict: PDFDict, key: string) => dict.lookupMaybe(PDFName.of(key), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0))

/**
 * Draws an annotation's normal appearance into its page's content, where the annotation sat, the way a
 * reader draws it (ISO 32000-2 §12.5.5: the appearance's BBox, through its Matrix, fitted to /Rect).
 *
 * @returns false when it has no appearance to draw (nothing is drawn then)
 */
export function drawAppearanceIntoPage(page: PDFPage, annotation: PDFDict, name: string): boolean {
	const doc = page.doc
	const rect = numbers(annotation, 'Rect')
	let appearance = annotation.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'))
	if (appearance instanceof PDFDict && !(appearance instanceof PDFStream)) {
		// An appearance per state (checkboxes): the one named by /AS.
		const state = annotation.lookupMaybe(PDFName.of('AS'), PDFName)
		appearance = state ? appearance.lookup(state) : undefined
	}
	if (!(appearance instanceof PDFStream) || !rect) return false
	const bbox = numbers(appearance.dict, 'BBox') ?? [0, 0, 1, 1]
	const matrix = (numbers(appearance.dict, 'Matrix') as Matrix | undefined) ?? [1, 0, 0, 1, 0, 0]
	const [l, b, r, t] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])]
	const box = transformBox(matrix, [bbox[0], bbox[1], bbox[2], bbox[3]])
	const width = box[2] - box[0] || 1
	const height = box[3] - box[1] || 1
	// A: maps the transformed box onto Rect. The form's own Matrix is applied by the Do operator.
	const fit: Matrix = [(r - l) / width, 0, 0, (t - b) / height, l - box[0] * ((r - l) / width), b - box[1] * ((t - b) / height)]
	const ref = doc.context.getObjectRef(appearance) ?? doc.context.register(appearance)
	const resources = page.node.Resources() ?? doc.context.obj({})
	page.node.set(PDFName.of('Resources'), resources)
	let xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
	if (!xobjects) {
		xobjects = doc.context.obj({})
		resources.set(PDFName.of('XObject'), xobjects)
	}
	xobjects.set(PDFName.of(name), ref)
	if (!appearance.dict.get(PDFName.of('Subtype'))) appearance.dict.set(PDFName.of('Subtype'), PDFName.of('Form'))
	const stream = doc.context.register(doc.context.flateStream(`q ${fit.map((n) => +n.toFixed(6)).join(' ')} cm /${name} Do Q`))
	page.node.addContentStream(stream)
	return true
}

