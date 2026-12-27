/*
	──────────────────────────────
	        The page tools
	──────────────────────────────
	Organise (move, delete, duplicate, rotate, insert), merge, split, crop, page numbers and watermarks
	(Docs/PDFs (design).md → PDF tools). Each returns the new bytes and the page map it implies, so the
	caller can record a `PageRemap` and rewrite links (`core/types.ts`).

	→ KEY: a page map has one entry per OLD page (index 0 = page 1): its new page number, or null when the
	  page is gone. A duplicated page maps to its first appearance; the copy is a new page.
	→ KEY: links, the outline, named destinations and form fields follow their pages. pdf-lib's
	  `copyPages` copies none of that correctly (a link to another page drags a copy of that whole page
	  along, a form field drags every page its widgets sit on), so links are parked as page indices before
	  copying (`parkLinks`) and pointed at the new pages after (`landLinks`), and form-field trees are
	  pruned to the pages being copied.
	→ GOTCHA: a removed page stays in pdf-lib's context and would be written into the file: every tool
	  ends with `dropUnreferenced` (`objects.ts`), so "delete page 4" really deletes page 4.
	→ NOTE: none of this refuses signed or XFA files: whether a file may be changed IN PLACE is the
	  caller's call (`load.ts` `isSigned`, `hasXfa`). These functions always return new bytes.
*/

import { concatTransformationMatrix, degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObjectCopier, PDFRef, PDFString, popGraphicsState, pushGraphicsState, rgb, rotateDegrees, scale, StandardFonts, translate, type PDFFont, type PDFImage, type PDFObject, type PDFPage } from '@cantoo/pdf-lib'
import type { PageNumber, UserPoint, UserRect } from '../core/types'
import { wordsIn } from './annotations'
import { addPassword, applyPasswordChoice, requirePasswordChoice, type PasswordChoice, type PasswordOptions } from './encrypt'
import { pictureOnly, uprightMatrix } from './jpeg'
import { openForWrite } from './load'
import { cutPagesOutsideTree, drawAppearanceIntoPage, dropUnreferenced, materializeInherited, pageIndexByRef, pointAt, pointsInside, pruneResources, pruneStructTree, readOutline, remapOutline, targetOf, writeOutline, type OutlineToWrite } from './objects'

/** For each old page (index 0 = page 1), its new page number, or null when it is gone. */
export type PageMap = (PageNumber | null)[]

/** What a tool that keeps the page count returns, and what every tool returns for one output file. */
export interface PagesResult {
	bytes: Uint8Array
	map: PageMap
	/**
	 * What the tool couldn't do fully, in words for the person (a kept page whose content can't be read
	 * keeps all its resources, so a picture only a removed page drew may still be in the file).
	 */
	notes: string[]
}

/**
 * How to open the input and protect the output. An encrypted input needs `keepPassword` or
 * `dropPassword` (`encrypt.ts` `PasswordChoice`): without one the tool refuses rather than write an
 * open copy of a protected file.
 */
export interface WriteOptions extends PasswordChoice {
	/** The input's password, when it has one. */
	password?: string
}

/** Opens the input for a tool, refusing an encrypted one that comes without a password choice. */
async function openInput(bytes: Uint8Array, options: WriteOptions) {
	const opened = await openForWrite(bytes, options.password)
	requirePasswordChoice(opened.encryption, options)
	return opened
}

/** Pages 1 to `count`. */
const allPages = (count: number): PageNumber[] => Array.from({ length: count }, (_, i) => i + 1)

/** A page map that changes nothing. */
export const identityMap = (count: number): PageMap => allPages(count)

/** Saves a document, without what no page in it uses, encrypted like the original when that was the choice. */
async function finish(doc: PDFDocument, original: Uint8Array, options: WriteOptions, encryption: { encrypted: boolean }): Promise<Uint8Array> {
	cutPagesOutsideTree(doc)
	dropUnreferenced(doc)
	return applyPasswordChoice(original, await doc.save(), encryption, options)
}

/*
	──────────────────────────────
	   Links and fields that move
	──────────────────────────────
*/

/** The key a parked link carries while pages are copied: its target page's index and view. */
const parked = PDFName.of('OxidianTarget')

/**
 * Replaces each internal link's destination on the given pages by a parked page index, so copying the
 * page doesn't drag a copy of the page it points to. `landLinks` points them again afterwards.
 */
function parkLinks(doc: PDFDocument, indices: number[]) {
	const pages = pageIndexByRef(doc)
	for (const index of indices) {
		for (const item of doc.getPage(index).node.Annots()?.asArray() ?? []) {
			const annotation = doc.context.lookupMaybe(item, PDFDict)
			if (!annotation || !pointsInside(annotation)) continue
			const target = targetOf(doc, annotation, pages)
			annotation.delete(PDFName.of('Dest'))
			annotation.delete(PDFName.of('A'))
			annotation.set(parked, doc.context.obj([target ? target.page : -1, ...(target?.view ?? [])]))
		}
	}
}

/**
 * Removes the annotations' `/P` (their page) on the given pages: pdf-lib's copier would otherwise copy
 * the page a second time, as a loose object, while copying the page's own annotations.
 */
function dropPageBackRefs(doc: PDFDocument, indices: number[]) {
	for (const index of indices) for (const item of doc.getPage(index).node.Annots()?.asArray() ?? []) doc.context.lookupMaybe(item, PDFDict)?.delete(PDFName.of('P'))
}

/** Sets each annotation's `/P` to the page it is on. */
function setPageBackRefs(doc: PDFDocument, pages: PDFPage[]) {
	for (const page of pages) for (const item of page.node.Annots()?.asArray() ?? []) doc.context.lookupMaybe(item, PDFDict)?.set(PDFName.of('P'), page.ref)
}

