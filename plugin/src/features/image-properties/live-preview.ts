import { syntaxTree } from '@codemirror/language'
import { RangeSetBuilder, StateEffect, type EditorState, type Extension } from '@codemirror/state'
import {
	Decoration,
	ViewPlugin,
	WidgetType,
	type DecorationSet,
	type EditorView,
	type ViewUpdate
} from '@codemirror/view'
import { editorLivePreviewField, Keymap } from 'obsidian'
import type OxidianPlugin from '../../main'
import { notePath } from '../../shared/editor'
import { createPictureEl, type Picture, type PictureTracker } from './picture'
import { findLinks } from './links'

/** Dispatched to every editor when pictures may have changed (frontmatter or settings). */
export const refreshPictures = StateEffect.define<null>()

// Syntax-tree node names where link-looking text is not a real link.
const skipNodePattern = /code|math|comment|frontmatter|templater/i

class PictureWidget extends WidgetType {
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly picture: Picture,
		private readonly linktext: string,
		private readonly sourcePath: string
	) {
		super()
	}

	eq(other: PictureWidget) {
		return (
			other.picture.src === this.picture.src &&
			other.picture.style === this.picture.style &&
			other.linktext === this.linktext &&
			other.sourcePath === this.sourcePath
		)
	}

	toDOM() {
		const el = createPictureEl(this.picture)
		const open = (event: MouseEvent, newLeaf: ReturnType<typeof Keymap.isModEvent>) => {
			event.preventDefault()
			void this.plugin.app.workspace.openLinkText(this.linktext, this.sourcePath, newLeaf)
		}
		el.addEventListener('mousedown', (event) => event.preventDefault())
		el.addEventListener('click', (event) => open(event, Keymap.isModEvent(event)))
		el.addEventListener('auxclick', (event) => {
			if (event.button === 1) open(event, 'tab')
		})
		return el
	}

	ignoreEvent() {
		return true
	}
}

export function livePreviewExtension(plugin: OxidianPlugin, tracker: PictureTracker): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet
			#path: string

			constructor(view: EditorView) {
				this.#path = notePath(view.state)
				this.decorations = build(plugin, tracker, view)
			}

			update(update: ViewUpdate) {
				// Obsidian can attach the note to the editor after its first draw, without a change of its own.
				const path = notePath(update.state)
				const noteChanged = path !== this.#path
				this.#path = path
				const modeChanged =
					update.startState.field(editorLivePreviewField, false) !==
					update.state.field(editorLivePreviewField, false)
				// The parser works in the background; links in code blocks are only recognised once it gets there.
				const parsed = syntaxTree(update.startState) !== syntaxTree(update.state)
				const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPictures)))
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					modeChanged ||
					parsed ||
					refreshed ||
					noteChanged
				) {
					this.decorations = build(plugin, tracker, update.view)
				}
			}
		},
		{ decorations: (value) => value.decorations }
	)
}


function build(plugin: OxidianPlugin, tracker: PictureTracker, view: EditorView): DecorationSet {
	const settings = plugin.settings.data.imageProperties
	const { state } = view
	if (!settings.enabled || !settings.livePreview || !state.field(editorLivePreviewField, false)) {
		return Decoration.none
	}
	const sourcePath = notePath(state)

	const builder = new RangeSetBuilder<Decoration>()
	for (const { from, to } of view.visibleRanges) {
		for (const link of findLinks(state.doc.sliceString(from, to))) {
			const start = from + link.start
			const end = from + link.end
			if (isBeingEdited(state, start, end) || isInsideSkippedNode(state, start + 1)) continue

			const picture = tracker.resolve(link.linktext, sourcePath)
			if (!picture) continue

			builder.add(
				start,
				start,
				Decoration.widget({ widget: new PictureWidget(plugin, picture, link.linktext, sourcePath), side: -1 })
			)
		}
	}
	return builder.finish()
}

/** While the cursor is inside a link, Obsidian shows its raw text; the picture would get in the way. */
function isBeingEdited(state: EditorState, start: number, end: number) {
	return state.selection.ranges.some((range) => range.from <= end && range.to >= start)
}

function isInsideSkippedNode(state: EditorState, pos: number) {
	for (let node: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, 1); node; ) {
		if (skipNodePattern.test(node.name)) return true
		node = node.parent as typeof node
	}
	return false
}
