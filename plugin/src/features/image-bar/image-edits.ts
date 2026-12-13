/*
	──────────────────────────────
	   Changing an image's look and caption
	──────────────────────────────
	The image bar's edits, written as the formatting section's other edits are: a mark around the image and
	a rule in the section, in one transaction (so one undo takes back both), through `StyleWriter`.

	→ KEY: the edits are marked as Oxidian's own (`ownEdit`), so the section drops rules no mark uses any
	  more in the same transaction: restyling an image that shared its rule with another gives it a new
	  number and leaves the other's rule alone; restyling the last one replaces its rule.
*/
import type { EditorState, Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { TextStyle } from '../formatting/extended'
import { StyleWriter } from '../formatting/format-section'
import { ownEdit } from '../formatting/live-preview'
import { docLines, knownStyles } from '../formatting/section-state'
import { lineKinds, type LineKind } from '../formatting/marks'
import { imageAt, isTableRow, linePrefix, type ImageTarget, type NoteLines } from './image-find'
import { isPlainLook, withLook, type ImageLook, type ImageShape } from './image-look'
import { withStyleOption } from '../image-properties/parse'

const kindsCache = new WeakMap<Text, readonly LineKind[]>()

/** The note's lines for `image-find.ts`, with each line's kind worked out once per version of the text. */
export function noteLinesOf(state: EditorState): NoteLines {
	const source = docLines(state.doc)
	const known = knownStyles(state)
	let kinds = kindsCache.get(state.doc)
	if (!kinds) {
		kinds = lineKinds(source)
		kindsCache.set(state.doc, kinds)
	}
	return { source, styleOf: (id) => known.get(id), kinds }
}

/**
 * The image the bar works on at `pos`, or null (see `imageAt`).
 * @param clicked - where a clicked picture starts, so a `{{reference}}` there counts as one (see `image-find.ts`)
 */
export function imageTargetAt(state: EditorState, pos: number, clicked?: number): ImageTarget | null {
	return imageAt(noteLinesOf(state), state.doc.lineAt(pos).number, pos, clicked)
}

/**
 * Gives a referenced picture a shape by writing it into the reference's own options (`{{Picture|200|circle}}`),
 * where its shape already lives; `undefined` removes it, so the property's Picture Style shows.
 */
export function setReferenceShape(view: EditorView, target: ImageTarget, shape: ImageShape | undefined) {
	if (!target.reference) return
	const insert = withStyleOption(target.reference.raw, shape)
	if (insert === target.reference.raw) return
	view.dispatch({ changes: { from: target.from + 2, to: target.to - 2, insert }, annotations: ownEdit })
}

/** Whether a style says anything besides its image look (a colour someone gave the mark, say). */
function hasOtherStyles(style: TextStyle): boolean {
	return Object.entries(style).some(([key, value]) => key !== 'image' && value !== undefined)
}

/**
 * Gives an image a new look (`changes` applied to its current one). Its mark is added, renumbered, or
 * removed when the image is back to how Obsidian shows it. False when the editor can't hold a formatting
 * section (a table cell's note is fine; drawings and canvas cards aren't).
 */
export function setImageLook(view: EditorView, target: ImageTarget, changes: Partial<ImageLook>): boolean {
	const look = withLook(target.look, changes)
	const base = target.mark?.style ?? {}
	// (A mark that keeps other styles, a colour say, drops its `image` part once the look is plain.)
	const style: TextStyle = { ...base, image: isPlainLook(look) ? undefined : look }
	const { mark } = target

	if (isPlainLook(look) && !hasOtherStyles(base)) {
		if (!mark) return true
		view.dispatch({
			changes: [
				{ from: mark.from, to: mark.openTo },
				{ from: mark.closeFrom, to: mark.to }
			],
			annotations: ownEdit
		})
		return true
	}

	const writer = new StyleWriter(view)
	if (!writer.marks) return false
	const [open, close] = writer.markersFor(style)
	const changesSpec = mark
		? [
				{ from: mark.from, to: mark.openTo, insert: open },
				{ from: mark.closeFrom, to: mark.to, insert: close }
			]
		: [
				{ from: target.from, insert: open },
				{ from: target.to, insert: close }
			]
	view.dispatch({ changes: changesSpec, effects: writer.effects(), annotations: ownEdit })
	writer.finish()
	return true
}

/** The text a new caption starts with, selected so typing replaces it. */
export const captionPlaceholder = 'Caption'

/**
 * Selects the image's caption text to edit, adding a caption line under the image first when it has none.
 * False when it can't: the editor can't hold a formatting section, or the image is in a table row.
 */
export function editCaption(view: EditorView, target: ImageTarget): boolean {
	if (target.caption) {
		view.dispatch({ selection: { anchor: target.caption.openTo, head: target.caption.closeFrom }, scrollIntoView: true })
		view.focus()
		return true
	}
	const line = view.state.doc.line(target.line)
	if (isTableRow(line.text)) return false
	const writer = new StyleWriter(view)
	if (!writer.marks) return false
	const [open, close] = writer.markersFor({ caption: true })
	// In the image's quote or list item: its quote marks, and spaces for a list's marker.
	const prefix = linePrefix(line.text)
	const at = line.to
	const start = at + 1 + prefix.length + open.length
	view.dispatch({
		changes: { from: at, insert: `\n${prefix}${open}${captionPlaceholder}${close}` },
		selection: { anchor: start, head: start + captionPlaceholder.length },
		effects: writer.effects(),
		annotations: ownEdit,
		scrollIntoView: true
	})
	writer.finish()
	view.focus()
	return true
}

/** Removes the image's caption line (text and all; undo brings it back). */
export function removeCaption(view: EditorView, target: ImageTarget) {
	if (!target.caption) return
	const { doc } = view.state
	const captionLine = doc.lineAt(target.caption.from)
	view.dispatch({ changes: { from: doc.line(target.line).to, to: captionLine.to }, annotations: ownEdit })
}

/**
 * Enter in a caption leaves it: a new line after the caption's line (in the same quote or list item), with
 * the cursor there. A caption is one line, and splitting it would leave its closing tag on the next line,
 * which breaks the mark. False when the cursor isn't in a caption, so Enter does what it always does.
 */
export function leaveCaption(view: EditorView): boolean {
	const { state } = view
	const range = state.selection.main
	if (state.selection.ranges.length > 1) return false
	const line = state.doc.lineAt(range.head)
	if (state.doc.lineAt(range.anchor).number !== line.number) return false
	const image = imageTargetAt(state, range.head)
	const caption = image?.caption
	if (!caption || caption.from < line.from || caption.to > line.to) return false
	if (range.from < caption.openTo || range.to > caption.closeFrom) return false
	const insert = `\n${linePrefix(line.text)}`
	view.dispatch({
		changes: { from: line.to, insert },
		selection: { anchor: line.to + insert.length },
		userEvent: 'input',
		scrollIntoView: true
	})
	return true
}