/**
 * Points parked links on `pages` at their new pages, and removes links whose page didn't come along.
 *
 * @param newPageOf - a parked (source) page index → the page it became, or undefined
 */
function landLinks(doc: PDFDocument, pages: PDFPage[], newPageOf: (index: number) => PDFRef | undefined) {
	for (const page of pages) {
		const annots = page.node.Annots()
		if (!annots) continue
		for (let i = annots.size() - 1; i >= 0; i--) {
			const annotation = doc.context.lookupMaybe(annots.get(i), PDFDict)
			const park = annotation?.lookupMaybe(parked, PDFArray)
			if (!annotation || !park) continue
			annotation.delete(parked)
			const [index, ...view] = park.asArray()
			const ref = index instanceof PDFNumber ? newPageOf(index.asNumber()) : undefined
			if (ref) pointAt(doc, annotation, ref, view)
			else annots.remove(i)
		}
	}
}

/** Each widget annotation on the pages, mapped to its page's reference tag. */
function widgetPages(doc: PDFDocument): Map<PDFDict, string> {
	const pages = new Map<PDFDict, string>()
	for (const page of doc.getPages()) {
		for (const item of page.node.Annots()?.asArray() ?? []) {
			const annotation = doc.context.lookupMaybe(item, PDFDict)
			if (annotation?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Widget') pages.set(annotation, page.ref.tag)
		}
	}
	return pages
}

/**
 * Prunes the form-field tree to the widgets on pages `keep` accepts: other widgets leave their fields'
 * `/Kids`, and fields left without widgets leave the tree.
 */
function pruneFields(doc: PDFDocument, keep: (pageTag: string) => boolean) {
	const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
	const fields = acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray)
	if (!fields) return
	const onPage = widgetPages(doc)
	const isWidget = (d: PDFDict) => d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Widget'
	/** Whether a field (or widget) still has a widget on a kept page, pruning its kids on the way. */
	const alive = (node: PDFDict, depth: number): boolean => {
		const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray)
		if (kids && depth < 32) {
			for (let i = kids.size() - 1; i >= 0; i--) {
				const kid = doc.context.lookupMaybe(kids.get(i), PDFDict)
				if (!kid || !alive(kid, depth + 1)) kids.remove(i)
			}
			if (kids.size() > 0) return true
		}
		if (isWidget(node)) {
			const tag = onPage.get(node)
			return tag !== undefined && keep(tag)
		}
		return false
	}
	for (let i = fields.size() - 1; i >= 0; i--) {
		const field = doc.context.lookupMaybe(fields.get(i), PDFDict)
		if (!field || !alive(field, 0)) fields.remove(i)
	}
}

/** Removes links on the document's pages that point at a page no longer in it. */
function dropDeadLinks(doc: PDFDocument) {
	const pages = pageIndexByRef(doc)
	for (const page of doc.getPages()) {
		const annots = page.node.Annots()
		if (!annots) continue
		for (let i = annots.size() - 1; i >= 0; i--) {
			const annotation = doc.context.lookupMaybe(annots.get(i), PDFDict)
			if (annotation && pointsInside(annotation) && !targetOf(doc, annotation, pages)) annots.remove(i)
		}
	}
}

/** Removes named destinations whose page is no longer in the document. */
function dropDeadNamedDestinations(doc: PDFDocument) {
	const pages = pageIndexByRef(doc)
	const live = (value: PDFObject | undefined) => {
		let dest = value instanceof PDFRef ? doc.context.lookup(value) : value
		if (dest instanceof PDFDict) dest = dest.lookup(PDFName.of('D'))
		const first = dest instanceof PDFArray ? dest.get(0) : undefined
		return first instanceof PDFRef && pages.has(first.tag)
	}
	const old = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict)
	for (const key of old?.keys() ?? []) if (!live(old!.get(key))) old!.delete(key)
	const prune = (node: PDFDict | undefined, depth: number) => {
		if (!node || depth > 32) return
		const names = node.lookupMaybe(PDFName.of('Names'), PDFArray)
		if (names) for (let i = names.size() - 2; i >= 0; i -= 2) if (!live(names.get(i + 1))) (names.remove(i + 1), names.remove(i))
		for (const kid of node.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? []) prune(doc.context.lookupMaybe(kid, PDFDict), depth + 1)
	}
	prune(doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict), 0)
}

/**
 * Copies pages from `source` into `target`, with their links parked and their form fields pruned to
 * those pages. The copies aren't added to `target`'s pages yet.
 */
async function copyPagesCleanly(target: PDFDocument, source: PDFDocument, indices: number[], name: string): Promise<{ pages: PDFPage[]; notes: string[] }> {
	const wanted = new Set(indices.map((i) => source.getPage(i).ref.tag))
	// A shared /Resources can name pictures only other pages draw; copyPages would copy them too.
	const unreadable = indices.flatMap((index) => pruneResources(source, source.getPage(index), `Page ${index + 1} of ${name}`))
	const notes = wanted.size < source.getPageCount() ? unreadable.map(keptAllResources) : []
	pruneFields(source, (tag) => wanted.has(tag))
	parkLinks(source, indices)
	dropPageBackRefs(source, indices)
	const copies = await target.copyPages(source, indices)
	setPageBackRefs(target, copies)
	return { pages: copies, notes }
}

/** The note for a page whose resources couldn't be pruned (`pruneResources` returned a problem). */
const keptAllResources = (problem: string) => `${problem}, so it keeps all its resources: a picture or font only a removed page used may still be in the file`

