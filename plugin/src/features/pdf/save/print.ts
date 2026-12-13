import { Modal, Platform } from 'obsidian'
import { loadPdfLib, openPdf } from '../render/pdfjs'
import type { SaveContext } from './save-context'
import { openCopyDialog, openSaveCopyDialog } from './save-copy'

/*
	──────────────────────────────
	            Print
	──────────────────────────────
	Prints a PDF with its annotations: the flattened copy *Save a copy* would write, with the same *What to
	include* choices (Docs/PDFs (design).md → Saving a copy: "Print prints the same flattened result through
	Electron's print"), never written to the vault.

	→ KEY: the pages are printed as PICTURES, rendered by Obsidian's PDF.js into a hidden frame whose
	  `print()` opens the system's print dialog. Obsidian doesn't enable Chromium's own PDF viewer, so a
	  PDF itself can't be handed to a frame to print.
	→ NOTE: on phones and tablets there is no print dialog to open: the person is offered *Save a copy*,
	  whose file the system can share or print.
	→ TODO: (hand check, pdf/save) confirm in Obsidian desktop that a frame's `print()` opens the system
	  dialog and that `afterprint` fires when it closes; until then this is the browser's documented
	  behaviour, not one seen in Obsidian.
*/

/** How sharp printed pages are, in dots per inch: enough for small print, small enough for long PDFs. */
const printDpi = 150

/** What the hidden frame's page says: each picture on a page of its own, filling its width. */
const printCss = `@page { margin: 0 }
html, body { margin: 0; padding: 0; background: white }
img { display: block; width: 100%; height: auto; break-after: page }
img:last-child { break-after: auto }`

/**
 * Prints the PDF pane's PDF with its annotations: asks what to include, then the system's print dialog. On
 * phones and tablets, explains why it can't and offers *Save a copy* instead.
 */
export function printPdf(ctx: SaveContext): void {
	if (!Platform.isMobile) {
		openCopyDialog(ctx, 'print')
		return
	}
	const modal = new Modal(ctx.app)
	modal.setTitle('Print')
	modal.contentEl.createEl('p', { text: 'Printing isn’t available on phones and tablets. Save a copy with your annotations instead: you can then share or print it from the file.' })
	const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
	buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => modal.close())
	buttons.createEl('button', { text: 'Save a copy', cls: 'mod-cta' }).addEventListener('click', () => {
		modal.close()
		openSaveCopyDialog(ctx)
	})
	modal.open()
}

/** A page of a PDF rendered as a JPEG, turned as it is displayed. */
async function pagePicture(page: Awaited<ReturnType<Awaited<ReturnType<typeof openPdf>>['getPage']>>): Promise<Blob> {
	const viewport = page.getViewport({ scale: printDpi / 72 })
	const canvas = document.createElement('canvas')
	canvas.width = Math.ceil(viewport.width)
	canvas.height = Math.ceil(viewport.height)
	const context = canvas.getContext('2d')
	if (!context) throw new Error('A canvas couldn’t be made to print the PDF')
	await page.render({ canvasContext: context, viewport, background: 'white' }).promise
	page.cleanup()
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
	if (!blob) throw new Error('A page couldn’t be turned into a picture to print')
	return blob
}

/**
 * Prints PDF bytes (an unprotected, flattened copy) through the system's print dialog, and frees what it
 * made once the dialog has closed.
 */
export async function printPages(bytes: Uint8Array): Promise<void> {
	const doc = await openPdf(await loadPdfLib(), bytes.slice())
	const urls: string[] = []
	const frame = document.body.createEl('iframe', { cls: 'oxidian-pdf-print-frame' })
	frame.style.position = 'fixed'
	frame.style.width = '0'
	frame.style.height = '0'
	frame.style.border = '0'
	try {
		for (let n = 1; n <= doc.numPages; n++) urls.push(URL.createObjectURL(await pagePicture(await doc.getPage(n))))
		const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }))
		frame.srcdoc = `<!doctype html><html><head><style>${printCss}</style></head><body>${urls.map((url) => `<img src="${url}">`).join('')}</body></html>`
		await loaded
		const page = frame.contentDocument
		const view = frame.contentWindow
		if (!page || !view) throw new Error('The print frame couldn’t be made')
		await Promise.all([...page.images].map((image) => image.decode()))
		// The frame is freed once the dialog has closed (`afterprint`), whether `print()` waits for it or not.
		const printed = new Promise<void>((resolve) => view.addEventListener('afterprint', () => resolve(), { once: true }))
		view.print()
		await printed
	} finally {
		frame.remove()
		for (const url of urls) URL.revokeObjectURL(url)
		await doc.destroy()
	}
}
