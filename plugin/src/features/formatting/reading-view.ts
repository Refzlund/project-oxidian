import { styleRenderedCells } from './cell-render'
import { findStyledSpans, styleAttributes, type StyledSpan, type TextStyle } from './extended'
import { isAnchorTag } from './mark-tags'

/** Where markers don't count: code, maths and embeds keep their text. */
const skipSelector = 'code, pre, .math, mjx-container, .internal-embed, .oxidian-styled-skip'
const blockSelector = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, .callout-title-inner, div'

/**
 * Draws `~={style}text=~` in rendered Markdown: the markers are removed and the text between them is
 * wrapped in a styled span, even when it holds other formatting (`~={red}**bold**=~`).
 */
export function renderStyledText(root: HTMLElement) {
	if (!root.textContent?.includes('~={')) return
	for (const block of blocksOf(root)) {
		// One stretch at a time: each changes the text nodes the next one is found in.
		for (let guard = 0; guard < 200; guard++) {
			const nodes = textNodesOf(block)
			const text = nodes.map((n) => n.data).join('')
			const spans = findStyledSpans(text)
			if (!spans.length) break
			// The innermost of the first: its markers are plain text, not split by other elements.
			const span = spans.reduce((inner, s) => (s.from >= inner.from && s.to <= inner.to ? s : inner))
			wrap(block.ownerDocument, block, nodes, span)
		}
	}
}

/** Each block whose own text could hold a stretch (not counting the text of blocks inside it). */
function blocksOf(root: HTMLElement): HTMLElement[] {
	const blocks = [root, ...root.querySelectorAll<HTMLElement>(blockSelector)]
	return blocks.filter((b) => !b.closest(skipSelector) && b.textContent?.includes('~={'))
}

function textNodesOf(block: HTMLElement): Text[] {
	const nodes: Text[] = []
	const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => {
			const parent = node.parentElement
			if (!parent || parent.closest(skipSelector)) return NodeFilter.FILTER_REJECT
			// Text of a nested block belongs to that block.
			const owner = parent.closest(blockSelector)
			return owner === block || !owner || !block.contains(owner) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
		}
	})
	for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
	return nodes
}

/**
 * The DOM point at `pos` of the joined text; `end`: prefer the end of a node over the next one's start.
 * A point at an element's edge is moved outside it (up to `block`), so a range ending there takes the
 * whole element rather than splitting it and leaving an empty copy behind.
 */
function pointAt(block: HTMLElement, nodes: Text[], pos: number, end: boolean): [Node, number] {
	let start = 0
	let point: [Node, number] | null = null
	for (const node of nodes) {
		const stop = start + node.data.length
		if (end ? pos <= stop : pos < stop) {
			point = [node, pos - start]
			break
		}
		start = stop
	}
	if (!point) {
		const last = nodes[nodes.length - 1]
		point = [last, last.data.length]
	}
	const [text, offset] = point as [Text, number]
	if (end ? offset !== text.data.length : offset !== 0) return point
	let node: Node = text
	while (node.parentNode && node.parentNode !== block) {
		const siblings = node.parentNode.childNodes
		if (siblings[end ? siblings.length - 1 : 0] !== node) break
		node = node.parentNode
	}
	if (node === text || !node.parentNode) return point
	const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node)
	return [node.parentNode, end ? index + 1 : index]
}

function wrap(doc: Document, block: HTMLElement, nodes: Text[], span: StyledSpan) {
	const at = (pos: number, end: boolean) => pointAt(block, nodes, pos, end)
	const range = doc.createRange()
	// The closing marker first, so the positions before it stay valid.
	range.setStart(...at(span.closeFrom, false))
	range.setEnd(...at(span.to, true))
	range.deleteContents()
	range.setStart(...at(span.openTo, false))
	range.setEnd(...at(span.closeFrom, true))
	const content = range.extractContents()
	const { cls, css } = styleAttributes(span.style)
	const el = doc.createElement('span')
	el.className = cls.join(' ')
	for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value)
	el.append(content)
	range.insertNode(el)
	range.setStart(...at(span.from, false))
	range.setEnd(...at(span.openTo, true))
	range.deleteContents()
}

/*
	──────────────────────────────
	   Marks in rendered Markdown
	──────────────────────────────
	`<o-1>…</o-1>` reaches the rendered page as an element (once `allowMarkTags` lets it through Obsidian's
	sanitiser), and gets its look from the note's formatting section.
*/

/** Whether an element is a mark (`<o-12>`); not a comment anchor, which has no number and no look. */
export const isMarkElement = (el: Element) => /^o-\d{1,6}$/.test(el.localName)

/** Whether an element is a comment anchor (`<oc-k3a9x2m1>`, see `mark-tags.ts`). */
export const isAnchorElement = (el: Element) => isAnchorTag(el.localName)

/** The marks rendered inside `root` (and `root` itself, if it is one). */
export function renderedMarks(root: Element): HTMLElement[] {
	const all = [root, ...root.querySelectorAll('*')]
	return all.filter((el): el is HTMLElement => isMarkElement(el))
}

/** Styles rendered marks by their number; a mark without a style is left plain (its earlier look removed). */
export function styleRenderedMarks(marks: readonly HTMLElement[], styleOf: (id: number) => TextStyle | undefined) {
	for (const el of marks) {
		const style = styleOf(Number(el.tagName.slice(2)))
		el.removeAttribute('style')
		if (!style) {
			el.removeAttribute('class')
			continue
		}
		const { cls, css } = styleAttributes(style)
		el.className = cls.join(' ')
		for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value)
	}
	// (After the marks' own looks: a number's `[Red]` colour goes over its mark's.)
	styleRenderedCells(marks, (id) => styleOf(id)?.cell)
}

/** What `allowMarkTags` needs of DOMPurify (Obsidian's instance, `window.DOMPurify`). */
export interface Purifier {
	addHook(entry: 'uponSanitizeElement', hook: (node: Node, data: { tagName: string; allowedTags: Record<string, boolean> }) => void): void
	removeHook?(entry: 'uponSanitizeElement', hook?: unknown): unknown
}

/**
 * Lets `<o-N>` marks and `<oc-…>` comment anchors through Obsidian's HTML sanitiser, which otherwise drops
 * tags it doesn't know (keeping their text). Returns the undo. Once undone the hook passes everything by,
 * even if another plugin's hook was added after it and it can't be removed.
 */
export function allowMarkTags(purifier: Purifier): () => void {
	let active = true
	const hook = (_node: Node, data: { tagName: string; allowedTags: Record<string, boolean> }) => {
		if (active && (/^o-\d{1,6}$/.test(data.tagName) || isAnchorTag(data.tagName))) data.allowedTags[data.tagName] = true
	}
	purifier.addHook('uponSanitizeElement', hook)
	return () => {
		active = false
		purifier.removeHook?.('uponSanitizeElement', hook)
	}
}
