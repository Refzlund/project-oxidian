/*
	──────────────────────────────
	    A document's object graph
	──────────────────────────────
	What the page tools need to keep a document whole while pages move between files: which objects
	are still used, where a destination points, the outline as a tree, and an annotation's appearance
	drawn into its page.

	→ KEY: pdf-lib writes EVERY object in its context, used or not. A page removed with `removePage`
	  stays in the file, content and all, so "delete page 4" would leave page 4 readable. Every tool that
	  removes or leaves out pages ends with `cutPagesOutsideTree` and then `dropUnreferenced` (organise
	  through `finish`, merge and split in `mergePdfs`, redaction in `rewriteFromScratch`).
	→ KEY: a page's `/Resources` may be shared with other pages (jsPDF and others do this), so it can name
	  pictures and fonts only ANOTHER page draws. Anything copied with the page, or kept after its
	  neighbour is deleted, would carry them along: `pruneResources` gives each page (and each form,
	  pattern and Type 3 font it draws) resources holding only what its content uses.
	→ KEY: page objects are also reachable from places other than the page tree: the structure tree's
	  `/Pg`, `/SeparationInfo`, threads, actions. `pruneStructTree` and `cutPagesOutsideTree` make sure a
	  deleted page is really unreachable before `dropUnreferenced` runs.
	→ GOTCHA: pdf-lib's `lookupMaybe(key, PDFDict)` THROWS when the value is another type. Use it only for
	  keys whose value can only be that type; `/SMask` in a graphics state is a dictionary OR the name
	  `/None` (Illustrator, InDesign and Chrome's print write `/None`), so it is read with `lookup`.
	→ NOTE: a destination is kept as the page's INDEX plus the rest of its array (`/XYZ left top zoom`,
	  `/Fit`…), so it can be pointed at whichever page object that page becomes in another file.
*/

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib'
import { pageContentBytes, parseContent, safeDecode, transformBox, usedNames, type Matrix } from './content'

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
	   Resources content really uses
	──────────────────────────────
*/

/** Content reached through a page's resources, with the resources it draws with (its own or its parent's). */
export interface ReachedContent {
	/** "form Fm1 in Page 2"… */
	where: string
	kind: 'form' | 'pattern' | 'type3' | 'softMask'
	resources: PDFDict | undefined
	contents: Uint8Array
}

/** One resource dictionary, the names the content drawn with it uses, and the dictionary holding it. */
export interface ResourceUse {
	/** Where it is, for messages: "page 2", "form Fm1 on page 2"… */
	where: string
	/** The dictionary whose `/Resources` this is (page, form, tiling pattern, Type 3 font, soft mask). */
	owner: PDFDict | undefined
	resources: PDFDict | undefined
	/** Names used, by resource group. */
	used: Map<string, Set<string>>
}

/** Resource groups whose entries are things drawn (as opposed to settings). */
export const drawnGroups = ['XObject', 'Font', 'Pattern', 'Shading'] as const

/** Resource groups `pruneResources` keeps entries of (only the ones used). */
const prunedGroups = ['XObject', 'Font', 'Pattern', 'Shading', 'ExtGState', 'ColorSpace', 'Properties']

/** Adds every name of `from` to `into`. */
function mergeUsed(into: Map<string, Set<string>>, from: Map<string, Set<string>>) {
	for (const [group, names] of from) {
		const target = into.get(group) ?? new Set<string>()
		for (const name of names) target.add(name)
		into.set(group, target)
	}
}

/**
 * Every resource dictionary content reaches, with the names it uses: the given one, and those of the
 * forms, tiling patterns, Type 3 fonts and soft masks it draws. Content that has no resources of its own
 * (an old form) uses its parent's, so its names are added to the parent's.
 *
 * @returns the uses; each content reached (not the given one), with the resources it draws with; and
 *   what couldn't be read (a stream that doesn't decode)
 */
