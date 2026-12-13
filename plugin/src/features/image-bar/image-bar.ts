/*
	──────────────────────────────
	   The image bar
	──────────────────────────────
	A third formatting bar, beside the formatting bar and the table bar (`formatting/format-bar.ts`), shown in
	Live Preview while an image is chosen: the cursor is on its line (or its caption's), or it was clicked.
	Its options write the image's look into the formatting section (`image-edits.ts`).

	Also draws images' looks in Live Preview: the line an image or its caption is on gets the image's
	alignment, so both sit left, centred or right together (`styles.css`, "Image looks").

	→ KEY: it reuses the formatting bar's classes (`oxidian-format-bar`, `oxidian-format-items`, …), so it
	  looks and opens like the others, one row above the formatting button, where the table bar goes. The
	  two never show at once: the table bar is for a table cell's own editor, this one for the note's.
*/
import { Prec, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { editorInfoField, editorLivePreviewField, Menu, Notice, setIcon, type App } from 'obsidian'
import type { FormattingOptions } from '../formatting/live-preview'
import { refreshFormatting } from '../formatting/live-preview'
import { tableCellOf } from '../formatting/table-options'
import { CropModal } from './crop-modal'
import { imageSource, pictureClass } from '../image-properties/picture'
import { referenceClass } from '../variables/render'
import { editCaption, imageTargetAt, leaveCaption, noteLinesOf, removeCaption, setImageLook, setReferenceShape } from './image-edits'
import { imagesOn, type ImageTarget } from './image-find'
import { alignLabels, imageAligns, imageAttributes, imageShapes, shapeLabels, type ImageAlign, type ImageLook, type ImageShape } from './image-look'

/*
	──────────────────────────────
	   Which image is chosen
	──────────────────────────────
*/

/** Chooses the image whose source starts at this position (a click on it), or nothing. */
export const chooseImage = StateEffect.define<number | null>()

/**
 * The image last clicked, by where its source starts; kept through edits, and forgotten when the cursor
 * is moved (by a click, the keyboard) or typed at. (`chosenImage` checks there is still an image there.)
 */
export const clickedImage = StateField.define<number | null>({
	create: () => null,
	update(pos, tr) {
		for (const effect of tr.effects) if (effect.is(chooseImage)) return effect.value
		if (pos === null) return null
		if (tr.isUserEvent('select') || tr.isUserEvent('input')) return null
		return tr.docChanged ? tr.changes.mapPos(pos, 1) : pos
	}
})

/** The image the bar works on: the clicked one, else the one at the cursor. */
export function chosenImage(state: EditorState): ImageTarget | null {
	const clicked = state.field(clickedImage, false)
	if (clicked !== null && clicked !== undefined && clicked <= state.doc.length) {
		const image = imageTargetAt(state, clicked, clicked)
		if (image && (image.mark?.from === clicked || image.from === clicked)) return image
	}
	return imageTargetAt(state, state.selection.main.head)
}

/*
	──────────────────────────────
	   Looks in Live Preview
	──────────────────────────────
	The mark around an image already carries its classes (the formatting code styles every mark). The line
	gets them too, because Obsidian draws an image embed as its own widget, and alignment is the line's.
*/

/** The line decorations for the lines from `from` to `to`: images' looks, and their captions' alignment. */
export function lineLooks(state: EditorState, from: number, to: number): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>()
	const note = noteLinesOf(state)
	const first = state.doc.lineAt(from).number
	const last = state.doc.lineAt(to).number
	let captionLine = -1
	let captionAlign: ImageAlign | undefined
	for (let n = first; n <= last; n++) {
		const line = state.doc.line(n)
		if (n === captionLine) {
			const cls = ['oxidian-caption-line', captionAlign && `oxidian-image-line--${captionAlign}`].filter(Boolean).join(' ')
			builder.add(line.from, line.from, Decoration.line({ class: cls }))
			continue
		}
		if (!line.text.includes('![') && !line.text.includes('{{')) continue
		const images = imagesOn(note, n)
		// Only a line with one image takes its look as a whole (several images: each mark styles its own).
		if (images.length !== 1) continue
		const [image] = images
		const look: ImageLook | undefined = image.mark?.style.image
		if (image.caption) {
			captionLine = n + 1
			captionAlign = look?.align
		}
		if (!look) continue
		const { cls, css } = imageAttributes({ image: look })
		const style = Object.entries(css)
			.map(([k, v]) => `${k}: ${v}`)
			.join('; ')
		builder.add(
			line.from,
			line.from,
			Decoration.line({
				class: [...cls.map((c) => c.replace('oxidian-image', 'oxidian-image-line'))].join(' '),
				attributes: style ? { style } : undefined
			})
		)
	}
	return builder.finish()
}