/**
 * Adds the root fields of the widgets on `pages` to `target`'s AcroForm, so copied fields still work.
 * A field whose name is taken by another file's field gets ` (2)`, ` (3)`… (same name = same field).
 */
function adoptFields(target: PDFDocument, source: PDFDocument, pages: PDFPage[], sourceForm: PDFDict | undefined) {
	const roots: PDFRef[] = []
	for (const page of pages) {
		for (const item of page.node.Annots()?.asArray() ?? []) {
			let node = target.context.lookupMaybe(item, PDFDict)
			if (node?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Widget') continue
			let ref = item instanceof PDFRef ? item : undefined
			for (let depth = 0; node && depth < 32; depth++) {
				const parent = node.get(PDFName.of('Parent'))
				if (!(parent instanceof PDFRef)) break
				ref = parent
				node = target.context.lookupMaybe(parent, PDFDict)
			}
			if (ref && !roots.some((r) => r.tag === ref!.tag)) roots.push(ref)
		}
	}
	if (!roots.length) return
	let acroForm = target.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
	if (!acroForm) {
		acroForm = target.context.obj({ Fields: [] }) as PDFDict
		// Copied through pdf-lib's copier: a cloned /DR would keep the SOURCE's object numbers, which mean
		// other objects (a widget, a page) in the target.
		const copier = PDFObjectCopier.for(source.context, target.context)
		for (const key of ['DA', 'DR', 'Q', 'NeedAppearances']) {
			const value = sourceForm?.get(PDFName.of(key))
			if (value) acroForm.set(PDFName.of(key), copier.copy(value))
		}
		target.catalog.set(PDFName.of('AcroForm'), acroForm)
	}
	const fields = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray) ?? (target.context.obj([]) as PDFArray)
	acroForm.set(PDFName.of('Fields'), fields)
	const nameOf = (ref: PDFObject) => target.context.lookupMaybe(ref, PDFDict)?.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString)?.decodeText()
	const taken = new Set(fields.asArray().map(nameOf))
	for (const ref of roots) {
		const dict = target.context.lookupMaybe(ref, PDFDict)
		const name = nameOf(ref)
		if (dict && name !== undefined && taken.has(name)) {
			let n = 2
			while (taken.has(`${name} (${n})`)) n++
			dict.set(PDFName.of('T'), PDFHexString.fromText(`${name} (${n})`))
		}
		taken.add(nameOf(ref))
		fields.push(ref)
	}
}

/*
	──────────────────────────────
	           Organise
	──────────────────────────────
*/

/** One step of *Organise pages*. Page numbers count the pages as they are after the steps before it. */
export type OrganiseStep =
	/** The pages (in this order) are taken out and put back just before `before` (null: at the end). */
	| { kind: 'move'; pages: PageNumber[]; before: PageNumber | null }
	| { kind: 'delete'; pages: PageNumber[] }
	/** Each page gets a copy right after it. */
	| { kind: 'duplicate'; pages: PageNumber[] }
	/** Turned clockwise for display (`/Rotate`), adding to its turn. */
	| { kind: 'rotate'; pages: PageNumber[]; by: 90 | 180 | 270 }
	/** Blank pages; the size of the page before them (or after, at the start) unless given. */
	| { kind: 'insertBlank'; before: PageNumber | null; count?: number; size?: [width: number, height: number] }
	/** Pages from another PDF (all of them unless `pages` lists some). */
	| { kind: 'insertFrom'; before: PageNumber | null; source: Uint8Array; password?: string; pages?: PageNumber[]; dropPassword?: boolean }

/** Where each page of the organised document comes from. */
export type Slot =
	| { kind: 'original'; index: number; turn: number; copy: boolean }
	| { kind: 'blank'; size?: [number, number]; turn?: number }
	| { kind: 'inserted'; step: number; index: number; turn?: number }

/**
 * Works out the organised order from the steps, without touching any PDF.
 *
 * @param insertedCounts - for each `insertFrom` step (by step index), how many pages its source has
 * @throws when a step names a page that isn't there
 */
export function planOrganise(pageCount: number, steps: OrganiseStep[], insertedCounts: Record<number, number> = {}): Slot[] {
	let slots: Slot[] = Array.from({ length: pageCount }, (_, index) => ({ kind: 'original', index, turn: 0, copy: false }) as Slot)
	const check = (page: PageNumber) => {
		if (!Number.isInteger(page) || page < 1 || page > slots.length) throw new Error(`Page ${page} isn't there (the file has ${slots.length} pages at that step)`)
	}
	const at = (before: PageNumber | null) => {
		if (before === null) return slots.length
		check(before)
		return before - 1
	}
	steps.forEach((step, stepIndex) => {
		if (step.kind === 'move') {
			step.pages.forEach(check)
			const moving = step.pages.map((p) => slots[p - 1])
			const anchor = step.before === null ? undefined : (check(step.before), slots[step.before - 1])
			slots = slots.filter((s) => !moving.includes(s))
			const index = anchor === undefined ? slots.length : slots.indexOf(anchor) < 0 ? slots.length : slots.indexOf(anchor)
			slots.splice(index, 0, ...moving)
		} else if (step.kind === 'delete') {
			step.pages.forEach(check)
			const gone = new Set(step.pages.map((p) => slots[p - 1]))
			slots = slots.filter((s) => !gone.has(s))
		} else if (step.kind === 'duplicate') {
			step.pages.forEach(check)
			const originals = step.pages.map((p) => slots[p - 1])
			for (const slot of originals) slots.splice(slots.indexOf(slot) + 1, 0, slot.kind === 'original' ? { ...slot, copy: true } : { ...slot })
		} else if (step.kind === 'rotate') {
			step.pages.forEach(check)
			for (const p of step.pages) {
				const slot = slots[p - 1]
				slots[p - 1] = { ...slot, turn: ((slot.turn ?? 0) + step.by) % 360 }
			}
		} else if (step.kind === 'insertBlank') {
			const index = at(step.before)
			slots.splice(index, 0, ...Array.from({ length: step.count ?? 1 }, () => ({ kind: 'blank', size: step.size }) as Slot))
		} else {
			const index = at(step.before)
			const count = insertedCounts[stepIndex] ?? 0
			const pages = step.pages ?? Array.from({ length: count }, (_, i) => i + 1)
			slots.splice(index, 0, ...pages.map((p) => ({ kind: 'inserted', step: stepIndex, index: p - 1 }) as Slot))
		}
	})
	return slots
}

