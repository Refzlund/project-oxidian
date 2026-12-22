/*
	──────────────────────────────
	   A moved part's annotations
	──────────────────────────────
	The PDF's own annotations on a part of a page moved elsewhere (`pieces.ts`): its comments, stamps, text boxes,
	drawings and links are the page's, not its content's, so writing the part's content leaves them behind, over the
	paper that covers its original. In the copy they go with the part, as the view shows them.

	→ KEY: an annotation is the part's when more than half of its box is in it: one put a little over the part's edge
	  goes along whole, and a stamp across the whole page doesn't go with a line of it.
	→ KEY: moved, it is the same annotation on another place (and page), its reply thread and pop-up with it, so a reader
	  can go on editing it. Where the original shows too, the part gets a copy.
	→ NOTE: form fields stay: a field is one thing in the whole document, and moving a part doesn't change where it is
	  filled in. The person is told (`StayedBehind`).
	→ NOTE: run it before anything of ours is written: our own annotations on the page aren't the part's. (A redacted
	  copy has none of the PDF's own left by then.)
*/

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib'
import { applyMatrix, type Matrix } from '../core/coords'
import { mappedRect, shared } from '../core/pieces'
import type { PageNumber, UserRect } from '../core/types'
import { multiply, transformBox, type Matrix as ContentMatrix } from './content'
import type { PieceItem } from './pieces'

/** The PDF's own annotations of one page that stayed where they were, over the covered original of a part moved. */
export interface StayedBehind {
	page: PageNumber
	/** Form fields in the part. */
	fields: number
	/** Others, that are mostly outside it. */
	others: number
}

/** One annotation of a page, and how the page's list names it. */
interface Listed {
	entry: PDFObject
	dict: PDFDict
	subtype: string
	/** Its box, its corners in order; null without one. */
	rect: UserRect | null
}

const name = (text: string) => PDFName.of(text)
const area = ([left, bottom, right, top]: UserRect) => (right - left) * (top - bottom)

/** An array of numbers; null for anything else. */
function numbers(value: PDFObject | undefined): number[] | null {
	if (!(value instanceof PDFArray)) return null
	const found = value.asArray().map((_, i) => value.lookup(i))
	return found.every((n) => n instanceof PDFNumber) ? found.map((n) => (n as PDFNumber).asNumber()) : null
}

/** A page's annotations. */
function listed(page: PDFPage): Listed[] {
	const annots = page.node.Annots()
	return (annots?.asArray() ?? []).flatMap((entry) => {
		const dict = page.doc.context.lookup(entry)
		if (!(dict instanceof PDFDict)) return []
		const box = numbers(dict.lookup(name('Rect')))
		const rect: UserRect | null = box?.length === 4 ? [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])] : null
		const subtype = dict.lookup(name('Subtype'))
		return [{ entry, dict, subtype: subtype instanceof PDFName ? subtype.decodeText() : '', rect }]
	})
}

/** The share of an annotation's box in a rectangle. (One without a size counts as a point.) */
function shareIn(rect: UserRect, [left, bottom, right, top]: UserRect): number {
	const [l, b, r, t] = rect
	const box: UserRect = [l, b, Math.max(r, l + 0.01), Math.max(t, b + 0.01)]
	const inside = shared(box, [left, bottom, right, top])
	return inside ? area(inside) / area(box) : 0
}

