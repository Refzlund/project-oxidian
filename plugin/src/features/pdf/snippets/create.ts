import { Modal, Setting, type App, type TFile } from 'obsidian'
import { newDrawingNote, writeDrawingNote } from '../../drawings/format'
import { newId, type DrawingElement } from '../../drawings/model'
import { drawingViewType } from '../../drawings/view'
import { extractInk } from '../convert/ink-extract'
import type { RgbaImage } from '../convert/perspective'
import { folderPath, snippetPath } from './model'
import { textElement } from './place'

/*
	──────────────────────────────
	       New snippets
	──────────────────────────────
	The three ways to make a snippet (design → Snippets and signatures), each a drawing note in the snippets
	folder: *drawn* opens an empty one in the drawing view to draw in; *text* asks for the text (which may hold
	`{{date}}`); *image* takes a photo, removes its paper (`convert/ink-extract.ts`) and keeps the ink as a PNG
	beside the note.
*/

/** The width a new image snippet is shown at, at most, in drawing units (it keeps its proportions). */
const imageWidth = 240

/** Makes the folder (and its parents) when it isn't there. */
async function ensureFolder(app: App, folder: string): Promise<void> {
	const root = folderPath(folder)
	if (!root || app.vault.getFolderByPath(root)) return
	await app.vault.createFolder(root)
}

/** A new snippet note holding these elements; returns it. */
export async function createSnippetNote(app: App, folder: string, name: string, elements: DrawingElement[]): Promise<TFile> {
	await ensureFolder(app, folder)
	const path = snippetPath(folder, name, (p) => !!app.vault.getAbstractFileByPath(p))
	return app.vault.create(path, elements.length ? writeDrawingNote(newDrawingNote(), { version: 1, elements }) : newDrawingNote())
}

/** *Drawn*: an empty snippet note opened in the drawing view, in a new tab, to draw the snippet in. */
export async function newDrawnSnippet(app: App, folder: string, name: string): Promise<TFile> {
	const file = await createSnippetNote(app, folder, name, [])
	await app.workspace.getLeaf('tab').setViewState({ type: drawingViewType, state: { file: file.path }, active: true })
	return file
}

/** *Text*: a snippet holding one text (variables are worked out where it's placed). */
export function newTextSnippet(app: App, folder: string, name: string, text: string): Promise<TFile> {
	return createSnippetNote(app, folder, name, [textElement(text, { x: 0, y: 0 }, 20)])
}

/**
 * *Image*: a photo with its paper removed, kept as a PNG beside a new snippet note.
 *
 * → NOTE: the PNG goes in the snippets folder, not Obsidian's attachment folder: a photographed signature
 *   stays with its note, so whatever keeps the folder private (sharing rules) covers the picture too.
 * @returns the note, or null when the photo had no ink in it (the caller says so)
 * @throws when the picture can't be read or written
 */
export async function newImageSnippet(app: App, folder: string, name: string, photo: Blob): Promise<TFile | null> {
	const ink = extractInk(await pixelsOf(photo))
	if (!ink) return null
	const note = await createSnippetNote(app, folder, name, [])
	const beside = note.path.replace(/\.md$/i, '')
	let picture = `${beside}.png`
	for (let n = 2; app.vault.getAbstractFileByPath(picture); n++) picture = `${beside} ${n}.png`
	const saved = await app.vault.createBinary(picture, await pngOf(ink.image))
	const scale = Math.min(1, imageWidth / ink.image.width)
	const image = { id: newId(), type: 'image', x: 0, y: 0, w: ink.image.width * scale, h: ink.image.height * scale, src: saved.path } as DrawingElement
	await app.vault.process(note, (text) => writeDrawingNote(text, { version: 1, elements: [image] }))
	return note
}

/** A picture's pixels. */
async function pixelsOf(photo: Blob): Promise<RgbaImage> {
	const bitmap = await createImageBitmap(photo)
	try {
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
		const context = canvas.getContext('2d')
		if (!context) throw new Error('No 2D canvas context')
		context.drawImage(bitmap, 0, 0)
		const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height)
		return { data, width, height }
	} finally {
		bitmap.close()
	}
}

/** Pixels as PNG bytes. */
async function pngOf(image: RgbaImage): Promise<ArrayBuffer> {
	const canvas = new OffscreenCanvas(image.width, image.height)
	const context = canvas.getContext('2d')
	if (!context) throw new Error('No 2D canvas context')
	context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
	return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

/** Asks for a picture file from the device (the system's file picker); null when none was picked. */
export function pickPhoto(doc: Document = document): Promise<File | null> {
	return new Promise((resolve) => {
		const input = doc.createElement('input')
		input.type = 'file'
		input.accept = 'image/*'
		input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
		input.addEventListener('cancel', () => resolve(null), { once: true })
		input.click()
	})
}

/** Asks for a text snippet's name and text; null when dismissed. */
export function askTextSnippet(app: App): Promise<{ name: string; text: string } | null> {
	return new Promise((resolve) => {
		let answer: { name: string; text: string } | null = null
		class TextSnippetModal extends Modal {
			onOpen(): void {
				this.setTitle('New text snippet')
				let name = 'Stamp'
				let text = ''
				new Setting(this.contentEl).setName('Name').addText((field) => field.setValue(name).onChange((value) => (name = value)))
				new Setting(this.contentEl)
					.setName('Text')
					.setDesc('{{date}}, {{date:D MMMM YYYY}}, {{time}} and the PDF’s properties ({{title}}) are filled in where it’s placed.')
					.addTextArea((field) => field.setPlaceholder('Received {{date}}').onChange((value) => (text = value)))
				new Setting(this.contentEl).addButton((button) =>
					button
						.setButtonText('Make snippet')
						.setCta()
						.onClick(() => {
							if (!text.trim()) return
							answer = { name: name.trim() || 'Stamp', text }
							this.close()
						})
				)
			}

			onClose(): void {
				this.contentEl.empty()
				resolve(answer)
			}
		}
		new TextSnippetModal(app).open()
	})
}