/** The page map an organised order implies: each original page's first appearance, or null. */
export function organiseMap(pageCount: number, slots: Slot[]): PageMap {
	const map: PageMap = Array.from({ length: pageCount }, () => null)
	slots.forEach((slot, i) => {
		if (slot.kind === 'original' && !slot.copy && map[slot.index] === null) map[slot.index] = i + 1
	})
	return map
}

/**
 * Applies *Organise pages* steps. Links, outline, named destinations and form fields follow their pages;
 * those of deleted pages go. Copies of a page show its form fields' values drawn in, since a field name
 * can only belong to one field.
 *
 * @param bytes - the PDF; never changed
 * @returns the organised PDF and its page map
 * @example const { bytes: out, map } = await organisePages(bytes, [{ kind: 'delete', pages: [4] }])
 */
export async function organisePages(bytes: Uint8Array, steps: OrganiseStep[], options: WriteOptions = {}): Promise<PagesResult> {
	const { doc, encryption } = await openInput(bytes, options)
	const originals = doc.getPages()
	const outline = readOutline(doc)

	// Sources of inserted pages, opened once each. Their pages end up under the result's protection, which
	// only a protected input kept protected has: an open result needs the person's say-so.
	const sources = new Map<number, PDFDocument>()
	// A kept EMPTY open password protects nothing (a file with limits only opens without one).
	const resultProtected = encryption.encrypted && Boolean(options.keepPassword?.user)
	for (const [i, step] of steps.entries()) {
		if (step.kind !== 'insertFrom') continue
		const source = await openForWrite(step.source, step.password)
		if (!resultProtected) requirePasswordChoice(source.encryption, { dropPassword: step.dropPassword }, 'A PDF to insert')
		sources.set(i, source.doc)
	}
	const counts = Object.fromEntries([...sources].map(([i, source]) => [i, source.getPageCount()]))
	const slots = planOrganise(originals.length, steps, counts)
	const map = organiseMap(originals.length, slots)

	// Copies: duplicates of originals (widgets drawn in), and pages from other files (fields adopted).
	const notes: string[] = []
	const duplicates = new Map<Slot, PDFPage>()
	for (const slot of slots) {
		if (slot.kind !== 'original' || !slot.copy) continue
		duplicates.set(slot, await duplicatePage(doc, originals[slot.index], (index) => (map[index] ? originals[index].ref : undefined)))
	}
	const inserted = new Map<Slot, PDFPage>()
	for (const [stepIndex, source] of sources) {
		const wanted = slots.filter((s): s is Extract<Slot, { kind: 'inserted' }> => s.kind === 'inserted' && s.step === stepIndex)
		const indices = [...new Set(wanted.map((s) => s.index))]
		const sourceForm = source.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
		const { pages: copies, notes: copyNotes } = await copyPagesCleanly(doc, source, indices, 'an inserted PDF')
		notes.push(...copyNotes)
		const byIndex = new Map(indices.map((index, k) => [index, copies[k]]))
		landLinks(doc, copies, (index) => byIndex.get(index)?.ref)
		adoptFields(doc, source, copies, sourceForm)
		for (const slot of wanted) inserted.set(slot, byIndex.get(slot.index)!)
	}

	// The page each slot shows; new pages are added at the end first, so the tree is never empty.
	const wantedPages = slots.map((slot, i) => {
		if (slot.kind === 'original') return slot.copy ? doc.addPage(duplicates.get(slot)!) : originals[slot.index]
		if (slot.kind === 'inserted') return doc.addPage(inserted.get(slot)!)
		const neighbour = slots[i - 1] ?? slots[i + 1]
		return doc.addPage(slot.size ?? (neighbour?.kind === 'original' ? sizeOf(originals[neighbour.index]) : [612, 792]))
	})
	slots.forEach((slot, i) => {
		if (!slot.turn) return
		const page = wantedPages[i]
		page.setRotation(degrees((page.getRotation().angle + slot.turn) % 360))
	})
	const organised = await reopenWithPages(doc, wantedPages)

	// What pointed at deleted pages goes with them, and so does whatever only they drew.
	const kept = new Set(organised.getPages().map((p) => p.ref.tag))
	pruneFields(organised, (tag) => kept.has(tag))
	dropDeadLinks(organised)
	dropDeadNamedDestinations(organised)
	pruneStructTree(organised)
	// A page whose content can't be read keeps its resources as they are (pruning them could break it).
	const unreadable = organised.getPages().flatMap((page, i) => pruneResources(organised, page, `Page ${i + 1}`))
	if (map.includes(null)) notes.push(...unreadable.map(keptAllResources))
	writeOutline(organised, remapOutline(outline, (index) => (map[index] ? map[index] - 1 : undefined)))
	return { bytes: await finish(organised, bytes, options, encryption), map, notes }
}

