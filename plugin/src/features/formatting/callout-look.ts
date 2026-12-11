export interface CalloutLook {
	/** `--callout-color`: a whole colour in Obsidian 1.15 (older themes may still set an `r, g, b` triple). */
	color: string
	/** `--callout-icon`: a Lucide icon id. */
	icon: string
}

let looks = new WeakMap<Document, Map<string, CalloutLook>>()

/**
 * A callout type's colour and icon, read from the theme's CSS the way Obsidian's rendered callouts get
 * them (`.callout[data-callout="note"]`), so custom types from snippets work too. Cached per window until
 * `forgetCalloutLooks` (the theme or a snippet changed).
 */
export function calloutLook(type: string, doc: Document): CalloutLook {
	let cache = looks.get(doc)
	if (!cache) looks.set(doc, (cache = new Map()))
	const cached = cache.get(type)
	if (cached) return cached
	// Inside a rendered note's markup, for themes that scope callouts to it.
	const host = doc.createElement('div')
	host.className = 'markdown-rendered markdown-preview-view'
	host.style.display = 'none'
	const probe = host.appendChild(doc.createElement('div'))
	probe.className = 'callout'
	probe.setAttribute('data-callout', type)
	doc.body.appendChild(host)
	const style = doc.defaultView!.getComputedStyle(probe)
	const color = style.getPropertyValue('--callout-color').trim()
	const look = {
		color: /^\d+\s*,\s*\d+\s*,\s*\d+$/.test(color) ? `rgb(${color})` : color,
		icon: style.getPropertyValue('--callout-icon').trim()
	}
	host.remove()
	cache.set(type, look)
	return look
}

export function forgetCalloutLooks() {
	looks = new WeakMap()
}

/** CSS variables (on the editor) that give callouts being edited the layout of the rendered ones. */
export type CalloutSpacing = Partial<
	Record<
		| '--oxidian-callout-outer-top'
		| '--oxidian-callout-outer-bottom'
		| '--oxidian-callout-top'
		| '--oxidian-callout-gap'
		| '--oxidian-callout-bottom'
		| '--oxidian-callout-inset'
		| '--oxidian-callout-inset-end'
		| '--oxidian-callout-header-width'
		| '--oxidian-callout-header-margin'
		| '--oxidian-callout-para-gap'
		| '--oxidian-callout-list-gap'
		| '--oxidian-callout-icon-size'
		| '--oxidian-callout-icon-x'
		| '--oxidian-callout-icon-y',
		string
	>
>

type Box = { top: number; bottom: number; left: number; right: number; height: number }

/**
 * How an edited callout's lines lay out text, measured on hidden copies of a title line and a text line
 * (see `calloutProbe`): where the text's glyphs start below the line's content top, how tall the
 * title line's content is, and how far the glyphs end above a text line's content bottom.
 */
export interface EditedLayout {
	titleText: number
	titleHeight: number
	text: number
	textBottom: number
	/** The icon's offset from the title's text, left and top (null without an icon). */
	icon: { x: number; y: number } | null
}

/** The first or last line box of text in `el` (glyph boxes, the same whatever the line height). */
export function textBox(el: Element, last = false): Box | null {
	const doc = el.ownerDocument
	const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */)
	let found: Node | null = null
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		if (!n.textContent?.trim()) continue
		found = n
		if (!last) break
	}
	if (!found) return null
	const range = doc.createRange()
	range.selectNodeContents(found)
	const rects = range.getClientRects()
	return (rects.length ? rects[last ? rects.length - 1 : 0] : range.getBoundingClientRect()) as Box
}

/**
 * Measures a callout Obsidian draws rendered in `contentDOM`, so one being edited can be laid out the
 * same: its text where the rendered text is, its box where the rendered box is, and the same space
 * around it, so nothing moves when it switches. The theme, snippets and Obsidian's own CSS all decide
 * those. The gap under the title and the space at the bottom come from a callout that has text. Paddings
 * can't be negative, so values below 0 count as 0. Null when no rendered callout is shown.
 */