/** What draws an annotation turned as its part is: its own appearance, put through the part's matrix. */
function turnedAppearance(doc: PDFDocument, appearance: PDFObject, from: UserRect, matrix: ContentMatrix, bounds: UserRect): PDFRef | null {
	const stream = doc.context.lookup(appearance)
	if (!(stream instanceof PDFStream)) return null
	const box = numbers(stream.dict.lookup(name('BBox')))
	if (box?.length !== 4) return null
	const own = numbers(stream.dict.lookup(name('Matrix')))
	const [left, bottom, right, top] = transformBox((own?.length === 6 ? own : [1, 0, 0, 1, 0, 0]) as ContentMatrix, box as unknown as UserRect)
	// (A reader fits the box an appearance draws in to the annotation's, ISO 32000-2 §12.5.5: here the content does it.)
	const [across, up] = [(from[2] - from[0]) / (right - left || 1), (from[3] - from[1]) / (top - bottom || 1)]
	const placed = multiply([across, 0, 0, up, from[0] - left * across, from[1] - bottom * up], matrix)
	const resources = doc.context.obj({ XObject: { Own: appearance } } as never)
	return doc.context.register(doc.context.flateStream(`q ${placed.map((n) => Math.round(n * 1e5) / 1e5).join(' ')} cm /Own Do Q`, { Type: 'XObject', Subtype: 'Form', BBox: bounds, Resources: resources }))
}

/** Puts an annotation through a part's matrix, in place: its box, the points it's drawn by, and its appearance. */
function placeAt(doc: PDFDocument, { dict, rect }: Listed, matrix: Matrix): void {
	const { context } = doc
	const points = (found: readonly number[]) => found.flatMap((x, i) => (i % 2 || i + 1 >= found.length ? [] : [applyMatrix(matrix, { x, y: found[i + 1] })])).flatMap(({ x, y }) => [x, y])
	for (const key of ['QuadPoints', 'Vertices', 'L', 'CL']) {
		const found = numbers(dict.lookup(name(key)))
		if (found) dict.set(name(key), context.obj(points(found)))
	}
	const strokes = dict.lookup(name('InkList'))
	if (strokes instanceof PDFArray) dict.set(name('InkList'), context.obj(strokes.asArray().map((_, i) => points(numbers(strokes.lookup(i)) ?? []))))
	if (!rect) return

	const { a, b, c, d, e, f } = matrix
	const bounds = mappedRect(matrix, rect)
	dict.set(name('Rect'), context.obj(bounds))
	const inset = numbers(dict.lookup(name('RD')))
	const upright = Math.abs(b) < 1e-6 && Math.abs(c) < 1e-6 && a > 0 && d > 0
	if (inset?.length === 4) {
		if (upright) dict.set(name('RD'), context.obj([inset[0] * a, inset[1] * d, inset[2] * a, inset[3] * d]))
		else dict.delete(name('RD'))
	}
	// (Upright, a reader fits its appearance to the new box by itself.)
	const appearances = dict.lookup(name('AP'))
	if (upright || !(appearances instanceof PDFDict)) return
	const turned = (value: PDFObject) => turnedAppearance(doc, value, rect, [a, b, c, d, e, f], bounds) ?? value
	const normal = appearances.get(name('N'))
	const states = normal && context.lookup(normal)
	if (!normal || !states) return
	const own = context.obj({}) as PDFDict
	if (states instanceof PDFDict) for (const [state, value] of states.entries()) own.set(state, turned(value))
	dict.set(name('AP'), context.obj({ N: states instanceof PDFDict ? own : turned(normal) } as never))
}

/** The share of an annotation in a part from which leaving it behind is worth saying: it's seen over the covered place. */
const noticeable = 0.1

/** Adds annotations to a page's list, each told its page. */
function addTo(page: PDFPage, added: readonly { entry: PDFObject; dict: PDFDict }[]): void {
	if (!added.length) return
	const list = page.node.Annots()?.asArray() ?? []
	for (const { dict } of added) dict.set(name('P'), page.ref)
	page.node.set(name('Annots'), page.doc.context.obj([...list, ...added.map(({ entry }) => entry)] as never))
}

