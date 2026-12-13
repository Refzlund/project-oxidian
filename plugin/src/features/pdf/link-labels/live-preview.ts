import { syntaxTree } from '@codemirror/language'
import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import { editorInfoField, editorLivePreviewField, Keymap, type App, type TFile } from 'obsidian'
import { notePath } from '../../../shared/editor'
import { linksToLabel, pdfLinkLabel } from './label'

/*
	──────────────────────────────
	  PDF link labels, Live Preview
	──────────────────────────────
	An unaliased `[[Paper.pdf#page=3]]` reads `Paper, p. 3` (`label.ts`) while the cursor is elsewhere: the link's
	text between its brackets is replaced by a widget that looks, opens and previews as Obsidian's own link. The
	brackets stay Obsidian's (it hides them), and with the cursor in the link its source shows as usual.

	→ GOTCHA: the widget takes its own clicks (`ignoreEvent`): Obsidian's link handling reads the text under the
	  pointer, which the widget has replaced.
*/

/** Syntax-tree node names the link's text must sit in: Obsidian's internal link (never code, maths, comments). */
const internalLinkNode = /hmd-internal-link/
const notLinkNode = /code|math|comment|frontmatter/i

/** The label shown in place of a link's text, opening and previewing the link as Obsidian's own does. */
class LabelWidget extends WidgetType {
	/**
	 * @param linktext - the link's target as written (`Paper.pdf#page=3`), opened from `sourcePath`
	 * @param hoverParent - the editor's view, which owns the link's hover preview
	 */
	constructor(
		private readonly app: App,
		private readonly label: string,
		private readonly linktext: string,
		private readonly sourcePath: string,
		private readonly hoverParent: unknown
	) {
		super()
	}

	eq(other: LabelWidget): boolean {
		return other.label === this.label && other.linktext === this.linktext && other.sourcePath === this.sourcePath
	}

	toDOM(): HTMLElement {
		const el = createSpan({ cls: 'cm-hmd-internal-link oxidian-pdf-link-label' })
		el.createSpan({ cls: 'cm-underline', text: this.label })
		const open = (event: MouseEvent, newLeaf: ReturnType<typeof Keymap.isModEvent>) => {
			event.preventDefault()
			void this.app.workspace.openLinkText(this.linktext, this.sourcePath, newLeaf)
		}
		el.addEventListener('mousedown', (event) => event.preventDefault())
		el.addEventListener('click', (event) => open(event, Keymap.isModEvent(event)))
		el.addEventListener('auxclick', (event) => {
			if (event.button === 1) open(event, 'tab')
		})
		el.addEventListener('mouseover', (event) =>
			this.app.workspace.trigger('hover-link', { event, source: 'editor', hoverParent: this.hoverParent, targetEl: el, linktext: this.linktext, sourcePath: this.sourcePath })
		)
		return el
	}

	ignoreEvent(): boolean {
		return true
	}
}

/** An annotation's page in a PDF's companion note, when one is already read (`register.ts`). */
type PageOfAnnotation = (pdf: TFile, id: string) => number | null

/**
 * The Live Preview extension labelling unaliased PDF links.
 * @param enabled - read on each change, so turning PDFs off stops it without a reload
 * @param pageOfId - what an unaliased `#id=` link reads, when its PDF's companion note is already read
 */
export function pdfLinkLabelExtension(app: App, enabled: () => boolean, pageOfId: PageOfAnnotation): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet
			#path: string

			constructor(view: EditorView) {
				this.#path = notePath(view.state)
				this.decorations = labels(app, view, enabled, pageOfId)
			}

			update(update: ViewUpdate) {
				// Obsidian can attach the note to the editor after its first draw; links resolve from the note.
				const path = notePath(update.state)
				const noteChanged = path !== this.#path
				this.#path = path
				const modeChanged = update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)
				// The parser works in the background: a link is only known not to be code once it gets there.
				const parsed = syntaxTree(update.startState) !== syntaxTree(update.state)
				if (update.docChanged || update.viewportChanged || update.selectionSet || modeChanged || parsed || noteChanged) this.decorations = labels(app, update.view, enabled, pageOfId)
			}
		},
		{ decorations: (value) => value.decorations }
	)
}

/** The labels for the unaliased PDF links in the visible part of the note, except the one being edited. */
function labels(app: App, view: EditorView, enabled: () => boolean, pageOfId: PageOfAnnotation): DecorationSet {
	const { state } = view
	if (!enabled() || !state.field(editorLivePreviewField, false)) return Decoration.none
	const sourcePath = notePath(state)
	const hoverParent = state.field(editorInfoField, false)
	const builder = new RangeSetBuilder<Decoration>()
	for (const { from, to } of view.visibleRanges) {
		for (const link of linksToLabel(state.doc.sliceString(from, to))) {
			const start = from + link.from
			const end = from + link.to
			// (`[[` and `]]` stay Obsidian's: it hides them, and shows the whole link while it's being edited.)
			const textFrom = start + 2
			const textTo = end - 2
			if (isBeingEdited(state, start, end) || !isLinkText(state, textFrom)) continue
			const file = app.metadataCache.getFirstLinkpathDest(link.linkpath, sourcePath)
			if (file?.extension.toLowerCase() !== 'pdf') continue
			const widget = new LabelWidget(app, pdfLinkLabel(file.name, link.subpath, (id) => pageOfId(file, id)), link.linkpath + link.subpath, sourcePath, hoverParent)
			builder.add(textFrom, textTo, Decoration.replace({ widget }))
		}
	}
	return builder.finish()
}

/** While the cursor or a selection touches a link, Obsidian shows its source; so does this. */
function isBeingEdited(state: EditorState, start: number, end: number): boolean {
	return state.selection.ranges.some((range) => range.from <= end && range.to >= start)
}

/** Whether the editor parsed the text at `pos` as an internal link's (so not code, maths or a comment). */
function isLinkText(state: EditorState, pos: number): boolean {
	let link = false
	for (let node: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent as typeof node) {
		if (notLinkNode.test(node.name)) return false
		if (internalLinkNode.test(node.name)) link = true
	}
	return link
}
