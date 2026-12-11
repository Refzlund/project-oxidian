/*
	──────────────────────────────
	   The crop window
	──────────────────────────────
	Shows the whole image with the kept area marked; its edges, corners and middle are dragged
	(`dragCrop` does the arithmetic). Saving hands the crop back; the image file itself is never changed.
*/
import { Modal, type App } from 'obsidian'
import { imageSource } from '../image-properties/picture'
import { dragCrop, isUncropped, noCrop, type Crop, type CropHandle } from './image-look'

const handles: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export class CropModal extends Modal {
	crop: Crop

	constructor(
		app: App,
		/** The image's source in the note (`![[cell.png]]`, `![](https://…)`). */
		readonly source: string,
		/** The note's path, for resolving the link. */
		readonly notePath: string,
		start: Crop | undefined,
		readonly onSave: (crop: Crop) => void
	) {
		super(app)
		this.crop = { ...(start ?? noCrop) }
	}

	onOpen() {
		this.modalEl.addClass('oxidian-crop-modal')
		this.setTitle('Crop image')
		const src = imageSource(this.app, this.source, this.notePath, { trustUrls: true })
		if (!src) {
			this.contentEl.createEl('p', { text: 'This image could not be found.' })
			return
		}
		const stage = this.contentEl.createDiv({ cls: 'oxidian-crop-stage' })
		const img = stage.createEl('img', { attr: { src, alt: '', draggable: 'false' } })
		const box = stage.createDiv({ cls: 'oxidian-crop-box', attr: { 'aria-label': 'Kept area: drag to move' } })
		const place = () => {
			box.style.top = `${this.crop.top}%`
			box.style.left = `${this.crop.left}%`
			box.style.width = `${100 - this.crop.left - this.crop.right}%`
			box.style.height = `${100 - this.crop.top - this.crop.bottom}%`
		}
		this.drag(box, 'move', img, place)
		for (const handle of handles) this.drag(box.createDiv({ cls: `oxidian-crop-handle is-${handle}` }), handle, img, place)
		place()

		const footer = this.contentEl.createDiv({ cls: 'modal-button-container' })
		const reset = footer.createEl('button', { text: 'Reset' })
		reset.addEventListener('click', () => {
			this.crop = { ...noCrop }
			place()
		})
		footer.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close())
		const save = footer.createEl('button', { text: 'Save', cls: 'mod-cta' })
		save.addEventListener('click', () => {
			this.onSave(isUncropped(this.crop) ? { ...noCrop } : this.crop)
			this.close()
		})
	}

	/** Dragging `el` moves `handle` by the pointer's movement, as % of the image's shown size. */
	drag(el: HTMLElement, handle: CropHandle, img: HTMLImageElement, place: () => void) {
		el.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) return
			event.preventDefault()
			event.stopPropagation()
			const rect = img.getBoundingClientRect()
			if (!rect.width || !rect.height) return
			const start = { ...this.crop }
			const x = event.clientX
			const y = event.clientY
			el.setPointerCapture(event.pointerId)
			const move = (e: PointerEvent) => {
				this.crop = dragCrop(start, handle, ((e.clientX - x) / rect.width) * 100, ((e.clientY - y) / rect.height) * 100)
				place()
			}
			const end = () => {
				el.removeEventListener('pointermove', move)
				el.removeEventListener('pointerup', end)
				el.removeEventListener('pointercancel', end)
			}
			el.addEventListener('pointermove', move)
			el.addEventListener('pointerup', end)
			el.addEventListener('pointercancel', end)
		})
	}

	onClose() {
		this.contentEl.empty()
	}
}