export function resourceUses(
	doc: PDFDocument,
	owner: PDFDict | undefined,
	resources: PDFDict | undefined,
	contents: Uint8Array | undefined,
	where: string
): { uses: ResourceUse[]; reached: ReachedContent[]; problems: string[] } {
	const uses: ResourceUse[] = []
	const reached: ReachedContent[] = []
	const problems: string[] = []
	// Content with resources of its own is read once. Content without is read once per resources it is
	// drawn with: a form the page AND another form draw needs its names in both.
	const seenWithOwn = new Set<PDFObject>()
	const seenIn = new Map<PDFObject, Set<ResourceUse>>()
	const visit = (owner: PDFDict | undefined, resources: PDFDict | undefined, contents: Uint8Array | undefined, where: string, into?: ResourceUse) => {
		if (!contents) {
			problems.push(`${where}: its content can't be decoded`)
			return
		}
		const used = usedNames(parseContent(contents))
		const use = into ?? { where, owner, resources, used: new Map() }
		mergeUsed(use.used, used)
		if (!into) uses.push(use)
		const lookup = (group: string, name: string) => doc.context.lookup(resources?.lookupMaybe(PDFName.of(group), PDFDict)?.get(PDFName.of(name)))
		/** Follows content drawn through a resource: with its own resources, or its parent's. */
		const follow = (target: PDFObject | undefined, dict: PDFDict, content: Uint8Array | undefined, label: string, kind: ReachedContent['kind']) => {
			if (!target) return
			const own = dict.lookupMaybe(PDFName.of('Resources'), PDFDict)
			if (own) {
				if (seenWithOwn.has(target)) return
				seenWithOwn.add(target)
			} else {
				const parents = seenIn.get(target) ?? new Set<ResourceUse>()
				if (parents.has(use)) return
				seenIn.set(target, parents.add(use))
			}
			if (content) reached.push({ where: `${label} in ${where}`, kind, resources: own ?? resources, contents: content })
			if (own) visit(dict, own, content, `${label} in ${where}`)
			else visit(undefined, resources, content, label, use)
		}
		for (const name of used.get('XObject') ?? []) {
			const xobject = lookup('XObject', name)
			if (xobject instanceof PDFStream && xobject.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Form') follow(xobject, xobject.dict, safeDecode(xobject), `form ${name}`, 'form')
		}
		for (const name of used.get('Pattern') ?? []) {
			const pattern = lookup('Pattern', name)
			if (pattern instanceof PDFStream) follow(pattern, pattern.dict, safeDecode(pattern), `pattern ${name}`, 'pattern')
		}
		for (const name of used.get('Font') ?? []) {
			const font = lookup('Font', name)
			if (!(font instanceof PDFDict) || font.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Type3') continue
			// A Type 3 font's glyphs are content: all of them, joined.
			const procs = font.lookupMaybe(PDFName.of('CharProcs'), PDFDict)
			const parts = (procs?.entries() ?? []).map(([, proc]) => safeDecode(doc.context.lookup(proc) as PDFObject))
			const joined = parts.some((p) => !p) ? undefined : new TextEncoder().encode(parts.map((p) => new TextDecoder('latin1').decode(p)).join('\n'))
			follow(font, font, joined, `Type 3 font ${name}`, 'type3')
		}
		for (const name of used.get('ExtGState') ?? []) {
			// A soft mask is a form drawn into the mask: content too. `/SMask` may also be the name `/None`.
			const state = lookup('ExtGState', name)
			const mask = state instanceof PDFDict ? state.lookup(PDFName.of('SMask')) : undefined
			const group = mask instanceof PDFDict ? mask.lookup(PDFName.of('G')) : undefined
			if (group instanceof PDFStream) follow(group, group.dict, safeDecode(group), `soft mask of ${name}`, 'softMask')
		}
	}
	visit(owner, resources, contents, where)
	return { uses, reached, problems }
}

/**
 * Gives a page, and every form, pattern, Type 3 font and soft mask it draws, fresh resources holding only
 * the names their content uses. Shared resource dictionaries are never changed, only replaced.
 *
 * @returns what couldn't be read (left as it was)
 */
export function pruneResources(doc: PDFDocument, page: PDFPage, where = 'the page'): string[] {
	const resources = page.node.Resources()
	const { uses, problems } = resourceUses(doc, page.node, resources, pageContentBytes(page), where)
	if (problems.length) return problems
	for (const use of uses) {
		if (!use.owner) continue
		const fresh = doc.context.obj({}) as PDFDict
		const procSet = use.resources?.get(PDFName.of('ProcSet'))
		if (procSet) fresh.set(PDFName.of('ProcSet'), procSet)
		for (const group of prunedGroups) {
			const names = use.used.get(group)
			const source = use.resources?.lookupMaybe(PDFName.of(group), PDFDict)
			if (!names?.size || !source) continue
			const kept = doc.context.obj({}) as PDFDict
			for (const name of names) {
				const value = source.get(PDFName.of(name))
				if (value) kept.set(PDFName.of(name), value)
			}
			fresh.set(PDFName.of(group), kept)
		}
		use.owner.set(PDFName.of('Resources'), fresh)
	}
	return []
}

/** Attributes a page may inherit from the page-tree nodes above it (ISO 32000-2 §7.7.3.4). */
const inheritable = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((key) => PDFName.of(key))

/** Copies a page's inherited attributes onto the page itself, so it stands alone outside its tree. */
export function materializeInherited(page: PDFPage) {
	for (const key of inheritable) {
		const value = page.node.getInheritableAttribute(key)
		if (value && !page.node.get(key)) page.node.set(key, value)
	}
}

/*
	──────────────────────────────
	   Pages that must stay gone
	──────────────────────────────
*/

/** Whether an object is a page dictionary (`/Type /Page`). */
const isPageDict = (object: PDFObject | undefined): object is PDFDict => object instanceof PDFDict && object.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText() === 'Page'

/**
 * Makes pages that aren't in the page tree unreachable, wherever they are referred to (an action, a
 * thread, `/SeparationInfo`, a structure element): a destination or GoTo action leading to one is
 * removed (an `/OpenAction` to a deleted page goes, rather than pointing at `null`), and any other
 * reference becomes `null`. Then such a page, its content and its pictures are reachable from nowhere
 * and `dropUnreferenced` removes them.
 */
export function cutPagesOutsideTree(doc: PDFDocument) {
	const inTree = new Set(doc.getPages().map((page) => page.ref.tag))
	const loose = new Set(doc.context.enumerateIndirectObjects().filter(([ref, object]) => isPageDict(object) && !inTree.has(ref.tag)).map(([ref]) => ref.tag))
	if (!loose.size) return
	const isLoose = (value: PDFObject | undefined) => value instanceof PDFRef && loose.has(value.tag)
	const resolved = (value: PDFObject | undefined) => (value instanceof PDFRef ? doc.context.lookup(value) : value)
	const deadDestination = (value: PDFObject | undefined) => {
		const dest = resolved(value)
		return dest instanceof PDFArray && isLoose(dest.get(0))
	}
	const deadAction = (value: PDFObject | undefined) => {
		const action = resolved(value)
		return action instanceof PDFDict && action.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText() === 'GoTo' && deadDestination(action.get(PDFName.of('D')))
	}

	// Found first, changed after: nulling a destination's page first would hide that it was dead.
	const deadEntries: [PDFDict, PDFName][] = []
	const looseInDicts: [PDFDict, PDFName][] = []
	const looseInArrays: [PDFArray, number][] = []
	const find = (value: PDFObject | undefined) => {
		if (value instanceof PDFDict) {
			for (const [key, v] of value.entries()) {
				if (isLoose(v)) looseInDicts.push([value, key])
				else if (deadDestination(v) || deadAction(v)) deadEntries.push([value, key])
				else find(v)
			}
		} else if (value instanceof PDFArray) {
			for (let i = 0; i < value.size(); i++) {
				const v = value.get(i)
				if (isLoose(v)) looseInArrays.push([value, i])
				else find(v)
			}
		} else if (value instanceof PDFStream) find(value.dict)
	}
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) if (!loose.has(ref.tag)) find(object)
	for (const [dict, key] of deadEntries) dict.delete(key)
	for (const [dict, key] of looseInDicts) dict.set(key, PDFNull)
	for (const [array, index] of looseInArrays) array.set(index, PDFNull)
}

/**
 * Removes from the structure tree (tagged PDF) everything that belongs to pages no longer in the
 * document: marked-content and object references on them, elements left with nothing, and their
 * entries in the parent tree and the ID tree. Without this, `/Pg` keeps a deleted page in the file.
 */
export function pruneStructTree(doc: PDFDocument) {
	const root = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict)
	if (!root) return
	const inTree = new Set(doc.getPages().map((page) => page.ref.tag))
	const gone = (ref: PDFObject | undefined) => ref instanceof PDFRef && !inTree.has(ref.tag)
	const removed = new Set<PDFDict>()

	/** Prunes an element's kids; returns whether anything of it is left. */
	const prune = (element: PDFDict, page: PDFObject | undefined, depth: number): boolean => {
		if (depth > 256) return true
		const ownPage = element.get(PDFName.of('Pg')) ?? page
		const kids = element.lookup(PDFName.of('K'))
		const items = kids instanceof PDFArray ? kids.asArray() : kids === undefined ? [] : [element.get(PDFName.of('K'))!]
		const kept: PDFObject[] = []
		for (const item of items) {
			const kid = doc.context.lookup(item)
			if (kid instanceof PDFNumber) {
				if (!gone(ownPage)) kept.push(item)
				continue
			}
			if (!(kid instanceof PDFDict)) continue
			const type = kid.lookupMaybe(PDFName.of('Type'), PDFName)?.decodeText()
			if (type === 'MCR' || type === 'OBJR') {
				if (!gone(kid.get(PDFName.of('Pg')) ?? ownPage)) kept.push(item)
				continue
			}
			if (prune(kid, ownPage, depth + 1)) kept.push(item)
			else removed.add(kid)
		}
		const pageGone = gone(element.get(PDFName.of('Pg')))
		if (pageGone) element.delete(PDFName.of('Pg'))
		if (kids !== undefined) element.set(PDFName.of('K'), doc.context.obj(kept))
		// An element without kids is kept only while its own page is.
		return kept.length > 0 || (kids === undefined && !pageGone)
	}
	prune(root, undefined, 0)

	// The parent tree: entries of deleted pages go, and removed elements become null where kept.
	const used = new Set<number>()
	for (const page of doc.getPages()) {
		const key = page.node.lookupMaybe(PDFName.of('StructParents'), PDFNumber)?.asNumber()
		if (key !== undefined) used.add(key)
		for (const item of page.node.Annots()?.asArray() ?? []) {
			const annotKey = doc.context.lookupMaybe(item, PDFDict)?.lookupMaybe(PDFName.of('StructParent'), PDFNumber)?.asNumber()
			if (annotKey !== undefined) used.add(annotKey)
		}
	}
	const pruneNumberTree = (node: PDFDict | undefined, depth: number) => {
		if (!node || depth > 32) return
		const nums = node.lookupMaybe(PDFName.of('Nums'), PDFArray)
		if (nums) {
			for (let i = nums.size() - 2; i >= 0; i -= 2) {
				const key = nums.lookupMaybe(i, PDFNumber)?.asNumber()
				if (key === undefined || !used.has(key)) (nums.remove(i + 1), nums.remove(i))
				else {
					const value = doc.context.lookup(nums.get(i + 1))
					if (value instanceof PDFArray) for (let k = 0; k < value.size(); k++) if (removed.has(doc.context.lookup(value.get(k)) as PDFDict)) value.set(k, PDFNull)
				}
			}
		}
		for (const kid of node.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? []) pruneNumberTree(doc.context.lookupMaybe(kid, PDFDict), depth + 1)
	}
	pruneNumberTree(root.lookupMaybe(PDFName.of('ParentTree'), PDFDict), 0)

	// The ID tree: names of removed elements go.
	const pruneNameTree = (node: PDFDict | undefined, depth: number) => {
		if (!node || depth > 32) return
		const names = node.lookupMaybe(PDFName.of('Names'), PDFArray)
		if (names) for (let i = names.size() - 2; i >= 0; i -= 2) if (removed.has(doc.context.lookup(names.get(i + 1)) as PDFDict)) (names.remove(i + 1), names.remove(i))
		for (const kid of node.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? []) pruneNameTree(doc.context.lookupMaybe(kid, PDFDict), depth + 1)
	}
	pruneNameTree(root.lookupMaybe(PDFName.of('IDTree'), PDFDict), 0)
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
	wrapPageContent(page)
	const stream = doc.context.register(doc.context.flateStream(`q ${fit.map((n) => +n.toFixed(6)).join(' ')} cm /${name} Do Q`))
	page.node.addContentStream(stream)
	return true
}

/** Pages whose content is already wrapped in `q … Q` by this module. */
const wrapped = new WeakSet<PDFDict>()

/**
 * Wraps a page's content in `q … Q` (once), so what is drawn after it starts from the default graphics
 * state: a page's content may end with a transform or a colour still set.
 */
export function wrapPageContent(page: PDFPage) {
	if (wrapped.has(page.node)) return
	page.node.wrapContentStreams(page.doc.context.getPushGraphicsStateContentStream(), page.doc.context.getPopGraphicsStateContentStream())
	wrapped.add(page.node)
}

