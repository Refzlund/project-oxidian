/*
	──────────────────────────────
	   A page's content, cut to a part
	──────────────────────────────
	The content of a page as a moved part of it is written with (`pieces.ts`): the page's own operators, but the letters
	outside the part left out. A clip alone would only hide them: a reader's search, its copying, and PDF.js's own text
	read what's clipped away too, so every word of the page would be found again where the part went.

	→ KEY: a letter counts by its middle, as in the view (`render/piece-text.ts`). One left out is replaced, within its
	  string, by the space it took (a `TJ` number), so what follows stays where it was.
	→ KEY: drawings and pictures outside stay: they're clipped away, and hold no words. The page they're on has them too.
	→ KEY: replacement text (`/ActualText`, on marked content) goes: it names words that may be outside. Content of a
	  layer the document hides goes with it, as it would show without its layer.
	→ NOTE: a string whose letters' places are guesses (a font that doesn't say how wide they are, or how its codes are
	  told apart) is kept whole: it's clipped where it's outside, but its words can be found there.
*/

import { PDFDict, PDFName, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib'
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

/**
 * A page's (or a form's) content without the letters outside a part of it (see the file's notes).
 * @param inside - whether a point of user space is in the part
 * @param matrix - from this content's space to user space
 * @returns the content, and resources of its own
 */
export function cutContent(doc: PDFDocument, contents: Uint8Array, resources: PDFDict | undefined, inside: (x: number, y: number) => boolean, matrix: Matrix = [1, 0, 0, 1, 0, 0], seen?: Set<PDFObject>): CutContent {
	const own = ownResources(doc, resources)
	const hidden = hiddenLayers(doc)
	const properties = doc.context.lookup(resources?.get(PDFName.of('Properties')))
	const plain = rewriteMarkedContent(contents, (name) => properties instanceof PDFDict && hidden(properties.get(PDFName.of(name)))) ?? contents

	const shown = new Map<Operation, Map<number, (number | number[])[]>>()
	const forms = new Map<Operation, string>()
	const keepsLetter = (box: ShownString['glyphs'][number]['box']) => inside((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
	walkContent(doc, plain, resources, matrix, () => {}, seen, null, {
		shown: (text) => {
			const keep = text.glyphs.map(({ box }) => keepsLetter(box))
			if (text.codeBytes === undefined || !keep.includes(false)) return
			const items = shown.get(text.operation) ?? new Map<number, (number | number[])[]>()
			shown.set(text.operation, items)
			items.set(text.item, keptItems(text, keep))
		},
		form: (form) => {
			const cut = cutContent(doc, form.contents, form.resources, inside, form.matrix, form.seen)
			const dict: Record<string, PDFObject> = {}
			for (const [key, value] of form.xobject.dict.entries()) if (!['Length', 'Filter', 'DecodeParms', 'DL', 'Metadata', 'PieceInfo', 'StructParent', 'StructParents'].includes(key.decodeText())) dict[key.decodeText()] = value
			const stream = doc.context.register(doc.context.flateStream(cut.contents, { ...dict, Resources: cut.resources }))
			forms.set(form.operation, addXObject(own, stream))
			return true
		}
	})
	return { contents: rewritten(plain, shown, forms), resources: own }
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

/** The content with its text operators' kept letters and its forms' new names written in. */
function rewritten(contents: Uint8Array, shown: ReadonlyMap<Operation, ReadonlyMap<number, (number | number[])[]>>, forms: ReadonlyMap<Operation, string>): Uint8Array {
	if (!shown.size && !forms.size) return contents
	const text = latin1(contents)
	const parts: string[] = []
	let at = 0
	const changed = [...shown.keys(), ...forms.keys()].sort((a, b) => a.start - b.start)
	for (const operation of changed) {
		const form = forms.get(operation)
		parts.push(text.slice(at, operation.start), form ? `/${form} Do` : showOperator(operation, (item) => shown.get(operation)?.get(item)))
		at = operation.end
	}
	parts.push(text.slice(at))
	return Uint8Array.from(parts.join(''), (c) => c.charCodeAt(0))
}
