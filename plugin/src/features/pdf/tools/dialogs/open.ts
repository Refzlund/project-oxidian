/*
	──────────────────────────────
	      Opening a tool's dialog
	──────────────────────────────
	Reads the tool's input PDFs and opens its dialog. This module and everything below it (the dialogs,
	the writers, pdf-lib) are reached only through `register.ts`'s `import()`, so none of it is evaluated
	when Oxidian starts.
*/

import { Notice, type App, type TFile } from 'obsidian'
import { askWith } from '../../../sheets/component-modal'
import type { ToolId } from '../catalog'
import { tools } from '../catalog'
import { saveScan, searchableScan } from '../actions'
import { askPassword } from '../pick'
import { loadInput, loadUnlocked, PreviewHolder, type InputPdf } from '../session.svelte'
import type { ScanSave } from '../scan-state.svelte'
import CompressDialog from './CompressDialog.svelte'
import CropDialog from './CropDialog.svelte'
import ImagesDialog from './ImagesDialog.svelte'
import MarkdownDialog from './MarkdownDialog.svelte'
import MergeDialog from './MergeDialog.svelte'
import NumbersDialog from './NumbersDialog.svelte'
import OrganiseDialog from './OrganiseDialog.svelte'
import PasswordDialog from './PasswordDialog.svelte'
import RotateDialog from './RotateDialog.svelte'
import ScanDialog from './ScanDialog.svelte'
import SearchableDialog from './SearchableDialog.svelte'
import SplitDialog from './SplitDialog.svelte'
import WatermarkDialog from './WatermarkDialog.svelte'

/** How a tool was started. */
export interface ToolStart {
	app: App
	/** The PDFs it works on (merge takes several; the rest the first). */
	files: TFile[]
	/** The password the PDF view opened the first file with, when it is protected. */
	password?: string
	/** The page the PDF view shows, for tools that work on one page. */
	currentPage?: number
	/** Photos dropped onto the *Scan to PDF* card, to start the scan with. */
	photos?: File[]
	/** On a phone: no webcam view, and the camera opens through the file picker. */
	phone: boolean
}

/** The modal's class, for its size: a form, or wider for the grids and editors (one class: `addClass` takes one token). */
const modalClass = 'oxidian-pdf-tool-modal'
const wideClass = 'oxidian-pdf-tool-wide'

/**
 * Opens the scan screen; resolves with the PDF it made, or null.
 *
 * @param save - gets the PDF, and whether the person asked for it to be made searchable (offered only
 *   with `offerOcr`)
 * @param offerOcr - offer *Make searchable* (when OCR is available): Scan to PDF does, Organise's added pages don't
 */
function scanScreen(app: App, phone: boolean, doneLabel: string, save: ScanSave, photos: File[] = [], offerOcr = false): Promise<Uint8Array | null> {
	return askWith(app, tools.scan.name, ScanDialog, { doneLabel, phone, save, photos, offerOcr }, wideClass)
}

/** The scan screen for adding scanned pages to a PDF (organise): resolves with the pages as a PDF, or null. */
export const scanPagesFor = (app: App, phone: boolean) => () => scanScreen(app, phone, 'Add pages', async () => {})

/** Opens a dialog that previews its one input, and closes the preview with it. */
async function withPreview<T>(open: (preview: PreviewHolder) => Promise<T>): Promise<T> {
	const preview = new PreviewHolder()
	try {
		return await open(preview)
	} finally {
		preview.close()
	}
}

/**
 * Opens a tool's dialog on its inputs.
 *
 * @throws when an input can't be read (the caller shows it)
 */
export async function openToolDialog(id: ToolId, start: ToolStart): Promise<void> {
	const { app, files, phone } = start
	const title = tools[id].name
	if (id === 'scan') {
		const save: ScanSave = async (bytes, ocr) => void (await saveScan(app, ocr ? await searchableScan(app, bytes, ocr.progress) : bytes))
		await scanScreen(app, phone, 'Make PDF', save, start.photos, true)
		return
	}
	if (id === 'merge') {
		const inputs: InputPdf[] = []
		for (const file of files) {
			const input = await loadUnlocked(app, file, (pdf) => askPassword(app, pdf.file.name, pdf.prompt))
			if (input) inputs.push(input)
		}
		await askWith(app, title, MergeDialog, { app, inputs }, wideClass)
		return
	}
	const file = files[0]
	if (!file) throw new Error(`${title} needs a PDF`)
	const input = await loadInput(app, file, start.password, tools[id].readsOnly)
	switch (id) {
		case 'organise':
			await withPreview((preview) =>
				askWith(app, title, OrganiseDialog, { app, input, preview, scanPages: scanPagesFor(app, phone) }, wideClass)
			)
			return
		case 'crop':
			await withPreview((preview) => askWith(app, title, CropDialog, { app, input, preview, currentPage: start.currentPage }, wideClass))
			return
		case 'page-numbers':
			await withPreview((preview) => askWith(app, title, NumbersDialog, { app, input, preview, currentPage: start.currentPage }, wideClass))
			return
		case 'watermark':
			await withPreview((preview) => askWith(app, title, WatermarkDialog, { app, input, preview }, wideClass))
			return
		case 'rotate':
			await askWith(app, title, RotateDialog, { app, input }, modalClass)
			return
		case 'split':
			await askWith(app, title, SplitDialog, { app, input }, modalClass)
			return
		case 'password':
			await askWith(app, title, PasswordDialog, { app, input }, modalClass)
			return
		case 'compress':
			await askWith(app, title, CompressDialog, { app, input }, modalClass)
			return
		case 'images':
			await askWith(app, title, ImagesDialog, { app, input, currentPage: start.currentPage }, modalClass)
			return
		case 'markdown':
			await askWith(app, title, MarkdownDialog, { app, input }, modalClass)
			return
		case 'searchable':
			await askWith(app, title, SearchableDialog, { app, input }, modalClass)
			return
		case 'sign':
		case 'redact':
			// These open the PDF view, never a dialog (`register.ts`).
			new Notice(`${title} opens in the PDF view.`)
			return
	}
}
