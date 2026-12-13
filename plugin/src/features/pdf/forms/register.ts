import { loadPdfLib } from '../render/pdfjs'
import type { PdfViewExtension } from '../view/extensions'
import { FormsOverlay, type FormsLib } from './overlay'

/** Said once: this PDF.js has no annotation layer, so fields show as the PDF draws them and can't be filled. */
let saidMissing = false

/**
 * Form fields filled in place, in every PDF view (`overlay.ts`). Obsidian's PDF.js is loaded already by the
 * time a view mounts its extensions (the view opened its PDF with it).
 */
export const formsExtension: PdfViewExtension = {
	id: 'forms',
	mount: (ctx) => {
		let overlay: FormsOverlay | null = null
		let closed = false
		void loadPdfLib().then((loaded) => {
			const lib = loaded as FormsLib
			if (closed) return
			if (typeof lib.AnnotationLayer !== 'function') {
				if (!saidMissing) console.error(`[Oxidian] PDF forms: Obsidian's PDF.js ${lib.version} has no annotation layer; form fields can't be filled`)
				saidMissing = true
				return
			}
			overlay = new FormsOverlay(ctx, lib)
		}, (error) => console.error('[Oxidian] PDF forms: PDF.js could not be loaded', error))
		return () => {
			closed = true
			overlay?.destroy()
		}
	}
}
