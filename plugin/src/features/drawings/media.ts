import { FuzzySuggestModal, TFile, type App, type FuzzyMatch } from 'obsidian'
import { isHeldEnter } from '../../shared/held-enter'
import { isImagePath } from './images'

/*
	Images in drawings, on Obsidian's side: where an image's file is shown from, saving pasted or dropped
	pictures as attachments (where the note's own pastes go), and picking one from the vault.
	An image element keeps its file's vault path (`src`); a moved or renamed file is found again by name.
*/

/** The file an image element shows: at its path, or (moved or renamed) found by name as a link would be. */
export function imageFile(app: App, src: string, sourcePath: string): TFile | null {
	const name = src.slice(src.lastIndexOf('/') + 1)
	const file = app.vault.getFileByPath(src) ?? app.metadataCache.getFirstLinkpathDest(name, sourcePath)
	return file && isImagePath(file.path) ? file : null
}

/** A URL the drawing can show the image at; null when its file isn't in the vault. */
export function imageUrl(app: App, src: string, sourcePath: string): string | null {
	const file = imageFile(app, src, sourcePath)
	return file ? app.vault.getResourcePath(file) : null
}

/**
 * Saves a picture as an attachment of the note at `sourcePath` (Obsidian's attachment folder setting),
 * named as Obsidian names pasted images. Returns its vault path.
 * @throws when the vault can't write it (the caller reports it).
 */
export async function saveImage(app: App, data: ArrayBuffer, name: string, sourcePath: string): Promise<string> {
	const path = await app.fileManager.getAvailablePathForAttachment(name, sourcePath)
	const file = await app.vault.createBinary(path, data)
	return file.path
}

/** Asks for an image in the vault (Obsidian's quick picker); its path, or null when dismissed. */
export function pickImage(app: App): Promise<string | null> {
	return new Promise((resolve) => {
		let picked: string | null = null
		class ImagePicker extends FuzzySuggestModal<TFile> {
			getItems() {
				return app.vault.getFiles().filter((f) => isImagePath(f.path))
			}
			getItemText(file: TFile) {
				return file.path
			}
			// (A held Enter chooses nothing: it may still be the one that opened this.)
			selectSuggestion(value: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent) {
				if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
			}
			onChooseItem(file: TFile) {
				picked = file.path
			}
			onClose() {
				super.onClose()
				// (Obsidian closes the picker before telling it what was chosen.)
				window.setTimeout(() => resolve(picked))
			}
		}
		const picker = new ImagePicker(app)
		picker.setPlaceholder('Pick an image to add to the drawing')
		picker.open()
	})
}

/** The vault images being dragged from Obsidian (one file, or several from the file list); empty when none are. */
export function draggedImages(app: App): string[] {
	const drag = (app as unknown as { dragManager?: { draggable?: { type?: string; file?: unknown; files?: unknown[] } | null } }).dragManager?.draggable
	const files = drag?.type === 'file' ? [drag.file] : drag?.type === 'files' ? (drag.files ?? []) : []
	return files.filter((f): f is TFile => f instanceof TFile && isImagePath(f.path)).map((f) => f.path)
}

/**
 * The notes (and spreadsheet notes) being dragged from Obsidian's file list, as links written as this
 * vault writes them from `sourcePath`; empty when none are (or only other files are).
 */
export function draggedNotes(app: App, sourcePath: string): string[] {
	const drag = (app as unknown as { dragManager?: { draggable?: { type?: string; file?: unknown; files?: unknown[] } | null } }).dragManager?.draggable
	const files = drag?.type === 'file' ? [drag.file] : drag?.type === 'files' ? (drag.files ?? []) : []
	return files
		.filter((f): f is TFile => f instanceof TFile && f.extension === 'md' && f.path !== sourcePath)
		.map((f) => app.metadataCache.fileToLinktext(f, sourcePath, true))
}
