import { Modal, Setting, type App, type TFile } from 'obsidian'
import { newDrawingNote, writeDrawingNote } from '../../drawings/format'
import { newId, type DrawingElement } from '../../drawings/model'
import { drawingViewType } from '../../drawings/view'
import { folderPath, snippetOf, snippetPath, type Snippet } from './model'
import type { SnippetPicture } from './picture-choice.svelte'
import { encodePicture } from './picture-file'
import { textElement } from './place'
import { holdsWhileOpen } from '../../../shared/held-work'

/*
	──────────────────────────────
	       New snippets
	──────────────────────────────
	The ways to make a snippet (design → Snippets and signatures), each a drawing note in the snippets folder:
	*drawn* opens an empty one in the drawing view to draw in; *text* asks for the text (which may hold `{{date}}`);
	a signature, or a picture, is made in a dialog (`SignatureDialog.svelte`) and saved here, a picture as a file
	beside its note.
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

/** How a snippet is made in the dialog (`SignatureDialog.svelte`). */
export type SnippetWay = 'draw' | 'device' | 'vault' | 'type'

/** What the dialog made: strokes, a text, or a picture ready to save. */
export type MadeSnippet = { name: string } & ({ elements: DrawingElement[] } | { text: string } | { picture: SnippetPicture })

/**
 * Saves what the dialog made as a snippet: a new note, or in place of what another holds.
 *
 * → NOTE: a picture's file goes in the snippets folder, not Obsidian's attachment folder: a photographed signature
 *   stays with its note, so whatever keeps the folder private (sharing rules) covers the picture too.
 * → KEY: a replaced picture gets a new file and the old one stays: pages already signed show it.
 * @param replace - the snippet whose note takes it
 * @returns the snippet, as the store will read it
 * @throws when a file can't be written
 */
export async function saveSnippet(app: App, folder: string, made: MadeSnippet, replace?: Snippet): Promise<Snippet> {
	const { vault } = app
	const taken = (path: string) => !!vault.getAbstractFileByPath(path)
	if (!replace) await ensureFolder(app, folder)
	const path = replace?.path ?? snippetPath(folder, made.name, taken)
	// (The picture first: a note without its picture would be a snippet with nothing in it.)
	const elements = 'picture' in made ? [await savePicture(app, path, made.picture)] : 'text' in made ? [textElement(made.text, { x: 0, y: 0 }, 20)] : made.elements

	const drawing = { version: 1 as const, elements }
	const note = replace && vault.getFileByPath(replace.path)
	const text = note ? await vault.process(note, (before) => writeDrawingNote(before, drawing)) : writeDrawingNote(newDrawingNote(), drawing)
	if (!note) await vault.create(path, text)
	const saved = snippetOf(path, text)
	if (!saved) throw new Error('The snippet’s note could not be read back')
	return saved
}

/** Writes a snippet's picture beside its note, under the note's name. @returns the image element showing it */
async function savePicture(app: App, note: string, { image, ink }: SnippetPicture): Promise<DrawingElement> {
	const { bytes, extension } = await encodePicture(image)
	const beside = note.replace(/\.md$/i, '')
	let path = `${beside}.${extension}`
	for (let n = 2; app.vault.getAbstractFileByPath(path); n++) path = `${beside} ${n}.${extension}`
	await app.vault.createBinary(path, bytes)
	const scale = Math.min(1, imageWidth / image.width)
	return { id: newId(), type: 'image', x: 0, y: 0, w: image.width * scale, h: image.height * scale, src: path, ink } as DrawingElement
}

/** Asks for a text snippet's name and text; null when dismissed. */
export function askTextSnippet(app: App): Promise<{ name: string; text: string } | null> {
	return new Promise((resolve) => {
		let answer: { name: string; text: string } | null = null
		class TextSnippetModal extends Modal {
			onOpen(): void {
				holdsWhileOpen(this, 'a snippet being written')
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