/**
 * Makes `pages` the document's page tree, in that order, and reopens it so pdf-lib sees the new tree.
 *
 * → GOTCHA: pdf-lib's `removePage`/`insertPage` corrupt the tree's `/Count`s when pages are taken out
 *   and put back in another place ("Failed to insertLeafNode … corrupt page tree"), so the tree is
 *   written here as one flat node, each page's inherited attributes copied onto it first.
 */
async function reopenWithPages(doc: PDFDocument, pages: PDFPage[]): Promise<PDFDocument> {
	for (const page of pages) materializeInherited(page)
	const rootRef = doc.catalog.get(PDFName.of('Pages'))
	const root = doc.catalog.lookup(PDFName.of('Pages'), PDFDict)
	root.set(PDFName.of('Kids'), doc.context.obj(pages.map((page) => page.ref)))
	root.set(PDFName.of('Count'), PDFNumber.of(pages.length))
	for (const page of pages) page.node.set(PDFName.of('Parent'), rootRef as PDFRef)
	dropUnreferenced(doc)
	return PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false, preserveXFA: true })
}

/** A page's size as `[width, height]` of its media box. */
const sizeOf = (page: PDFPage): [number, number] => {
	const { width, height } = page.getMediaBox()
	return [width, height]
}

/**
 * A copy of a page within its own document: links kept, form widgets drawn into the copy's content.
 *
 * @param linkTarget - where a link to an original page should point in the result
 */
