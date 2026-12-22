/*
	──────────────────────────────
	   A page's content, cut to a part
	──────────────────────────────
	The content of a page as a moved part of it is written with (`pieces.ts`): the page's own operators, but the letters
	and the drawings outside the part left out. A clip alone would only hide them: a reader's search, its copying, and
	PDF.js's own text read what's clipped away too, so every word of the page would be found again where the part went.

	→ KEY: a letter counts by its middle, as in the view (`render/piece-text.ts`). One left out is replaced, within its
	  string, by the space it took (a `TJ` number), so what follows stays where it was.
	→ KEY: drawings and pictures wholly outside are left out too: only clipped away, a page's thousands of lines would be
	  in the copy again with each part of it. One reaching into the part stays whole. What only sets up something left out
	  goes with it (a `q … Q` with nothing left between that draws). The page is read once for all of its parts
	  (`readContent`).
	→ KEY: replacement text (`/ActualText`, on marked content) goes: it names words that may be outside. Content of a
	  layer the document hides goes with it, as it would show without its layer.
	→ NOTE: a string whose letters' places are guesses (a font that doesn't say how wide they are, or how its codes are
	  told apart) is kept whole: it's clipped where it's outside, but its words can be found there.
*/

import { PDFDict, PDFName, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib'
import type { UserRect } from '../core/types'
import { isString, walkContent, type Matrix, type Operand, type Operation, type ShownString } from './content'
import { hiddenLayers, rewriteMarkedContent } from './redact'
import { latin1 } from './streams'

/** Content and the resources it names. */
export interface CutContent {
	contents: Uint8Array
	resources: PDFDict
}

const num = (n: number) => String(Math.round(n * 1000) / 1000)
const hex = (bytes: readonly number[]) => `<${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}>`

/** A resource dictionary of its own, its groups too, so names added to one never reach another's. */
export function ownResources(doc: PDFDocument, resources: PDFDict | undefined): PDFDict {
	const own = doc.context.obj({}) as PDFDict
	for (const [group, value] of resources?.entries() ?? []) {
		const entries = doc.context.lookup(value)
		own.set(group, entries instanceof PDFDict ? entries.clone(doc.context) : value)
	}
	return own
}

/** A string's items with only the letters kept, those left out as the space they took. */
function keptItems({ bytes, glyphs, codeBytes = 1 }: ShownString, keep: readonly boolean[]): (number | number[])[] {
	const items: (number | number[])[] = []
	glyphs.forEach((glyph, i) => {
		const last = items.at(-1)
		if (!keep[i]) return typeof last === 'number' ? void (items[items.length - 1] = last + glyph.moves) : void items.push(glyph.moves)
		const code = [...bytes.subarray(i * codeBytes, (i + 1) * codeBytes)]
		if (Array.isArray(last)) last.push(...code)
		else items.push(code)
	})
	return items
}

/** A text operator written again with only the strings' items given for each of them (`keptItems`). */
function showOperator({ op, operands }: Operation, itemsOf: (item: number) => (number | number[])[] | undefined): string {
	const written = (value: Operand, item: number) => {
		if (typeof value === 'number') return num(value)
		const items = isString(value) ? (itemsOf(item) ?? [[...value.bytes]]) : []
		return items.map((part) => (typeof part === 'number' ? num(part) : hex(part))).join(' ')
	}
	const array = op === 'TJ' ? (Array.isArray(operands[0]) ? operands[0] : []) : [operands[op === '"' ? 2 : 0]]
	const spacing = op === '"' ? `${num(Number(operands[0]) || 0)} Tw ${num(Number(operands[1]) || 0)} Tc ` : ''
	const line = op === "'" || op === '"' ? 'T* ' : ''
	return `${spacing}${line}[${array.map(written).join(' ')}] TJ`
}

/** A page's (or a form's) content as it's cut from: read once, for every part taken from the page. */
export interface ReadContent {
	contents: Uint8Array
	resources: PDFDict | undefined
	strings: ShownString[]
	/** The paths and pictures: where their operators are, and the boxes they paint in. */
	painted: { start: number; end: number; box: UserRect }[]
	forms: { operation: Operation; dict: PDFDict; read: ReadContent }[]
	/** Every operator that draws, or may, in order: those of the above, and any that couldn't be read. */
	draws: Operation[]
	/** Its `q … Q` pairs that can go when nothing in them draws. */
	enclosed: { start: number; end: number }[]
}

/**
 * Reads a page's (or a form's) content for cutting parts from it.
 * @param matrix - from this content's space to user space
 */
export function readContent(doc: PDFDocument, contents: Uint8Array, resources: PDFDict | undefined, matrix: Matrix = [1, 0, 0, 1, 0, 0], seen?: Set<PDFObject>): ReadContent {
	const hidden = hiddenLayers(doc)
	const properties = doc.context.lookup(resources?.get(PDFName.of('Properties')))
	const plain = rewriteMarkedContent(contents, (name) => properties instanceof PDFDict && hidden(properties.get(PDFName.of(name)))) ?? contents
	const read: ReadContent = { contents: plain, resources, strings: [], painted: [], forms: [], draws: [], enclosed: [] }
	walkContent(doc, plain, resources, matrix, () => {}, seen, null, {
		shown: (text) => read.strings.push(text),
		painted: (at) => read.painted.push(at),
		draws: (operation) => read.draws.push(operation),
		enclosed: (at) => read.enclosed.push(at),
		form: (form) => {
			read.forms.push({ operation: form.operation, dict: form.xobject.dict, read: readContent(doc, form.contents, form.resources, form.matrix, form.seen) })
			return true
		}
	})
	return read
}

/** How far beside a part something may be drawn and still be kept (points): hairlines, and what a reader smooths. */
const margin = 1

/** The entries of a form that aren't its drawing's, or are written anew. */
const notForms = ['Length', 'Filter', 'DecodeParms', 'DL', 'Metadata', 'PieceInfo', 'StructParent', 'StructParents']

/**
 * Content cut to a part of the page: without the letters outside it, nor the drawings and pictures wholly beside it (see
 * the file's notes).
 * @param rect - the part, in user space
 * @param inside - whether a point of it is in the part (some of it may be blank)
 * @returns the content, and resources of its own; and whether anything is left in it that draws
 */
export function cutContent(doc: PDFDocument, { contents, resources, strings, painted, forms, draws, enclosed }: ReadContent, rect: UserRect, inside: (x: number, y: number) => boolean): CutContent & { draws: boolean } {
	const own = ownResources(doc, resources)
	const near: UserRect = [rect[0] - margin, rect[1] - margin, rect[2] + margin, rect[3] + margin]
	const beside = painted.filter(({ box }) => box[0] > near[2] || box[2] < near[0] || box[1] > near[3] || box[3] < near[1])
	const edits: Edit[] = beside.map(({ start, end }) => ({ start, end, text: '' }))
	/** Where the operators end that draw nothing any more. */
	const idle = new Set(beside.map(({ end }) => end))

	const shown = new Map<Operation, Map<number, (number | number[])[]>>()
	const showing = new Set<Operation>()
	for (const text of strings) {
		const keep = text.glyphs.map(({ box }) => text.codeBytes === undefined || inside((box[0] + box[2]) / 2, (box[1] + box[3]) / 2))
		if (keep.includes(true)) showing.add(text.operation)
		if (!keep.includes(false)) continue
		const items = shown.get(text.operation) ?? new Map<number, (number | number[])[]>()
		shown.set(text.operation, items)
		items.set(text.item, keptItems(text, keep))
	}
	for (const [operation, items] of shown) edits.push({ start: operation.start, end: operation.end, text: showOperator(operation, (item) => items.get(item)) })
	for (const { operation } of strings) if (!showing.has(operation)) idle.add(operation.end)

	for (const { operation, dict, read } of forms) {
		const cut = cutContent(doc, read, rect, inside)
		if (!cut.draws) {
			edits.push({ start: operation.start, end: operation.end, text: '' })
			idle.add(operation.end)
			continue
		}
		const kept = Object.fromEntries(dict.entries().flatMap(([key, value]) => (notForms.includes(key.decodeText()) ? [] : [[key.decodeText(), value]])))
		const stream = doc.context.register(doc.context.flateStream(cut.contents, { ...kept, Resources: cut.resources }))
		edits.push({ start: operation.start, end: operation.end, text: `/${addXObject(own, stream)} Do` })
	}

	const left = draws.map(({ end }) => end).filter((end) => !idle.has(end))
	for (const { start, end } of enclosed) {
		const next = left[firstFrom(left, start)]
		if (next === undefined || next > end) edits.push({ start, end, text: '' })
	}
	return { contents: edited(contents, edits), resources: own, draws: left.length > 0 }
}

/** The index of the first of some numbers, in order, that is at least `least`. */
function firstFrom(numbers: readonly number[], least: number): number {
	let [low, high] = [0, numbers.length]
	while (low < high) {
		const middle = (low + high) >> 1
		if (numbers[middle] < least) low = middle + 1
		else high = middle
	}
	return low
}

/** Adds an XObject to resources under a name nothing there has; returns the name. */
export function addXObject(resources: PDFDict, ref: PDFObject): string {
	let group = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
	if (!group) {
		group = resources.context.obj({}) as PDFDict
		resources.set(PDFName.of('XObject'), group)
	}
	let n = 0
	while (group.has(PDFName.of(`OxCut${n}`))) n++
	group.set(PDFName.of(`OxCut${n}`), ref)
	return `OxCut${n}`
}

/** Operators replaced by others (none, to leave them out), by where they are in the content. */
interface Edit {
	start: number
	end: number
	text: string
}

/** The content with its edits made; one within another goes with it. */
function edited(contents: Uint8Array, edits: Edit[]): Uint8Array {
	if (!edits.length) return contents
	const text = latin1(contents)
	const parts: string[] = []
	let at = 0
	for (const { start, end, text: written } of edits.sort((a, b) => a.start - b.start || b.end - a.end)) {
		if (start < at) continue
		parts.push(text.slice(at, start), written)
		at = end
	}
	parts.push(text.slice(at))
	return Uint8Array.from(parts.join(''), (c) => c.charCodeAt(0))
}