export function measureRenderedCallout(contentDOM: HTMLElement, edited: EditedLayout): CalloutSpacing | null {
	const px = (n: number) => `${Math.max(0, Math.round(n * 10) / 10)}px`
	let spacing: CalloutSpacing | null = null
	for (const widget of contentDOM.querySelectorAll<HTMLElement>('.cm-callout')) {
		const callout = widget.querySelector<HTMLElement>('.callout')
		const title = callout?.querySelector<HTMLElement>(':scope > .callout-title')
		if (!callout || !title || callout.classList.contains('is-collapsed')) continue
		const box = callout.getBoundingClientRect()
		const head = title.getBoundingClientRect()
		const titleText = textBox(title)
		if (!box.height || !head.height || !titleText) continue
		const outer = widget.getBoundingClientRect()
		const top = titleText.top - box.top - edited.titleText
		spacing ??= {
			'--oxidian-callout-outer-top': px(box.top - outer.top),
			'--oxidian-callout-top': px(top),
			'--oxidian-callout-inset': px(head.left - box.left),
			'--oxidian-callout-inset-end': px(box.right - head.right),
			// The icon and gap before the title's text, so the title wraps where it does rendered.
			'--oxidian-callout-header-width': px(titleText.left - head.left),
			'--oxidian-callout-header-margin': '0px'
		}
		// The icon: the rendered one's size, and moved by however far it sits elsewhere next to the title.
		const icon = title.querySelector('.callout-icon svg')?.getBoundingClientRect()
		if (icon?.height && !spacing['--oxidian-callout-icon-size']) {
			spacing['--oxidian-callout-icon-size'] = px(icon.height)
			if (edited.icon) {
				const shift = (n: number) => `${Math.round(n * 10) / 10}px`
				spacing['--oxidian-callout-icon-x'] = shift(icon.left - titleText.left - edited.icon.x)
				spacing['--oxidian-callout-icon-y'] = shift(icon.top - titleText.top - edited.icon.y)
			}
		}
		const content = callout.querySelector(':scope > .callout-content')
		const first = content && textBox(content)
		const last = content && textBox(content, true)
		if (!first || !last) continue
		// Blocks are spaced by margins when rendered; edited, a paragraph break is a blank `>` line, and a
		// list follows its paragraph directly. Measured between the first such pair of blocks found.
		const blocks = [...content!.children]
		for (let i = 1; i < blocks.length; i++) {
			const [a, b] = [blocks[i - 1], blocks[i]]
			const above = textBox(a, true)
			const below = textBox(b)
			if (!above || !below || a.tagName !== 'P') continue
			const between = below.top - above.bottom - edited.textBottom - edited.text
			if (b.tagName === 'P') spacing['--oxidian-callout-para-gap'] ??= px(between)
			if (b.tagName === 'UL' || b.tagName === 'OL') spacing['--oxidian-callout-list-gap'] ??= px(between)
		}
		if (spacing['--oxidian-callout-gap']) continue
		spacing['--oxidian-callout-top'] = px(top)
		spacing['--oxidian-callout-outer-top'] = px(box.top - outer.top)
		spacing['--oxidian-callout-gap'] = px(first.top - box.top - Math.max(0, top) - edited.titleHeight - edited.text)
		spacing['--oxidian-callout-bottom'] = px(box.bottom - last.bottom - edited.textBottom)
		spacing['--oxidian-callout-outer-bottom'] = px(outer.bottom - box.bottom)
	}
	return spacing
}
/** The layout of the hidden title and text lines in `probe` (see `EditedLayout`). */
export function editedLayout(probe: HTMLElement): EditedLayout | null {
	const [titleLine, textLine] = probe.children
	if (!titleLine || !textLine) return null
	const contentOf = (line: Element) => {
		const r = line.getBoundingClientRect()
		const cs = line.ownerDocument.defaultView!.getComputedStyle(line)
		const n = (v: string) => parseFloat(v) || 0
		return {
			top: r.top + n(cs.borderTopWidth) + n(cs.paddingTop),
			bottom: r.bottom - n(cs.borderBottomWidth) - n(cs.paddingBottom)
		}
	}
	const title = contentOf(titleLine)
	const text = contentOf(textLine)
	const titleText = textBox(titleLine)
	const first = textBox(textLine)
	const last = textBox(textLine, true)
	if (!titleText || !first || !last || title.bottom <= title.top) return null
	const icon = titleLine.querySelector('.oxidian-callout-icon svg')?.getBoundingClientRect()
	return {
		titleText: titleText.top - title.top,
		titleHeight: title.bottom - title.top,
		text: first.top - text.top,
		textBottom: text.bottom - last.bottom,
		icon: icon && icon.height ? { x: icon.left - titleText.left, y: icon.top - titleText.top } : null
	}
}