async function duplicatePage(doc: PDFDocument, page: PDFPage, linkTarget: (index: number) => PDFRef | undefined): Promise<PDFPage> {
	const annots = page.node.Annots()
	const all = annots?.asArray() ?? []
	const widgets = all.filter((item) => doc.context.lookupMaybe(item, PDFDict)?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Widget')
	// Copy without widgets (their field trees would come along), with links parked; then put both back.
	if (annots) page.node.set(PDFName.of('Annots'), doc.context.obj(all.filter((item) => !widgets.includes(item))))
	const index = doc.getPages().indexOf(page)
	const saved = new Map<PDFDict, [PDFObject | undefined, PDFObject | undefined]>()
	for (const item of page.node.Annots()?.asArray() ?? []) {
		const annotation = doc.context.lookupMaybe(item, PDFDict)
		if (annotation) saved.set(annotation, [annotation.get(PDFName.of('Dest')), annotation.get(PDFName.of('A'))])
	}
	parkLinks(doc, [index])
	dropPageBackRefs(doc, [index])
	const [copy] = await doc.copyPages(doc, [index])
	setPageBackRefs(doc, [page, copy])
	// The original's links get their destinations back.
	for (const [annotation, [dest, action]] of saved) {
		annotation.delete(parked)
		if (dest) annotation.set(PDFName.of('Dest'), dest)
		if (action) annotation.set(PDFName.of('A'), action)
	}
	if (annots) page.node.set(PDFName.of('Annots'), annots)
	landLinks(doc, [copy], linkTarget)
	widgets.forEach((item, i) => {
		const widget = doc.context.lookupMaybe(item, PDFDict)
		if (widget) drawAppearanceIntoPage(copy, widget, `OxidianField${i}`)
	})
	return copy
}

/*
	──────────────────────────────
	        Merge and split
	──────────────────────────────
*/

/** One file to merge. */
export interface MergeInput {
	bytes: Uint8Array
	password?: string
	/** Pages to take, in this order; all of them when not given. */
	pages?: PageNumber[]
	/** Its entry in the merged outline (the file's name). */
	title: string
}

/**
 * What a merge does with passwords: protect the result, or let protected inputs go into an open one.
 * A protected input with neither is refused.
 */
export interface MergeOptions {
	/** Encrypt the merged file (AES-256). */
	protect?: PasswordOptions
	/** The person chose an open merged file although some inputs are protected. */
	dropPasswords?: boolean
}

/**
 * Joins PDFs in order. The merged outline has one entry per file, holding that file's own outline;
 * links between pages of one file still work; form fields keep working (renamed on a name clash).
 *
 * @returns the merged PDF and, per input, its page map into the merged file
 */
export async function mergePdfs(inputs: MergeInput[], options: MergeOptions = {}): Promise<{ bytes: Uint8Array; maps: PageMap[]; notes: string[] }> {
	const target = await PDFDocument.create({ updateMetadata: false })
	const outline: OutlineToWrite[] = []
	const maps: PageMap[] = []
	const notes: string[] = []
	for (const input of inputs) {
		const { doc: source, encryption } = await openForWrite(input.bytes, input.password)
		if (!options.protect) requirePasswordChoice(encryption, { dropPassword: options.dropPasswords }, input.title || 'An input')
		const count = source.getPageCount()
		const indices = (input.pages ?? allPages(count)).map((p) => {
			if (p < 1 || p > count) throw new Error(`${input.title} has no page ${p}`)
			return p - 1
		})
		const first = target.getPageCount()
		const sourceOutline = readOutline(source)
		const sourceForm = source.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
		const unique = [...new Set(indices)]
		const { pages: copies, notes: copyNotes } = await copyPagesCleanly(target, source, unique, input.title || 'a PDF')
		notes.push(...copyNotes)
		const copyOf = new Map(unique.map((index, k) => [index, copies[k]]))
		// A page listed twice is copied twice: the second time as a fresh copy of the first.
		const placed: PDFPage[] = []
		const seen = new Set<number>()
		for (const index of indices) {
			const page = seen.has(index) ? (await target.copyPages(target, [target.getPages().indexOf(copyOf.get(index)!)]))[0] : copyOf.get(index)!
			seen.add(index)
			target.addPage(page)
			placed.push(page)
		}
		landLinks(target, placed, (index) => copyOf.get(index)?.ref)
		adoptFields(target, source, copies, sourceForm)
		const map: PageMap = Array.from({ length: count }, () => null)
		indices.forEach((index, k) => (map[index] ??= first + k + 1))
		maps.push(map)
		outline.push({ title: input.title, page: first, view: [PDFName.of('Fit')], children: remapOutline(sourceOutline, (index) => (map[index] ? map[index] - 1 : undefined)), open: false })
	}
	writeOutline(target, outline)
	// A copied page drags along every page it refers to (/SeparationInfo, thread beads), as loose pages.
	cutPagesOutsideTree(target)
	dropUnreferenced(target)
	const bytes = await target.save()
	return { bytes: options.protect ? await addPassword(bytes, options.protect) : bytes, maps, notes }
}

/** How to split a PDF. */
export type SplitPlan =
	/** Each list of pages becomes one file. */
	| { kind: 'ranges'; ranges: PageNumber[][] }
	/** A file every `size` pages. */
	| { kind: 'every'; size: number }
	/** A file per top-level outline entry, starting at its page (pages before the first make their own). */
	| { kind: 'outline' }

/** One file a split made. */
export interface SplitPart extends PagesResult {
	/** The original's pages in it, in order. */
	pages: PageNumber[]
	/** The outline heading it starts at, when split at headings. */
	title?: string
}

/** The page lists a plan makes for a file of `count` pages with this top-level outline. */
export function planSplit(count: number, plan: SplitPlan, headings: { title: string; page: number }[] = []): { pages: PageNumber[]; title?: string }[] {
	if (plan.kind === 'ranges') return plan.ranges.map((pages) => ({ pages: pages.filter((p) => p >= 1 && p <= count) })).filter((part) => part.pages.length)
	if (plan.kind === 'every') {
		const size = Math.max(1, Math.floor(plan.size))
		return Array.from({ length: Math.ceil(count / size) }, (_, i) => ({ pages: allPages(count).slice(i * size, (i + 1) * size) }))
	}
	const starts = [...new Map(headings.filter((h) => h.page >= 1 && h.page <= count).sort((a, b) => a.page - b.page).map((h) => [h.page, h.title])).entries()]
	if (!starts.length) return [{ pages: allPages(count) }]
	const parts: { pages: PageNumber[]; title?: string }[] = []
	if (starts[0][0] > 1) parts.push({ pages: allPages(starts[0][0] - 1) })
	starts.forEach(([page, title], i) => {
		const end = i + 1 < starts.length ? starts[i + 1][0] - 1 : count
		parts.push({ pages: Array.from({ length: end - page + 1 }, (_, k) => page + k), title })
	})
	return parts
}

/**
 * Splits a PDF into several. Each part keeps the outline entries, links, named destinations (as explicit
 * ones) and form fields of its own pages.
 *
 * @returns the parts in order, each with its page map from the original
 */
export async function splitPdf(bytes: Uint8Array, plan: SplitPlan, options: WriteOptions = {}): Promise<SplitPart[]> {
	const { doc, encryption } = await openInput(bytes, options)
	const headings = readOutline(doc).flatMap((item) => (item.target ? [{ title: item.title, page: item.target.page + 1 }] : []))
	const parts: SplitPart[] = []
	for (const part of planSplit(doc.getPageCount(), plan, headings)) {
		const { bytes: out, maps, notes } = await mergeWithoutWrapper(bytes, part.pages, options.password)
		parts.push({ bytes: await applyPasswordChoice(bytes, out, encryption, options), map: maps, notes, pages: part.pages, title: part.title })
	}
	return parts
}

/** One file's pages as a new file, its outline kept as it is (not wrapped in an entry). */
async function mergeWithoutWrapper(bytes: Uint8Array, pages: PageNumber[], password?: string): Promise<{ bytes: Uint8Array; maps: PageMap; notes: string[] }> {
	// The split decides about the password itself (splitPdf), so the merge may write the part open.
	const merged = await mergePdfs([{ bytes, password, pages, title: '' }], { dropPasswords: true })
	const doc = await PDFDocument.load(merged.bytes, { updateMetadata: false })
	const [wrapper] = readOutline(doc)
	writeOutline(doc, remapOutline(wrapper?.children ?? [], (index) => index))
	dropUnreferenced(doc)
	return { bytes: await doc.save(), maps: merged.maps[0], notes: merged.notes }
}

/*
	──────────────────────────────
	   Crop, numbers, watermarks
	──────────────────────────────
*/

/** Which pages a tool applies to. */
export type PageChoice = PageNumber[] | 'all' | 'odd' | 'even'

/** The page numbers a choice means in a file of `count` pages. */
export function choosePages(choice: PageChoice, count: number): PageNumber[] {
	const all = allPages(count)
	if (choice === 'all') return all
	if (choice === 'odd') return all.filter((p) => p % 2 === 1)
	if (choice === 'even') return all.filter((p) => p % 2 === 0)
	return choice.filter((p) => p >= 1 && p <= count)
}

/** A page's box as a `UserRect`. */
const rectOf = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): UserRect => [x, y, x + width, y + height]

/**
 * Sets the visible box (`/CropBox`) of pages, inside their media box. Nothing else on the page changes,
 * so stored annotations stay put.
 *
 * @param box - the crop box in user space
 * @returns the PDF, and each changed page's previous crop box (for the companion note's `crops`)
 */