/** Only in Live Preview, and only with Oxidian's text styles on (the same switch as the marks' looks). */
function imageLooks(options: FormattingOptions): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet
			constructor(view: EditorView) {
				this.decorations = this.build(view)
			}
			update(update: ViewUpdate) {
				const modeChanged = update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)
				const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshFormatting)))
				if (update.docChanged || update.viewportChanged || modeChanged || refreshed) this.decorations = this.build(update.view)
			}
			build(view: EditorView): DecorationSet {
				const styles = options.textStyles()
				if (!styles.enabled || !styles.livePreview || !view.state.field(editorLivePreviewField, false)) return Decoration.none
				// (A caption's line is styled from the image's line just above the visible range too.)
				const from = view.viewport.from > 0 ? view.state.doc.lineAt(view.viewport.from).from - 1 : 0
				return lineLooks(view.state, Math.max(0, from), view.viewport.to)
			}
		},
		{ decorations: (plugin) => plugin.decorations }
	)
}

/*
	──────────────────────────────
	   The bar
	──────────────────────────────
*/

/** Whether the bar is open; shared by every note, like the formatting bar's. Open at first, to be found. */
let open = true
const bars = new Set<ImageBar>()

interface BarButton {
	id: string
	label: string
	icon: string
	active: (image: ImageTarget) => boolean
	run: (bar: ImageBar, image: ImageTarget, button: HTMLElement) => void
	/** Right-click or long-press. */
	clear?: (bar: ImageBar, image: ImageTarget) => void
	/** Whether it's offered for this image (all are, unless this says not). */
	offered?: (image: ImageTarget) => boolean
}

const alignButton = (align: ImageAlign): BarButton => ({
	id: `align-${align}`,
	label: `${alignLabels[align]}`,
	icon: align === 'centre' ? 'align-center' : `align-${align}`,
	active: (image) => image.look.align === align,
	run: (bar, image) => bar.change(image, { align: image.look.align === align ? undefined : align }),
	clear: (bar, image) => bar.change(image, { align: undefined })
})

const shapeIcons: Record<string, string> = { square: 'square', rounded: 'squircle', circle: 'circle' }

const buttons: BarButton[][] = [
	imageAligns.map(alignButton),
	[
		{
			id: 'caption',
			label: 'Caption',
			icon: 'captions',
			active: (image) => !!image.caption,
			run: (bar, image) => editCaption(bar.view, image) || bar.cannot(),
			clear: (bar, image) => removeCaption(bar.view, image)
		},
		{
			id: 'shadow',
			label: 'Shadow',
			icon: 'copy',
			// On unless turned off: the theme's own shadow and background (or Oxidian's, from a `shadow` rule).
			active: (image) => image.look.shadow !== false,
			// A referenced picture has no shadow or background from the theme to take away.
			offered: (image) => !image.reference,
			run: (bar, image) => bar.change(image, { shadow: image.look.shadow === false ? undefined : false }),
			clear: (bar, image) => bar.change(image, { shadow: undefined })
		},
		{
			id: 'shape',
			label: 'Shape',
			icon: 'squircle',
			active: (image) => !!shapeOf(image),
			run: (bar, image, button) => bar.shapeMenu(image, button),
			clear: (bar, image) => bar.setShape(image, undefined)
		},
		{
			id: 'crop',
			label: 'Crop',
			icon: 'crop',
			active: (image) => !!image.look.crop,
			run: (bar, image) => bar.crop(image),
			clear: (bar, image) => bar.change(image, { crop: undefined })
		}
	]
]

