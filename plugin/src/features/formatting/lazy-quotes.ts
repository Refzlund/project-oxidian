import { RangeSetBuilder, StateEffect, type Extension } from '@codemirror/state'
import { Decoration, Direction, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { editorLivePreviewField } from 'obsidian'
import { calloutsIn, isLazyQuoteLine, quoteLineAbove } from './callouts'
import type { FormattingOptions } from './live-preview'

/** A quote line's start that Obsidian indents its wrapped lines by (its own `[>\s]*` + list mark). */
const linePrefix = /^([>\s]*)(?:(?:[*+-]|\d+[.)]) (?:\[.\] )?)?/
const listMark = /(?:[*+-]|\d+[.)]) (?:\[.\] )?$/

const redrawLazy = StateEffect.define<null>()

interface LazyLine {
	from: number
	/** The start of the quote line it continues. */
	start: number
	prefix: string
	/** Measured sizes are kept apart for plain quotes and callouts being edited (laid out differently). */
	key: string
	/** Its own leading spaces, which Markdown drops: drawn outside the indent (measured by text). */
	spaces: string
}

/**
 * Lines that continue a quote without a `>` (Markdown's lazy continuation) belong to it, but Obsidian
 * only indents lines by their own `> `, so their text starts at the quote's edge. They get the indent of
 * the quote line they continue, measured the way Obsidian measures it. In a callout, plain lines take the
 * callout's own padding (styles.css); only ones continuing a list item are measured.
 */
export function lazyQuoteIndent(options: FormattingOptions): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet = Decoration.none
			sizes = new Map<string, number>()
			spaceSizes = new Map<string, number>()
			lazy: LazyLine[] = []

			constructor(readonly view: EditorView) {
				this.build(true)
			}

			update(update: ViewUpdate) {
				const redraw = update.transactions.some((tr) => tr.effects.some((e) => e.is(redrawLazy)))
				if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet || redraw) {
					this.build(update.geometryChanged || update.docChanged)
				}
			}

			build(remeasure: boolean) {
				const { view } = this
				const { state } = view
				this.lazy = []
				const settings = options.wysiwyg()
				if (settings.enabled && state.field(editorLivePreviewField, false)) {
					for (const { from, to } of view.visibleRanges) {
						for (let pos = from; pos <= to; ) {
							const line = state.doc.lineAt(pos)
							pos = line.to + 1
							if (!isLazyQuoteLine(state, line)) continue
							const quoted = quoteLineAbove(state, line.number)!
							const prefix = linePrefix.exec(quoted.text)![0]
							const callout =
								settings.callouts &&
								calloutsIn(state, line.from, line.from).find((c) => c.firstLine <= line.number && line.number <= c.lastLine)
							if (callout ? quoted.number === callout.firstLine || !listMark.test(prefix) : !settings.quotes) continue
							const spaces = /^\s*/.exec(line.text)![0]
							this.lazy.push({ from: line.from, start: quoted.from, prefix, key: `${callout ? 'callout' : 'quote'}|${prefix}`, spaces })
						}
					}
				}
				this.decorate()
				if (this.lazy.length && (remeasure || this.lazy.some((l) => !this.sizes.has(l.key) || (l.spaces && !this.spaceSizes.has(l.spaces))))) {
					view.requestMeasure({ key: this, read: () => this.measure(), write: (changed) => changed && this.redraw() })
				}
			}

			decorate() {
				const builder = new RangeSetBuilder<Decoration>()
				for (const { from, key, spaces } of this.lazy) {
					const size = this.sizes.get(key)
					if (size === undefined) continue
					const style = `--oxidian-lazy-indent:${size}px;--oxidian-lazy-outdent:${-(this.spaceSizes.get(spaces) ?? 0)}px`
					builder.add(from, from, Decoration.line({ class: 'oxidian-lazy-quote', attributes: { style } }))
				}
				this.decorations = builder.finish()
			}

			/** How far the text after each quote line's start sits from the line's edge. */
			measure(): boolean {
				const { view } = this
				let changed = false
				const done = new Set<string>()
				// Leading spaces: the width they take on their own line (text-indent moves both ends alike).
				for (const { from, spaces } of this.lazy) {
					if (!spaces || done.has(`spaces|${spaces}`)) continue
					const a = view.coordsAtPos(from, 1)
					const b = view.coordsAtPos(from + spaces.length, -1)
					if (!a || !b || a.top !== b.top) continue
					done.add(`spaces|${spaces}`)
					const width = Math.round(Math.abs(b.left - a.left))
					if (this.spaceSizes.get(spaces) === width) continue
					this.spaceSizes.set(spaces, width)
					changed = true
				}
				// Where the quote line's text starts, and where the lazy line's text starts now: the indent is
				// corrected by the difference (taken from the lazy line itself, so whatever else lays the two
				// lines out differently is included).
				for (const { from, start, prefix, key, spaces } of this.lazy) {
					if (done.has(key)) continue
					const target = view.coordsAtPos(start + prefix.length, 1)
					const text = view.coordsAtPos(from + spaces.length, 1)
					const { node } = view.domAtPos(from + spaces.length)
					const lineEl = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line')
					if (!target || !text || !(lineEl instanceof HTMLElement) || !view.contentDOM.contains(lineEl)) continue
					const ltr = view.textDirectionAt(start) === Direction.LTR
					const old = this.sizes.get(key)
					let size: number
					if (old !== undefined && lineEl.classList.contains('oxidian-lazy-quote')) {
						const off = ltr ? target.left - text.left : text.right - target.right
						// Within a pixel is in place (zoomed, rounding could otherwise flip between two sizes).
						if (Math.abs(off) < 1) {
							done.add(key)
							continue
						}
						size = old + off
					} else {
						const box = lineEl.getBoundingClientRect()
						const style = getComputedStyle(lineEl)
						size = ltr ? target.left - (box.left + parseFloat(style.borderLeftWidth)) : box.right - parseFloat(style.borderRightWidth) - target.right
					}
					size = Math.round(size)
					if (!(size > 0) || size > lineEl.getBoundingClientRect().width / 2) continue
					done.add(key)
					if (old !== undefined && Math.abs(old - size) < 1) continue
					this.sizes.set(key, size)
					changed = true
				}
				return changed
			}

			redraw() {
				// Decorations are read on the next update; this measure pass can't start one itself.
				queueMicrotask(() => {
					if (this.view.dom.isConnected) this.view.dispatch({ effects: redrawLazy.of(null) })
				})
			}
		},
		{ decorations: (p) => p.decorations }
	)
}