export async function cropPages(bytes: Uint8Array, pages: PageChoice, box: UserRect, options: WriteOptions = {}): Promise<PagesResult & { previous: Record<PageNumber, UserRect> }> {
	const { doc, encryption } = await openInput(bytes, options)
	const previous: Record<PageNumber, UserRect> = {}
	for (const number of choosePages(pages, doc.getPageCount())) {
		const page = doc.getPage(number - 1)
		const media = rectOf(page.getMediaBox())
		const clamped: UserRect = [Math.max(box[0], media[0]), Math.max(box[1], media[1]), Math.min(box[2], media[2]), Math.min(box[3], media[3])]
		if (clamped[2] <= clamped[0] || clamped[3] <= clamped[1]) throw new Error(`The crop box misses page ${number} entirely`)
		previous[number] = rectOf(page.getCropBox())
		page.setCropBox(clamped[0], clamped[1], clamped[2] - clamped[0], clamped[3] - clamped[1])
	}
	return { bytes: await finish(doc, bytes, options, encryption), map: identityMap(doc.getPageCount()), notes: [], previous }
}

/** Puts crop boxes back (*Remove crop*), from what `cropPages` returned. */
export async function restoreCrops(bytes: Uint8Array, previous: Record<PageNumber, UserRect>, options: WriteOptions = {}): Promise<PagesResult> {
	const { doc, encryption } = await openInput(bytes, options)
	for (const [number, [l, b, r, t]] of Object.entries(previous)) doc.getPage(Number(number) - 1).setCropBox(l, b, r - l, t - b)
	return { bytes: await finish(doc, bytes, options, encryption), map: identityMap(doc.getPageCount()), notes: [] }
}

/**
 * A page as it is displayed: its visible size after its turn, and how a point given in display space
 * (origin at the displayed bottom-left, y up, in points) lands in user space.
 */
export function displayFrame(cropBox: UserRect, rotate: number) {
	const [l, b, r, t] = cropBox
	const turn = ((rotate % 360) + 360) % 360
	const sideways = turn === 90 || turn === 270
	const width = sideways ? t - b : r - l
	const height = sideways ? r - l : t - b
	const toUser = (dx: number, dy: number): UserPoint => {
		if (turn === 90) return { x: r - dy, y: b + dx }
		if (turn === 180) return { x: r - dx, y: t - dy }
		if (turn === 270) return { x: l + dy, y: t - dx }
		return { x: l + dx, y: b + dy }
	}
	return { width, height, toUser, turn }
}

/** Lower-case Roman numerals, for the `i, ii, iii` page-number format. */
export function roman(n: number): string {
	const table: [number, string][] = [
		[1000, 'm'],
		[900, 'cm'],
		[500, 'd'],
		[400, 'cd'],
		[100, 'c'],
		[90, 'xc'],
		[50, 'l'],
		[40, 'xl'],
		[10, 'x'],
		[9, 'ix'],
		[5, 'v'],
		[4, 'iv'],
		[1, 'i']
	]
	let out = ''
	for (const [value, letters] of table) while (n >= value) (out += letters), (n -= value)
	return out
}

/** Where on the displayed page a page number or a single watermark sits. */
export type Position = 'top-left' | 'top-center' | 'top-right' | 'middle-left' | 'center' | 'middle-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'

/** What *Page numbers* writes. */
export interface PageNumberOptions {
	position?: Position
	/** The first page that gets a number. */
	from?: PageNumber
	/** The number written on `from`. */
	firstNumber?: number
	/** `1`, `Page 1 of 24`, or `i`. */
	format?: 'number' | 'page-of' | 'roman'
	fontSize?: number
	/** Distance from the displayed edges, in points. */
	margin?: number
	/** `#rrggbb`. */
	color?: string
}

/** `#rrggbb` as pdf-lib's colour. */
const colorOf = (hex: string | undefined) => {
	const value = /^#?([0-9a-f]{6})$/i.exec(hex ?? '')?.[1] ?? '000000'
	return rgb(parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255)
}

/**
 * The point (display space) where a `width × height` box's bottom-left goes for a position.
 *
 * @param frame - the displayed page's size
 */
function placeAt(position: Position, frame: { width: number; height: number }, width: number, height: number, margin: number): [number, number] {
	const [vertical, horizontal] = position === 'center' ? ['middle', 'center'] : position.split('-')
	const x = horizontal === 'left' ? margin : horizontal === 'right' ? frame.width - margin - width : (frame.width - width) / 2
	const y = vertical === 'bottom' ? margin : vertical === 'top' ? frame.height - margin - height : (frame.height - height) / 2
	return [x, y]
}

/** Draws text upright as the page is displayed, its bottom-left at a display-space point. */
function drawUpright(page: PDFPage, text: string, font: PDFFont, size: number, at: [number, number], extra: { color: ReturnType<typeof colorOf>; opacity?: number; angle?: number }) {
	const frame = displayFrame(rectOf(page.getCropBox()), page.getRotation().angle)
	const origin = frame.toUser(at[0], at[1])
	page.drawText(text, { x: origin.x, y: origin.y, size, font, color: extra.color, opacity: extra.opacity, rotate: degrees(frame.turn + (extra.angle ?? 0)) })
}

/**
 * Writes page numbers, upright as each page is displayed and inside its visible box.
 *
 * @example await addPageNumbers(bytes, { position: 'bottom-center', format: 'page-of' })
 */