/** The image's shape: a referenced picture's from its own options, an image's from its look. */
const shapeOf = (image: ImageTarget): ImageShape | undefined => (image.reference ? image.reference.shape : image.look.shape)

/** Each editor's bar, so a click on a picture can ask whether the bar is there to show. */
const barOf = new WeakMap<EditorView, ImageBar>()

class ImageBar {
	readonly dom: HTMLElement
	readonly buttons = new Map<BarButton, HTMLElement>()
	image: ImageTarget | null = null

	constructor(
		readonly view: EditorView,
		readonly options: FormattingOptions
	) {
		const doc = view.dom.ownerDocument
		this.dom = doc.createElement('div')
		this.dom.className = 'oxidian-format-bar oxidian-image-bar is-hidden'
		const list = this.dom.createDiv({ cls: 'oxidian-format-items' })
		buttons.forEach((group, index) => {
			if (index > 0) list.createDiv({ cls: 'oxidian-format-separator' })
			for (const option of group) {
				const button = list.createEl('button', {
					cls: ['oxidian-format-item', 'clickable-icon'],
					attr: { 'aria-label': option.label, 'data-tooltip-position': 'top', 'data-image-option': option.id }
				})
				setIcon(button, option.icon)
				this.press(
					button,
					() => this.image && option.run(this, this.image, button),
					option.clear && (() => this.image && option.clear!(this, this.image))
				)
				this.buttons.set(option, button)
			}
		})
		const toggle = this.dom.createEl('button', { cls: ['oxidian-format-toggle', 'clickable-icon'], attr: { 'aria-label': 'Image', 'data-tooltip-position': 'top' } })
		setIcon(toggle, 'image')
		this.press(toggle, () => setOpen(!open))
		view.dom.addEventListener('focusin', this.onFocusMoved)
		view.dom.addEventListener('focusout', this.onFocusMoved)
		view.dom.appendChild(this.dom)
		bars.add(this)
		barOf.set(view, this)
		this.refresh()
	}

	get app(): App | undefined {
		return (this.view.state.field(editorInfoField, false) as { app?: App } | null)?.app
	}

	/** Writes a new look, or says why it can't. */
	change(image: ImageTarget, changes: Partial<ImageLook>) {
		if (!setImageLook(this.view, image, changes)) this.cannot()
	}

	cannot() {
		new Notice('Images can only be styled in a note.')
	}

	/** A referenced picture's shape is written into the reference; an image's into its look. */
	setShape(image: ImageTarget, shape: ImageShape | undefined) {
		if (image.reference) setReferenceShape(this.view, image, shape)
		else this.change(image, { shape })
	}

	shapeMenu(image: ImageTarget, button: HTMLElement) {
		const menu = new Menu()
		const current = shapeOf(image)
		menu.addItem((item) =>
			item
				// (A referenced picture without a shape of its own shows the property's Picture Style.)
				.setTitle(image.reference ? 'Picture Style' : 'Theme default')
				.setChecked(!current)
				.onClick(() => this.setShape(image, undefined))
		)
		for (const shape of imageShapes) {
			menu.addItem((item) =>
				item
					.setTitle(shapeLabels[shape])
					.setIcon(shapeIcons[shape])
					.setChecked(current === shape)
					.onClick(() => this.setShape(image, shape))
			)
		}
		const rect = button.getBoundingClientRect()
		menu.showAtPosition({ x: rect.left, y: rect.top }, this.view.dom.ownerDocument)
	}