/** An annotation and what goes with it wherever it goes: its pop-up, and the replies to it, but for those `gone` already. */
function threadOf(first: Listed, all: readonly Listed[], gone: ReadonlySet<Listed>): Listed[] {
	const thread = [first]
	for (const each of thread) {
		for (const other of all) {
			if (thread.includes(other) || gone.has(other)) continue
			const isPopup = other.entry instanceof PDFRef && each.dict.get(name('Popup')) === other.entry
			if (isPopup || (each.entry instanceof PDFRef && other.dict.get(name('IRT')) === each.entry)) thread.push(other)
		}
	}
	return thread
}

/**
 * Moves the PDF's own annotations on moved parts to where the parts are now (see the file's notes).
 * @param pages - the document's, by number less one
 * @param parts - the parts written into the copy
 * @param covered - the ids of those whose original is covered; the others' annotations are there twice
 * @returns what stayed though its place is covered now, by page
 */
export function moveAnnotations(doc: PDFDocument, pages: readonly PDFPage[], parts: readonly PieceItem[], covered: ReadonlySet<string>): StayedBehind[] {
	const added: { page: PDFPage; annotations: { entry: PDFObject; dict: PDFDict }[] }[] = []
	/** The copies made for each part, by what they're of. */
	const copies = new Map<PieceItem, Map<PDFObject, { entry: PDFRef; dict: PDFDict }>>(parts.map((part) => [part, new Map()]))
	const stayed: StayedBehind[] = []
	for (const number of new Set(parts.map((part) => part.from.page))) {
		const page = pages[number - 1]
		const all = listed(page)
		const gone = new Set<Listed>()
		const left: StayedBehind = { page: number, fields: 0, others: 0 }
		const from = parts.filter((part) => part.from.page === number)
		for (const one of all) {
			const { rect, subtype, dict } = one
			if (!rect || gone.has(one) || subtype === 'Popup') continue
			const within = from.filter((part) => shareIn(rect, part.from.rect) > 0.5)
			const [x, y] = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2]
			const isField = subtype === 'Widget'
			if (isField || !within.length) {
				const under = from.some((part) => covered.has(part.id) && (isField ? within.includes(part) : shareIn(rect, part.from.rect) > noticeable))
				if (under) left[isField ? 'fields' : 'others']++
				continue
			}
			// (Blank in a part, it's been cleared there, or an earlier part has it.)
			const shown = within.filter((part) => !part.blanks.some(({ rect: [l, b, r, t] }) => x >= l && x <= r && y >= b && y <= t))
			const moves = within.some((part) => covered.has(part.id))
			const thread = moves ? threadOf(one, all, gone) : [one]
			shown.forEach((part, i) => {
				// (It goes with the last of them itself; the copies for the others are made from it first.)
				const moved = moves && i === shown.length - 1
				if (moved) {
					for (const each of thread) placeAt(doc, each, part.matrix)
					return void added.push({ page: pages[part.page - 1], annotations: thread })
				}
				const copy = { ...one, dict: dict.clone(doc.context) }
				for (const key of ['Popup', 'NM', 'StructParent']) copy.dict.delete(name(key))
				placeAt(doc, copy, part.matrix)
				const made = { entry: doc.context.register(copy.dict), dict: copy.dict }
				copies.get(part)!.set(one.entry, made)
				added.push({ page: pages[part.page - 1], annotations: [made] })
			})
			if (moves) for (const each of thread) gone.add(each)
		}
		if (gone.size) page.node.set(name('Annots'), doc.context.obj(all.filter((each) => !gone.has(each)).map(({ entry }) => entry) as never))
		if (left.fields || left.others) stayed.push(left)
	}
	// A reply's copy answers the copy of what it was a reply to, or nothing: the original has its own reply already.
	for (const ofPart of copies.values()) {
		for (const { dict } of ofPart.values()) {
			const first = dict.get(name('IRT'))
			const copy = first && ofPart.get(first)
			if (copy) dict.set(name('IRT'), copy.entry)
			else for (const key of ['IRT', 'RT']) dict.delete(name(key))
		}
	}
	for (const { page, annotations } of added) addTo(page, annotations)
	return stayed
}
