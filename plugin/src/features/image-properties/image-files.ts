import { AbstractInputSuggest, FuzzySuggestModal, prepareFuzzySearch, type App, type FuzzyMatch, type TFile } from 'obsidian'
import { isHeldEnter } from '../../shared/held-enter'
import { isImageExtension } from './picture'

/** File types the upload button offers: the ones Obsidian (and link pictures) can show. */
export const uploadAccept = '.png,.jpg,.jpeg,.gif,.webp,.avif,.svg,.bmp'

export function imageFiles(app: App): TFile[] {
	return app.vault.getFiles().filter((file) => isImageExtension(file.extension))
}

/** How a chosen image is written into a property: a link, so Obsidian keeps it right when the image is renamed. */
export function imageLink(app: App, file: TFile, sourcePath: string): string {
	return `[[${app.metadataCache.fileToLinktext(file, sourcePath, true)}]]`
}

/** Copies an image from the computer into the vault's attachment folder (as set in Obsidian's settings). */
export async function importImage(app: App, file: File, sourcePath: string): Promise<TFile> {
	const path = await app.fileManager.getAvailablePathForAttachment(file.name, sourcePath)
	return app.vault.createBinary(path, await file.arrayBuffer())
}

function thumbnail(app: App, file: TFile, el: HTMLElement) {
	const row = el.createDiv({ cls: 'oxidian-image-suggestion' })
	row.createEl('img', { attr: { src: app.vault.getResourcePath(file), alt: '', loading: 'lazy' } })
	const text = row.createDiv({ cls: 'oxidian-image-suggestion-text' })
	text.createDiv({ text: file.name })
	if (file.parent && !file.parent.isRoot()) text.createDiv({ cls: 'oxidian-image-suggestion-path', text: file.parent.path })
}

/** Suggests only image files while typing in an Image property. */
export class ImageSuggest extends AbstractInputSuggest<TFile> {
	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly onPick: (file: TFile) => void
	) {
		super(app, inputEl)
		this.limit = 50
	}

	protected getSuggestions(query: string): TFile[] {
		const files = imageFiles(this.app)
		const text = query.replace(/^!?\[\[|\]\]$/g, '').trim()
		if (!text) return files.slice(0, this.limit)
		const match = prepareFuzzySearch(text)
		return files
			.map((file) => ({ file, result: match(file.path) }))
			.filter((m) => m.result)
			.sort((a, b) => b.result!.score - a.result!.score)
			.map((m) => m.file)
	}

	renderSuggestion(file: TFile, el: HTMLElement) {
		thumbnail(this.app, file, el)
	}

	selectSuggestion(file: TFile) {
		this.onPick(file)
		this.close()
	}
}

/** Pick an image from the vault, with fuzzy search. */
export class ImagePickerModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly onPick: (file: TFile) => void
	) {
		super(app)
		this.setPlaceholder('Find an image in the vault…')
	}

	getItems() {
		return imageFiles(this.app)
	}

	getItemText(file: TFile) {
		return file.path
	}

	renderSuggestion(match: { item: TFile }, el: HTMLElement) {
		thumbnail(this.app, match.item, el)
	}

	/** A held Enter chooses nothing: it may still be the one that opened this. */
	selectSuggestion(value: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent): void {
		if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
	}

	onChooseItem(file: TFile) {
		this.onPick(file)
	}
}