	crop(image: ImageTarget) {
		const app = this.app
		const notePath = (this.view.state.field(editorInfoField, false) as { file?: { path: string } | null } | null)?.file?.path ?? ''
		if (!app) return
		const at = image.mark?.from ?? image.from
		const source = this.view.state.sliceDoc(image.from, image.to)
		const src = image.reference ? shownPictureSrc(this.view, image.from) : imageSource(app, source, notePath, { trustUrls: true })
		new CropModal(app, src, image.look.crop, (crop) => {
			// The note may have changed while the window was open: the image is found again where it was.
			const { state } = this.view
			const where = Math.min(at, state.doc.length)
			const current = imageTargetAt(state, where, image.reference ? where : undefined)
			if (!current || state.sliceDoc(current.from, current.to) !== source) {
				new Notice('The image moved while it was being cropped; crop it again.')
				return
			}
			this.change(current, { crop })
		}).open()
	}

	/** Clicks keep the editor's focus and selection; right-click or long-press clears (as the formatting bar). */
	press(button: HTMLElement, run: () => void, clear?: () => void) {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		let timer = 0
		let longPressed = false
		button.addEventListener('pointerdown', (event) => {
			event.preventDefault()
			longPressed = false
			if (clear && event.pointerType === 'touch') {
				timer = win.setTimeout(() => {
					longPressed = true
					clear()
				}, 500)
			}
		})
		button.addEventListener('mousedown', (event) => event.preventDefault())
		const cancel = () => win.clearTimeout(timer)
		button.addEventListener('pointerup', cancel)
		button.addEventListener('pointerleave', cancel)
		button.addEventListener('pointercancel', cancel)
		button.addEventListener('click', (event) => {
			event.preventDefault()
			if (!longPressed) run()
		})
		button.addEventListener('contextmenu', (event) => {
			event.preventDefault()
			event.stopPropagation()
			cancel()
			if (clear && !longPressed) clear()
			longPressed = (event as PointerEvent).pointerType === 'touch' || longPressed
		})
	}

	/** Whether the bar can show in this editor now (its settings, Live Preview, a note's own editor, no table cell). */
	allowed(): boolean {
		const settings = this.options.wysiwyg()
		const styles = this.options.textStyles()
		const live = !!this.view.state.field(editorLivePreviewField, false)
		// The table bar takes this spot while a table cell is edited.
		const inTable = !!tableCellOf((this.view.state.field(editorInfoField, false) as { editor?: never } | null)?.editor)
		return settings.enabled && settings.formatBar && styles.enabled && live && this.isNoteEditor() && !inTable
	}

	refresh() {
		const settings = this.options.wysiwyg()
		this.image = this.allowed() ? chosenImage(this.view.state) : null
		this.dom.toggleClass('is-hidden', !this.image)
		this.dom.toggleClass('is-open', open)
		if (!this.image) return
		let anyActive = false
		for (const [option, button] of this.buttons) {
			const offered = option.offered?.(this.image) ?? true
			button.toggleClass('is-hidden', !offered)
			if (!offered) continue
			const active = option.active(this.image)
			button.toggleClass('is-active', active)
			anyActive ||= active
		}
		this.dom.toggleClass('has-active', !open && settings.formatBarActive && anyActive)
	}

	/** Only a note's own editor (not table cells, Canvas cards or hover previews), as the formatting bar. */
	isNoteEditor(): boolean {
		const info = this.view.state.field(editorInfoField, false) as { editor?: { cm?: EditorView }; getViewType?: () => string } | null
		if (!info || info.editor?.cm !== this.view || info.getViewType?.() !== 'markdown') return false
		return !this.view.dom.closest('.hover-popover, .table-cell-wrapper, .canvas-node')
	}

	/** Entering or leaving a table cell moves focus rather than updating this view (see format-bar.ts). */
	focusTimer = 0
	readonly onFocusMoved = () => {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		win.clearTimeout(this.focusTimer)
		this.focusTimer = win.setTimeout(() => this.refresh(), 0)
	}