export async function addPageNumbers(bytes: Uint8Array, numbering: PageNumberOptions = {}, options: WriteOptions = {}): Promise<PagesResult> {
	const { doc, encryption } = await openInput(bytes, options)
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const count = doc.getPageCount()
	const from = Math.max(1, numbering.from ?? 1)
	const first = numbering.firstNumber ?? 1
	const last = first + (count - from)
	const size = numbering.fontSize ?? 10
	const margin = numbering.margin ?? 28
	for (let page = from; page <= count; page++) {
		const n = first + (page - from)
		const label = numbering.format === 'page-of' ? `Page ${n} of ${last}` : numbering.format === 'roman' ? roman(n) : String(n)
		const target = doc.getPage(page - 1)
		const frame = displayFrame(rectOf(target.getCropBox()), target.getRotation().angle)
		const at = placeAt(numbering.position ?? 'bottom-center', frame, font.widthOfTextAtSize(label, size), font.heightAtSize(size, { descender: false }), margin)
		drawUpright(target, label, font, size, at, { color: colorOf(numbering.color) })
	}
	return { bytes: await finish(doc, bytes, options, encryption), map: identityMap(count), notes: [] }
}

/** What *Watermark* draws. */
export interface WatermarkOptions {
	/** Text, or a PNG/JPEG picture (`image`, its displayed width in points). */
	text?: string
	fontSize?: number
	color?: string
	image?: { bytes: Uint8Array; width: number }
	/** 0–1. */
	opacity?: number
	/** Turn as displayed, degrees counter-clockwise. */
	angle?: number
	/** One mark at a position, or repeated over the whole page. */
	layout?: Position | 'tiled'
	/** Drawn over the page's content, or under it (a page that paints its own background hides it). */
	layer?: 'over' | 'under'
	pages?: PageChoice
}

/**
 * Draws a text or picture watermark on pages.
 *
 * @throws when neither text nor image is given
 */
export async function addWatermark(bytes: Uint8Array, mark: WatermarkOptions, options: WriteOptions = {}): Promise<PagesResult> {
	if (!mark.text && !mark.image) throw new Error('A watermark needs text or a picture')
	const { doc, encryption } = await openInput(bytes, options)
	const font = await doc.embedFont(StandardFonts.HelveticaBold)
	let image: PDFImage | undefined
	if (mark.image) image = mark.image.bytes[0] === 0x89 ? await doc.embedPng(mark.image.bytes) : await doc.embedJpg(pictureOnly(mark.image.bytes))
	// (A photo that says it's turned: a PDF doesn't read that.)
	const upright = mark.image && uprightMatrix(mark.image.bytes)
	const isSideways = !!upright && upright[0] === 0
	const text = wordsIn(font, mark.text ?? '')
	const size = mark.fontSize ?? 48
	const angle = mark.angle ?? 0
	const opacity = mark.opacity ?? 0.3
	const width = image ? mark.image!.width : font.widthOfTextAtSize(text, size)
	const height = image ? isSideways ? (width * image.width) / image.height : (width * image.height) / image.width : font.heightAtSize(size, { descender: false })
	for (const number of choosePages(mark.pages ?? 'all', doc.getPageCount())) {
		const page = doc.getPage(number - 1)
		const frame = displayFrame(rectOf(page.getCropBox()), page.getRotation().angle)
		const spots: [number, number][] = []
		if (mark.layout === 'tiled') {
			// A grid over the displayed page with gaps of half a mark, the turn centred on each spot.
			const stepX = width * 1.5 + 24
			const stepY = Math.max(height * 3, 72)
			for (let y = -stepY / 2; y < frame.height + stepY; y += stepY) for (let x = -stepX / 2; x < frame.width + stepX; x += stepX) spots.push([x, y])
		} else spots.push(placeAt(mark.layout ?? 'center', frame, width, height, 36))
		for (const [x, y] of spots) {
			// Turn around the mark's middle: the bottom-left moves accordingly (display space).
			const radians = (angle * Math.PI) / 180
			const cx = x + width / 2
			const cy = y + height / 2
			const ox = cx - (Math.cos(radians) * width) / 2 + (Math.sin(radians) * height) / 2
			const oy = cy - (Math.sin(radians) * width) / 2 - (Math.cos(radians) * height) / 2
			const origin = frame.toUser(ox, oy)
			const rotate = degrees(frame.turn + angle)
			if (image && upright) {
				page.pushOperators(pushGraphicsState(), translate(origin.x, origin.y), rotateDegrees(frame.turn + angle), scale(width, height), concatTransformationMatrix(...upright))
				page.drawImage(image, { x: 0, y: 0, width: 1, height: 1, opacity })
				page.pushOperators(popGraphicsState())
			} else if (image) page.drawImage(image, { x: origin.x, y: origin.y, width, height, rotate, opacity })
			else page.drawText(text, { x: origin.x, y: origin.y, size, font, color: colorOf(mark.color ?? '#888888'), opacity, rotate })
		}
		if (mark.layer === 'under') moveNewContentFirst(page)
	}
	return { bytes: await finish(doc, bytes, options, encryption), map: identityMap(doc.getPageCount()), notes: [] }
}

/**
 * Moves what pdf-lib just drew on a page in front of the page's own content, so it is drawn under it.
 * pdf-lib wraps the original streams as `[q, …original, Q]` and appends its own stream last, each of its
 * drawings saving and restoring the graphics state, so the moved stream stands on its own.
 */
function moveNewContentFirst(page: PDFPage) {
	const contents = page.node.Contents()
	if (!(contents instanceof PDFArray) || contents.size() < 2) return
	const items = contents.asArray()
	page.node.set(PDFName.of('Contents'), page.doc.context.obj([items[items.length - 1], ...items.slice(0, -1)]))
}