	destroy() {
		bars.delete(this)
		barOf.delete(this.view)
		;(this.view.dom.ownerDocument.defaultView ?? window).clearTimeout(this.focusTimer)
		this.view.dom.removeEventListener('focusin', this.onFocusMoved)
		this.view.dom.removeEventListener('focusout', this.onFocusMoved)
		this.dom.remove()
	}
}

function setOpen(value: boolean) {
	open = value
	for (const bar of bars) bar.refresh()
}

/** A click on an image in the note chooses it for the bar (Obsidian doesn't move the cursor there). */
const clickToChoose = EditorView.domEventHandlers({
	click(event, view) {
		const target = event.target as HTMLElement | null
		// Obsidian's image embeds only: not an embedded note's contents, nor pictures in front of links.
		const embed = target?.closest?.('.image-embed')
		if (!embed || !view.contentDOM.contains(embed)) return false
		let pos: number
		try {
			pos = view.posAtDOM(embed)
		} catch {
			return false
		}
		// (A widget's position is the start or end of the source it replaces.)
		const image = [pos, pos - 1].map((p) => (p >= 0 ? imageTargetAt(view.state, p) : null)).find((i) => i && i.from <= pos && pos <= (i.mark?.to ?? i.to))
		if (image) view.dispatch({ effects: chooseImage.of(image.mark?.from ?? image.from) })
		return false
	}
})

/** The picture a `{{reference}}` starting at `from` shows, as drawn: its address, or null when it isn't drawn. */
function shownPictureSrc(view: EditorView, from: number): string | null {
	for (const reference of view.contentDOM.querySelectorAll(`.${referenceClass}`)) {
		const img = reference.querySelector(`.${pictureClass} img`)
		if (img && view.posAtDOM(reference) === from) return img.getAttribute('src')
	}
	return null
}

/**
 * A click on a picture shown by a `{{reference}}` chooses it for the bar, rather than putting the cursor in it
 * (which shows its `{{…}}` text). With Ctrl, Alt, Shift or Cmd held, or where the bar can't show, it does that
 * as before, so the text is still a click away. Its resize corner isn't the picture (the widget lets that be).
 */
const pressToChoose = EditorView.domEventHandlers({
	mousedown(event, view) {
		if (event.button !== 0 || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return false
		const target = event.target as HTMLElement | null
		const reference = target?.closest?.(`.${referenceClass}`)
		if (!reference || !target!.closest(`.${pictureClass}`) || !view.contentDOM.contains(reference)) return false
		if (!barOf.get(view)?.allowed()) return false
		let from: number
		try {
			from = view.posAtDOM(reference)
		} catch {
			return false
		}
		const image = imageTargetAt(view.state, from, from)
		if (!image?.reference || image.from !== from) return false
		event.preventDefault()
		view.dispatch({ effects: chooseImage.of(image.mark?.from ?? image.from) })
		return true
	}
})

/** The image bar and images' looks in Live Preview. */
export function imageBar(options: FormattingOptions): Extension {
	return [
		clickedImage,
		clickToChoose,
		pressToChoose,
		// (Above Obsidian's own Enter, which would continue a list or split the line.)
		Prec.highest(keymap.of([{ key: 'Enter', run: leaveCaption }])),
		imageLooks(options),
		ViewPlugin.fromClass(
			class {
				bar: ImageBar
				constructor(view: EditorView) {
					this.bar = new ImageBar(view, options)
				}
				update(update: ViewUpdate) {
					const modeChanged = update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)
					const chosen = update.startState.field(clickedImage, false) !== update.state.field(clickedImage, false)
					// (Settings changes come as `refreshFormatting`, as for the formatting bar.)
					const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshFormatting)))
					if (update.selectionSet || update.docChanged || update.focusChanged || modeChanged || chosen || refreshed) this.bar.refresh()
				}
				destroy() {
					this.bar.destroy()
				}
			}
		)
	]
}
